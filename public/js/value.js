// @ts-check
// Player valuation: projected WAR by year, market salary, and surplus value.
// Shared by the trade AI (trade.js), free agency / arbitration (contracts.js) and
// the draft AI (draft.js). STUB: signatures are the contract; the trades agent
// owns the real model.
import { CONFIG } from "./config.js";
import { overall } from "./players.js";

/** @typedef {import("./types.js").Player} Player */
/** @typedef {import("./types.js").GameState} GameState */

/**
 * Projected WAR for `yearsAhead` seasons from now (0 = this season) as a full-time player
 * in their role, from TRUE ratings + age curve. Callers that must not see true ratings
 * (none in v1: AI teams are allowed to; the user sees value only through the scouting view)
 * should add noise themselves.
 * @param {Player} p
 * @param {number} [yearsAhead]
 * @returns {number}
 */
export function projectWar(p, yearsAhead = 0) {
	const ovr = overall(p);
	const age = p.age + yearsAhead;
	const decline = age > p.peakAge + 2 ? (age - p.peakAge - 2) * 0.35 : 0;
	return Math.max(-1, (ovr - 45) / 4 - decline);
}

/**
 * Fair market salary ($K/yr) for a given projected WAR.
 * @param {number} war
 */
export function marketSalary(war) {
	return Math.max(CONFIG.minSalary, Math.round((war * CONFIG.dollarsPerWar) / 50) * 50);
}

/**
 * Surplus value ($K) of a player to a team over their remaining control:
 * sum over remaining contract years (plus remaining pre-arb/arb control) of
 * (value of projected WAR - salary paid), discounted ~8%/yr.
 * Positive = asset, negative = bad contract.
 * @param {Player} p
 * @param {GameState} state
 * @returns {number}
 */
export function surplusValue(p, state) {
	if (!p.contract) return 0;
	let total = 0;
	for (let y = 0; y < p.contract.years; y++) {
		const war = projectWar(p, y);
		total += (war * CONFIG.dollarsPerWar - p.contract.salary) / Math.pow(1.08, y);
	}
	return Math.round(total);
}
