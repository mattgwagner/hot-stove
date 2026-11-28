// @ts-check
// Draft class generation, the user's scouting view (fog), and the draft itself.
//
// state.draft (owned here):
//   { year, classIds, order: teamId per pick, picks: [{round, pick, overall, teamId, playerId|null}], current, done }
// Lifecycle: generateDraftClass at the start of the season (the class is visible
// all year) -> startDraft after the playoffs -> makePick / aiPick / simDraftToUser
// -> finishDraft (contracts, farm placement, best undrafted become free agents).
import { CONFIG } from "./config.js";
import { stream, clamp } from "./rng.js";
import { makePlayer, talentDraw, overall, ratingKeys, fullName, posLabel } from "./players.js";
import { logMove, addNews, getTeam, release, lastStandings, farmValue, contractYear, orgPlayers } from "./contracts.js";

/** @typedef {import("./types.js").GameState} GameState */
/** @typedef {import("./types.js").Player} Player */
/** @typedef {{lo:number, hi:number}} Range */
/**
 * @typedef {object} ScoutView
 * @property {Object<string, Range>} ratings
 * @property {Object<string, Range>} potential
 * @property {Range} overall
 * @property {Range} potentialOverall
 * @property {boolean} currentFogged
 */
/**
 * @typedef {object} DraftState
 * @property {number} year
 * @property {string[]} classIds
 * @property {string[]} order
 * @property {{round:number, pick:number, overall:number, teamId:string, playerId:string|null}[]} picks
 * @property {number} current
 * @property {boolean} done
 */

/**
 * Draft talent (target potential overall). Every class has `headliners` prospects
 * drawn around headMean (the few you dream on: most of them carry 70ish
 * ceilings, and development decides who gets there); the rest are mostly modest
 * ceilings with a thin right tail. The rest's mean is set so the whole class
 * averages `mean`.
 */
export const DRAFT_TALENT = { mean: 45.3, headliners: 3, headMean: 70, headSd: 3, sd: 5.5, tail: [{ rate: 0.06, lift: 18, sd: 4 }] };

/**
 * Generate (once) the draft class for `year` (default state.year): 18-22 year
 * olds, mostly modest ceilings with a few real stars, raw current ratings.
 * Seeded by (seed, year, "draft").
 * @param {GameState} state
 * @param {number} [year]
 * @returns {string[]} prospect ids
 */
export function generateDraftClass(state, year = state.year) {
	if (state.draft && state.draft.year === year && state.draft.classIds?.length) return state.draft.classIds;
	const rng = stream(state.seed, year, "draft");
	const ids = [];
	const T = DRAFT_TALENT, n = CONFIG.draftClassSize;
	const heads = new Set(rng.shuffle([...Array(n).keys()]).slice(0, T.headliners));
	const restMean = (n * T.mean - T.headliners * T.headMean) / (n - T.headliners);
	for (let i = 0; i < n; i++) {
		const age = rng.int(18, 22);
		const draw = talentDraw(rng, restMean, T.sd, T.tail);
		const head = rng.normal(T.headMean, T.headSd);
		const quality = clamp(heads.has(i) ? head : draw, 30, 84);
		const readiness = clamp(0.3 + (age - 18) * 0.07 + rng.normal(0, 0.05), 0.2, 0.7);
		const p = makePlayer(rng, { id: `p${state.nextPlayerId++}`, age, type: rng.chance(0.5) ? "H" : "P", quality, readiness });
		p.volatility = Math.round(clamp(p.volatility * 1.15, 0.4, 2.2) * 100) / 100;
		p.prospect = true;
		state.players[p.id] = p;
		ids.push(p.id);
	}
	/** @type {DraftState} */
	const d = { year, classIds: ids, order: [], picks: [], current: 0, done: false };
	state.draft = d;
	return ids;
}

// ---------------------------------------------------------------- scouting fog

/** Half-widths by scout level 0..4. */
const HW = {
	prospectCur: [10, 8, 6, 5, 4],
	prospectPot: [14, 11, 9, 7, 5],
	otherCur: [8, 6, 5, 4, 3], // non-MLB, non-org players (other farms, unproven FAs)
	otherPot: [12, 10, 8, 6, 4],
	ownPot: [8, 6, 5, 4, 3],
};

/**
 * Whether the user sees a player's ratings ("ratings") or potential as a range.
 * Current ratings are exact for the user's org, any MLB player, and free agents
 * with MLB service. Potential is always a range (narrower for the user's org).
 * @param {GameState} state
 * @param {Player} p
 * @param {"ratings"|"potential"} [which]
 */
export function isFogged(state, p, which = "potential") {
	if (p.retired) return false;
	if (which === "potential") return true;
	if (p.prospect) return true;
	if (p.teamId === state.userTeamId) return false;
	if (p.level === "MLB") return false;
	if (!p.teamId && p.service > 0) return false;
	return true;
}

/**
 * @param {number} truth
 * @param {number} hw  half-width
 * @param {import("./rng.js").Rng} rng
 * @returns {Range}
 */
function fogRange(truth, hw, rng) {
	const w = 2 * hw;
	const off = Math.round(rng.range(0.1, 0.9) * w); // truth sits inside, not always centered
	let lo = truth - off, hi = lo + w;
	if (lo < CONFIG.ratingMin) { hi += CONFIG.ratingMin - lo; lo = CONFIG.ratingMin; }
	if (hi > CONFIG.ratingMax) { lo -= hi - CONFIG.ratingMax; hi = CONFIG.ratingMax; }
	return { lo: Math.max(CONFIG.ratingMin, lo), hi };
}

/**
 * The user's view of a player: a {lo, hi} range per rating and per potential
 * rating, plus overall ranges. Deterministic per (seed, player id, scout level);
 * the true value sits inside each range.
 * @param {GameState} state
 * @param {Player} p
 * @returns {ScoutView}
 */
export function scoutView(state, p) {
	const user = state.teams.find((t) => t.id === state.userTeamId);
	const lvl = clamp(user ? user.scoutLevel : CONFIG.startingScoutLevel, 0, 4);
	const curFog = isFogged(state, p, "ratings");
	const potFog = isFogged(state, p, "potential");
	const own = p.teamId === state.userTeamId && !p.prospect;
	const hwCur = p.prospect ? HW.prospectCur[lvl] : HW.otherCur[lvl];
	const hwPot = p.prospect ? HW.prospectPot[lvl] : own ? HW.ownPot[lvl] : HW.otherPot[lvl];
	const rng = stream(state.seed, "scout", p.id, lvl);
	/** @type {Object<string, Range>} */
	const ratings = {};
	/** @type {Object<string, Range>} */
	const potential = {};
	const r = /** @type {any} */ (p.ratings), pt = /** @type {any} */ (p.potential);
	for (const k of ratingKeys(p)) {
		// Always draw both so the ranges don't depend on which parts are fogged.
		const a = fogRange(r[k], hwCur, rng);
		const b = fogRange(pt[k], hwPot, rng);
		ratings[k] = curFog ? a : { lo: r[k], hi: r[k] };
		potential[k] = potFog ? b : { lo: pt[k], hi: pt[k] };
		// A ceiling below what he already shows is not a range anyone would publish.
		if (potential[k].lo < ratings[k].lo) potential[k].lo = ratings[k].lo;
		if (potential[k].hi < ratings[k].hi) potential[k].hi = Math.max(potential[k].lo, ratings[k].hi, pt[k]);
	}
	const ovr = (/** @type {Object<string, Range>} */ src, /** @type {"lo"|"hi"} */ end) => {
		/** @type {any} */
		const rt = {};
		for (const k of ratingKeys(p)) rt[k] = src[k][end];
		return overall(/** @type {Player} */ ({ ...p, ratings: rt }));
	};
	return {
		ratings,
		potential,
		overall: { lo: ovr(ratings, "lo"), hi: ovr(ratings, "hi") },
		potentialOverall: { lo: ovr(potential, "lo"), hi: ovr(potential, "hi") },
		currentFogged: curFog,
	};
}

// ---------------------------------------------------------------- the draft

/** @param {GameState} state @returns {DraftState} */
const draftState = (state) => /** @type {DraftState} */ (state.draft);

/**
 * Set the draft order: reverse of final regular-season standings (playoffs
 * ignored), same order every round, CONFIG.draftRounds rounds.
 * @param {GameState} state
 */
export function startDraft(state) {
	if (!state.draft || state.draft.year !== state.year) generateDraftClass(state);
	const d = draftState(state);
	const order = lastStandings(state).map((r) => r.teamId).reverse();
	d.order = order;
	d.picks = [];
	for (let round = 1; round <= CONFIG.draftRounds; round++)
		order.forEach((teamId, i) => d.picks.push({ round, pick: i + 1, overall: d.picks.length + 1, teamId, playerId: null }));
	d.current = 0;
	d.done = false;
	addNews(state, `The ${d.year} draft is underway; ${getTeam(state, order[0]).city} pick first`);
	return d;
}

/** @param {GameState} state @returns {{teamId:string, round:number, pick:number, overall:number}|null} */
export function onTheClock(state) {
	const d = draftState(state);
	if (!d || d.done || !d.picks.length || d.current >= d.picks.length) return null;
	const { teamId, round, pick, overall } = d.picks[d.current];
	return { teamId, round, pick, overall };
}

/** Undrafted prospects in the current class. @param {GameState} state */
export function availableProspects(state) {
	const d = draftState(state);
	if (!d) return [];
	return d.classIds.map((id) => state.players[id]).filter((p) => p && p.prospect && !p.teamId);
}

/**
 * @param {GameState} state
 * @param {string} teamId
 * @param {string} playerId
 * @returns {{ok:boolean, error?:string}}
 */
export function makePick(state, teamId, playerId) {
	const clock = onTheClock(state);
	if (!clock) return { ok: false, error: "The draft is over." };
	if (clock.teamId !== teamId) return { ok: false, error: `${getTeam(state, clock.teamId).city} are on the clock.` };
	const p = state.players[playerId];
	const d = draftState(state);
	if (!p || !p.prospect || p.teamId || !d.classIds.includes(playerId)) return { ok: false, error: "That player isn't available." };
	p.prospect = false;
	p.teamId = teamId;
	p.level = null; // placed on the farm in finishDraft
	p.drafted = { year: d.year, round: clock.round, pick: clock.pick, teamId };
	d.picks[d.current].playerId = playerId;
	d.current++;
	logMove(state, "draft", `${getTeam(state, teamId).city} draft ${fullName(p)} (${posLabel(p)}, ${p.age}) — round ${clock.round}, pick ${clock.pick}`, [teamId], [p.id]);
	if (d.current >= d.picks.length) d.done = true;
	return { ok: true };
}

/**
 * The team on the clock picks by its noisy view of value: mostly upside, some
 * current ability, youth, a nudge toward the side (H/P) its org is thin on.
 * Noise per (seed, year, team, player) means AI boards disagree, so good players
 * sometimes slide.
 * @param {GameState} state
 * @returns {string|null} player id picked
 */
export function aiPick(state) {
	const clock = onTheClock(state);
	if (!clock) return null;
	const d = draftState(state);
	const org = orgPlayers(state, clock.teamId);
	const drafted = d.picks.filter((pk) => pk.teamId === clock.teamId && pk.playerId).map((pk) => state.players[pk.playerId]);
	const nP = [...org, ...drafted].filter((p) => p.type === "P").length;
	const nH = org.length + drafted.length - nP;
	let best = null, bestScore = -Infinity;
	for (const p of availableProspects(state)) {
		const noise = stream(state.seed, "draftview", d.year, clock.teamId, p.id).normal(0, 3.5);
		const need = p.type === "P" ? (nP < nH ? 1.5 : 0) : nH < nP ? 1.5 : 0;
		const score = 0.7 * overall(p, "potential") + 0.3 * overall(p) + (22 - p.age) * 0.4 + need + noise;
		if (score > bestScore || (score === bestScore && best && p.id < best.id)) { best = p; bestScore = score; }
	}
	if (!best) {
		// Class exhausted: pass the remaining picks.
		d.current = d.picks.length;
		d.done = true;
		return null;
	}
	makePick(state, clock.teamId, best.id);
	return best.id;
}

/** AI picks until the user is on the clock or the draft ends. @param {GameState} state @returns {number} picks made */
export function simDraftToUser(state) {
	let n = 0;
	for (let c = onTheClock(state); c && c.teamId !== state.userTeamId; c = onTheClock(state)) {
		if (!aiPick(state)) break;
		n++;
	}
	return n;
}

/** Undrafted free agents kept per club after each draft. */
const UDFA_PER_TEAM = 2;

/**
 * Close the draft: any remaining picks (the user's included) are auto-picked;
 * draftees get 1-yr minimum contracts and go to the farm, and a club with a full
 * farm releases its least promising farm player for each. The best undrafted
 * prospects (up to UDFA_PER_TEAM per club) become free agents, so clubs can
 * fill thin farms in the preseason; the rest are removed from the game.
 * @param {GameState} state
 */
export function finishDraft(state) {
	const d = draftState(state);
	while (onTheClock(state)) if (!aiPick(state)) break;
	const yr = contractYear(state);
	const draftees = d.picks.filter((pk) => pk.playerId).map((pk) => state.players[pk.playerId]);
	for (const p of draftees) {
		if (p.level) continue;
		const farm = orgPlayers(state, p.teamId).filter((q) => q.level === "FARM");
		if (farm.length >= CONFIG.farmMax) {
			const worst = farm.filter((q) => !(q.drafted && q.drafted.year === d.year)).sort((a, b) => farmValue(a) - farmValue(b))[0];
			if (worst) release(state, worst.id);
		}
		p.level = "FARM";
		p.contract = { salary: CONFIG.minSalary, years: 1, kind: "min", signedYear: yr };
	}
	const undrafted = d.classIds.map((id) => state.players[id]).filter((p) => p && p.prospect)
		.sort((a, b) => overall(b, "potential") - overall(a, "potential") || (a.id < b.id ? -1 : 1));
	undrafted.forEach((p, i) => {
		if (i < UDFA_PER_TEAM * state.teams.length) delete p.prospect;
		else delete state.players[p.id];
	});
	d.classIds = d.classIds.filter((id) => state.players[id]?.drafted?.year === d.year);
	d.done = true;
	addNews(state, `The ${d.year} draft is complete`);
}
