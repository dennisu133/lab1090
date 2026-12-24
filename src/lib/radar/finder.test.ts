/**
 * The radar finder on synthetic radars.
 *
 * Slow tests, so in three files (finder, finder-capture, finder-life): Bun runs files in
 * parallel, but not the tests inside one.
 */
import { describe, expect, test } from 'bun:test';
import { bearing, destination, distanceKm } from '#lib/geo.ts';
import { beamAt, codeName } from './finder';
import { simulate, type SyntheticAircraft } from './testing';

describe('synthetic radars', () => {
	const centre = { lat: 52, lon: 14 };
	/** Aircraft criss-crossing 200 km around the centre at cruise speed. */
	const fleet: SyntheticAircraft[] = Array.from({ length: 8 }, (_, i) => ({
		icao: `AAA00${i}`,
		start: destination(centre, i * 45, 60 + 15 * i),
		track: (i * 97) % 360,
		speed: 230
	}));

	test('one radar: found where it is, its period and direction', () => {
		const position = destination(centre, 300, 180);
		const finder = simulate(
			[{ code: 'SI 9', position, period: 4800, clockwise: true, t0: 1234 }],
			fleet,
			8 * 60_000
		);
		const [r] = finder.radars;
		expect(distanceKm(r.position, position)).toBeLessThan(0.5);
		expect(r.period).toBeCloseTo(4800, 1);
		expect(r.clockwise).toBe(true);
	});

	test('an anticlockwise one is found turning that way', () => {
		const position = destination(centre, 120, 250);
		const finder = simulate(
			[{ code: 'II 3', position, period: 10_000, clockwise: false, t0: 0 }],
			fleet,
			10 * 60_000
		);
		const [r] = finder.radars;
		expect(r.clockwise).toBe(false);
		expect(distanceKm(r.position, position)).toBeLessThan(1);
	});

	test('two radars sharing a code (a cluster), same period: both found', () => {
		const a = destination(centre, 0, 150);
		const b = destination(centre, 200, 220);
		const finder = simulate(
			[
				{ code: 'SI 60', position: a, period: 5000, clockwise: true, t0: 0 },
				{ code: 'SI 60', position: b, period: 5000, clockwise: true, t0: 1700 }
			],
			fleet,
			10 * 60_000
		);
		const radars = finder.radars;
		expect(radars.map((r) => r.id)).toEqual(['SI 60', 'SI 60 b']);
		const near = (p: typeof a) => Math.min(...radars.map((r) => distanceKm(r.position, p)));
		expect(near(a)).toBeLessThan(1);
		expect(near(b)).toBeLessThan(1);
		for (const r of radars) expect(r.sharing).toHaveLength(1);
	});

	test('three aircraft are not enough', () => {
		const finder = simulate(
			[
				{
					code: 'SI 9',
					position: destination(centre, 45, 150),
					period: 5000,
					clockwise: true,
					t0: 0
				}
			],
			fleet.slice(0, 3),
			10 * 60_000
		);
		expect(finder.radars).toEqual([]);
	});

	test('the beam passes each aircraft when it replies', () => {
		const truth = {
			code: 'SI 9',
			position: destination(centre, 300, 180),
			period: 4800,
			clockwise: true,
			t0: 1234
		};
		const [r] = simulate([truth], fleet, 8 * 60_000).radars;
		// When the true beam points at each aircraft in turn 50: the fitted one points there too.
		for (const a of fleet) {
			let t = truth.t0 + 50 * truth.period;
			for (let i = 0; i < 2; i++) {
				const p = destination(a.start, a.track, (a.speed * t) / 1e6);
				t = truth.t0 + truth.period * (50 + bearing(truth.position, p) / 360);
			}
			const p = destination(a.start, a.track, (a.speed * t) / 1e6);
			const miss = ((beamAt(r, t) - bearing(r.position, p) + 540) % 360) - 180;
			expect(Math.abs(miss)).toBeLessThan(0.2);
		}
	});

	test('where the beam points, by the clock', () => {
		const position = destination(centre, 300, 180);
		const finder = simulate(
			[{ code: 'SI 9', position, period: 4800, clockwise: true, t0: 1234 }],
			fleet,
			8 * 60_000
		);
		const [r] = finder.radars;
		// At t0 + one turn and a quarter, a clockwise beam points east.
		expect(beamAt(r, r.offset + r.t0 + 1.25 * r.period)).toBeCloseTo(90, 0);
		// Synthetic: receiver and server clocks agree.
		expect(r.offset).toBeCloseTo(0, 0);
	});
});

test('codeName', () => {
	expect(codeName({ type: 'SI', code: 44 })).toBe('SI 44');
	expect(codeName({ type: 'II', code: 11 })).toBe('II 11');
	expect(codeName({ type: 'II', code: 0 })).toBeNull(); // squitters, nobody asked
	expect(codeName({ type: 'invalid', code: 100 })).toBeNull();
	expect(codeName(null)).toBeNull();
});
