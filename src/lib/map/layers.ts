/**
 * The map's own sources and layers, on top of the base map (style.ts): what each draws and
 * how, in drawing order (the first at the bottom). TrackerMap adds them once the style has
 * loaded, and then only feeds the sources (features.ts, coverage.ts, radars.ts, winds.ts) and
 * switches layers on and off (LAYER_IDS, by MapLayers.svelte's switches).
 */
import type { ExpressionSpecification, LayerSpecification } from 'maplibre-gl';
import type { ThemeColour } from '#lib/theme.ts';
import { altitudeColour } from './altitude.ts';
import { STALE_OPACITY } from './features.ts';
import { HALO } from './style.ts';
import { BARB_BELOW } from './winds.ts';

/** The map's switches (MapLayers.svelte): each true while what it names is drawn. */
export interface Layers {
	rings: boolean;
	trail: boolean;
	prediction: boolean;
	uncertainty: boolean;
	winds: boolean;
	/** How far the antenna hears, per altitude band, and the radio horizon. */
	coverage: boolean;
	/** Experimental: the ground radars found from the replies. Off: not searched for. */
	radars: boolean;
	/** Experimental: where aircraft lost their satellite navigation (collected even when off). */
	gnss: boolean;
	/** Base map: motorways, trunk and primary roads. */
	roads: boolean;
	/** Base map: city and town names. */
	places: boolean;
}

/**
 * The trails' width and opacity: the selected aircraft's (`icao`) wider and brighter, the
 * others dimmed while one is selected (TrackerMap's selection effect). A bridge across a gap
 * (features.ts) thinner and fainter than the trail it joins: nobody heard the aircraft there.
 */
export function trailPaint(icao: string | null) {
	const mine: ExpressionSpecification = ['==', ['get', 'icao'], icao ?? ''];
	const bridge: ExpressionSpecification = ['==', ['get', 'bridge'], true];
	return {
		'line-width': ['*', ['case', mine, 3, 1.5], ['case', bridge, 0.6, 1]],
		'line-opacity': ['*', ['case', mine, 1, icao ? 0.35 : 0.7], ['case', bridge, 0.5, 1]]
	} satisfies Record<string, ExpressionSpecification>;
}

/** Our GeoJSON sources, one per kind of thing drawn, all empty until TrackerMap fills them. */
export const SOURCES = [
	'rings',
	'ring-labels',
	'route',
	'route-airports',
	'trails',
	'heads',
	'prediction',
	'prediction-minutes',
	'uncertainty',
	'alert-links',
	'aircraft',
	'receiver',
	'airport-selected',
	'winds',
	'coverage-outline',
	'coverage-horizon',
	'coverage-points',
	'coverage-sector',
	'radar-sites',
	'radar-ellipses',
	'radar-beams',
	'gnss-cells',
	'gnss-stretches',
	'gnss-blind',
	'gnss-changes'
] as const;
export type SourceId = (typeof SOURCES)[number];

/** The map layers each switch shows or hides. The trail switch filters instead (TrackerMap). */
export const LAYER_IDS: Record<Exclude<keyof Layers, 'trail'>, string[]> = {
	prediction: ['prediction', 'prediction-ticks', 'prediction-minutes'],
	uncertainty: ['accuracy', 'containment', 'uncertainty-unknown'],
	rings: ['rings', 'ring-labels'],
	winds: ['winds'],
	// Also shown while the receiver's panel is open (TrackerMap's `coverageShown`).
	coverage: ['coverage-horizon', 'coverage-horizon-label', 'coverage-fill', 'coverage-outline'],
	radars: ['radar-ellipse-fill', 'radar-ellipses', 'radar-beams', 'radar-sites'],
	gnss: [
		'gnss-cell-fill',
		'gnss-cells',
		'gnss-stretches',
		'gnss-stretches-arrived',
		'gnss-blind',
		'gnss-changes'
	],
	// The base map's own layers (style.ts). Borders, terrain and airports always stay.
	roads: ['roads', 'motorways'],
	places: ['places']
};

const FONT = ['Noto Sans Regular'];

/**
 * The aircraft symbols' opacity: dimmed in IDENT's blink, faded once stale (features.ts). With
 * `answered` (the aircraft that answered the open radar), the others faint.
 */
export function aircraftOpacity(answered: string[] | null): ExpressionSpecification {
	const normal: ExpressionSpecification = [
		'case',
		['get', 'dim'],
		0.15,
		['get', 'stale'],
		STALE_OPACITY,
		1
	];
	return answered ? ['case', ['in', ['get', 'icao'], ['literal', answered]], normal, 0.25] : normal;
}

/**
 * A radius given in pixels at zoom 0 (features.ts, uncertainty), to scale: doubling with every
 * zoom level.
 */
const toScale = (key: string): ExpressionSpecification => [
	'interpolate',
	['exponential', 2],
	['zoom'],
	0,
	['get', key],
	24,
	['*', ['get', key], 2 ** 24]
];

/**
 * Every layer of ours, bottom first, in the theme's colours (`colour`: lib/theme.ts's
 * themeColour).
 */
export function mapLayers(
	colour: (name: ThemeColour, opacity?: number) => string
): LayerSpecification[] {
	/** The radio horizon: amber, as on the sky plot and in its explanation. */
	const horizon = colour('amber-300');
	/** Alerts: in the colours of the banner's emergencies and cautions. */
	const tier: ExpressionSpecification = [
		'match',
		['get', 'tier'],
		'emergency',
		colour('error-500'),
		colour('warn-400')
	];
	/** The GNSS cells: by the share of their aircraft without good navigation (lib/map/gnss.ts). */
	const cellLevel: ExpressionSpecification = [
		'match',
		['get', 'level'],
		'many',
		colour('error-500'),
		'some',
		colour('warn-400'),
		colour('ok-500')
	];
	/** The label's colour: the alert's, or the normal one. */
	const label: ExpressionSpecification = ['match', ['get', 'tier'], '', colour('zinc-100'), tier];

	return [
		{
			id: 'rings',
			type: 'line',
			source: 'rings',
			paint: { 'line-color': colour('zinc-600'), 'line-width': 1, 'line-dasharray': [4, 4] }
		},
		{
			id: 'ring-labels',
			type: 'symbol',
			source: 'ring-labels',
			layout: {
				'text-field': ['get', 'label'],
				'text-font': FONT,
				'text-size': 10,
				'text-anchor': 'bottom',
				'text-offset': [0, -0.2]
			},
			paint: { 'text-color': colour('zinc-500'), 'text-halo-color': HALO, 'text-halo-width': 1.5 }
		},
		// Coverage: background, like the rings. The sector picked on the sky plot as a faint
		// wedge, the horizon dashed amber, the outlines in their band's colour.
		{
			id: 'coverage-sector',
			type: 'fill',
			source: 'coverage-sector',
			paint: { 'fill-color': colour('zinc-100'), 'fill-opacity': 0.08 }
		},
		{
			id: 'coverage-horizon',
			type: 'line',
			source: 'coverage-horizon',
			filter: ['==', ['geometry-type'], 'LineString'],
			paint: {
				'line-color': horizon,
				'line-opacity': 0.6,
				'line-width': 1,
				'line-dasharray': [3, 2]
			}
		},
		{
			id: 'coverage-horizon-label',
			type: 'symbol',
			source: 'coverage-horizon',
			filter: ['==', ['geometry-type'], 'Point'],
			layout: {
				'text-field': ['get', 'label'],
				'text-font': FONT,
				'text-size': 10,
				'text-anchor': 'bottom',
				'text-offset': [0, -0.2]
			},
			paint: { 'text-color': horizon, 'text-halo-color': HALO, 'text-halo-width': 1.5 }
		},
		{
			id: 'coverage-fill',
			type: 'fill',
			source: 'coverage-outline',
			paint: { 'fill-color': altitudeColour(), 'fill-opacity': 0.05 }
		},
		{
			id: 'coverage-outline',
			type: 'line',
			source: 'coverage-outline',
			layout: { 'line-join': 'round' },
			paint: { 'line-color': altitudeColour(), 'line-width': 1, 'line-opacity': 0.6 }
		},
		{
			id: 'coverage-points',
			type: 'circle',
			source: 'coverage-points',
			paint: {
				'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 1, 9, 2.5],
				'circle-color': altitudeColour(),
				'circle-opacity': 0.5
			}
		},
		// GNSS cells: background, like the coverage. Clear ones barely tinted (they only show
		// where there was enough traffic to tell), the others more.
		{
			id: 'gnss-cell-fill',
			type: 'fill',
			source: 'gnss-cells',
			paint: {
				'fill-color': cellLevel,
				'fill-opacity': ['match', ['get', 'level'], 'many', 0.3, 'some', 0.15, 0.05]
			}
		},
		{
			id: 'gnss-cells',
			type: 'line',
			source: 'gnss-cells',
			paint: {
				'line-color': ['case', ['get', 'selected'], colour('zinc-100'), cellLevel],
				'line-width': ['case', ['get', 'selected'], 1.5, 0.75],
				'line-opacity': [
					'case',
					['get', 'selected'],
					0.9,
					['match', ['get', 'level'], 'clear', 0.15, 0.4]
				]
			}
		},
		// Radars: the ellipses and beams faint, under the aircraft and their trails.
		{
			id: 'radar-ellipse-fill',
			type: 'fill',
			source: 'radar-ellipses',
			paint: {
				'fill-color': colour('zinc-200'),
				'fill-opacity': ['case', ['get', 'selected'], 0.12, 0.05]
			}
		},
		{
			id: 'radar-ellipses',
			type: 'line',
			source: 'radar-ellipses',
			paint: {
				'line-color': colour('zinc-300'),
				'line-width': ['case', ['get', 'selected'], 1.5, 1],
				'line-opacity': ['case', ['get', 'selected'], 0.8, 0.4],
				'line-dasharray': [2, 2]
			}
		},
		{
			id: 'radar-beams',
			type: 'line',
			source: 'radar-beams',
			layout: { 'line-cap': 'round' },
			paint: {
				'line-color': colour('zinc-100'),
				'line-width': ['case', ['get', 'selected'], 2, 1],
				'line-opacity': ['*', ['get', 'opacity'], ['case', ['get', 'selected'], 0.55, 0.3]]
			}
		},
		// The route: under everything the aircraft draw, faint, so it reads as background.
		// Dash-dot, unlike the dashed range rings and the dotted predictions.
		{
			id: 'route',
			type: 'line',
			source: 'route',
			paint: {
				'line-color': colour('zinc-400'),
				'line-width': 1.5,
				'line-opacity': 0.8,
				'line-dasharray': [6, 3, 1, 3]
			}
		},
		{
			id: 'route-airport-dots',
			type: 'circle',
			source: 'route-airports',
			paint: {
				'circle-radius': 3.5,
				'circle-color': colour('zinc-400'),
				'circle-stroke-color': HALO,
				'circle-stroke-width': 1.5
			}
		},
		{
			id: 'route-airports',
			type: 'symbol',
			source: 'route-airports',
			layout: {
				'text-field': ['get', 'label'],
				'text-font': FONT,
				'text-size': 11,
				'text-anchor': 'bottom',
				'text-offset': [0, -0.5],
				'text-allow-overlap': true
			},
			paint: { 'text-color': colour('zinc-200'), 'text-halo-color': HALO, 'text-halo-width': 2 }
		},
		// GNSS: the stretches flown degraded, a wide band under the trails (a highlighter),
		// dashed for aircraft that arrived like that; the blind lines thin and dashed.
		...([false, true] as const).map((arrived): LayerSpecification => ({
			id: arrived ? 'gnss-stretches-arrived' : 'gnss-stretches',
			type: 'line',
			source: 'gnss-stretches',
			filter: ['==', ['get', 'arrived'], arrived],
			layout: { 'line-join': 'round' },
			paint: {
				'line-color': colour('warn-400'),
				'line-width': 7,
				'line-opacity': ['case', ['get', 'selected'], 0.75, arrived ? 0.25 : 0.4],
				...(arrived && { 'line-dasharray': [1, 1] })
			}
		})),
		{
			id: 'gnss-blind',
			type: 'line',
			source: 'gnss-blind',
			paint: {
				'line-color': colour('error-500'),
				'line-width': 1.5,
				'line-opacity': 0.7,
				'line-dasharray': [3, 2]
			}
		},
		...(['trails', 'heads'] as const).map((id): LayerSpecification => ({
			id,
			type: 'line',
			source: id,
			layout: { 'line-cap': 'round' },
			paint: { 'line-color': altitudeColour(), ...trailPaint(null) }
		})),
		// Wind barbs: over the trails they were measured on, under everything else. They give
		// way to each other (the newest stays) and to the aircraft labels.
		{
			id: 'winds',
			type: 'symbol',
			source: 'winds',
			layout: {
				'icon-image': ['get', 'icon'],
				'icon-rotate': ['get', 'direction'],
				'icon-rotation-alignment': 'map',
				// Turned around the station (the dot), which sits on the point.
				'icon-anchor': 'bottom',
				'icon-offset': [0, BARB_BELOW / 2],
				'icon-size': 0.9,
				'icon-padding': 0,
				'symbol-sort-key': ['get', 'sort']
			},
			paint: {
				'icon-color': altitudeColour(),
				'icon-halo-color': HALO,
				'icon-halo-width': 1.5,
				'icon-opacity': ['get', 'opacity']
			}
		},
		// Uncertainty, to scale (toScale): accuracy filled, containment as a ring.
		{
			id: 'accuracy',
			type: 'circle',
			source: 'uncertainty',
			filter: ['has', 'accuracy'],
			paint: {
				'circle-radius': toScale('accuracy'),
				'circle-color': altitudeColour(),
				'circle-opacity': 0.15
			}
		},
		{
			id: 'containment',
			type: 'circle',
			source: 'uncertainty',
			filter: ['has', 'containment'],
			paint: {
				'circle-radius': toScale('containment'),
				'circle-color': 'transparent',
				'circle-stroke-color': altitudeColour(),
				'circle-stroke-width': 1,
				'circle-stroke-opacity': 0.6
			}
		},
		// Neither accuracy nor integrity known: a fixed-size amber ring, a warning.
		{
			id: 'uncertainty-unknown',
			type: 'circle',
			source: 'uncertainty',
			filter: ['==', ['get', 'unknown'], true],
			paint: {
				'circle-radius': 13,
				'circle-color': 'transparent',
				'circle-stroke-color': colour('amber-400'),
				'circle-stroke-width': 1.5,
				'circle-stroke-opacity': 0.8
			}
		},
		// Dots: zero-length dashes with round caps, a gap of 2.5 line widths between them.
		{
			id: 'prediction',
			type: 'line',
			source: 'prediction',
			layout: { 'line-cap': 'round' },
			paint: {
				'line-color': altitudeColour(),
				'line-width': 1.5,
				'line-opacity': 0.75,
				'line-dasharray': [0, 2.5]
			}
		},
		{
			id: 'prediction-minutes',
			type: 'symbol',
			source: 'prediction-minutes',
			layout: {
				'text-field': ['get', 'label'],
				'text-font': FONT,
				'text-size': 10,
				'text-anchor': 'left',
				'text-offset': [0.6, 0],
				'text-allow-overlap': true
			},
			paint: { 'text-color': colour('zinc-400'), 'text-halo-color': HALO, 'text-halo-width': 1.5 }
		},
		{
			id: 'prediction-ticks',
			type: 'circle',
			source: 'prediction-minutes',
			paint: {
				'circle-radius': 2.5,
				'circle-color': colour('zinc-100'),
				'circle-stroke-color': HALO,
				'circle-stroke-width': 1
			}
		},
		// The airport whose panel is open: a ring round its label (centred on the point;
		// 22 px clears a four-letter code).
		{
			id: 'airport-selected',
			type: 'circle',
			source: 'airport-selected',
			paint: {
				'circle-radius': 22,
				'circle-color': colour('zinc-100', 0.05),
				'circle-stroke-color': colour('zinc-100'),
				'circle-stroke-width': 1.5
			}
		},
		// The receiver; ringed like a selected aircraft while its panel is open.
		{
			id: 'receiver-selected',
			type: 'circle',
			source: 'receiver',
			layout: { visibility: 'none' },
			paint: {
				'circle-radius': 11,
				'circle-color': colour('zinc-100', 0.08),
				'circle-stroke-color': colour('zinc-100'),
				'circle-stroke-width': 1.5
			}
		},
		{
			id: 'receiver',
			type: 'circle',
			source: 'receiver',
			paint: {
				'circle-radius': 4,
				'circle-color': colour('zinc-100'),
				'circle-stroke-color': HALO,
				'circle-stroke-width': 2
			}
		},
		// GNSS changes: over the trails, under the aircraft. Lost a red dot, regained a green
		// ring: told apart by shape too, not by colour alone.
		{
			id: 'gnss-changes',
			type: 'circle',
			source: 'gnss-changes',
			paint: {
				'circle-radius': ['case', ['get', 'selected'], 7, 4.5],
				'circle-color': ['match', ['get', 'kind'], 'lost', colour('error-500'), 'transparent'],
				'circle-stroke-color': [
					'case',
					['get', 'selected'],
					colour('zinc-100'),
					['match', ['get', 'kind'], 'lost', HALO, colour('ok-400')]
				],
				'circle-stroke-width': ['match', ['get', 'kind'], 'lost', 1.5, 2]
			}
		},
		// Radar sites: over the receiver, under the aircraft, whose labels go first. Radars
		// near each other (SI 1 and SI 28 near Bratislava, 20–30 km apart) would hide each
		// other's label at the bottom, so it may move to any side.
		{
			id: 'radar-sites',
			type: 'symbol',
			source: 'radar-sites',
			layout: {
				'icon-image': 'radar',
				'icon-size': ['case', ['get', 'selected'], 0.6, 0.45],
				'icon-allow-overlap': true,
				'icon-ignore-placement': true,
				'text-field': ['step', ['zoom'], '', 5, ['get', 'label']],
				'text-font': FONT,
				'text-size': 10,
				'text-variable-anchor': ['top', 'bottom', 'right', 'left'],
				'text-radial-offset': 1.1,
				'text-optional': true
			},
			paint: {
				'icon-color': colour('zinc-200'),
				'icon-halo-color': HALO,
				'icon-halo-width': 2,
				// Not heard for a while: dimmer (and no beam).
				'icon-opacity': ['case', ['get', 'heard'], 1, 0.5],
				'text-color': colour('zinc-400'),
				'text-halo-color': HALO,
				'text-halo-width': 1.5
			}
		},
		// ACAS advisories: the two aircraft joined by a line, with how far apart vertically.
		{
			id: 'alert-links',
			type: 'line',
			source: 'alert-links',
			paint: { 'line-color': tier, 'line-width': 2, 'line-dasharray': [2, 1.5] }
		},
		{
			id: 'alert-link-labels',
			type: 'symbol',
			source: 'alert-links',
			layout: {
				'symbol-placement': 'line-center',
				'text-field': ['get', 'label'],
				'text-font': FONT,
				'text-size': 11,
				'text-offset': [0, -0.8],
				'text-allow-overlap': true
			},
			paint: { 'text-color': tier, 'text-halo-color': HALO, 'text-halo-width': 2 }
		},
		// When an alert starts: rings pulsing out from the symbol (features.ts PULSES).
		{
			id: 'alert-pulse',
			type: 'circle',
			source: 'aircraft',
			filter: ['>=', ['get', 'pulse'], 0],
			paint: {
				'circle-radius': ['+', 18, ['*', 40, ['get', 'pulse']]],
				'circle-color': 'transparent',
				'circle-stroke-color': tier,
				'circle-stroke-width': 2,
				'circle-stroke-opacity': ['-', 1, ['get', 'pulse']]
			}
		},
		// Larger and bolder than the amber "integrity unknown" ring (13 px, thin), and
		// outside the selection ring (17 px), so all three can be told apart.
		{
			id: 'alert-ring',
			type: 'circle',
			source: 'aircraft',
			filter: ['!=', ['get', 'tier'], ''],
			paint: {
				'circle-radius': 21,
				'circle-color': tier,
				'circle-opacity': 0.12,
				'circle-stroke-color': tier,
				'circle-stroke-width': 2.5
			}
		},
		{
			id: 'selected',
			type: 'circle',
			source: 'aircraft',
			filter: ['==', ['get', 'icao'], ''],
			paint: {
				'circle-radius': 17,
				'circle-color': colour('zinc-100', 0.08),
				'circle-stroke-color': colour('zinc-100'),
				'circle-stroke-width': 1.5
			}
		},
		{
			id: 'aircraft',
			type: 'symbol',
			source: 'aircraft',
			layout: {
				'icon-image': ['get', 'icon'],
				'icon-size': ['get', 'size'],
				'icon-rotate': ['get', 'track'],
				// Rotated relative to north on the map, not to the screen.
				'icon-rotation-alignment': 'map',
				'icon-allow-overlap': true,
				'icon-ignore-placement': true,
				// Labels only when zoomed in enough to have room; they give way to each other.
				// An alert's badge goes above, at any zoom, and alerts are placed first.
				'text-field': [
					'step',
					['zoom'],
					['get', 'badge'],
					7,
					[
						'format',
						['case', ['==', ['get', 'badge'], ''], '', ['concat', ['get', 'badge'], '\n']],
						{ 'text-color': label },
						['get', 'label'],
						{}
					]
				],
				'symbol-sort-key': ['get', 'sort'],
				'text-font': FONT,
				'text-size': 10,
				'text-anchor': 'top',
				// Below the symbol; with a badge, below the alert ring too.
				'text-offset': [
					'case',
					['==', ['get', 'badge'], ''],
					['literal', [0, 1.3]],
					['literal', [0, 2.3]]
				],
				'text-optional': true
			},
			paint: {
				'icon-color': altitudeColour(),
				'icon-halo-color': HALO,
				'icon-halo-width': 2,
				// (Set again while a radar is open: TrackerMap's `answered`.)
				'icon-opacity': aircraftOpacity(null),
				// The badge alone (zoomed out) in the alert's colour; with the label, the
				// format above colours the badge.
				'text-color': ['step', ['zoom'], label, 7, colour('zinc-300')],
				'text-halo-color': HALO,
				'text-halo-width': 1.5,
				'text-opacity': ['case', ['get', 'stale'], STALE_OPACITY, 1]
			}
		}
	];
}
