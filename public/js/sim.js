// @ts-check
// Season sim: schedule, auto lineup and rotation, plate-appearance game sim,
// standings and playoffs. Pure engine code (no DOM). Every random draw is keyed
// by (seed, year, day, home, away) so a game's outcome depends only on the
// rosters on the field, never on what the user clicked or in which order.
import { stream, clamp } from "./rng.js";
import { CONFIG, POS_DIFFICULTY } from "./config.js";
import { overall } from "./players.js";

/** @typedef {import("./types.js").GameState} GameState */
/** @typedef {import("./types.js").Team} Team */
/** @typedef {import("./types.js").Player} Player */
/** @typedef {import("./types.js").Game} Game */
/** @typedef {import("./types.js").Position} Position */
/** @typedef {import("./types.js").BatLine} BatLine */
/** @typedef {import("./types.js").PitLine} PitLine */
/** @typedef {import("./types.js").SeasonStats} SeasonStats */
/** @typedef {import("./rng.js").Rng} Rng */

// ---------------------------------------------------------------------------
// Tuning constants. League-average rates for a 50-rated batter vs a 50-rated
// pitcher; log5 combines the two sides against these baselines.
// ---------------------------------------------------------------------------
export const SIM = {
	lgK: 0.22,
	lgBB: 0.076,
	lgHR: 0.025,
	lgBABIP: 0.291,
	// rating sensitivities (per 10 rating points, exponential)
	batK: 0.155, batKeye: 0.035, batBB: 0.155, batHR: 0.26, batHRcontact: 0.025,
	pitK: 0.12, pitBB: 0.14, pitHR: 0.13, pitHRcontrol: 0.03,
	// BABIP (linear, per rating point)
	babipContact: 0.0015, babipSpeed: 0.00045, babipStuff: 0.0005, babipDefense: 0.0009,
	doubleShare: 0.2, tripleShare: 0.018,
	errorRate: 0.017,
};

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

/** Number of regular-season days for the current league size. */
function seasonDays(state) {
	if (state.schedule && state.schedule.length) return state.schedule[state.schedule.length - 1].day + 1;
	return (state.teams.length - 1) * CONFIG.gamesPerOpponent;
}

/**
 * Build the regular-season schedule into state.schedule: every pair plays
 * CONFIG.gamesPerOpponent games (half at each park) as series of 3,2,3,2, every
 * team plays at most once a day. Seeded by (seed, year).
 * @param {GameState} state
 * @returns {Game[]}
 */
export function buildSchedule(state) {
	const rng = stream(state.seed, "schedule", state.year);
	const ids = state.teams.map((t) => t.id);
	const n = ids.length;
	// Circle method round robin (n even; add a bye for odd).
	const slots = n % 2 === 0 ? ids.slice() : ids.concat([null]);
	const m = slots.length;
	/** @type {[string, string][][]} */
	const rounds = [];
	const arr = slots.slice();
	for (let r = 0; r < m - 1; r++) {
		/** @type {[string, string][]} */
		const pairs = [];
		for (let i = 0; i < m / 2; i++) {
			const a = arr[i], b = arr[m - 1 - i];
			if (a && b) pairs.push(rng.chance(0.5) ? [a, b] : [b, a]);
		}
		rounds.push(pairs);
		arr.splice(1, 0, /** @type {string} */ (arr.pop()));
	}
	// 10 games per pair: series of 3 (A home), 2 (B home), 3 (B home), 2 (A home).
	const per = CONFIG.gamesPerOpponent;
	const half = Math.floor(per / 2);
	const passes = [];
	// Generic split so a config change still gives a home/away balance.
	const lenA = Math.ceil(half / 2), lenB = half - lenA;
	passes.push({ len: lenA, flip: false }, { len: lenB, flip: true }, { len: lenA, flip: true }, { len: lenB, flip: false });
	if (per % 2 === 1) passes.push({ len: 1, flip: false });
	/** @type {Game[]} */
	const schedule = [];
	let day = 0;
	for (const pass of passes) {
		if (pass.len <= 0) continue;
		for (const pairs of rng.shuffle(rounds)) {
			for (let g = 0; g < pass.len; g++) {
				for (const [a, b] of pairs) {
					schedule.push({ day, home: pass.flip ? b : a, away: pass.flip ? a : b, score: null });
				}
				day++;
			}
		}
	}
	state.schedule = schedule;
	return schedule;
}

/** @param {GameState} state */
export function tradeDeadlineDay(state) {
	return Math.round(seasonDays(state) * CONFIG.tradeDeadlineFraction); // keep in sync with trade.js
}

/** @param {GameState} state */
export function isRegularSeasonOver(state) {
	return state.schedule.length > 0 && state.day >= seasonDays(state);
}

// ---------------------------------------------------------------------------
// Ratings helpers (robust to pitchers batting / hitters pitching)
// ---------------------------------------------------------------------------

const PITCHER_AS_HITTER = { contact: 22, power: 20, eye: 22, speed: 30, defense: 30 };
const HITTER_AS_PITCHER = { stuff: 22, control: 28, stamina: 30 };

/** @param {Player} p @returns {import("./types.js").HitterRatings} */
const batR = (p) => (p.type === "H" ? /** @type {any} */ (p.ratings) : PITCHER_AS_HITTER);
/** @param {Player} p @returns {import("./types.js").PitcherRatings} */
const pitR = (p) => (p.type === "P" ? /** @type {any} */ (p.ratings) : HITTER_AS_PITCHER);

/** Offensive value on the 20-80 scale. @param {Player} p */
export function batValue(p) {
	const r = batR(p);
	return 0.32 * r.contact + 0.3 * r.power + 0.22 * r.eye + 0.16 * r.speed;
}

// Positions a player can slide to with a modest penalty.
/** @type {Record<string, string[]>} */
const ADJACENT = {
	C: ["1B"], "1B": ["LF", "RF", "3B"], "2B": ["SS", "3B"], "3B": ["1B", "2B", "SS"], SS: ["2B", "3B"],
	LF: ["RF", "CF", "1B"], CF: ["LF", "RF"], RF: ["LF", "CF", "1B"], DH: ["1B", "LF"],
};

/**
 * Effective defense (20-80) of a player at a position: full rating at his primary
 * spot, a penalty at adjacent spots (bigger moving up the defensive spectrum), a
 * big one elsewhere; only catchers catch well.
 * @param {Player} p
 * @param {Position} pos
 */
export function fieldingAt(p, pos) {
	if (pos === "DH") return 50;
	if (p.type !== "H") return 20;
	const d = /** @type {any} */ (p.ratings).defense;
	if (p.pos === pos) return d;
	if (pos === "C") return Math.max(20, d - 30);
	const harder = POS_DIFFICULTY[pos] > POS_DIFFICULTY[p.pos];
	if ((ADJACENT[p.pos] || []).includes(pos)) return Math.max(20, d - (harder ? 10 : 4));
	return Math.max(20, d - (harder ? 22 : 12));
}

/** Lineup-building value of a player at a slot. @param {Player} p @param {Position} pos */
function slotValue(p, pos) {
	if (pos === "DH") return batValue(p);
	return batValue(p) + 0.55 * (fieldingAt(p, pos) - 50) * (0.3 + POS_DIFFICULTY[pos]);
}

/** @param {GameState} state @param {string} teamId */
function mlbRoster(state, teamId) {
	/** @type {Player[]} */
	const out = [];
	for (const id in state.players) {
		const p = state.players[id];
		if (p.teamId === teamId && p.level === "MLB" && !p.retired) out.push(p);
	}
	out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return out;
}

const FIELD_ORDER = /** @type {Position[]} */ (["C", "SS", "CF", "2B", "3B", "RF", "LF", "1B", "DH"]);

/**
 * Set team.lineup / team.lineupPos (batting order 1-9) and team.rotation from the
 * MLB roster. Handles short or odd rosters: missing positions get the best fit,
 * pitchers bat if there are fewer than 9 hitters, relievers start if there are
 * fewer than 5 SP.
 * @param {GameState} state
 * @param {string} teamId
 */
export function autoManage(state, teamId) {
	const team = state.teams.find((t) => t.id === teamId);
	if (!team) throw new Error(`autoManage: no team ${teamId}`);
	return manageTeam(team, mlbRoster(state, teamId));
}

/** @param {Team} team @param {Player[]} roster */
function manageTeam(team, roster) {
	const hitters = roster.filter((p) => p.type === "H");
	const pitchers = roster.filter((p) => p.type === "P");

	// --- rotation ---
	const sps = pitchers.filter((p) => p.role === "SP").sort((a, b) => overall(b) - overall(a) || cmpId(a, b));
	let rotation = sps.slice(0, CONFIG.rotationSize);
	if (rotation.length < CONFIG.rotationSize) {
		const rps = pitchers
			.filter((p) => p.role !== "SP")
			.sort((a, b) => /** @type {any} */ (b.ratings).stamina - /** @type {any} */ (a.ratings).stamina || overall(b) - overall(a) || cmpId(a, b));
		// Leave at least a couple of arms in the pen when possible.
		const take = Math.min(CONFIG.rotationSize - rotation.length, Math.max(0, rps.length - 2));
		rotation = rotation.concat(rps.slice(0, Math.max(take, rotation.length === 0 && rps.length ? 1 : 0)));
	}
	if (rotation.length === 0) {
		// No pitchers at all: the weakest bats take the mound.
		rotation = hitters.slice().sort((a, b) => batValue(a) - batValue(b) || cmpId(a, b)).slice(0, 1);
	}
	team.rotation = rotation.map((p) => p.id);

	// --- lineup ---
	let pool = hitters.slice();
	if (pool.length < 9) {
		const extra = pitchers.filter((p) => !team.rotation.includes(p.id)).concat(pitchers.filter((p) => team.rotation.includes(p.id)));
		pool = pool.concat(extra.slice(0, 9 - pool.length));
	}
	const nSlots = Math.min(9, pool.length);
	const slots = FIELD_ORDER.slice(0, 9);
	/** @type {(Player|null)[]} */
	const assign = new Array(9).fill(null);
	const used = new Set();
	// Greedy by difficulty, then local improvement (swaps and bench subs).
	for (let s = 0; s < 9 && used.size < nSlots; s++) {
		let best = null, bv = -Infinity;
		for (const p of pool) {
			if (used.has(p.id)) continue;
			const v = slotValue(p, slots[s]);
			if (v > bv) { bv = v; best = p; }
		}
		if (best) { assign[s] = best; used.add(best.id); }
	}
	const val = (p, s) => (p ? slotValue(p, slots[s]) : 0);
	for (let pass = 0; pass < 4; pass++) {
		let improved = false;
		for (let i = 0; i < 9; i++) {
			for (let j = i + 1; j < 9; j++) {
				const a = assign[i], b = assign[j];
				if (!a && !b) continue;
				if (val(b, i) + val(a, j) > val(a, i) + val(b, j) + 1e-9) {
					assign[i] = b; assign[j] = a; improved = true;
				}
			}
			for (const p of pool) {
				if (used.has(p.id)) continue;
				if (val(p, i) > val(assign[i], i) + 1e-9) {
					if (assign[i]) used.delete(assign[i].id);
					assign[i] = p; used.add(p.id); improved = true;
				}
			}
		}
		if (!improved) break;
	}
	/** @type {{p:Player, pos:Position}[]} */
	const nine = [];
	for (let s = 0; s < 9; s++) { const p = assign[s]; if (p) nine.push({ p, pos: slots[s] }); }
	// Batting order: best four bats hit 1-4 (leadoff = OBP + speed, cleanup = power), rest by bat value.
	nine.sort((a, b) => batValue(b.p) - batValue(a.p) || cmpId(a.p, b.p));
	const top = nine.slice(0, 4), rest = nine.slice(4);
	const obpS = (x) => 0.55 * batR(x.p).contact + 0.45 * batR(x.p).eye;
	/** @type {{p:Player, pos:Position}[]} */
	const order = [];
	const takeBest = (arr, f) => {
		let bi = 0;
		for (let i = 1; i < arr.length; i++) if (f(arr[i]) > f(arr[bi])) bi = i;
		return arr.splice(bi, 1)[0];
	};
	if (top.length) {
		const lead = takeBest(top, (x) => obpS(x) + 0.35 * batR(x.p).speed - 0.3 * batR(x.p).power);
		const clean = top.length ? takeBest(top, (x) => batR(x.p).power + 0.3 * batR(x.p).contact) : null;
		const third = top.length ? takeBest(top, (x) => batValue(x.p)) : null;
		const second = top.length ? top[0] : null;
		order.push(lead);
		if (second) order.push(second);
		if (third) order.push(third);
		if (clean) order.push(clean);
	}
	for (const x of rest) order.push(x);
	team.lineup = order.map((x) => x.p.id);
	team.lineupPos = order.map((x) => x.pos);
	if (!team.pitcherLog) team.pitcherLog = {};
	return team;
}

/** @param {Player} a @param {Player} b */
function cmpId(a, b) {
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Game sim
// ---------------------------------------------------------------------------

/** log5: combine batter rate b and pitcher rate p against league rate l. */
function log5(b, p, l) {
	const o = ((b / (1 - b)) * (p / (1 - p))) / (l / (1 - l));
	return o / (1 + o);
}

/** @returns {BatLine} */
export function emptyBat() {
	return { g: 0, pa: 0, ab: 0, h: 0, d: 0, t: 0, hr: 0, bb: 0, so: 0, r: 0, rbi: 0, sb: 0, cs: 0 };
}
/** @returns {PitLine} */
export function emptyPit() {
	return { g: 0, gs: 0, outs: 0, h: 0, er: 0, r: 0, bb: 0, so: 0, hr: 0, w: 0, l: 0, sv: 0, bf: 0 };
}

/**
 * Find or create the SeasonStats entry for a player, a year and a team.
 * @param {Player} p @param {number} year @param {string} teamId
 * @returns {SeasonStats}
 */
export function seasonEntry(p, year, teamId) {
	const list = p.stats[year] || (p.stats[year] = []);
	let e = list.find((s) => s.teamId === teamId);
	if (!e) { e = { teamId }; list.push(e); }
	return e;
}

/**
 * @typedef {object} BatterSim
 * @property {Player} p
 * @property {number} k @property {number} bb @property {number} hr @property {number} babip
 * @property {number} dShare @property {number} tShare @property {number} speed
 * @property {BatLine} line
 */

/**
 * @typedef {object} PitcherSim
 * @property {Player} p
 * @property {number} stuff @property {number} control @property {number} stamina
 * @property {number} pitches @property {number} limit @property {boolean} starter
 * @property {number} outs @property {number} runs @property {number} entryLead
 * @property {PitLine} line
 */

/** @param {Player} p @returns {BatterSim} */
function makeBatter(p) {
	const r = batR(p);
	const c = (r.contact - 50) / 10, pw = (r.power - 50) / 10, e = (r.eye - 50) / 10;
	return {
		p,
		k: clamp(SIM.lgK * Math.exp(-SIM.batK * c - SIM.batKeye * e), 0.04, 0.6),
		bb: clamp(SIM.lgBB * Math.exp(SIM.batBB * e), 0.015, 0.3),
		hr: clamp(SIM.lgHR * Math.exp(SIM.batHR * pw + SIM.batHRcontact * c), 0.001, 0.15),
		babip: clamp(SIM.lgBABIP + SIM.babipContact * (r.contact - 50) + SIM.babipSpeed * (r.speed - 50), 0.18, 0.4),
		dShare: clamp(SIM.doubleShare + 0.003 * (r.power - 50) + 0.0015 * (r.speed - 50), 0.08, 0.36),
		tShare: clamp(SIM.tripleShare + 0.0011 * (r.speed - 50), 0.002, 0.06),
		speed: r.speed,
		line: emptyBat(),
	};
}

/** @param {Player} p @param {boolean} starter @param {number} limit @returns {PitcherSim} */
function makePitcher(p, starter, limit) {
	const r = pitR(p);
	return { p, stuff: r.stuff, control: r.control, stamina: r.stamina, pitches: 0, limit, starter, outs: 0, runs: 0, entryLead: 0, line: emptyPit() };
}

/**
 * @typedef {object} Side
 * @property {Team} team
 * @property {BatterSim[]} order
 * @property {number} idx
 * @property {PitcherSim} pit
 * @property {PitcherSim[]} used
 * @property {Player[]} pen     bullpen, best first (index 0 = closer)
 * @property {number} defense   team fielding (20-80)
 * @property {number} catcherDef
 * @property {number} runs
 */

/** @param {Team} team @param {GameState} state */
function rosterValid(team, state) {
	if (!team.lineup || !team.lineup.length || !team.rotation || !team.rotation.length) return false;
	for (const id of team.lineup) { const p = state.players[id]; if (!p || p.teamId !== team.id || p.level !== "MLB") return false; }
	for (const id of team.rotation) { const p = state.players[id]; if (!p || p.teamId !== team.id || p.level !== "MLB") return false; }
	return true;
}

/** Can this reliever go today? */
function rested(team, id, day) {
	const log = team.pitcherLog && team.pitcherLog[id];
	if (!log) return true;
	const gap = day - log.day;
	if (gap <= 0) return gap < 0; // pitched today already (or stale from another season/playoffs keyed higher)
	if (gap === 1) return log.pitches <= 30 && log.streak < 2;
	if (gap === 2) return log.pitches <= 50;
	return true;
}

/**
 * @param {GameState} state @param {Team} team @param {number} day @param {Rng} rng @param {boolean} restDays
 * @returns {Side}
 */
function makeSide(state, team, day, rng, restDays) {
	if (!rosterValid(team, state)) autoManage(state, team.id);
	if (!team.lineup.length) throw new Error(`simGame: ${team.id} has no players`);
	const roster = mlbRoster(state, team.id);
	const posList = team.lineupPos && team.lineupPos.length === team.lineup.length ? team.lineupPos : team.lineup.map(() => /** @type {Position} */ ("DH"));
	const ids = team.lineup.slice();
	// Regular-season rest days: catchers sit ~1 in 7, everyone else ~1 in 25; the best
	// bench fit takes the slot. Always 9 draws so the stream never shifts.
	const bench = roster.filter((p) => p.type === "H" && !ids.includes(p.id));
	for (let i = 0; i < 9; i++) {
		const u = rng.next();
		if (!restDays || i >= ids.length || !bench.length) continue;
		const pos = posList[i];
		if (u >= (pos === "C" ? 0.14 : 0.04)) continue;
		let bi = 0;
		for (let j = 1; j < bench.length; j++) if (slotValue(bench[j], pos) > slotValue(bench[bi], pos)) bi = j;
		ids[i] = bench.splice(bi, 1)[0].id;
	}
	const order = ids.map((id) => makeBatter(state.players[id]));
	let wsum = 0, dsum = 0, catcherDef = 30;
	for (let i = 0; i < order.length; i++) {
		const pos = posList[i];
		if (pos === "DH") continue;
		const f = fieldingAt(order[i].p, pos);
		const w = 0.3 + POS_DIFFICULTY[pos];
		wsum += w; dsum += w * f;
		if (pos === "C") catcherDef = f;
	}
	const defense = wsum ? dsum / wsum : 35;
	const rot = team.rotation;
	const starterId = rot[(team.rotationIndex || 0) % rot.length];
	team.rotationIndex = ((team.rotationIndex || 0) + 1) % rot.length;
	const sp = state.players[starterId];
	const stam = pitR(sp).stamina;
	const limit = 48 + stam * 0.78 + rng.normal(0, 7);
	const pit = makePitcher(sp, true, limit);
	const pen = roster
		.filter((p) => p.type === "P" && !rot.includes(p.id))
		.sort((a, b) => overall(b) - overall(a) || cmpId(a, b));
	return { team, order, idx: 0, pit, used: [pit], pen, defense, catcherDef, runs: 0 };
}

/**
 * @typedef {object} Runner
 * @property {BatterSim} b
 * @property {PitcherSim} resp   pitcher charged if he scores
 * @property {boolean} earned
 */

/**
 * Simulate one game. Writes game.score, and unless opts.record === false,
 * accumulates player season stats (player.stats[year]) and team records.
 * @param {GameState} state
 * @param {Game} game
 * @param {{record?: boolean, rngKey?: string}} [opts]
 * @returns {{home:number, away:number, innings:number}}
 */
export function simGame(state, game, opts = {}) {
	const record = opts.record !== false;
	const rng = stream(state.seed, "game", state.year, opts.rngKey ?? game.day, game.home, game.away);
	const homeT = state.teams.find((t) => t.id === game.home);
	const awayT = state.teams.find((t) => t.id === game.away);
	if (!homeT || !awayT) throw new Error("simGame: unknown team");
	const day = game.day;
	const away = makeSide(state, awayT, day, rng, record);
	const home = makeSide(state, homeT, day, rng, record);

	/** @type {{side: Side|null, w: PitcherSim|null, l: PitcherSim|null}} */
	const dec = { side: null, w: null, l: null };
	let inning = 1;
	let gameOver = false;

	/** lead from `s` perspective */
	const leadOf = (s) => (s === home ? home.runs - away.runs : away.runs - home.runs);

	/** @param {Side} fld @param {Side} bat */
	const choosePitcher = (fld, bat, midInning) => {
		const cur = fld.pit;
		const lead = leadOf(fld);
		const close = lead >= -2 && lead <= 3;
		const saveSit = inning >= 9 && lead > 0 && lead <= 3;
		let pull = false;
		if (cur.starter) {
			if (cur.pitches >= cur.limit) pull = true;
			else if (cur.runs >= 6 || (cur.runs >= 5 && cur.outs < 18) || (cur.runs >= 4 && cur.pitches >= cur.limit * 0.7)) pull = true;
			else if (!midInning && saveSit && cur.pitches >= cur.limit * 0.8) pull = true;
		} else if (midInning) {
			pull = cur.pitches >= cur.limit + 8;
		} else {
			if (cur.pitches >= cur.limit) pull = true;
			else if (cur.outs >= 3 && close && inning >= 7) pull = true;
			else if (saveSit && fld.pen[0] && cur.p !== fld.pen[0]) pull = true;
		}
		if (!pull) return;
		const avail = fld.pen.filter((p) => !fld.used.some((u) => u.p === p) && rested(fld.team, p.id, day));
		if (!avail.length) return; // nobody left: he keeps going
		let next;
		if (saveSit || (inning >= 9 && close && lead >= 0)) next = avail[0];
		else if (close && inning >= 6) {
			// Setup men: best available except the closer when a save may still come.
			next = avail.length > 1 && avail[0] === fld.pen[0] && inning < 9 ? avail[1] : avail[0];
		} else next = avail[avail.length - 1]; // mop-up / long relief
		const stam = pitR(next).stamina;
		const np = makePitcher(next, false, 12 + stam * 0.55 + rng.normal(0, 4));
		np.entryLead = lead;
		fld.used.push(np);
		fld.pit = np;
	};

	/** @param {Side} bat @param {Side} fld @param {boolean} bottom */
	const playHalf = (bat, fld, bottom) => {
		let outs = 0, errs = 0;
		/** @type {(Runner|null)[]} */
		const bases = [null, null, null];
		choosePitcher(fld, bat, false);
		if (inning >= 10) {
			// Extra innings: automatic runner on second (unearned).
			const prev = bat.order[(bat.idx + bat.order.length - 1) % bat.order.length];
			bases[1] = { b: prev, resp: fld.pit, earned: false };
		}

		/** @param {Runner} rn @param {boolean} rbi @param {BatterSim|null} batter */
		const score = (rn, rbi, batter) => {
			const prevLead = leadOf(bat);
			bat.runs++;
			rn.b.line.r++;
			if (rbi && batter) batter.line.rbi++;
			rn.resp.line.r++;
			rn.resp.runs++;
			if (rn.earned && outs + errs < 3) rn.resp.line.er++;
			const nowLead = leadOf(bat);
			if (prevLead <= 0 && nowLead > 0) {
				dec.side = bat; dec.w = bat.pit; dec.l = rn.resp;
			}
			if (bottom && inning >= 9 && home.runs > away.runs) gameOver = true;
		};

		while (outs < 3 && !gameOver) {
			const pit = fld.pit;
			// --- steals ---
			const r1 = bases[0];
			if (r1 && !bases[1] && r1.b.speed >= 55) {
				const att = (r1.b.speed - 51) * 0.011;
				if (rng.next() < att) {
					const succ = clamp(0.58 + (r1.b.speed - 50) * 0.011 - (fld.catcherDef - 50) * 0.006, 0.4, 0.93);
					if (rng.next() < succ) { r1.b.line.sb++; bases[1] = r1; bases[0] = null; }
					else { r1.b.line.cs++; bases[0] = null; outs++; pit.outs++; pit.line.outs++; if (outs >= 3) break; }
				}
			} else if (bases[1] && !bases[2] && bases[1].b.speed >= 68 && outs < 2) {
				const r2 = bases[1];
				if (rng.next() < (r2.b.speed - 65) * 0.003) {
					const succ = clamp(0.62 + (r2.b.speed - 50) * 0.01 - (fld.catcherDef - 50) * 0.006, 0.4, 0.92);
					if (rng.next() < succ) { r2.b.line.sb++; bases[2] = r2; bases[1] = null; }
					else { r2.b.line.cs++; bases[1] = null; outs++; pit.outs++; pit.line.outs++; if (outs >= 3) break; }
				}
			}

			const b = bat.order[bat.idx];
			bat.idx = (bat.idx + 1) % bat.order.length;
			// Fatigue: past ~85% of his limit a pitcher loses stuff and control.
			const over = pit.pitches - pit.limit * 0.85;
			const fat = over > 0 ? over * 0.45 : 0;
			const st = (pit.stuff - fat - 50) / 10, ct = (pit.control - fat - 50) / 10;
			const pK = clamp(SIM.lgK * Math.exp(SIM.pitK * st), 0.04, 0.6);
			const pBB = clamp(SIM.lgBB * Math.exp(-SIM.pitBB * ct), 0.015, 0.3);
			const pHR = clamp(SIM.lgHR * Math.exp(-SIM.pitHR * st - SIM.pitHRcontrol * ct), 0.001, 0.15);
			const k = log5(b.k, pK, SIM.lgK);
			const bb = log5(b.bb, pBB, SIM.lgBB);
			const hr = log5(b.hr, pHR, SIM.lgHR);
			const pBabip = SIM.lgBABIP - SIM.babipStuff * (pit.stuff - fat - 50) - SIM.babipDefense * (fld.defense - 50);
			const babip = log5(b.babip, clamp(pBabip, 0.2, 0.4), SIM.lgBABIP);

			b.line.pa++;
			pit.line.bf++;
			const u = rng.next();
			if (u < k) {
				b.line.ab++; b.line.so++; pit.line.so++;
				outs++; pit.outs++; pit.line.outs++;
				pit.pitches += 4 + rng.int(0, 2);
			} else if (u < k + bb) {
				b.line.bb++; pit.line.bb++;
				pit.pitches += 5 + rng.int(0, 2);
				const nr = { b, resp: pit, earned: true };
				if (bases[0]) {
					if (bases[1]) { if (bases[2]) score(bases[2], true, b); bases[2] = bases[1]; }
					bases[1] = bases[0];
				}
				bases[0] = nr;
			} else if (u < k + bb + hr) {
				b.line.ab++; b.line.h++; b.line.hr++; pit.line.h++; pit.line.hr++;
				pit.pitches += 3 + rng.int(0, 2);
				for (let i = 2; i >= 0; i--) { const rn = bases[i]; if (rn) { bases[i] = null; score(rn, true, b); } }
				score({ b, resp: pit, earned: true }, true, b);
			} else {
				pit.pitches += 2 + rng.int(0, 3);
				const nr = { b, resp: pit, earned: true };
				const spd = (rr) => (rr.b.speed - 50) / 100;
				if (rng.next() < babip) {
					b.line.ab++; b.line.h++; pit.line.h++;
					const hu = rng.next();
					if (hu < b.tShare) {
						b.line.t++;
						for (let i = 2; i >= 0; i--) { const rn = bases[i]; if (rn) { bases[i] = null; score(rn, true, b); } }
						bases[2] = nr;
					} else if (hu < b.tShare + b.dShare) {
						b.line.d++;
						if (bases[2]) { score(bases[2], true, b); bases[2] = null; }
						if (bases[1]) { score(bases[1], true, b); bases[1] = null; }
						if (bases[0]) {
							const r = bases[0]; bases[0] = null;
							if (rng.next() < 0.42 + spd(r) * 1.5 + (outs === 2 ? 0.15 : 0)) score(r, true, b);
							else bases[2] = r;
						}
						bases[1] = nr;
					} else {
						if (bases[2]) { score(bases[2], true, b); bases[2] = null; }
						if (bases[1]) {
							const r = bases[1]; bases[1] = null;
							if (rng.next() < 0.58 + spd(r) * 1.5 + (outs === 2 ? 0.2 : 0)) score(r, true, b);
							else bases[2] = r;
						}
						if (bases[0]) {
							const r = bases[0]; bases[0] = null;
							if (!bases[2] && rng.next() < 0.27 + spd(r) * 1.2 + (outs === 2 ? 0.08 : 0)) bases[2] = r;
							else bases[1] = r;
						}
						bases[0] = nr;
					}
				} else if (rng.next() < SIM.errorRate * Math.exp(-0.3 * (fld.defense - 50) / 10)) {
					// Error: batter reaches, everyone moves up one; runs after this are unearned.
					b.line.ab++;
					errs++;
					nr.earned = false;
					if (bases[2]) { score(bases[2], false, null); bases[2] = null; }
					if (bases[1]) { bases[2] = bases[1]; bases[1] = null; }
					if (bases[0]) { bases[1] = bases[0]; }
					bases[0] = nr;
				} else {
					// Out in play: ground ball 45%, fly 35%, liner/pop 20%.
					const t = rng.next();
					if (t < 0.45) {
						b.line.ab++;
						if (bases[0] && outs < 2 && rng.next() < 0.5 - (b.speed - 50) * 0.008) {
							// Double play.
							bases[0] = null;
							outs += 2; pit.outs += 2; pit.line.outs += 2;
							if (outs < 3) {
								if (bases[2]) { score(bases[2], false, null); bases[2] = null; }
								if (bases[1]) { bases[2] = bases[1]; bases[1] = null; }
							}
						} else {
							outs++; pit.outs++; pit.line.outs++;
							if (outs < 3) {
								if (bases[2] && (bases[0] && bases[1] ? false : rng.next() < 0.5 + spd(bases[2]))) { score(bases[2], true, b); bases[2] = null; }
								if (bases[1] && !bases[2] && rng.next() < 0.55) { bases[2] = bases[1]; bases[1] = null; }
								if (bases[0]) {
									// Fielder's choice-ish: lead runner forced up, batter retired.
									if (!bases[1]) { bases[1] = bases[0]; bases[0] = null; }
									else if (!bases[2]) { bases[2] = bases[1]; bases[1] = bases[0]; bases[0] = null; }
								}
							}
						}
					} else if (t < 0.8) {
						outs++; pit.outs++; pit.line.outs++;
						if (outs < 3 && bases[2] && rng.next() < 0.62 + spd(bases[2]) * 1.5) {
							// Sacrifice fly: not an at-bat.
							score(bases[2], true, b); bases[2] = null;
						} else b.line.ab++;
						if (outs < 3 && bases[1] && !bases[2] && rng.next() < 0.3 + spd(bases[1])) { bases[2] = bases[1]; bases[1] = null; }
					} else {
						b.line.ab++;
						outs++; pit.outs++; pit.line.outs++;
					}
				}
			}
			if (!gameOver && outs < 3) choosePitcher(fld, bat, true);
		}
	};

	while (!gameOver) {
		playHalf(away, home, false);
		if (inning >= 9 && home.runs > away.runs) break;
		playHalf(home, away, true);
		if (gameOver) break;
		if (inning >= 9 && home.runs !== away.runs) break;
		inning++;
	}

	const winner = home.runs > away.runs ? home : away;
	const loser = winner === home ? away : home;
	game.score = { home: home.runs, away: away.runs };

	if (record) {
		// Decisions.
		let w = dec.side === winner ? dec.w : winner.used[0];
		const starter = winner.used[0];
		if (w === starter && starter.outs < 15 && winner.used.length > 1) {
			// Starter didn't go five: the most effective reliever (most outs, fewest runs) gets it.
			const rel = winner.used.slice(1);
			w = rel.reduce((a, b) => (b.outs - b.runs * 3 > a.outs - a.runs * 3 ? b : a), rel[0]);
		}
		const l = dec.side === winner && dec.l ? dec.l : loser.used[0];
		w.line.w++;
		l.line.l++;
		const fin = winner.pit;
		if (fin !== w && !fin.starter && fin.entryLead > 0 && (fin.entryLead <= 3 || fin.outs >= 9)) fin.line.sv++;

		const year = state.year;
		for (const s of [home, away]) {
			const opp = s === home ? away : home;
			s.team.record.rs += s.runs;
			s.team.record.ra += opp.runs;
			if (s === winner) s.team.record.wins++; else s.team.record.losses++;
			for (const b of s.order) {
				b.line.g = 1;
				const e = seasonEntry(b.p, year, s.team.id);
				addLine(e.bat || (e.bat = emptyBat()), b.line);
			}
			for (let i = 0; i < s.used.length; i++) {
				const ps = s.used[i];
				ps.line.g = 1;
				ps.line.gs = i === 0 ? 1 : 0;
				const e = seasonEntry(ps.p, year, s.team.id);
				addLine(e.pit || (e.pit = emptyPit()), ps.line);
			}
		}
	}
	// Bullpen fatigue log (also in playoffs).
	for (const s of [home, away]) {
		const log = s.team.pitcherLog || (s.team.pitcherLog = {});
		for (const ps of s.used) {
			const prev = log[ps.p.id];
			const streak = prev && day - prev.day === 1 ? prev.streak + 1 : 1;
			log[ps.p.id] = { day, pitches: Math.round(ps.pitches), streak };
		}
	}
	return { home: home.runs, away: away.runs, innings: inning };
}

/** @param {any} into @param {any} from */
function addLine(into, from) {
	for (const k in from) into[k] = (into[k] || 0) + from[k];
}

// ---------------------------------------------------------------------------
// Season driver
// ---------------------------------------------------------------------------

/** Index of the first game on or after `day` (schedule sorted by day). */
function firstGameOn(schedule, day) {
	let lo = 0, hi = schedule.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (schedule[mid].day < day) lo = mid + 1; else hi = mid;
	}
	return lo;
}

/**
 * Sim `n` regular-season days from state.day (stops at the end of the schedule).
 * Re-runs autoManage for every club before each day.
 * @param {GameState} state
 * @param {number} n
 * @returns {number} days simmed
 */
export function simDays(state, n) {
	if (!state.schedule.length) buildSchedule(state);
	const last = seasonDays(state);
	let done = 0;
	while (done < n && state.day < last) {
		for (const t of state.teams) autoManage(state, t.id);
		let i = firstGameOn(state.schedule, state.day);
		for (; i < state.schedule.length && state.schedule[i].day === state.day; i++) {
			const g = state.schedule[i];
			if (!g.score) simGame(state, g);
		}
		state.day++;
		done++;
	}
	return done;
}

/**
 * Sim until state.day === day (exclusive: games on `day` are not played).
 * @param {GameState} state @param {number} day
 */
export function simToDay(state, day) {
	return simDays(state, Math.max(0, day - state.day));
}

/** Sim the rest of the regular season. @param {GameState} state */
export function simToEnd(state) {
	if (!state.schedule.length) buildSchedule(state);
	return simDays(state, seasonDays(state));
}

/**
 * @typedef {object} StandingRow
 * @property {string} teamId
 * @property {number} wins
 * @property {number} losses
 * @property {number} rs
 * @property {number} ra
 * @property {number} pct
 * @property {number} gb
 */

/**
 * Standings, best first: win pct, then run differential, then runs scored, then id.
 * @param {GameState} state
 * @returns {StandingRow[]}
 */
export function standings(state) {
	const rows = state.teams.map((t) => {
		const { wins, losses, rs, ra } = t.record;
		const gp = wins + losses;
		return { teamId: t.id, wins, losses, rs, ra, pct: gp ? wins / gp : 0, gb: 0 };
	});
	rows.sort((a, b) => b.pct - a.pct || b.rs - b.ra - (a.rs - a.ra) || b.rs - a.rs || (a.teamId < b.teamId ? -1 : 1));
	const top = rows[0];
	for (const r of rows) r.gb = top ? (top.wins - r.wins + (r.losses - top.losses)) / 2 : 0;
	return rows;
}

// ---------------------------------------------------------------------------
// Playoffs
// ---------------------------------------------------------------------------

/**
 * @typedef {object} Series
 * @property {"semi"|"final"} round
 * @property {string} high   better seed (home field)
 * @property {string} low
 * @property {number} bestOf
 * @property {Object<string, number>} wins
 * @property {{home:string, away:string, score:{home:number, away:number}}[]} games
 * @property {string|null} winner
 */

/**
 * @typedef {object} Playoffs
 * @property {number} year
 * @property {string[]} seeds
 * @property {Series[]} series
 * @property {string|null} champion
 * @property {string|null} runnerUp
 */

/** @returns {Series} */
function newSeries(round, high, low, bestOf) {
	return { round, high, low, bestOf, wins: { [high]: 0, [low]: 0 }, games: [], winner: null };
}

/**
 * Seed the top CONFIG.playoffTeams clubs: 1v4, 2v3 (best of CONFIG.semiBestOf).
 * @param {GameState} state
 * @returns {Playoffs}
 */
export function startPlayoffs(state) {
	const seeds = standings(state).slice(0, CONFIG.playoffTeams).map((r) => r.teamId);
	/** @type {Playoffs} */
	const po = {
		year: state.year,
		seeds,
		series: [newSeries("semi", seeds[0], seeds[3], CONFIG.semiBestOf), newSeries("semi", seeds[1], seeds[2], CONFIG.semiBestOf)],
		champion: null,
		runnerUp: null,
	};
	state.playoffs = po;
	return po;
}

/** Home team for game index g (0-based): 2-2-1 / 2-3-2 formats. @param {Series} s @param {number} g */
function seriesHome(s, g) {
	const highHome = s.bestOf === 7 ? [0, 1, 5, 6] : s.bestOf === 5 ? [0, 1, 4] : null;
	if (highHome) return highHome.includes(g) ? s.high : s.low;
	return g % 2 === 0 ? s.high : s.low;
}

/**
 * Play one game of a series. Playoff games don't count toward season stats.
 * @param {GameState} state @param {Series} s @param {number} seriesIdx
 */
function playSeriesGame(state, s, seriesIdx) {
	const need = Math.ceil(s.bestOf / 2);
	const g = s.games.length;
	const home = seriesHome(s, g);
	const away = home === s.high ? s.low : s.high;
	autoManage(state, home);
	autoManage(state, away);
	const pday = 1000 + (s.round === "final" ? 10 : 0) + g; // keeps bullpen rest logic monotone
	/** @type {Game} */
	const game = { day: pday, home, away, score: null };
	simGame(state, game, { record: false, rngKey: `po-${s.round}-${seriesIdx}-${g}` });
	const sc = /** @type {{home:number, away:number}} */ (game.score);
	s.games.push({ home, away, score: sc });
	const w = sc.home > sc.away ? home : away;
	s.wins[w]++;
	if (s.wins[w] >= need) s.winner = w;
}

/**
 * Sim the playoffs to completion (starting them if needed). Sets
 * state.playoffs.champion / runnerUp.
 * @param {GameState} state
 * @returns {{champion:string, runnerUp:string}}
 */
export function simPlayoffs(state) {
	/** @type {Playoffs} */
	let po = state.playoffs;
	if (!po || po.year !== state.year) po = startPlayoffs(state);
	const semis = po.series.filter((s) => s.round === "semi");
	// Alternate games across the semis so pitcher rest is symmetric.
	while (semis.some((s) => !s.winner)) {
		semis.forEach((s, i) => { if (!s.winner) playSeriesGame(state, s, i); });
	}
	let fin = po.series.find((s) => s.round === "final");
	if (!fin) {
		const a = /** @type {string} */ (semis[0].winner), b = /** @type {string} */ (semis[1].winner);
		const ia = po.seeds.indexOf(a), ib = po.seeds.indexOf(b);
		fin = ia < ib ? newSeries("final", a, b, CONFIG.finalBestOf) : newSeries("final", b, a, CONFIG.finalBestOf);
		po.series.push(fin);
	}
	while (!fin.winner) playSeriesGame(state, fin, 0);
	po.champion = fin.winner;
	po.runnerUp = fin.winner === fin.high ? fin.low : fin.high;
	return { champion: po.champion, runnerUp: po.runnerUp };
}
