// @ts-check
// Player creation and rating helpers. Pure functions, no state mutation beyond the
// object returned.
import { clamp } from "./rng.js";
import { CONFIG, POSITIONS } from "./config.js";

/** @typedef {import("./types.js").Player} Player */
/** @typedef {import("./types.js").HitterRatings} HitterRatings */
/** @typedef {import("./types.js").PitcherRatings} PitcherRatings */
/** @typedef {import("./rng.js").Rng} Rng */

const FIRST = "Aaron Adrian Alex Andre Arlo Austin Beau Ben Blake Bo Brady Brooks Bryce Caleb Carlos Carter Casey Cole Connor Dale Dante Darius Davis Dax Diego Drew Eli Emilio Eric Ezra Felix Gabe Gavin Grady Grant Hank Hayden Hector Hugo Ian Isaac Ivan Jace Jalen Javier Jay Joel Jonah Jordan Jose Julian Kai Keegan Kenji Kirby Lane Leo Levi Luis Malik Manny Marco Mason Mateo Max Micah Miles Nate Nico Noah Omar Oscar Owen Pablo Quinn Rafael Reid Rhett Rio Rowan Ruben Ryan Sam Santiago Seth Shane Silas Sonny Tate Theo Tomas Trey Troy Tucker Vince Wade Walker Wes Wyatt Xavier Yuki Zane".split(" ");
const LAST = "Abbott Acosta Alder Alvarez Ames Archer Ashby Avila Baines Barlow Barrera Bauer Bellamy Benoit Bishop Blevins Booker Boone Bowen Brandt Briggs Burkett Cabrera Calloway Cantu Carver Castillo Chen Cisneros Colburn Conley Corbin Crane Cruz Dalton Danner Delgado Dorsey Drake Duarte Easton Ellery Espinal Falk Farris Fenwick Flores Ford Fowler Gaines Garza Gentry Gibbs Goff Grady Haas Hadley Halvorsen Harlan Haynes Hendrix Holt Ibarra Ingram Jansen Joyner Kaplan Keane Kessler Kimura Knox Lacey Landry Larkin Ledesma Lowry Lugo Maddox Marsh Medina Merritt Molina Moreau Nakamura Navarro Nolan Okafor Ortega Paddock Park Pena Pruitt Quintero Ramos Rand Reyes Rhodes Rivas Rourke Salazar Sandoval Shaw Soto Stroud Sutter Tanaka Teague Thorne Torres Tran Ulrich Underwood Valdez Vance Varga Voss Wakefield Walsh Ware Whitaker Wilder Yates Zamora Zeller".split(" ");

export const HITTER_KEYS = /** @type {const} */ (["contact", "power", "eye", "speed", "defense"]);
export const PITCHER_KEYS = /** @type {const} */ (["stuff", "control", "stamina"]);

/** @param {Player} p */
export const ratingKeys = (p) => (p.type === "H" ? HITTER_KEYS : PITCHER_KEYS);

const r20 = (x) => Math.round(clamp(x, CONFIG.ratingMin, CONFIG.ratingMax));

/**
 * Right tail of the talent distribution, as tiers: a `rate` share of players
 * drawn around `lift` above the core with their own `sd`. For MLB-quality draws
 * (core ~46) the first tier puts stars in the 60s and the second, rare one
 * puts a couple of players a league near 75-80.
 * @typedef {{rate:number, lift:number, sd:number}} TalentTier
 */
/** @type {TalentTier[]} */
export const TALENT_TAIL = [
	{ rate: 0.21, lift: 18, sd: 4 },
	{ rate: 0.006, lift: 30, sd: 3 },
];

/**
 * Talent draw (target overall of a player's potential) with a fat right tail: a
 * normal core plus a few players drawn from each tail tier. The core is shifted
 * down by the tiers' expected lift, so the mean stays at `mean` and the extra
 * spread all lands on the top end. Always makes the same number of draws.
 * @param {Rng} rng
 * @param {number} mean
 * @param {number} sd  of the normal core
 * @param {TalentTier[]} [tail]
 */
export function talentDraw(rng, mean, sd, tail = TALENT_TAIL) {
	const base = mean - tail.reduce((s, t) => s + t.rate * t.lift, 0);
	let q = rng.normal(base, sd);
	let u = rng.next();
	for (const t of tail) {
		const high = rng.normal(base + t.lift, t.sd);
		if (u >= 0 && u < t.rate) q = high;
		u -= t.rate;
	}
	return q;
}

/**
 * Single-number overall on the 20-80 scale, for sorting and display.
 * Hitters: offense weighted over defense, defense counts more at premium spots.
 * Pitchers: SP weights stamina; RP mostly stuff.
 * @param {Player} p
 * @param {"ratings"|"potential"} [which]
 */
export function overall(p, which = "ratings") {
	const r = /** @type {any} */ (p[which]);
	if (p.type === "H") {
		const def = p.pos === "DH" ? 0 : ["C", "SS", "CF"].includes(p.pos) ? 0.22 : ["2B", "3B"].includes(p.pos) ? 0.16 : 0.1;
		const off = 0.32 * r.contact + 0.3 * r.power + 0.22 * r.eye + 0.16 * r.speed;
		return r20(off * (1 - def) + r.defense * def + (p.pos === "DH" ? -3 : 0));
	}
	if (p.role === "SP") return r20(0.5 * r.stuff + 0.33 * r.control + 0.17 * r.stamina);
	return r20(0.62 * r.stuff + 0.38 * r.control - 4);
}

/**
 * Create a player. `quality` is the target overall of their *potential* (20-80);
 * `readiness` 0..1 is how close current ratings are to potential (1 = at peak).
 * @param {Rng} rng
 * @param {{id:string, age:number, type:"H"|"P", quality:number, readiness:number, pos?:import("./types.js").Position, role?:"SP"|"RP"}} o
 * @returns {Player}
 */
export function makePlayer(rng, o) {
	const { id, age, type, quality, readiness } = o;
	const spread = 7;
	/** @type {any} */
	let potential;
	/** @type {Player} */
	const p = {
		id,
		first: rng.pick(FIRST),
		last: rng.pick(LAST),
		age,
		type,
		ratings: /** @type {any} */ ({}),
		potential: /** @type {any} */ ({}),
		peakAge: Math.round(clamp(rng.normal(27.5, 1.2), 25, 31)),
		volatility: Math.round(clamp(rng.normal(1, 0.35), 0.4, 2.2) * 100) / 100,
		teamId: null,
		level: null,
		contract: null,
		service: 0,
		drafted: null,
		stats: {},
		retired: false,
	};
	if (type === "H") {
		p.pos = o.pos ?? rng.pick(["C", "1B", "2B", "3B", "SS", "LF", "CF", "RF", "C", "SS", "CF", "2B", "3B", "RF"]);
		// Archetype tilts so players have shapes, not just a number.
		const tilt = rng.pick([
			{ contact: 6, power: -6, eye: 2, speed: 4 }, // slap hitter
			{ contact: -5, power: 8, eye: 2, speed: -5 }, // slugger
			{ contact: 2, power: 0, eye: 6, speed: -2 }, // OBP guy
			{ contact: 0, power: 0, eye: 0, speed: 0 }, // balanced
			{ contact: 2, power: -4, eye: -2, speed: 9 }, // burner
		]);
		const posDef = { C: 4, SS: 6, CF: 5, "2B": 3, "3B": 2, RF: 0, LF: -3, "1B": -6, DH: -15 }[p.pos];
		const posBat = { C: -6, SS: -4, CF: -2, "2B": -3, "3B": 0, RF: 2, LF: 2, "1B": 5, DH: 6 }[p.pos];
		potential = {};
		for (const k of HITTER_KEYS) {
			const t = k === "defense" ? posDef : (tilt[k] ?? 0) + posBat;
			potential[k] = r20(rng.normal(quality + t, spread));
		}
	} else {
		p.role = o.role ?? (rng.chance(0.55) ? "SP" : "RP");
		potential = {
			stuff: r20(rng.normal(quality + (p.role === "RP" ? 4 : 0), spread)),
			control: r20(rng.normal(quality - (p.role === "RP" ? 3 : 0), spread)),
			// Aces are workhorses: SP stamina tracks quality, so stars aren't capped by it.
			stamina: p.role === "SP" ? r20(rng.normal(58 + 0.6 * (quality - 50), 7)) : r20(rng.normal(32, 6)),
		};
	}
	p.potential = potential;
	/** @type {any} */
	const cur = {};
	for (const k of ratingKeys(p)) {
		// Stamina/defense/speed mature earlier than bat and stuff.
		const early = k === "stamina" || k === "speed" || k === "defense";
		const ready = clamp(readiness + (early ? 0.15 : 0) + rng.normal(0, 0.05), 0, 1);
		cur[k] = r20(CONFIG.ratingMin + (potential[k] - CONFIG.ratingMin) * ready);
		if (k === "speed" && age > 30) cur[k] = r20(cur[k] - (age - 30) * 1.5);
	}
	p.ratings = cur;
	return p;
}

/** @param {Player} p */
export const fullName = (p) => `${p.first} ${p.last}`;

/** @param {Player} p */
export const posLabel = (p) => (p.type === "H" ? p.pos : p.role);
