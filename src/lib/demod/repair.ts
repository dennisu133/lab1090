/**
 * Messages whose parity fails, read once more: how sure is each bit, and would the parity fit
 * if the few least certain ones were the other way round?
 *
 * The parity (crc.ts) only says that something is wrong. filter.ts can undo one wrong bit in
 * ADS-B and squitters, because there the right remainder is known (0) and each bit leaves its
 * own. With two or more wrong bits, or a format whose parity hides the aircraft's address,
 * far too many combinations fit by chance. But the wrong bits of a weak message aren't just
 * anywhere: they are the ones that were a close call. Trying only those makes it safe again.
 * (Chase 1972: soft-decision decoding of a block code, with the parity as the code.)
 *
 * 1. Is it a message at all? Nearly everything that fails the parity is noise that looked like
 *    a preamble. So draw the first 56 bits as read (sequence.ts) the way the dongle would
 *    (pulse.ts) and correlate that with the samples: 1 is a perfect match. The reader finds
 *    the best-fitting bits in noise too, but they only get to ~0.5 (0.6 at most); a message that
 *    can be read has 0.7 and more. That leaves ~100 candidates a second of ~20,000.
 *    The amplitude and floor come out of the same fit, from the whole message instead of just
 *    its preamble: a better measure for what follows.
 * 2. How sure is each bit? The sequence reader finds the cheapest bit string; run it forwards
 *    and backwards (Bahl et al. 1974, here with the best path only: "max-log") and every bit
 *    gets the cost of the best string with a 1 there and with a 0. Their difference is what it
 *    would cost to have that bit the other way round.
 * 3. Turn round some of the least certain bits, the cheapest combination first, then the next
 *    (MOST_TRIES at most), until one fits an aircraft heard intact (filter.ts).
 * 4. If none does: steps 1 to 3 again with the samples read along the carrier (carrier.ts), if
 *    the message fits those better.
 *
 * Can it be trusted? For ADS-B and DF11 the parity must fit and the address, sent in the clear,
 * must be a known one: chance has next to no part in it. A reply's parity only gives an
 * address, and N tries hit one of K known aircraft with a chance of N·K / 2²⁴. So replies get
 * only as many tries as keep that below MAX_CHANCE: 128 with 8 aircraft around, 10 with 100.
 *
 * Measured (Dec 2026, demodulator.ts has the recordings): steps 1 to 3 find 20 to 35 % more
 * messages, step 4 another 4 to 17 %. MAX_CHANCE at 1/4096 found 1 % more, with 3.5 times the
 * false replies; MOST_TRIES at 3000 0.5 % more, for ADS-B and DF11 only.
 */
import { syndrome } from '#lib/modes/crc.ts';
import { alongCarrier } from './carrier';
import { messageBits, type MessageFilter } from './filter';
import { PULSE_FROM } from './pulse';
import { MEMORY, MOST, PART, PARTS, PREAMBLE_X, SequenceReader, SQUARES, WORDS } from './sequence';

/** 12 MHz ticks per sample and per bit; where the data starts (demodulator.ts). */
const SAMPLE = 5;
const US = 12;
const DATA = 96;

/** Samples from the last bit's end that its pulse still rings in, and a few more. */
const RINGING = 6;
/** Samples a long message takes, with one before it. */
const MOST_SAMPLES = Math.ceil((DATA + 112 * US) / SAMPLE) + 2 + RINGING;

/** Step 1: the correlation from which it's taken for a message. */
export const MIN_FIT = 0.68;
/** Step 3: how many of the least certain bits are tried, and how many combinations of them. */
const DOUBTFUL = 20;
const MOST_TRIES = 1000;
/** The chance of a reply's repair fitting a known aircraft by accident, at most. */
const MAX_CHANCE = 1 / 16384;

/** Formats whose parity hides the address. */
const ADDRESSED = new Set([0, 4, 5, 16, 20, 21]);

/** The syndrome a wrong bit leaves, by message length and bit (from 0). */
const LEAVES = Object.fromEntries(
	[56, 112].map((length) => [
		length,
		Int32Array.from({ length }, (_, i) => {
			const data = new Uint8Array(length / 8);
			data[i >> 3] = 0x80 >> (i & 7);
			return syndrome(data);
		})
	])
) as Record<56 | 112, Int32Array>;

/** A repaired message. */
export interface Repaired {
	data: Uint8Array;
	/** Its bits, one per byte. */
	bits: Uint8Array;
}

export class Repairer {
	readonly #filter: MessageFilter;
	readonly #sequence = new SequenceReader();
	#bits = new Uint8Array(112);
	/**
	 * The last #fit(): the message as read, drawn with amplitude 1, from the sample before its
	 * start; how many samples that is; its amplitude, and the floor under it.
	 */
	#drawn = new Float64Array(MOST_SAMPLES);
	#samples = 0;
	#amplitude = 0;
	#floor = 0;
	/** Step 4: the samples along the carrier, from the same sample on. */
	#along = new Uint16Array(MOST_SAMPLES);
	/** Step 2: the cost of every word at every bit, and of the best path up to each state. */
	#words = new Float64Array(112 * WORDS);
	#paths = new Float64Array(113 * 4);
	/** What it would cost to turn each bit round. */
	#doubts = new Float64Array(112);

	/** Step 3: the least certain bits, the least first. */
	#order = new Uint8Array(DOUBTFUL);
	/** The combinations waiting to be tried: a heap by cost, each with its flips and syndrome. */
	#heap = new Heap(MOST_TRIES + 2);

	constructor(filter: MessageFilter) {
		this.#filter = filter;
	}

	/**
	 * Step 1: how well the samples fit a message that starts at tick s, by its first 56 bits:
	 * their correlation with the bits read, drawn; 0 if the preamble makes no sense.
	 */
	fit(mag: Uint16Array, s: number): number {
		return this.#fit(mag, s, 56);
	}

	/**
	 * Steps 2 to 4 for the message starting at tick s of `mag`, t seconds on the filter's clock;
	 * `iq`: the samples `mag` is made of. Null if no repair fits an aircraft heard intact.
	 */
	repair(mag: Uint16Array, iq: Uint8Array, s: number, t: number): Repaired | null {
		// Short or long? The format says, but its bits may be wrong too: try both.
		let best: (Repaired & { cost: number }) | null = null;
		for (const length of [56, 112] as const) {
			if (this.#fit(mag, s, length) < MIN_FIT) continue;
			best = this.#cheapest(mag, s, length, t, best);
		}
		if (best) return best;
		// 4. The same along the carrier.
		const from = Math.floor(s / SAMPLE) - 1;
		const start = s - from * SAMPLE;
		const along = this.#along;
		for (const length of [56, 112] as const) {
			const fit = this.#fit(mag, s, length);
			if (fit < MIN_FIT) continue;
			// Better bits show the carrier better, and the other way round: twice.
			let better = 0;
			let turn: number | null = null;
			for (let round = 0; round < 2; round++) {
				turn = alongCarrier(
					iq,
					from,
					this.#samples + RINGING,
					this.#drawn,
					this.#samples,
					along,
					turn
				);
				better = this.#fit(along, start, length);
			}
			if (better > fit) best = this.#cheapest(along, start, length, t, best);
		}
		return best;
	}

	/** Steps 2 and 3 after #fit() on the same samples: `best`, or a repair that costs less. */
	#cheapest(
		mag: Uint16Array,
		s: number,
		length: 56 | 112,
		t: number,
		best: (Repaired & { cost: number }) | null
	): (Repaired & { cost: number }) | null {
		this.#weigh(mag, s, length);
		const found = this.#search(length, t);
		if (!found || (best && found.cost >= best.cost)) return best;
		const bits = this.#bits.slice(0, length);
		for (let i = 0; i < DOUBTFUL; i++) if (found.flips & (1 << i)) bits[this.#order[i]] ^= 1;
		return { data: pack(bits), bits, cost: found.cost };
	}

	/** Reads `length` bits from tick s and fits what they'd look like to the samples. */
	#fit(mag: Uint16Array, s: number, length: 56 | 112): number {
		const bits = this.#bits;
		const drawn = this.#drawn;
		if (this.#sequence.read(mag, s, bits, length) === 0) return 0;
		let n = 0;
		let sx = 0;
		let sy = 0;
		let sxx = 0;
		let sxy = 0;
		let syy = 0;
		const first = Math.floor(s / SAMPLE) - 1;
		const preamble = PREAMBLE_X[s - (first + 1) * SAMPLE];
		const data0 = s + DATA;
		let k = Math.ceil((data0 + PULSE_FROM) / SAMPLE);
		for (let i = 0; first + i < k; i++) {
			const x = preamble[i];
			const y = mag[first + i];
			drawn[n++] = x;
			sx += x;
			sy += y;
			sxx += x * x;
			sxy += x * y;
			syy += y * y;
		}
		let phase = SAMPLE * k - data0 - PULSE_FROM;
		for (let j = 0; j < length; j++) {
			const count = phase >= US - 2 * SAMPLE ? 2 : 3;
			let at = (Math.min(j, MEMORY) * SAMPLE + phase) * MOST * PARTS;
			const own = bits[j];
			const before = 2 + (j > 0 ? bits[j - 1] : 0);
			const earlier = 4 + (j > 1 ? bits[j - 2] : 0);
			for (let i = 0; i < count; i++, at += PARTS) {
				const x = PART[at + own] + PART[at + before] + PART[at + earlier];
				const y = mag[k + i];
				drawn[n + i] = x;
				sx += x;
				sy += y;
				sxx += x * x;
				sxy += x * y;
				syy += y * y;
			}
			n += count;
			k += count;
			phase += SAMPLE * count - US;
		}
		this.#samples = n;
		const vx = n * sxx - sx * sx;
		const vxy = n * sxy - sx * sy;
		if (!(vxy > 0)) return 0;
		this.#amplitude = vxy / vx;
		this.#floor = (sy - this.#amplitude * sx) / n;
		return vxy / Math.sqrt(vx * (n * syy - sy * sy));
	}

	/**
	 * Step 2, with the amplitude and floor just fitted: the bits (they can differ from the first
	 * reading, which only had the preamble's) and what turning each round would cost. The
	 * costs are sequence.ts's: Σ x² − Σ (2y/A)·x, states and words as there.
	 */
	#weigh(mag: Uint16Array, s: number, length: 56 | 112): void {
		const words = this.#words;
		const paths = this.#paths;
		const scale = 2 / this.#amplitude;
		const floor = this.#floor;
		const data0 = s + DATA;
		let k = Math.ceil((data0 + PULSE_FROM) / SAMPLE);
		let phase = SAMPLE * k - data0 - PULSE_FROM;
		paths[0] = 0;
		paths[1] = paths[2] = paths[3] = Infinity;
		for (let j = 0; j < length; j++) {
			const step = phase >= US - 2 * SAMPLE ? 2 : 3;
			// The last bit's pulse rings on after it: one more sample or two.
			const count = j === length - 1 ? MOST - 1 : step;
			const shape = Math.min(j, MEMORY) * SAMPLE + phase;
			const p = shape * MOST * PARTS;
			const q = (shape * (MOST + 1) + count) * WORDS;
			for (let word = 0; word < WORDS; word++) {
				let cost = SQUARES[q + word];
				const own = word & 1;
				const before = 2 + ((word >> 1) & 1);
				const earlier = 4 + (word >> 2);
				for (let i = 0, at = p; i < count; i++, at += PARTS)
					cost -=
						(mag[k + i] - floor) *
						scale *
						(PART[at + own] + PART[at + before] + PART[at + earlier]);
				words[j * WORDS + word] = cost;
			}
			for (let state = 0; state < 4; state++) {
				const from = 4 * j + (state >> 1);
				paths[4 * j + 4 + state] = Math.min(
					paths[from] + words[j * WORDS + state],
					paths[from + 2] + words[j * WORDS + state + 4]
				);
			}
			k += step;
			phase += SAMPLE * step - US;
		}
		// Backwards: r0 … r3 is the cheapest way on from each state after bit j.
		let r0 = 0;
		let r1 = 0;
		let r2 = 0;
		let r3 = 0;
		for (let j = length - 1; j >= 0; j--) {
			const p = 4 * j + 4;
			const zero = Math.min(paths[p] + r0, paths[p + 2] + r2);
			const one = Math.min(paths[p + 1] + r1, paths[p + 3] + r3);
			this.#bits[j] = +(one < zero);
			this.#doubts[j] = Math.abs(one - zero);
			const w = j * WORDS;
			const b0 = Math.min(words[w] + r0, words[w + 1] + r1);
			const b1 = Math.min(words[w + 2] + r2, words[w + 3] + r3);
			const b2 = Math.min(words[w + 4] + r0, words[w + 5] + r1);
			const b3 = Math.min(words[w + 6] + r2, words[w + 7] + r3);
			r0 = b0;
			r1 = b1;
			r2 = b2;
			r3 = b3;
		}
	}

	/**
	 * Step 3: the combinations of flips from the cheapest on, until one fits: its flips (a mask
	 * over #order) and cost.
	 */
	#search(length: 56 | 112, t: number): { flips: number; cost: number } | null {
		const doubts = this.#doubts;
		const order = this.#order;
		this.#sort(length);
		const leaves = LEAVES[length];
		const heap = this.#heap;
		heap.clear();
		const asRead = syndrome(pack(this.#bits.subarray(0, length)));
		if (this.#fits(length, asRead, 0, t, true)) return { flips: 0, cost: 0 };
		heap.push(doubts[order[0]], 1, asRead ^ leaves[order[0]]);
		const forReplies = (MAX_CHANCE * 2 ** 24) / Math.max(1, this.#filter.known);
		const most = this.#mayBeClear(length, t) ? MOST_TRIES : Math.min(forReplies, MOST_TRIES);
		for (let tries = 2; tries <= most; tries++) {
			const { cost, flips, left } = heap.pop();
			if (this.#fits(length, left, flips, t, tries <= forReplies)) return { flips, cost };
			// Every combination comes from exactly one cheaper one: with the next bit added, or with
			// its last bit moved on to the next.
			const last = 31 - Math.clz32(flips);
			if (last + 1 === DOUBTFUL) continue;
			const more = cost + doubts[order[last + 1]];
			const next = left ^ leaves[order[last + 1]];
			heap.push(more, flips | (2 << last), next);
			heap.push(more - doubts[order[last]], flips + (1 << last), next ^ leaves[order[last]]);
		}
		return null;
	}

	/**
	 * Whether turning round doubtful bits can give a format with the address in the clear and a
	 * known aircraft's there at all. Seldom, and only then are more tries than replies get of use.
	 */
	#mayBeClear(length: 56 | 112, t: number): boolean {
		let formats = 0;
		let addresses = 0;
		for (const bit of this.#order) {
			if (bit < 5) formats |= 1 << (4 - bit);
			else if (bit >= 8 && bit < 32) addresses |= 1 << (31 - bit);
		}
		const df = this.#number(0, 5, 0) & ~formats;
		const possible = length === 56 ? [11] : [17, 18];
		return (
			possible.some((clear) => (clear & ~formats) === df) &&
			this.#filter.isNearKnown(this.#number(8, 24, 0), addresses, t)
		);
	}

	/** The DOUBTFUL least certain of the first `length` bits, into #order. */
	#sort(length: number): void {
		const doubts = this.#doubts;
		const order = this.#order;
		for (let bit = 0; bit < length; bit++) {
			let at = Math.min(bit, DOUBTFUL);
			while (at > 0 && doubts[order[at - 1]] > doubts[bit]) {
				if (at < DOUBTFUL) order[at] = order[at - 1];
				at--;
			}
			if (at < DOUBTFUL) order[at] = bit;
		}
	}

	/** Whether the bits with these flips, which leave this syndrome, are a known aircraft's. */
	#fits(length: 56 | 112, left: number, flips: number, t: number, replies: boolean): boolean {
		// Nearly every combination ends here: neither a small remainder nor an address.
		const isKnown = replies && this.#filter.isKnown(left, t);
		if (left > 0x7f && !isKnown) return false;
		const df = this.#number(0, 5, flips);
		if (messageBits(df) !== length) return false;
		if (ADDRESSED.has(df)) return isKnown;
		// DF11: 0, or the code of a radar that is really there. With a bit wrong among the last 7,
		// any code would do.
		const clear = df === 17 || df === 18 || df === 11;
		if (!clear || (left !== 0 && !(df === 11 && this.#filter.isRadar(left, t)))) return false;
		return this.#filter.isKnown(this.#number(8, 24, flips), t);
	}

	/** `count` bits from bit `first` (from 0) as a number, with these flips. */
	#number(first: number, count: number, flips: number): number {
		let value = 0;
		for (let i = first; i < first + count; i++) value = (value << 1) | this.#bits[i];
		for (let i = 0; i < DOUBTFUL; i++) {
			const at = this.#order[i] - first;
			if (flips & (1 << i) && at >= 0 && at < count) value ^= 1 << (count - 1 - at);
		}
		return value;
	}
}

/** A binary heap of flip combinations, the cheapest on top. */
class Heap {
	#size = 0;
	#costs: Float64Array;
	#flips: Int32Array;
	#left: Int32Array;

	constructor(size: number) {
		this.#costs = new Float64Array(size);
		this.#flips = new Int32Array(size);
		this.#left = new Int32Array(size);
	}

	clear(): void {
		this.#size = 0;
	}

	push(cost: number, flips: number, left: number): void {
		let i = this.#size++;
		while (i > 0) {
			const parent = (i - 1) >> 1;
			if (this.#costs[parent] <= cost) break;
			this.#move(parent, i);
			i = parent;
		}
		this.#set(i, cost, flips, left);
	}

	pop(): { cost: number; flips: number; left: number } {
		const top = { cost: this.#costs[0], flips: this.#flips[0], left: this.#left[0] };
		const size = --this.#size;
		const cost = this.#costs[size];
		let i = 0;
		for (;;) {
			let child = 2 * i + 1;
			if (child >= size) break;
			if (child + 1 < size && this.#costs[child + 1] < this.#costs[child]) child++;
			if (this.#costs[child] >= cost) break;
			this.#move(child, i);
			i = child;
		}
		this.#set(i, cost, this.#flips[size], this.#left[size]);
		return top;
	}

	#move(from: number, to: number): void {
		this.#set(to, this.#costs[from], this.#flips[from], this.#left[from]);
	}

	#set(i: number, cost: number, flips: number, left: number): void {
		this.#costs[i] = cost;
		this.#flips[i] = flips;
		this.#left[i] = left;
	}
}

function pack(bits: Uint8Array): Uint8Array {
	const data = new Uint8Array(bits.length / 8);
	for (let i = 0; i < bits.length; i++) data[i >> 3] |= bits[i] << (7 - (i & 7));
	return data;
}
