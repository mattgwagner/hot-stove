// @ts-check
// Rate stats, league totals, a simple WAR and season awards. Pure functions over
// the counting stats sim.js writes into player.stats[year].
import { POS_DIFFICULTY } from "./config.js";

/** @typedef {import("./types.js").GameState} GameState */
/** @typedef {import("./types.js").Player} Player */
/** @typedef {import("./types.js").BatLine} BatLine */
/** @typedef {import("./types.js").PitLine} PitLine */
/** @typedef {import("./types.js").SeasonStats} SeasonStats */

const div = (a, b) => (b > 0 ? a / b : 0);

// --- batting rates (HBP is folded into BB; sacrifice flies are PA but not AB) ---
/** @param {BatLine} b */ export const avg = (b) => div(b.h, b.ab);
/** @param {BatLine} b */ export const obp = (b) => div(b.h + b.bb, b.pa);
/** @param {BatLine} b */ export const singles = (b) => b.h - b.d - b.t - b.hr;
/** @param {BatLine} b */ export const totalBases = (b) => b.h + b.d + 2 * b.t + 3 * b.hr;
/** @param {BatLine} b */ export const slg = (b) => div(totalBases(b), b.ab);
/** @param {BatLine} b */ export const ops = (b) => obp(b) + slg(b);
/** @param {BatLine} b */ export const iso = (b) => slg(b) - avg(b);

// --- pitching rates ---
/** @param {PitLine} p */ export const ip = (p) => p.outs / 3;
/** @param {PitLine} p */ export const era = (p) => div(p.er * 27, p.outs);
/** @param {PitLine} p */ export const ra9 = (p) => div(p.r * 27, p.outs);
/** @param {PitLine} p */ export const whip = (p) => div((p.h + p.bb) * 3, p.outs);
/** @param {PitLine} p */ export const k9 = (p) => div(p.so * 27, p.outs);
/** @param {PitLine} p */ export const bb9 = (p) => div(p.bb * 27, p.outs);
/**
 * FIP = (13 HR + 3 BB - 2 K) / IP + constant. With no constant given, uses the
 * conventional 3.10; pass leagueTotals(...).fipConst to scale it to league ERA.
 * @param {PitLine} p @param {number} [fipConst]
 */
export const fip = (p, fipConst = 3.1) => (p.outs > 0 ? ((13 * p.hr + 3 * p.bb - 2 * p.so) * 3) / p.outs + fipConst : 0);

/** Strikeout rate for a batting line (per PA) or pitching line (per BF). @param {BatLine|PitLine} l */
export const kPct = (l) => div(l.so, "bf" in l ? l.bf : l.pa);
/** Walk rate (incl. HBP). @param {BatLine|PitLine} l */
export const bbPct = (l) => div(l.bb, "bf" in l ? l.bf : l.pa);

/** Innings pitched display: 20 outs -> "6.2". @param {number} outs */
export const ipDisplay = (outs) => `${Math.floor(outs / 3)}.${outs % 3}`;
/** ".263" style rate display. @param {number} x */
export const rate3 = (x) => (x >= 1 ? x.toFixed(3) : x.toFixed(3).replace(/^0/, ""));

/**
 * Sum a player's lines for a year across all teams he played for.
 * @param {Player} p @param {number} year
 * @returns {{bat: BatLine|null, pit: PitLine|null, war: number}}
 */
export function yearTotals(p, year) {
	const list = p.stats[year] || [];
	/** @type {any} */ let bat = null;
	/** @type {any} */ let pit = null;
	let war = 0;
	for (const e of list) {
		if (e.bat) bat = addInto(bat, e.bat);
		if (e.pit) pit = addInto(pit, e.pit);
		war += e.war || 0;
	}
	return { bat, pit, war };
}

/** @param {any} into @param {any} from */
function addInto(into, from) {
	const out = into || {};
	for (const k in from) out[k] = (out[k] || 0) + from[k];
	return out;
}

/**
 * @typedef {object} LeagueTotals
 * @property {BatLine} bat
 * @property {PitLine} pit
 * @property {number} teamGames    team-games played (2 per game)
 * @property {number} rpg          runs per team per game
 * @property {number} era
 * @property {number} fipConst     makes league FIP == league ERA
 * @property {number} runsPerPA
 * @property {number} lwPerPA      league linear-weights runs per PA (see battingRunsRaw)
 * @property {number} lwScale      scales linear weights to the league run environment
 * @property {number} runsPerWin
 */

/**
 * League totals for a regular season.
 * @param {GameState} state @param {number} year
 * @returns {LeagueTotals}
 */
export function leagueTotals(state, year) {
	/** @type {any} */ let bat = null;
	/** @type {any} */ let pit = null;
	for (const id in state.players) {
		for (const e of state.players[id].stats[year] || []) {
			if (e.bat) bat = addInto(bat, e.bat);
			if (e.pit) pit = addInto(pit, e.pit);
		}
	}
	bat = bat || { g: 0, pa: 0, ab: 0, h: 0, d: 0, t: 0, hr: 0, bb: 0, so: 0, r: 0, rbi: 0, sb: 0, cs: 0 };
	pit = pit || { g: 0, gs: 0, outs: 0, h: 0, er: 0, r: 0, bb: 0, so: 0, hr: 0, w: 0, l: 0, sv: 0, bf: 0 };
	const teamGames = pit.gs;
	const lgEra = era(pit);
	const rawFip = pit.outs ? ((13 * pit.hr + 3 * pit.bb - 2 * pit.so) * 3) / pit.outs : 0;
	const raw = battingRunsRaw(bat);
	// Run values are tuned to a ~0.12 runs/PA environment; scale with the actual one.
	const lwScale = bat.pa > 0 ? Math.min(1.4, Math.max(0.7, bat.r / bat.pa / 0.12)) : 1;
	const rpg = div(bat.r, teamGames);
	return {
		bat,
		pit,
		teamGames,
		rpg,
		era: lgEra,
		fipConst: lgEra - rawFip,
		runsPerPA: div(bat.r, bat.pa),
		lwPerPA: div(raw * lwScale, bat.pa),
		lwScale,
		// Pythagorean rule of thumb: ~10 runs per win at 4.5 R/G, scaling with run environment.
		runsPerWin: 9 * Math.sqrt(Math.max(rpg, 1) / 4.5) + 1,
	};
}

/**
 * Linear-weights run value of a batting line relative to an out (wOBA-style weights
 * divided by the usual wOBA scale). Compared per PA against the league to get runs
 * above average. @param {BatLine} b
 */
function battingRunsRaw(b) {
	return 0.57 * b.bb + 0.74 * singles(b) + 1.05 * b.d + 1.35 * b.t + 1.75 * b.hr + 0.2 * b.sb - 0.42 * b.cs;
}

// Replacement level and positional scale, per 600 PA.
const REPL_RUNS_PER_600 = 20;
const POS_RUNS_PER_600 = 30; // C (1.0) = +12.5, DH (0) = -17.5
const POS_CENTER = 17.5 / 30;
const FIELD_RUNS_PER_10 = 4; // per 10 points of defense rating at a 0.5-difficulty spot, per 600 PA

/**
 * Batting WAR for a line (offense vs league average + position + fielding from the
 * defense rating at his primary position, which is how the sim uses it + replacement).
 * @param {BatLine} b @param {Player} p @param {LeagueTotals} lg
 */
export function battingWar(b, p, lg) {
	if (!b || !b.pa) return 0;
	const runs = battingRunsRaw(b) * lg.lwScale - b.pa * lg.lwPerPA;
	let pos = 0, field = 0;
	if (p.type === "H" && p.pos) {
		const d = POS_DIFFICULTY[p.pos] ?? 0;
		pos = (d - POS_CENTER) * POS_RUNS_PER_600 * (b.pa / 600);
		if (p.pos !== "DH") field = (((/** @type {any} */ (p.ratings).defense - 50) / 10) * FIELD_RUNS_PER_10 * (0.5 + d) * b.pa) / 600;
	} else pos = -POS_CENTER * POS_RUNS_PER_600 * (b.pa / 600);
	const repl = (REPL_RUNS_PER_600 * b.pa) / 600;
	return (runs + pos + field + repl) / lg.runsPerWin;
}

/**
 * Pitching WAR from FIP vs league, plus replacement (starters ~1 run/9 IP above
 * replacement, relievers 0.6).
 * @param {PitLine} pl @param {LeagueTotals} lg
 */
export function pitchingWar(pl, lg) {
	if (!pl || !pl.outs) return 0;
	const f = fip(pl, lg.fipConst);
	const ipp = pl.outs / 3;
	const starterShare = pl.g ? pl.gs / pl.g : 0;
	const repl = 0.6 + 0.4 * starterShare;
	return (((lg.era + repl - f) * ipp) / 9) / lg.runsPerWin;
}

/**
 * Compute WAR for every SeasonStats entry of `year` and store it in entry.war.
 * @param {GameState} state @param {number} year
 * @returns {LeagueTotals}
 */
export function computeSeasonWar(state, year) {
	const lg = leagueTotals(state, year);
	for (const id in state.players) {
		const p = state.players[id];
		for (const e of p.stats[year] || []) {
			const w = (e.bat ? battingWar(e.bat, p, lg) : 0) + (e.pit ? pitchingWar(e.pit, lg) : 0);
			e.war = Math.round(w * 10) / 10;
		}
	}
	return lg;
}

// Rookie of the Year: service 0 at season start (service ticks up in the offseason,
// after awards), fewer than 130 AB and 50 IP in earlier seasons, and at least 200 PA
// or 40 IP this season.
export const ROOKIE_LIMITS = { careerAb: 130, careerOuts: 150, minPa: 200, minOuts: 120 };

/** @param {Player} p @param {number} year */
export function isRookieEligible(p, year) {
	if (p.service !== 0) return false;
	let ab = 0, outs = 0;
	for (const y in p.stats) {
		if (Number(y) >= year) continue;
		for (const e of p.stats[y]) { ab += e.bat?.ab || 0; outs += e.pit?.outs || 0; }
	}
	return ab < ROOKIE_LIMITS.careerAb && outs < ROOKIE_LIMITS.careerOuts;
}

/**
 * MVP = most WAR; Cy = most pitching WAR among pitchers (min 60 IP); ROY = most WAR
 * among rookies (see ROOKIE_LIMITS). Computes WAR first if missing. null when nobody qualifies.
 * @param {GameState} state @param {number} year
 * @returns {{mvp:string|null, cy:string|null, roy:string|null}}
 */
export function awards(state, year) {
	let lg = null;
	const needWar = Object.values(state.players).some((p) => (p.stats[year] || []).some((e) => e.war === undefined));
	lg = needWar ? computeSeasonWar(state, year) : leagueTotals(state, year);
	let mvp = null, cy = null, roy = null;
	let bm = -Infinity, bc = -Infinity, br = -Infinity;
	const ids = Object.keys(state.players).sort();
	for (const id of ids) {
		const p = state.players[id];
		if (!p.stats[year]) continue;
		const t = yearTotals(p, year);
		if (t.war > bm) { bm = t.war; mvp = id; }
		if (p.type === "P" && t.pit && t.pit.outs >= 180) {
			const w = pitchingWar(t.pit, lg);
			if (w > bc) { bc = w; cy = id; }
		}
		const played = (t.bat?.pa || 0) >= ROOKIE_LIMITS.minPa || (t.pit?.outs || 0) >= ROOKIE_LIMITS.minOuts;
		if (played && isRookieEligible(p, year) && t.war > br) { br = t.war; roy = id; }
	}
	return { mvp, cy, roy };
}
