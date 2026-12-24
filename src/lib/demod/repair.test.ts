import { describe, expect, test } from 'bun:test';
import { syndrome } from '#lib/modes/crc.ts';
import { alongCarrier } from './carrier';
import { Demodulator, type DemodulatedFrame } from './demodulator';
import { MessageFilter } from './filter';
import { modulate } from './modulate';
import { MIN_FIT, Repairer } from './repair';
import { magnitudes } from './samples';

const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));
/** ADS-B and an altitude reply of the same aircraft, 4840D6. */
const DF17 = hex('8D4840D6202CC371C32CE0576098');
const DF4 = withParity(hex('20001838000000'), 0x4840d6);

/** The message with its last 24 bits set so that the syndrome comes out as `value`. */
function withParity(data: Uint8Array, value: number): Uint8Array {
	const out = data.slice();
	out.fill(0, -3);
	const parity = syndrome(out) ^ value;
	out.set([parity >> 16, (parity >> 8) & 255, parity & 255], out.length - 3);
	return out;
}

const AT = 1000;
const quiet = { noise: 0.004, seed: 3, pulse: 'dongle' as const };
const send = (data: Uint8Array) =>
	modulate([{ data, at: AT, amplitude: 0.3, phase: 0 }], 2000, quiet);

/**
 * The message with these bits (from 0) just about wrong: sent on top of itself with them turned
 * round, a little stronger. All other bits add up to a clear message.
 */
function garble(data: Uint8Array, bits: number[]): Uint8Array {
	const wrong = data.slice();
	for (const bit of bits) wrong[bit >> 3] ^= 0x80 >> (bit & 7);
	return modulate(
		[
			{ data, at: AT, amplitude: 0.13, phase: 0 },
			{ data: wrong, at: AT, amplitude: 0.17, phase: 0 }
		],
		2000,
		quiet
	);
}

/** What a demodulator that has heard 4840D6 (or not) finds. */
function demodulate(iq: Uint8Array, heard = true): DemodulatedFrame[] {
	const demodulator = new Demodulator();
	if (heard) demodulator.filter.check(DF17, 0);
	return demodulator.push(iq);
}

describe('a message with several doubtful bits wrong', () => {
	const cases: [string, Uint8Array, number[]][] = [
		['ADS-B', DF17, [40, 63, 90]],
		['a reply, its parity hiding the address', DF4, [21, 44]]
	];
	for (const [name, data, bits] of cases) {
		const iq = garble(data, bits);
		test(`${name}: repaired for an aircraft heard intact`, () => {
			expect(demodulate(iq).map((f) => f.data)).toEqual([data]);
		});
		test(`${name}: dropped for one that wasn't`, () => {
			expect(demodulate(iq, false)).toEqual([]);
		});
	}

	test('counts as repaired once, though it is read again a sample later', () => {
		const demodulator = new Demodulator();
		demodulator.filter.check(DF17, 0);
		const { accepted } = demodulator.filter.stats;
		demodulator.push(garble(DF17, [40, 63, 90]));
		const { stats } = demodulator;
		expect(stats.repaired).toBe(1);
		expect(stats.accepted).toBe(accepted);
	});
});

describe('Repairer', () => {
	test('tells noise from a message', () => {
		const fits = (iq: Uint8Array, starts: number[]) => {
			const mag = new Uint16Array(iq.length / 2);
			magnitudes(iq, 0, mag.length, mag, 0);
			const repairer = new Repairer(new MessageFilter());
			return starts.map((s) => repairer.fit(mag, s));
		};
		expect(fits(send(DF17), [5 * AT])[0]).toBeGreaterThan(0.95);
		const noise = modulate([], 4000, { noise: 0.02, seed: 5 });
		const starts = Array.from({ length: 1000 }, (_, i) => 100 + 17 * i);
		expect(Math.max(...fits(noise, starts))).toBeLessThan(MIN_FIT);
	});
});

test('alongCarrier turns a carrier back onto one axis', () => {
	// A steady turn of 0.2 radians a sample (76 kHz), on in every other pair of samples.
	const n = 200;
	const drawn = Float64Array.from({ length: n }, (_, k) => +(k % 4 < 2));
	const iq = new Uint8Array(2 * n);
	for (let k = 0; k < n; k++) {
		iq[2 * k] = Math.round(127.5 + 80 * drawn[k] * Math.cos(0.2 * k + 1));
		iq[2 * k + 1] = Math.round(127.5 + 80 * drawn[k] * Math.sin(0.2 * k + 1));
	}
	const out = new Uint16Array(n);
	expect(alongCarrier(iq, 0, n, drawn, n, out, null)).toBeCloseTo(0.2, 2);
	for (let k = 0; k < n; k++) {
		const length = (out[k] - 32768) / 180;
		expect(Math.abs(length - 80 * drawn[k])).toBeLessThan(3);
	}
});
