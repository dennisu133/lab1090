/**
 * The radar finder on the capture.
 *
 * Slow tests, so in three files (finder, finder-capture, finder-life): Bun runs files in
 * parallel, but not the tests inside one.
 */
import { describe, expect, test } from 'bun:test';
import { bearing, distanceKm } from '#lib/geo.ts';
import { CONFIRM_MS, MAX_ELLIPSE_KM, MIN_AIRCRAFT, type Radar } from './finder';
import { KNOWN_SITES, runCapture } from './testing';

/** Where the true site lies in the radar's uncertainty ellipse: < 1 inside. */
function inEllipse(radar: Radar, site: { lat: number; lon: number }): number {
	const d = distanceKm(radar.position, site);
	const a = ((bearing(radar.position, site) - radar.spread.bearing) * Math.PI) / 180;
	return Math.hypot((d * Math.cos(a)) / radar.spread.major, (d * Math.sin(a)) / radar.spread.minor);
}

describe('the capture', () => {
	const { finder, found, confirmed } = runCapture();
	const radars = new Map([...finder.radars, ...finder.candidates].map((r) => [r.id, r]));

	test('confirms two radars, two more are candidates, each near a radar site others have mapped', () => {
		expect(finder.radars.map((r) => r.id)).toEqual(['SI 17', 'SI 44']);
		// Found too late in the 10 minutes to have held for CONFIRM_MS.
		expect(finder.candidates.map((r) => r.id)).toEqual(['SI 28', 'SI 33']);
		// km from the mapped site; the radars are 180–470 km from the receiver.
		const off = Object.fromEntries(
			[...radars].map(([id, r]) => [
				id,
				Math.round(distanceKm(r.position, KNOWN_SITES[id].position))
			])
		);
		expect(off).toEqual({ 'SI 17': 8, 'SI 28': 11, 'SI 33': 2, 'SI 44': 0 });
	});

	test('SI 35 is never placed: its ellipse is a line, hundreds of km long', () => {
		// Before the ellipse gate it landed 4–44 km from the Wronowice site, with ellipses
		// 130–306 km long: right only because the site lies on that line.
		const si35 = finder.codes.find((c) => c.code === 'SI 35')!;
		expect(si35.radars).toEqual([]);
		expect(si35.candidates).toEqual([]);
	});

	test('the uncertainty ellipses hold the sites, but SI 17 is outside', () => {
		const where = Object.fromEntries(
			[...radars].map(([id, r]) => [id, +inEllipse(r, KNOWN_SITES[id].position).toFixed(1)])
		);
		// SI 17: 8 km off across its ellipse's narrow axis. Either six aircraft make the
		// jackknife too sure across the line of sight, or SI 17 is the older radar at Katowice
		// airport (also ~6 km away, the same way).
		expect(where).toEqual({ 'SI 17': 1.4, 'SI 28': 0.2, 'SI 33': 0.2, 'SI 44': 0.1 });
		for (const r of radars.values()) expect(r.spread.major).toBeLessThanOrEqual(MAX_ELLIPSE_KM);
		// Small for the nearest, longer for the far ones (along the line of sight).
		expect(radars.get('SI 44')!.spread.major).toBeLessThan(5);
		expect(radars.get('SI 28')!.spread.major).toBeGreaterThan(30);
	});

	test('all turn clockwise, and the other direction explains far fewer bursts', () => {
		for (const r of radars.values()) {
			expect(r.clockwise).toBe(true);
			expect(r.otherCost).toBeGreaterThan(5 * r.cost);
			expect(r.otherExplained).toBeLessThan(0.7 * r.explained);
		}
	});

	test('rotation periods', () => {
		const periods = Object.fromEntries(
			[...radars].map(([id, r]) => [id, +(r.period / 1000).toFixed(3)])
		);
		expect(periods).toEqual({ 'SI 17': 4.878, 'SI 28': 3.957, 'SI 33': 3.998, 'SI 44': 5 });
	});

	test('nearly every burst explained, to within a degree', () => {
		for (const r of radars.values()) {
			expect(r.explained / r.considered).toBeGreaterThan(0.93);
			expect(r.median).toBeLessThan(1.1);
			expect(r.aircraft.filter((a) => a.explained >= 3).length).toBeGreaterThanOrEqual(
				MIN_AIRCRAFT
			);
		}
	});

	test('found after 4 to 10 minutes, shown 2 minutes later', () => {
		const minutes = (m: Map<string, number>) =>
			Object.fromEntries([...m].map(([id, ms]) => [id, +(ms / 60_000).toFixed(1)]));
		expect(minutes(found)).toEqual({ 'SI 44': 4.3, 'SI 17': 5.5, 'SI 28': 9.3, 'SI 33': 9.6 });
		expect(minutes(confirmed)).toEqual({ 'SI 44': 6.3, 'SI 17': 7.5 });
		for (const [id, ms] of confirmed)
			expect(ms - found.get(id)!).toBeGreaterThanOrEqual(CONFIRM_MS);
	});

	test('codes too thin to place stay unplaced', () => {
		const codes = new Map(finder.codes.map((c) => [c.code, c]));
		// SI 60: two radars in a cluster, but only two aircraft answer either often.
		for (const code of ['SI 20', 'SI 60', 'II 11', 'SI 52', 'SI 56', 'II 1', 'II 2']) {
			expect(codes.get(code)!.radars).toEqual([]);
			expect(codes.get(code)!.candidates).toEqual([]);
		}
		expect(codes.has('II 0')).toBe(false); // squitters
	});

	test('shuffled timing makes no radar, not even a candidate', () => {
		// The same replies and positions, each burst moved by up to 5 s.
		for (const seed of [1, 2]) {
			const { finder } = runCapture({ jitterMs: 5000, seed });
			expect([...finder.radars, ...finder.candidates]).toEqual([]);
		}
	}, 30_000);
});
