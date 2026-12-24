/**
 * Reading along the carrier: a weak message's samples with half of the noise taken out.
 *
 * The magnitude √(I² + Q²) (samples.ts) is how far a sample is from the origin, whichever way it
 * points. During a message, though, the signal always points the same way: along the
 * carrier's phase, which turns steadily, because the aircraft's transmitter and the dongle aren't
 * on quite the same frequency (some 10 to 100 kHz apart). Noise points anywhere. Turn the
 * samples back by the carrier's phase and the signal lies along one axis: what's left on the other
 * is noise only, and can be thrown away. The magnitude can't tell the two apart, and
 * between the pulses it makes noise look like a little signal, since a length is never below 0.
 *
 * Phase carries no data in Mode S, and nothing says that a transmitter has to hold it from pulse
 * to pulse. Many do: on the weak messages of three recordings (Nov and Dec 2026) the drawn
 * message fits these samples ~1.5 dB better than the magnitudes. For some aircraft it wanders
 * and they fit worse, so this is an extra reading, for messages that can't be repaired from the
 * magnitudes (repair.ts, which also says when it's worth it).
 *
 * Finding the frequency needs the message, which we have nearly right already: the samples
 * where the drawn bits have a pulse. The turn from one such sample to the next, averaged,
 * is close; then the frequency around it for which all of them, turned back, add up to the most.
 */

/** The dongle's zero (samples.ts). */
const ZERO = 127.5;
/**
 * The result as magnitudes are kept, in a Uint16Array: a bias, as noise now goes below 0 too
 * (the readers fit the floor anyway), and a scale that keeps the longest I, Q inside.
 */
const BIAS = 32768;
const SCALE = 180;
/**
 * The search around a guess: this many steps either way, each 2/n radians a sample. The guess from
 * neighbours is rough; a turn found before with a few bits read differently is nearly right.
 */
const STEPS = 20;
const STEPS_AGAIN = 2;

/** The samples times the drawn message, for all attempts at once. A message is under 300. */
const weightedI = new Float64Array(400);
const weightedQ = new Float64Array(400);

/**
 * Turns `n` samples of `iq` (UC8) from sample `from` on back by their carrier, into `out`.
 * `drawn`: the message as read so far, drawn with amplitude 1, for the first `drawnCount` of them.
 * Returns the turn it found, radians a sample; `before`: the one found for these samples before.
 */
export function alongCarrier(
	iq: Uint8Array,
	from: number,
	n: number,
	drawn: Float64Array,
	drawnCount: number,
	out: Uint16Array,
	before: number | null
): number {
	const guess = before ?? roughTurn(iq, from, drawn, drawnCount);
	const steps = before === null ? STEPS : STEPS_AGAIN;

	for (let k = 0, b = 2 * from; k < drawnCount; k++, b += 2) {
		weightedI[k] = drawn[k] * (iq[b] - ZERO);
		weightedQ[k] = drawn[k] * (iq[b + 1] - ZERO);
	}
	// The turn for which Σ xₖ·zₖ·e^(−jωk) is longest, and that sum: it points along the phase.
	let most = -1;
	let turn = 0;
	let sumI = 0;
	let sumQ = 0;
	const attempt = (w: number) => {
		const cw = Math.cos(w);
		const sw = Math.sin(w);
		let c = 1;
		let s = 0;
		let sumRe = 0;
		let sumIm = 0;
		for (let k = 0; k < drawnCount; k++) {
			const i = weightedI[k];
			const q = weightedQ[k];
			sumRe += i * c + q * s;
			sumIm += q * c - i * s;
			const next = c * cw - s * sw;
			s = s * cw + c * sw;
			c = next;
		}
		const length = sumRe * sumRe + sumIm * sumIm;
		if (length <= most) return;
		most = length;
		turn = w;
		sumI = sumRe;
		sumQ = sumIm;
	};
	const step = 2 / n;
	for (let g = -steps; g <= steps; g++) attempt(guess + g * step);
	for (const finer of [step / 2, step / 4]) {
		const middle = turn;
		attempt(middle - finer);
		attempt(middle + finer);
	}

	const length = Math.hypot(sumI, sumQ) || 1;
	const cw = Math.cos(turn);
	const sw = Math.sin(turn);
	let c = sumI / length;
	let s = sumQ / length;
	for (let k = 0, b = 2 * from; k < n; k++, b += 2) {
		out[k] = BIAS + SCALE * ((iq[b] - ZERO) * c + (iq[b + 1] - ZERO) * s);
		const next = c * cw - s * sw;
		s = s * cw + c * sw;
		c = next;
	}
	return turn;
}

/** The turn from sample to sample, averaged over neighbours that both have signal. */
function roughTurn(iq: Uint8Array, from: number, drawn: Float64Array, drawnCount: number): number {
	// Σ zₖ·z̄ₖ₋₁ points along it.
	let re = 0;
	let im = 0;
	for (let k = 1; k < drawnCount; k++) {
		const weight = drawn[k] * drawn[k - 1];
		if (weight < 0.1) continue;
		const b = 2 * (from + k);
		const i0 = iq[b - 2] - ZERO;
		const q0 = iq[b - 1] - ZERO;
		const i1 = iq[b] - ZERO;
		const q1 = iq[b + 1] - ZERO;
		re += weight * (i1 * i0 + q1 * q0);
		im += weight * (q1 * i0 - i1 * q0);
	}
	return Math.atan2(im, re);
}
