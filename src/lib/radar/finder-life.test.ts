/**
 * The radar finder over a radar's life: found, confirmed, kept, dropped.
 *
 * Slow tests, so in three files (finder, finder-capture, finder-life): Bun runs files in
 * parallel, but not the tests inside one.
 */
import { describe, expect, test } from 'bun:test';
import { destination, distanceKm } from '#lib/geo.ts';
import { CONFIRM_MS } from './finder';
import { simulate, type SyntheticAircraft } from './testing';

describe("a radar's life", () => {
	const centre = { lat: 52, lon: 14 };
	const fleet: SyntheticAircraft[] = Array.from({ length: 8 }, (_, i) => ({
		icao: `BBB00${i}`,
		start: destination(centre, i * 45, 60 + 15 * i),
		track: (i * 97) % 360,
		speed: 230
	}));
	const here = destination(centre, 300, 180);
	const radar = { code: 'SI 9', position: here, period: 4800, clockwise: true, t0: 1234 };

	test('a candidate first, shown once every fit has found it for CONFIRM_MS', () => {
		const finder = simulate([radar], fleet, 90_000);
		expect(finder.radars).toEqual([]);
		const [candidate] = finder.candidates;
		expect(distanceKm(candidate.position, here)).toBeLessThan(1);
		simulate([radar], fleet, CONFIRM_MS, { finder, from: 90_000 });
		expect(finder.radars.map((r) => r.id)).toEqual(['SI 9']);
		expect(finder.candidates).toEqual([]);
	}, 30_000);

	test('stays while too few aircraft answer to fit it at all', () => {
		const finder = simulate([radar], fleet, 6 * 60_000);
		expect(finder.radars).toHaveLength(1);
		// Then only two aircraft for 15 minutes: plenty of bursts, but no fit passes.
		simulate([radar], fleet.slice(0, 2), 15 * 60_000, { finder, from: 6 * 60_000 });
		expect(finder.radars).toHaveLength(1);
		expect(finder.codes[0].bursts).toBeGreaterThan(100);
	}, 30_000);

	test('dropped when the bursts keep pointing somewhere else', () => {
		const finder = simulate([radar], fleet, 6 * 60_000);
		// The same code from 300 km further on (radars don't move: this stands for a fit
		// that was wrong). Once the window has moved on, the fits find only the new one.
		const there = destination(centre, 160, 200);
		simulate([{ ...radar, position: there }], fleet, 16 * 60_000, {
			finder,
			from: 6 * 60_000
		});
		const all = [...finder.radars, ...finder.candidates];
		expect(all).toHaveLength(1);
		expect(all[0].confirmed).toBe(true);
		expect(distanceKm(all[0].position, there)).toBeLessThan(1);
	}, 30_000);
});
