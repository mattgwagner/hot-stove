// @ts-check
// The yearly phase machine. Every UI "advance" button calls one of these; the
// engine modules never change state.phase themselves.
//
//   preseason -> regular -> playoffs -> draft -> offseason -> freeagency -> preseason (year+1)
//
// state.year stays on the finished season from playoffs through free agency and
// is bumped when the next preseason opens (contracts.js and value.js rely on it).
import { CONFIG } from "./config.js";
import { generateLeague } from "./league.js";
import { buildSchedule, simDays, simToDay, isRegularSeasonOver, tradeDeadlineDay, startPlayoffs, simPlayoffs, standings, autoManage } from "./sim.js";
import { computeSeasonWar, awards } from "./stats.js";
import { generateDraftClass, startDraft, simDraftToUser, finishDraft, onTheClock } from "./draft.js";
import { ageAndDevelop, retirements } from "./develop.js";
import { setBudgets, offseasonContracts, startFreeAgency, runFaRound, finishFreeAgency, aiFillRosters, rosterProblems, addNews, faOpen } from "./contracts.js";

/** @typedef {import("./types.js").GameState} GameState */

export const SAVE_KEY = "hot-stove";
const MAX_TRANSACTIONS = 1500;
const MAX_NEWS = 200;

/**
 * @param {string} seed
 * @param {string} userTeamId
 * @returns {GameState}
 */
export function newGame(seed, userTeamId) {
	const state = generateLeague(seed, userTeamId);
	generateDraftClass(state);
	aiFillRosters(state);
	buildSchedule(state);
	for (const t of state.teams) autoManage(state, t.id);
	addNews(state, `Welcome to the front office. Opening Day ${state.year} is waiting.`);
	return state;
}

/** Why the user can't advance right now (empty = good to go). @param {GameState} state */
export function blockers(state) {
	if (state.phase === "preseason" || state.phase === "regular") return rosterProblems(state, state.userTeamId);
	if (state.phase === "draft") {
		const c = onTheClock(state);
		if (c && c.teamId === state.userTeamId) return [];
	}
	return [];
}

/** Fill the user's roster the way an AI club would (button in preseason/regular). @param {GameState} state */
export function autoFillUser(state) {
	return aiFillRosters(state, { includeUser: true });
}

/** @param {GameState} state */
export function startSeason(state) {
	assertPhase(state, "preseason");
	if (blockers(state).length) return { ok: false, error: blockers(state).join(" ") };
	if (!state.schedule.length) buildSchedule(state);
	state.phase = "regular";
	addNews(state, `Play ball: the ${state.year} season is underway`);
	return { ok: true };
}

/**
 * Sim `days` regular-season days (stops at the deadline if crossing it, so the
 * user gets a last look), then rolls into the playoffs when the season ends.
 * @param {GameState} state
 * @param {number|"deadline"|"end"} howFar
 */
export function sim(state, howFar) {
	assertPhase(state, "regular");
	if (blockers(state).length) return { ok: false, error: blockers(state).join(" ") };
	const deadline = tradeDeadlineDay(state);
	if (howFar === "deadline") simToDay(state, deadline + 1);
	else if (howFar === "end") simDays(state, 1e6);
	else {
		const target = state.day + howFar;
		if (state.day <= deadline && target > deadline + 1) simToDay(state, deadline + 1);
		else simToDay(state, target);
	}
	if (state.day === deadline + 1) addNews(state, "The trade deadline has passed");
	if (isRegularSeasonOver(state)) endRegularSeason(state);
	trim(state);
	return { ok: true };
}

/** @param {GameState} state */
function endRegularSeason(state) {
	computeSeasonWar(state, state.year);
	state.phase = "playoffs";
	startPlayoffs(state);
	const top = standings(state).slice(0, CONFIG.playoffTeams).map((r) => r.teamId);
	addNews(state, `Regular season over. Playoff field: ${top.join(", ")}`);
}

/** Play the whole postseason, record history and awards, open the draft. @param {GameState} state */
export function playPlayoffs(state) {
	assertPhase(state, "playoffs");
	const { champion, runnerUp } = simPlayoffs(state);
	const aw = awards(state, state.year);
	state.history.push({
		year: state.year,
		standings: standings(state).map((r) => ({ teamId: r.teamId, wins: r.wins, losses: r.losses })),
		champion,
		runnerUp,
		awards: { mvp: aw?.mvp ?? null, cy: aw?.cy ?? null, roy: aw?.roy ?? null },
	});
	const team = state.teams.find((t) => t.id === champion);
	addNews(state, `${team.city} ${team.name} win the ${state.year} championship over ${runnerUp}`);
	state.phase = "draft";
	startDraft(state);
	simDraftToUser(state);
	return { ok: true, champion, runnerUp };
}

/** After the user's pick (draft.makePick), run the AI up to the user's next pick. @param {GameState} state */
export function draftContinue(state) {
	assertPhase(state, "draft");
	simDraftToUser(state);
}

/** Close the draft (auto-picks for anyone left, the user included), then run the offseason. @param {GameState} state */
export function finishDraftPhase(state) {
	assertPhase(state, "draft");
	finishDraft(state);
	state.phase = "offseason";
	const dev = ageAndDevelop(state);
	const ret = retirements(state);
	setBudgets(state);
	const oc = offseasonContracts(state);
	addNews(state, `Offseason: ${ret.length} retirements, ${oc.freeAgents?.length ?? 0} players hit free agency`);
	trim(state);
	return { ok: true, dev, retired: ret, contracts: oc };
}

/** @param {GameState} state */
export function openFreeAgency(state) {
	assertPhase(state, "offseason");
	state.phase = "freeagency";
	startFreeAgency(state);
	return { ok: true };
}

/** Resolve one bidding round. When the last round is done, FA closes. @param {GameState} state */
export function freeAgencyRound(state) {
	assertPhase(state, "freeagency");
	const r = runFaRound(state);
	if (state.freeAgency.round >= CONFIG.freeAgencyRounds) finishFreeAgency(state);
	return r;
}

/** @param {GameState} state */
export function isFreeAgencyOpen(state) {
	return state.phase === "freeagency" && faOpen(state);
}

/** Close FA (if still open) and open next year's preseason. @param {GameState} state */
export function nextPreseason(state) {
	assertPhase(state, "freeagency");
	if (faOpen(state)) finishFreeAgency(state);
	state.year += 1;
	state.phase = "preseason";
	state.day = 0;
	state.schedule = [];
	state.playoffs = null;
	for (const t of state.teams) {
		t.record = { wins: 0, losses: 0, rs: 0, ra: 0 };
		t.rotationIndex = 0;
		t.pitcherLog = undefined;
	}
	generateDraftClass(state);
	aiFillRosters(state);
	buildSchedule(state);
	for (const t of state.teams) autoManage(state, t.id);
	addNews(state, `Spring training opens for ${state.year}`);
	trim(state);
	return { ok: true };
}

/** @param {GameState} state @param {string} phase */
function assertPhase(state, phase) {
	if (state.phase !== phase) throw new Error(`Expected phase ${phase}, in ${state.phase}`);
}

/** Keep saves small: cap logs. @param {GameState} state */
function trim(state) {
	if (state.transactions.length > MAX_TRANSACTIONS) state.transactions = state.transactions.slice(-MAX_TRANSACTIONS);
	if (state.news.length > MAX_NEWS) state.news = state.news.slice(0, MAX_NEWS);
}

// ---------------------------------------------------------------- save / load

/** @param {GameState} state */
export function save(state) {
	try {
		localStorage.setItem(SAVE_KEY, JSON.stringify(state));
		return true;
	} catch {
		return false;
	}
}

/** @returns {GameState|null} */
export function load() {
	try {
		const raw = localStorage.getItem(SAVE_KEY);
		return raw ? importSave(raw) : null;
	} catch {
		return null;
	}
}

export function clearSave() {
	try {
		localStorage.removeItem(SAVE_KEY);
	} catch {}
}

/** @param {GameState} state */
export const exportSave = (state) => JSON.stringify(state);

/** @param {string} raw @returns {GameState} */
export function importSave(raw) {
	const s = JSON.parse(raw);
	if (!s || s.version !== 1 || !s.players || !Array.isArray(s.teams)) throw new Error("That isn't a Hot Stove save.");
	return s;
}
