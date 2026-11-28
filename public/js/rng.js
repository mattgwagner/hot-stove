// @ts-check
// Counter-based seeded RNG. Every draw is keyed by (seed, ...tags), so the same
// seed gives the same league, the same draft class and the same at-bats no matter
// what order other systems ran in. Never share a stream across purposes.

/** @param {string} s */
function hash32(s) {
	let h = 2166136261 >>> 0;
	for (let i = 0; i < s.length; i++) {
		h ^= s.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	h ^= h >>> 16;
	h = Math.imul(h, 2246822507);
	h ^= h >>> 13;
	h = Math.imul(h, 3266489909);
	h ^= h >>> 16;
	return h >>> 0;
}

/** mulberry32 */
function mulberry(a) {
	return function () {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/**
 * @typedef {object} Rng
 * @property {() => number} next  uniform [0,1)
 * @property {(lo: number, hi: number) => number} int  inclusive integer
 * @property {(lo: number, hi: number) => number} range  uniform float
 * @property {(mean?: number, sd?: number) => number} normal
 * @property {<T>(arr: T[]) => T} pick
 * @property {(p: number) => boolean} chance
 * @property {<T>(arr: T[]) => T[]} shuffle  returns a new shuffled array
 */

/**
 * @param {number|string} seed
 * @param {...(string|number)} tags
 * @returns {Rng}
 */
export function stream(seed, ...tags) {
	const r = mulberry(hash32(String(seed) + "|" + tags.join("|")));
	/** @type {Rng} */
	const api = {
		next: r,
		int: (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)),
		range: (lo, hi) => lo + r() * (hi - lo),
		normal: (mean = 0, sd = 1) => {
			let u = 0;
			while (u === 0) u = r();
			const v = r();
			return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
		},
		pick: (arr) => arr[Math.floor(r() * arr.length)],
		chance: (p) => r() < p,
		shuffle: (arr) => {
			const a = arr.slice();
			for (let i = a.length - 1; i > 0; i--) {
				const j = Math.floor(r() * (i + 1));
				[a[i], a[j]] = [a[j], a[i]];
			}
			return a;
		},
	};
	return api;
}

export const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
