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
import { tradeDeadlineDay, generateOffers, expireOffers } from "./trade.js";
import { buildSchedule, simDays, simToDay, isRegularSeasonOver, startPlayoffs, simPlayoffs, standings, autoManage } from "./sim.js";
import { computeSeasonWar, awards } from "./stats.js";
import { generateDraftClass, startDraft, simDraftToUser, finishDraft, onTheClock } from "./draft.js";
import { ageAndDevelop, retirements } from "./develop.js";
import { overall, fullName } from "./players.js";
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
	state.tradeBlock = [];
	state.tradeOffers = [];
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
 * Sim `days` regular-season days (stops ON deadline day if crossing it, while trades are still open, so the
 * user gets a last look), then rolls into the playoffs when the season ends.
 * @param {GameState} state
 * @param {number|"deadline"|"end"} howFar
 */
export function sim(state, howFar) {
	assertPhase(state, "regular");
	if (blockers(state).length) return { ok: false, error: blockers(state).join(" ") };
	const deadline = tradeDeadlineDay(state);
	const user = state.teams.find((t) => t.id === state.userTeamId);
	const before = { day: state.day, wins: user.record.wins, losses: user.record.losses, newsTop: state.news[0], lastTx: state.transactions.at(-1) };
	if (howFar === "deadline") simToDay(state, Math.max(state.day, deadline));
	else if (howFar === "end") simDays(state, 1e6);
	else {
		const target = state.day + howFar;
		if (state.day < deadline && target > deadline) simToDay(state, deadline);
		else simToDay(state, target);
	}
	if (state.day === deadline && before.day < deadline) addNews(state, "Deadline day: last chance to make a trade");
	if (state.day > deadline && before.day <= deadline) addNews(state, "The trade deadline has passed");
	const fromDay = before.day, toDay = state.day;
	const games = state.schedule
		.filter((g) => g.day >= fromDay && g.day < toDay && g.score && (g.home === user.id || g.away === user.id))
		.map((g) => {
			const home = g.home === user.id;
			const us = home ? g.score.home : g.score.away, them = home ? g.score.away : g.score.home;
			return { day: g.day, opp: home ? g.away : g.home, home, us, them, win: us > them };
		});
	let streak = 0;
	for (let i = games.length - 1; i >= 0 && games[i].win === games[games.length - 1].win; i--) streak++;
	if (isRegularSeasonOver(state)) endRegularSeason(state);
	// AI clubs call about the user's players (none once the deadline has passed)
	const offers = generateOffers(state, { days: state.day - fromDay });
	/** What just happened, for the post-sim view. */
	state.lastSim = {
		fromDay, toDay,
		wins: user.record.wins - before.wins, losses: user.record.losses - before.losses,
		streak: games.length ? `${games[games.length - 1].win ? "W" : "L"}${streak}` : "",
		games,
		// Logs are capped, so find the pre-sim markers rather than diffing lengths.
		news: before.newsTop === undefined ? state.news.slice() : (state.news.indexOf(before.newsTop) < 0 ? state.news.slice() : state.news.slice(0, state.news.indexOf(before.newsTop))),
		transactions: state.transactions.slice(state.transactions.lastIndexOf(before.lastTx) + 1),
		seasonOver: state.phase !== "regular",
		offers: offers.map((o) => o.id),
	};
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
	generateOffers(state);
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
	const org = Object.values(state.players).filter((p) => p.teamId === state.userTeamId && !p.retired);
	const snap = new Map(org.map((p) => [p.id, { age: p.age, ovr: overall(p), ratings: { ...p.ratings } }]));
	const dev = ageAndDevelop(state);
	const ret = retirements(state);
	const busts = new Set(dev.busts), breakouts = new Set(dev.breakouts);
	/** Offseason development report for the user's org (current ratings are exact for your own players). */
	state.devReport = {
		year: state.year,
		players: org.map((p) => {
			const b = snap.get(p.id);
			const delta = overall(p) - b.ovr;
			const tag = p.retired ? "retired" : breakouts.has(p.id) ? "breakout" : busts.has(p.id) ? "bust" : delta >= 3 ? "rose" : delta <= -3 ? "fell" : "steady";
			return { id: p.id, name: fullName(p), level: p.level, ageBefore: b.age, before: b.ovr, after: overall(p), delta, tag, ratingsBefore: b.ratings, ratingsAfter: { ...p.ratings } };
		}).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)),
	};
	setBudgets(state);
	const oc = offseasonContracts(state);
	addNews(state, `Offseason: ${ret.length} retirements, ${oc.freeAgents?.length ?? 0} players hit free agency`);
	generateOffers(state);
	trim(state);
	return { ok: true, dev, retired: ret, contracts: oc };
}

/** @param {GameState} state */
export function openFreeAgency(state) {
	assertPhase(state, "offseason");
	state.phase = "freeagency";
	startFreeAgency(state);
	generateOffers(state);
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
	expireOffers(state);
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
	s.tradeBlock ??= []; // added after v1 shipped
	s.tradeOffers ??= [];
	return s;
}
