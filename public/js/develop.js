// @ts-check
// Aging, development and retirement. Run once per offseason, after the draft
// (draftees are already on their farm clubs) and before the contract tick:
//   ageAndDevelop(state) -> retirements(state) -> contracts.setBudgets -> contracts.offseasonContracts
//
// Service time: a player earns +1 service year if he is on an MLB roster
// (level === "MLB") when ageAndDevelop runs, i.e. at season's end. No day
// tracking in v1; the 26-man roster at the end of the year is the record.
import { CONFIG } from "./config.js";
import { stream, clamp } from "./rng.js";
import { overall, ratingKeys, fullName, posLabel } from "./players.js";
import { logMove } from "./contracts.js";

/** @typedef {import("./types.js").GameState} GameState */
/** @typedef {import("./types.js").Player} Player */

/** Ratings that peak and fade earlier (athleticism) vs. later (skill). */
const EARLY = new Set(["speed", "defense", "stamina"]);
const r20 = (/** @type {number} */ x) => Math.round(clamp(x, CONFIG.ratingMin, CONFIG.ratingMax));

/**
 * Young-player volatility (ages <= youngMaxAge after the birthday). Each year a
 * young player takes two whole-player shocks:
 *  - a "form" swing of formSd x volatility x youth on current ratings, of which
 *    only formPot carries into potential (a good or bad year, partly real);
 *  - with chance rate x volatility, a bust or breakout of min..max on potential,
 *    `carry` of it on current ratings right away, so the report shows it now,
 *    not only in the ceiling.
 * Busts are common and moderate, breakouts rarer and bigger: about mean-neutral
 * for a player, but skewed, so the right tail grows stars while the middle
 * doesn't fill up with clubs' kept lucky draws.
 */
export const DEV = {
	youngMaxAge: 25, youthRefAge: 21, formSd: 4, formPot: 0.25, carry: 0.5,
	reachBase: 45, reachSpan: 10, reachMin: 0.3, reachMax: 1.3,
	graceFrom: 58, gracePerPoint: 0.07, graceMin: 0.45,
	bust: { rate: 0.08, min: 3, max: 7 },
	breakout: { rate: 0.055, min: 5, max: 9 },
};

/**
 * One year of development for one player (mutates). Exported for tests.
 * Before (effective) peak, each rating closes the gap to potential at a pace that
 * lands on it at peak age; after, it declines at an accelerating rate. Early
 * ratings (speed/defense/stamina) peak 2 years sooner and fade faster, and stars
 * fade a little slower (DEV grace). Noise is scaled by volatility; young players
 * also take the whole-player swings, busts and breakouts described at DEV.
 * @param {Player} p
 * @param {import("./rng.js").Rng} rng
 * @returns {"bust"|"breakout"|null}
 */
export function developPlayer(p, rng) {
	const pot = /** @type {any} */ (p.potential);
	const cur = /** @type {any} */ (p.ratings);
	const vol = p.volatility;
	const young = p.age <= DEV.youngMaxAge;
	// Youth multiplier: 1 at DEV.youthRefAge, larger for teenagers, fading to ~0.3 at 25.
	const youth = young ? clamp((DEV.youngMaxAge + 1 - p.age) / (DEV.youngMaxAge + 1 - DEV.youthRefAge), 0.3, 1.5) : 0;
	// Fixed draw count regardless of outcome.
	const roll = rng.next();
	const size = rng.next();
	const form = rng.normal(0, 1);
	/** @type {"bust"|"breakout"|null} */
	let event = null;
	if (young) {
		const pBust = DEV.bust.rate * vol;
		if (roll < pBust) event = "bust";
		else if (roll < pBust + DEV.breakout.rate * vol) event = "breakout";
	}
	// Whole-player shocks (a real step forward or back moves every tool), unlike
	// the per-rating noise below, which mostly averages out in the overall.
	const ev = event === "bust" ? DEV.bust : event === "breakout" ? DEV.breakout : null;
	// Sized by the ceiling: a 70-potential prospect has far more to gain or lose
	// than a 42 organizational arm, so the tail stretches and the fringe stays put.
	const reach = clamp((overall(p, "potential") - DEV.reachBase) / DEV.reachSpan, DEV.reachMin, DEV.reachMax);
	const jump = ev ? (event === "bust" ? -1 : 1) * (ev.min + size * (ev.max - ev.min)) * reach : 0;
	const swing = !young ? 0 : form * DEV.formSd * vol * youth;
	// Stars age a little more gracefully than the fringe (the good ones keep their
	// jobs and their bat speed): post-peak decline shrinks above graceFrom.
	const grace = clamp(1 - (overall(p) - DEV.graceFrom) * DEV.gracePerPoint, DEV.graceMin, 1);
	const potShift = jump + DEV.formPot * swing;
	const curShift = DEV.carry * jump + swing;
	for (const k of ratingKeys(p)) {
		const peak = p.peakAge - (EARLY.has(k) ? 2 : 0);
		if (p.age <= peak) {
			if (young) pot[k] = r20(pot[k] + potShift + rng.normal(0, 1.0 * vol));
			const gap = pot[k] - cur[k];
			const yearsLeft = Math.max(1, peak - p.age + 1);
			cur[k] = r20(cur[k] + gap / yearsLeft + curShift + rng.normal(0, 1.3 * vol));
		} else {
			const past = p.age - peak;
			const rate = (EARLY.has(k) ? 0.9 + 0.55 * (past - 1) : 0.5 + 0.45 * (past - 1)) * grace;
			cur[k] = r20(cur[k] - rate + rng.normal(0, 0.9 * vol));
			pot[k] = r20(Math.min(pot[k], Math.max(cur[k], pot[k] - rate)));
		}
		if (pot[k] < cur[k]) pot[k] = cur[k];
	}
	return event;
}

/**
 * Offseason aging pass over every active player (org players and free agents;
 * draft prospects are skipped). Order per player: service +1 if on an MLB roster,
 * age +1, then one year of development at the new age.
 * @param {GameState} state
 * @returns {{busts:string[], breakouts:string[]}}
 */
export function ageAndDevelop(state) {
	const busts = [], breakouts = [];
	for (const p of Object.values(state.players)) {
		if (p.retired || p.prospect) continue;
		if (p.teamId && p.level === "MLB") p.service += 1;
		p.age += 1;
		const ev = developPlayer(p, stream(state.seed, "develop", state.year, p.id));
		if (ev === "bust") busts.push(p.id);
		if (ev === "breakout") breakouts.push(p.id);
	}
	return { busts, breakouts };
}

/**
 * Chance a player retires this offseason. Anyone 40+ retires. Unsigned players
 * wash out quickly when they're old or not good enough; org players mostly hang
 * on until their mid-to-late 30s unless they've fallen off.
 * @param {Player} p
 */
export function retireChance(p) {
	if (p.age >= 40) return 1;
	const ovr = overall(p);
	const pot = overall(p, "potential");
	if (!p.teamId) {
		if (p.age >= 34 && ovr < 47) return 0.8;
		if (p.age >= 30) return clamp((47 - ovr) * 0.05 + (p.age - 30) * 0.07, 0.04, 0.9);
		// Young unsigned: wash out if the ceiling isn't there.
		return clamp(0.1 + (48 - pot) * 0.07 + (p.age - 22) * 0.05, 0.03, 0.9);
	}
	const ageTerm = p.age >= 35 ? (p.age - 34) * 0.12 : 0;
	const badTerm = p.age >= 30 ? Math.max(0, 44 - ovr) * 0.06 : 0;
	return clamp(ageTerm + badTerm, 0, 0.95);
}

/**
 * Retire players by retireChance (seeded per player and year). A retiring org
 * player's contract simply ends: no dead money.
 * @param {GameState} state
 * @returns {string[]} retired player ids
 */
export function retirements(state) {
	const out = [];
	for (const p of Object.values(state.players)) {
		if (p.retired || p.prospect) continue;
		const chance = retireChance(p);
		if (chance <= 0 || !stream(state.seed, "retire", state.year, p.id).chance(chance)) continue;
		const from = p.teamId;
		p.retired = true;
		p.teamId = null;
		p.level = null;
		p.contract = null;
		out.push(p.id);
		logMove(state, "retire", `${fullName(p)} (${posLabel(p)}${from ? `, ${from}` : ""}) retires at ${p.age}`, from ? [from] : [], [p.id]);
	}
	return out;
}
