// @ts-check
// Player valuation: projected WAR by year, market salary, surplus value, and the
// team-specific value the trade AI uses (contention + roster fit + AI scouting noise).
// Shared by the trade AI (trade.js), free agency / arbitration (contracts.js) and
// the draft AI (draft.js).
//
// Phase/year convention (matches contracts.js): `state.year` stays on the finished
// season through playoffs -> draft -> offseason -> freeagency. During playoffs and
// draft, "year 0" of a projection is the season that just ended, so it carries no
// value or salary; from the offseason on (aging + contract tick already applied),
// year 0 is the upcoming season. During the regular season only the unplayed part
// of year 0 counts.
import { CONFIG, POS_DIFFICULTY } from "./config.js";
import { stream, clamp } from "./rng.js";

/** @typedef {import("./types.js").Player} Player */
/** @typedef {import("./types.js").GameState} GameState */
/** @typedef {"contender"|"middle"|"rebuilding"} Contention */

/** Years of projection used by every valuation. */
export const HORIZON = 8;
/** Annual discount rate on future value. */
export const DISCOUNT = 0.08;
const ARB_SHARE = [0.25, 0.4, 0.6];
const CONTROL_YEARS = CONFIG.preArbYears + CONFIG.arbYears;
/** Max WAR a reliever can project to. */
export const RP_WAR_CAP = 2.5;
const RP_WAR_SHARE = 0.35;

// ---------------------------------------------------------------- WAR model

/**
 * Full-time WAR for a given (unrounded) overall. 40 = replacement, 50 ~ 2.4,
 * 60 ~ 4.4, 70 ~ 7.3. Relievers get a fraction, capped at RP_WAR_CAP.
 * @param {number} ovr
 * @param {"H"|"SP"|"RP"} kind
 */
export function warFromOverall(ovr, kind) {
	const x = ovr - 40;
	const war = x >= 0 ? 0.178 * x + 0.00217 * x * x : Math.max(-2, 0.178 * x);
	if (kind === "RP") return Math.min(RP_WAR_CAP, war * RP_WAR_SHARE);
	return war;
}

/**
 * Unrounded overall (same formula as players.js overall(), without the integer
 * rounding, so small rating differences and AI noise move value smoothly).
 * Unit tests pin Math.round(rawOverall) === overall.
 * @param {Player} p
 * @param {"ratings"|"potential"} [which]
 */
export function rawOverall(p, which = "ratings") {
	const r = /** @type {any} */ (p[which]);
	let o;
	if (p.type === "H") {
		const def = p.pos === "DH" ? 0 : ["C", "SS", "CF"].includes(p.pos) ? 0.22 : ["2B", "3B"].includes(p.pos) ? 0.16 : 0.1;
		const off = 0.32 * r.contact + 0.3 * r.power + 0.22 * r.eye + 0.16 * r.speed;
		o = off * (1 - def) + r.defense * def + (p.pos === "DH" ? -3 : 0);
	} else if (p.role === "SP") o = 0.5 * r.stuff + 0.33 * r.control + 0.17 * r.stamina;
	else o = 0.62 * r.stuff + 0.38 * r.control - 4;
	return clamp(o, CONFIG.ratingMin, CONFIG.ratingMax);
}

/** Cumulative overall points lost `k` years past the plateau (accelerating). */
const declineAt = (k) => (k <= 0 ? 0 : k + 0.15 * k * (k + 1));

/**
 * Projected overall `yearsAhead` seasons from now (unrounded): moves toward
 * potential until peakAge, holds a year, then declines at an accelerating rate.
 * Growth toward potential is haircut for volatility and distance from peak
 * (ceilings aren't promises), which is the prospect uncertainty discount.
 * @param {Player} p
 * @param {number} [yearsAhead]
 */
export function projectOverall(p, yearsAhead = 0) {
	const cur = rawOverall(p, "ratings");
	const pot = rawOverall(p, "potential");
	const t = Math.max(0, yearsAhead);
	let o = cur;
	const toPeak = p.peakAge - p.age;
	if (toPeak > 0 && pot > cur && t > 0) {
		const realize = clamp(0.95 - 0.08 * (p.volatility - 1) - 0.025 * toPeak, 0.6, 0.95);
		o += (pot - cur) * realize * Math.min(1, t / toPeak);
	}
	const plateauEnd = p.peakAge + 1;
	o -= declineAt(p.age + t - plateauEnd) - declineAt(p.age - plateauEnd);
	return o;
}

/** @param {Player} p @returns {"H"|"SP"|"RP"} */
const warKind = (p) => (p.type === "H" ? "H" : p.role === "SP" ? "SP" : "RP");

/**
 * Projected WAR for `yearsAhead` seasons from now (0 = this season) as a full-time player
 * in their role, from TRUE ratings + development/aging curve. Callers that must not see
 * true ratings should project an `aiPerception` copy instead.
 * @param {Player} p
 * @param {number} [yearsAhead]
 * @returns {number}
 */
export function projectWar(p, yearsAhead = 0) {
	return warFromOverall(projectOverall(p, yearsAhead), warKind(p));
}

/** WAR if used out of the bullpen (SPs moved to relief). @param {Player} p @param {number} y */
function penWar(p, y) {
	if (p.type !== "P") return 0;
	if (p.role === "RP") return projectWar(p, y);
	return projectWar(/** @type {Player} */ ({ ...p, role: "RP" }), y);
}

/**
 * Fair market salary ($K/yr) for a given projected WAR. Min salary floor, max salary cap.
 * @param {number} war
 */
export function marketSalary(war) {
	return clamp(Math.round((war * CONFIG.dollarsPerWar) / 50) * 50, CONFIG.minSalary, CONFIG.maxSalary);
}

// ---------------------------------------------------------------- control schedule

/**
 * @typedef {object} ControlYear
 * @property {number} y          years ahead (0 = current/upcoming season)
 * @property {number} war        projected full-time WAR
 * @property {number} salary     $K owed that year (contract, min, or estimated arb)
 * @property {boolean} guaranteed  true while under the signed contract
 */

/**
 * Year-by-year projection over remaining contract plus remaining team control
 * (pre-arb at the minimum, arb years at ~25/40/60% of market), up to HORIZON.
 * Arb years where the club would non-tender (salary > value) end control; pre-arb
 * years past the signed deal that aren't worth the minimum are skipped (the club
 * would release him; a prospect who grows into value later still counts then).
 * Service is assumed to accrue in years the player is on the MLB roster or
 * projects as a regular (>= 1 WAR).
 * Undrafted prospects (no contract, `prospect`) are valued as a fresh pre-arb signing.
 * @param {Player} p
 * @returns {ControlYear[]}
 */
export function controlYears(p) {
	/** @type {ControlYear[]} */
	const out = [];
	if (p.retired) return out;
	const c = p.contract;
	if (!c && !p.prospect) return out;
	let svc = c ? p.service : 0;
	for (let y = 0; y < HORIZON; y++) {
		const war = projectWar(p, y);
		let salary;
		let guaranteed = false;
		if (c && y < c.years) {
			salary = c.salary;
			guaranteed = true;
		} else if (svc < CONFIG.preArbYears) {
			salary = CONFIG.minSalary;
			// not worth the minimum: the club would cut him rather than pay it (no
			// obligation past the signed deal), so the year is neither value nor cost
			if (war * CONFIG.dollarsPerWar < salary) continue;
		} else if (svc < CONTROL_YEARS) {
			salary = Math.max(CONFIG.minSalary, Math.round((ARB_SHARE[svc - CONFIG.preArbYears] * marketSalary(war)) / 50) * 50);
			if (war * CONFIG.dollarsPerWar < salary) break; // non-tender
		} else break; // free agent
		out.push({ y, war, salary, guaranteed });
		if (p.level === "MLB" || war >= 1) svc++;
	}
	return out;
}

/**
 * How much of projection year 0 still matters: 0 once the season is over
 * (playoffs, draft), the unplayed fraction during the regular season, else 1.
 * @param {GameState} state
 */
export function yearZeroFraction(state) {
	if (state.phase === "playoffs" || state.phase === "draft") return 0;
	if (state.phase === "regular") return clamp(1 - state.day / seasonDays(state), 0, 1);
	return 1;
}

/** Regular-season length in schedule days (150 when no schedule is built yet). @param {GameState} state */
export function seasonDays(state) {
	let max = -1;
	for (const g of state.schedule ?? []) if (g.day > max) max = g.day;
	return max >= 0 ? max + 1 : CONFIG.gamesPerOpponent * (CONFIG.teams - 1);
}

/**
 * Surplus value ($K) of a player over remaining contract + team control:
 * sum of (value of projected WAR - salary), discounted DISCOUNT/yr.
 * Positive = asset, negative = bad contract. Team-neutral, TRUE ratings.
 * @param {Player} p
 * @param {GameState} state
 * @returns {number}
 */
export function surplusValue(p, state) {
	const f0 = yearZeroFraction(state);
	let total = 0;
	for (const cy of controlYears(p)) {
		const frac = cy.y === 0 ? f0 : 1;
		total += (frac * (Math.max(0, cy.war) * CONFIG.dollarsPerWar - cy.salary)) / Math.pow(1 + DISCOUNT, cy.y);
	}
	return Math.round(total);
}

// ---------------------------------------------------------------- AI perception

const NOISE_SD = 0.8; // rating points, other clubs' players
const OWN_NOISE_SD = 0.3; // clubs know their own guys better
/**
 * Clubs shade other teams' players down a bit (they know they're being shopped the
 * ones they overrate): the winner's-curse guard against users cherry-picking noise.
 */
const SKEPTIC = 0.25;

/**
 * The player as AI club `teamId` sees him: true ratings plus small deterministic
 * noise keyed by (seed, season, team, player). Fixed for the whole season, so
 * re-proposing never re-rolls it. The same offset hits current and potential.
 * The user's own team sees true ratings (the UI applies scouting fog separately).
 * @param {Player} p
 * @param {GameState} state
 * @param {string} teamId
 * @returns {Player}
 */
export function aiPerception(p, state, teamId) {
	if (teamId === state.userTeamId) return p;
	const rng = stream(state.seed, "perceive", state.year, teamId, p.id);
	const own = p.teamId === teamId;
	const sd = own ? OWN_NOISE_SD : NOISE_SD;
	const shade = own ? 0 : SKEPTIC;
	/** @type {any} */
	const r = {};
	/** @type {any} */
	const pot = {};
	const src = /** @type {any} */ (p.ratings);
	const srcPot = /** @type {any} */ (p.potential);
	for (const k of Object.keys(src).sort()) {
		const off = rng.normal(0, sd) - shade;
		r[k] = clamp(src[k] + off, CONFIG.ratingMin, CONFIG.ratingMax);
		pot[k] = clamp((srcPot[k] ?? src[k]) + off, CONFIG.ratingMin, CONFIG.ratingMax);
	}
	return { ...p, ratings: r, potential: pot };
}

// ---------------------------------------------------------------- roster depth

const HIT_SLOTS = /** @type {const} */ (["C", "SS", "CF", "2B", "3B", "RF", "LF", "1B", "DH"]);
const BENCH_HITTERS = 4;
const BENCH_SHARE = 0.15;
const ROTATION = CONFIG.rotationSize;
const PEN_FULL = 7;
const PEN_EXTRA = 2;

/**
 * @typedef {object} Entry  a player prepared for valuation
 * @property {Player} p
 * @property {(number|undefined)[]} war  projected WAR per year; undefined = not under control
 * @property {number[]} pen              WAR in relief per year (pitchers)
 * @property {number[]} sal              salary per year (0 when not under control)
 */

/** @param {Player} p @returns {Entry} */
function makeEntry(p) {
	/** @type {(number|undefined)[]} */
	const war = new Array(HORIZON).fill(undefined);
	const pen = new Array(HORIZON).fill(0);
	const sal = new Array(HORIZON).fill(0);
	for (const cy of controlYears(p)) {
		war[cy.y] = cy.war;
		sal[cy.y] = cy.salary;
		if (p.type === "P") pen[cy.y] = p.role === "RP" ? cy.war : cy.y < DEPTH_W.length ? penWar(p, cy.y) : 0;
	}
	return { p, war, pen, sal };
}

/**
 * Team WAR in year y from a depth chart: 9 lineup slots (players can slide down
 * the defensive spectrum at a cost), a 5-man rotation, a 7-man pen, and a small
 * share for the bench. Empty slots are replacement level (0).
 * @param {Entry[]} entries
 * @param {number} y
 */
function depthYear(entries, y) {
	/** @type {Entry[]} */ const hitters = [];
	/** @type {Entry[]} */ const sps = [];
	/** @type {number[]} */ const pen = [];
	for (const e of entries) {
		const w = e.war[y];
		if (w === undefined) continue;
		if (e.p.type === "H") hitters.push(e);
		else if (e.p.role === "SP") sps.push(e);
		else pen.push(w);
	}
	hitters.sort((a, b) => b.war[y] - a.war[y]);
	const open = new Set(HIT_SLOTS);
	let total = 0;
	/** @type {number[]} */ const bench = [];
	for (const e of hitters) {
		const w = e.war[y];
		const own = e.p.pos ?? "DH";
		const dOwn = POS_DIFFICULTY[own];
		let bestW = -Infinity;
		let best = null;
		if (w > 0) {
			for (const s of open) {
				if (s === "C" && own !== "C") continue;
				const dS = POS_DIFFICULTY[s];
				if (dS > dOwn) continue;
				const adj = w - (dOwn - dS);
				if (adj > bestW) {
					bestW = adj;
					best = s;
				}
			}
		}
		if (best && bestW > 0) {
			open.delete(best);
			total += bestW;
		} else bench.push(w);
	}
	bench.sort((a, b) => b - a);
	for (let i = 0; i < Math.min(BENCH_HITTERS, bench.length); i++) total += BENCH_SHARE * Math.max(0, bench[i]);
	sps.sort((a, b) => b.war[y] - a.war[y]);
	for (let i = 0; i < sps.length; i++) {
		if (i < ROTATION) total += Math.max(0, sps[i].war[y]);
		else pen.push(sps[i].pen[y]);
	}
	pen.sort((a, b) => b - a);
	for (let i = 0; i < Math.min(PEN_FULL + PEN_EXTRA, pen.length); i++) total += (i < PEN_FULL ? 1 : BENCH_SHARE) * Math.max(0, pen[i]);
	return total;
}

/**
 * Depth-chart team WAR for a club in projection year y (true ratings).
 * Exported for the exploit judge and UI hints.
 * @param {GameState} state
 * @param {string} teamId
 * @param {number} [y]
 */
export function teamWar(state, teamId, y = 0) {
	return depthYear(orgPlayers(state, teamId).map(makeEntry), y);
}

/** Players in a club's 40-man org (MLB + farm). @param {GameState} state @param {string} teamId */
export function orgPlayers(state, teamId) {
	/** @type {Player[]} */
	const out = [];
	for (const id in state.players) {
		const p = state.players[id];
		if (p.teamId === teamId && !p.retired && (p.level === "MLB" || p.level === "FARM")) out.push(p);
	}
	return out;
}

// ---------------------------------------------------------------- contention

/** @type {WeakMap<GameState, {key:string, map:Map<string, Contention>}>} */
const contentionCache = new WeakMap();

/**
 * "contender" | "middle" | "rebuilding". Offseason/preseason: rank by projected
 * depth-chart WAR for the coming season (top 5 contend, bottom 5 rebuild). In
 * season the record takes over as games pile up; clear records (>= .550 / <= .430
 * after 40 games) override the rank.
 * @param {GameState} state
 * @param {string} teamId
 * @returns {Contention}
 */
export function contentionStatus(state, teamId) {
	const key = `${state.year}|${state.phase}|${state.day}|${state.transactions.length}`;
	let c = contentionCache.get(state);
	if (!c || c.key !== key) {
		c = { key, map: computeContention(state) };
		contentionCache.set(state, c);
	}
	return c.map.get(teamId) ?? "middle";
}

/** @param {GameState} state */
function computeContention(state) {
	const y = yearZeroFraction(state) === 0 ? 1 : 0;
	const rows = state.teams.map((t) => {
		const g = t.record.wins + t.record.losses;
		const inSeason = state.phase === "regular" || state.phase === "playoffs" || state.phase === "draft";
		const pct = g > 0 ? t.record.wins / g : 0.5;
		return { id: t.id, strength: teamWar(state, t.id, y), g: inSeason ? g : 0, pct };
	});
	const meanS = rows.reduce((s, r) => s + r.strength, 0) / rows.length;
	const sdS = Math.sqrt(rows.reduce((s, r) => s + (r.strength - meanS) ** 2, 0) / rows.length) || 1;
	for (const r of rows) {
		const wRec = clamp(r.g / 60, 0, 1);
		/** @type {any} */ (r).score = (1 - wRec) * ((r.strength - meanS) / sdS) + wRec * ((r.pct - 0.5) / 0.06);
	}
	const sorted = rows.slice().sort((a, b) => /** @type {any} */ (b).score - /** @type {any} */ (a).score);
	/** @type {Map<string, Contention>} */
	const map = new Map();
	const n = sorted.length;
	const band = Math.max(1, Math.round(n * 0.3));
	sorted.forEach((r, i) => {
		/** @type {Contention} */
		let s = i < band ? "contender" : i >= n - band ? "rebuilding" : "middle";
		if (r.g >= 40 && r.pct >= 0.55) s = "contender";
		if (r.g >= 40 && r.pct <= 0.43) s = "rebuilding";
		map.set(r.id, s);
	});
	return map;
}

// ---------------------------------------------------------------- team value

/**
 * How much year y's depth chart (vs. raw sum of WAR) matters: the roster turns over,
 * and a useful player who doesn't start today is still depth and a trade chip.
 * (Was [1, 0.7, 0.4, 0.2]: clubs then valued a non-starter at almost nothing and
 * turned down most fair offers.)
 */
const DEPTH_W = [0.6, 0.4, 0.2, 0.1];
/** Weight on WAR by projection year, by contention. */
const WAR_W = {
	contender: [1.15, 1.0, 0.9, 0.85, 0.8, 0.8, 0.8, 0.8],
	middle: [1, 1, 1, 1, 1, 1, 1, 1],
	rebuilding: [0.8, 0.9, 1.0, 1.05, 1.05, 1.05, 1.05, 1.05],
};
/** Weight on salary by projection year, by contention. */
const SAL_W = {
	contender: [1, 1, 1, 1, 1, 1, 1, 1],
	middle: [1, 1, 1, 1, 1, 1, 1, 1],
	rebuilding: [1.1, 1.1, 1, 1, 1, 1, 1, 1],
};

/**
 * @typedef {object} ValueOpts
 * @property {boolean} [perceive]   use aiPerception for this team (default: true unless it's the user's team)
 * @property {Contention} [status]  override contention status
 * @property {string} [viewer]      whose eyes (aiPerception) to use when perceiving; default the valuing team
 */

/**
 * @param {GameState} state @param {string} teamId @param {ValueOpts} opts
 */
function valueCtx(state, teamId, opts) {
	const status = opts.status ?? contentionStatus(state, teamId);
	const viewer = opts.viewer ?? teamId;
	const perceive = opts.perceive ?? viewer !== state.userTeamId;
	const f0 = yearZeroFraction(state);
	const frac = new Array(HORIZON).fill(1);
	frac[0] = f0;
	/** @param {Player} p */
	const entry = (p) => makeEntry(perceive ? aiPerception(p, state, viewer) : p);
	return { status, frac, w: WAR_W[status], s: SAL_W[status], entry };
}

/**
 * Value ($K) of a roster to a club: per year, WAR (blend of depth chart and raw
 * sum) times $/WAR weighted by contention, minus weighted payroll, discounted.
 * Only differences between rosters are meaningful.
 * @param {Entry[]} entries
 * @param {{frac:number[], w:number[], s:number[]}} ctx
 */
function rosterValue(entries, ctx) {
	let v = 0;
	for (let y = 0; y < HORIZON; y++) {
		const frac = ctx.frac[y];
		if (!frac) continue;
		const dw = DEPTH_W[y] ?? 0;
		let stand = 0;
		let pay = 0;
		for (const e of entries) {
			const w = e.war[y];
			if (w === undefined) continue;
			stand += Math.max(0, w);
			pay += e.sal[y];
		}
		const war = dw > 0 ? dw * depthYear(entries, y) + (1 - dw) * stand : stand;
		v += (frac * (ctx.w[y] * CONFIG.dollarsPerWar * war - ctx.s[y] * pay)) / Math.pow(1 + DISCOUNT, y);
	}
	return v;
}

/**
 * Value of a trade package to one club, from that club's perspective.
 * gives = value lost sending `giveIds` away; gets = value added receiving `getIds`
 * into the roster that's left (so filling the hole you just opened counts);
 * net = gets - gives. All $K.
 * @param {GameState} state
 * @param {string} teamId
 * @param {string[]} getIds   players coming to this club
 * @param {string[]} giveIds  players leaving this club
 * @param {ValueOpts} [opts]
 * @returns {{gets:number, gives:number, net:number, status:Contention}}
 */
export function packageValue(state, teamId, getIds, giveIds, opts = {}) {
	const ctx = valueCtx(state, teamId, opts);
	const giveSet = new Set(giveIds);
	const org = orgPlayers(state, teamId);
	const before = org.map(ctx.entry);
	const mid = before.filter((e) => !giveSet.has(e.p.id));
	const after = mid.concat(getIds.map((id) => ctx.entry(state.players[id])));
	const vBefore = rosterValue(before, ctx);
	const vMid = giveIds.length ? rosterValue(mid, ctx) : vBefore;
	const vAfter = getIds.length ? rosterValue(after, ctx) : vMid;
	const gives = Math.round(vBefore - vMid);
	const gets = Math.round(vAfter - vMid);
	return { gets, gives, net: gets - gives, status: ctx.status };
}

/**
 * What one player is worth ($K) to a specific club: for a player on that club,
 * what they'd lose without him; otherwise what he'd add. Accounts for contention
 * (contenders weight near-term WAR, rebuilders future years and cheap control)
 * and roster fit (a 4th catcher is worth little; replacing the worst regular counts).
 * AI clubs see him through aiPerception by default.
 * @param {Player} p
 * @param {GameState} state
 * @param {string} teamId
 * @param {ValueOpts} [opts]
 */
export function teamValue(p, state, teamId, opts = {}) {
	if (p.teamId === teamId) return packageValue(state, teamId, [], [p.id], opts).gives;
	return packageValue(state, teamId, [p.id], [], opts).gets;
}

/**
 * Team-neutral surplus of a player as a given AI club perceives him.
 * @param {Player} p @param {GameState} state @param {string} teamId
 */
export function perceivedSurplus(p, state, teamId) {
	return surplusValue(aiPerception(p, state, teamId), state);
}
