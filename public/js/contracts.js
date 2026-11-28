// @ts-check
// Contracts and the money side of the front office: payroll and budgets, the
// offseason contract tick (expiry, pre-arb renewals, arbitration, non-tenders),
// extensions, releases and dead money, MLB/farm moves, free agency, and the AI's
// preseason roster fill.
//
// Year convention: `state.year` is the season being played, and stays on the
// finished season through playoffs -> draft -> offseason -> freeagency; game.js
// bumps it at the next preseason. Contracts signed after the regular season start
// the following season, so they carry `signedYear = contractYear(state)`.
//
// Phase ordering this module assumes (offseason):
//   develop.ageAndDevelop -> develop.retirements -> setBudgets -> offseasonContracts
//   -> (user: extensions / non-tenders) -> startFreeAgency -> runFaRound x N
//   -> finishFreeAgency -> [year++, preseason] -> aiFillRosters
//
// User-facing actions return {ok:true} or {ok:false, error:"human-readable"}.
import { CONFIG } from "./config.js";
import { stream, clamp } from "./rng.js";
import { overall, fullName, posLabel } from "./players.js";
import { projectWar, marketSalary } from "./value.js";

/** @typedef {import("./types.js").GameState} GameState */
/** @typedef {import("./types.js").Team} Team */
/** @typedef {import("./types.js").Player} Player */
/** @typedef {import("./types.js").Transaction} Transaction */
/** @typedef {{ok:boolean, error?:string}} Result */
/** @typedef {{teamId:string, playerId:string, years:number, salary:number}} FaOffer */
/**
 * state.freeAgency while FA is open.
 * @typedef {object} FreeAgencyState
 * @property {number} year      season the new deals start
 * @property {number} round     0-based round about to be resolved
 * @property {number} rounds
 * @property {FaOffer[]} offers offers on the table for the current round (all expire when it resolves)
 * @property {{round:number, teamId:string, playerId:string, years:number, salary:number}[]} signed
 * @property {boolean} done      true once closed; the object stays as a record (and holds the price level)
 * @property {number} priceLevel  see priceLevel()
 */

export const CONTROL_YEARS = CONFIG.preArbYears + CONFIG.arbYears; // 6: free agent when the deal ends
export const ARB_SHARE = [0.25, 0.4, 0.6];
export const ORG_MAX = CONFIG.mlbRoster + CONFIG.farmMax; // 40
const NEWS_CAP = 300;
const DISCOUNT = 1.08;

export const round50 = (/** @type {number} */ x) => Math.round(x / 50) * 50;
/** @param {number} k  $K */
export const fmtMoney = (k) => (Math.abs(k) >= 1000 ? `$${(k / 1000).toFixed(1)}M` : `$${k}K`);

/** Season a contract signed right now starts in. @param {GameState} state */
export function contractYear(state) {
	return ["playoffs", "draft", "offseason", "freeagency"].includes(state.phase) ? state.year + 1 : state.year;
}

/** @param {GameState} state @param {string} id */
export function getTeam(state, id) {
	const t = state.teams.find((t) => t.id === id);
	if (!t) throw new Error(`unknown team ${id}`);
	return t;
}

/** Players on a team's 40-man org (MLB + farm). @param {GameState} state @param {string} teamId */
export function orgPlayers(state, teamId) {
	return Object.values(state.players).filter((p) => p.teamId === teamId && !p.retired && (p.level === "MLB" || p.level === "FARM"));
}

/** Unsigned, active, non-prospect players. @param {GameState} state */
export function faPool(state) {
	return Object.values(state.players).filter((p) => !p.teamId && !p.retired && !p.prospect);
}

/** @param {GameState} state @param {string} teamId */
export function rosterCounts(state, teamId) {
	let mlb = 0, farm = 0, mlbPitchers = 0;
	for (const p of orgPlayers(state, teamId)) {
		if (p.level === "MLB") {
			mlb++;
			if (p.type === "P") mlbPitchers++;
		} else farm++;
	}
	return { mlb, farm, mlbPitchers, mlbHitters: mlb - mlbPitchers, org: mlb + farm };
}

/** Short team label for news. @param {GameState} state @param {string} teamId */
const teamLabel = (state, teamId) => getTeam(state, teamId).city;
/** @param {Player} p */
const who = (p) => `${fullName(p)} (${posLabel(p)})`;
/** @param {number} years @param {number} salary */
const dealText = (years, salary) => `${years} yr${years > 1 ? "s" : ""}/${fmtMoney(salary)}`;

/**
 * Record a move: one Transaction plus a news line (newest first).
 * @param {GameState} state
 * @param {Transaction["kind"]} kind
 * @param {string} text
 * @param {string[]} teams
 * @param {string[]} players
 */
export function logMove(state, kind, text, teams, players) {
	state.transactions.push({ year: state.year, phase: state.phase, kind, text, teams, players });
	// AI shuffling between MLB and farm is log-only; it would bury the real news.
	const routine = (kind === "promote" || kind === "demote") && !teams.includes(state.userTeamId);
	if (!routine) addNews(state, text);
}

/** @param {GameState} state @param {string} line */
export function addNews(state, line) {
	state.news.unshift(line);
	if (state.news.length > NEWS_CAP) state.news.length = NEWS_CAP;
}

// ---------------------------------------------------------------- payroll / budget

/**
 * Payroll counted against the budget: active contracts + dead money + scouting.
 * @param {GameState} state
 * @param {string} teamId
 */
export function payroll(state, teamId) {
	const team = getTeam(state, teamId);
	let total = team.scoutLevel * CONFIG.scoutCostPerLevel;
	for (const p of Object.values(state.players)) if (p.teamId === teamId && p.contract && !p.retired) total += p.contract.salary;
	for (const d of team.deadMoney) total += d.salary;
	return total;
}

/** @param {GameState} state @param {string} teamId */
export function budgetRoom(state, teamId) {
	return getTeam(state, teamId).budget - payroll(state, teamId);
}

/**
 * Last season's standings, best first: team records if a season was played,
 * else the latest history entry.
 * @param {GameState} state
 * @returns {{teamId:string, wins:number, losses:number}[]}
 */
export function lastStandings(state) {
	const played = state.teams.some((t) => t.record.wins + t.record.losses > 0);
	let rows = played
		? state.teams.map((t) => ({ teamId: t.id, wins: t.record.wins, losses: t.record.losses, rd: t.record.rs - t.record.ra }))
		: (state.history.at(-1)?.standings ?? state.teams.map((t) => ({ teamId: t.id, wins: 0, losses: 0 }))).map((r) => ({ ...r, rd: 0 }));
	rows = rows.slice().sort((a, b) => b.wins - a.wins || a.losses - b.losses || b.rd - a.rd || (a.teamId < b.teamId ? -1 : 1));
	return rows.map(({ teamId, wins, losses }) => ({ teamId, wins, losses }));
}

/** @param {GameState} state @param {string} teamId  last season's win% (0.5 if none) */
function winPct(state, teamId) {
	const row = lastStandings(state).find((r) => r.teamId === teamId);
	return row && row.wins + row.losses > 0 ? row.wins / (row.wins + row.losses) : 0.5;
}

/**
 * Set each club's budget for the coming season: market base, nudged by last
 * season's win% and playoff run, within +/-10% of base. Run in the offseason,
 * after the season's records are final.
 * @param {GameState} state
 */
export function setBudgets(state) {
	const rows = lastStandings(state);
	const playoff = new Set(rows.slice(0, CONFIG.playoffTeams).map((r) => r.teamId));
	const last = state.history.at(-1);
	const hist = last && last.year === state.year ? last : null;
	for (const team of state.teams) {
		const base = CONFIG.budgetByMarket[team.market];
		const row = rows.find((r) => r.teamId === team.id);
		const g = row ? row.wins + row.losses : 0;
		const pct = g ? row.wins / g : 0.5;
		let nudge = clamp((pct - 0.5) * 0.6, -0.07, 0.07);
		if (playoff.has(team.id) && g) nudge += 0.015;
		if (hist && hist.champion === team.id) nudge += 0.025;
		else if (hist && hist.runnerUp === team.id) nudge += 0.01;
		team.budget = Math.round((base * (1 + clamp(nudge, -0.1, 0.1))) / 500) * 500;
	}
}

// ---------------------------------------------------------------- price level

/**
 * The league's going rate as a fraction of value.js market salary (0.25..1):
 * money the 16 budgets have for non-minimum salaries, over what the league's paid
 * talent would cost at market (arb players at their arb share). When budgets can't
 * cover market prices, FA asks, arb awards and extension asks all scale down by
 * this, so the market clears instead of good players sitting unsigned.
 * @param {GameState} state
 */
export function computePriceLevel(state) {
	let avail = 0;
	for (const t of state.teams) {
		avail += t.budget - t.scoutLevel * CONFIG.scoutCostPerLevel - t.deadMoney.reduce((s, d) => s + d.salary, 0);
		avail -= (CONFIG.farmMax + 8) * CONFIG.minSalary; // farm + pre-arb MLB players at the minimum
	}
	const paid = Object.values(state.players)
		.filter((p) => !p.retired && !p.prospect && p.service >= CONFIG.preArbYears)
		.map((p) => ({ p, war: projectWar(p, 0) }))
		.sort((a, b) => b.war - a.war)
		.slice(0, state.teams.length * (CONFIG.mlbRoster - 8));
	let demand = 0;
	for (const { p, war } of paid) {
		const share = p.service < CONTROL_YEARS ? ARB_SHARE[p.service - CONFIG.preArbYears] : 1;
		demand += share * marketSalary(war);
	}
	return demand > 0 ? Math.round(clamp(avail / demand, 0.25, 1) * 1000) / 1000 : 1;
}

/**
 * Current price level: fixed for the offseason when offseasonContracts runs, kept
 * on state.freeAgency through FA and the following season.
 * @param {GameState} state
 */
export function priceLevel(state) {
	const fa = state.freeAgency;
	if (fa && typeof fa.priceLevel === "number") return fa.priceLevel;
	return setPriceLevel(state);
}

/** Compute and store the price level on a closed state.freeAgency record. @param {GameState} state */
function setPriceLevel(state) {
	const level = computePriceLevel(state);
	if (state.freeAgency && !state.freeAgency.done) state.freeAgency.priceLevel = level;
	else state.freeAgency = { year: contractYear(state), round: 0, rounds: CONFIG.freeAgencyRounds, offers: [], signed: [], done: true, priceLevel: level };
	return level;
}

// ---------------------------------------------------------------- offseason tick

/**
 * Arbitration salary for the coming season: arb share of the going rate for his
 * projected WAR, never below 80% of his prior salary.
 * @param {Player} p @param {number} [prior] @param {number} [level]  priceLevel(state)
 */
export function arbSalary(p, prior, level = 1) {
	const share = ARB_SHARE[clamp(p.service - CONFIG.preArbYears, 0, ARB_SHARE.length - 1)];
	const s = round50(share * marketSalary(projectWar(p, 0)) * level);
	const floor = prior ? round50(prior * 0.8) : CONFIG.minSalary;
	return clamp(Math.max(s, floor), CONFIG.minSalary, CONFIG.maxSalary);
}

/** @param {GameState} state @param {Player} p  clear a player off his team (no dead money) */
function toFreeAgent(state, p) {
	p.teamId = null;
	p.level = null;
	p.contract = null;
}

/**
 * Offseason contract tick. Every contract and dead-money entry loses a year; an
 * expiring player with service >= 6 becomes a free agent; pre-arb players (service
 * 0-2) are renewed at the minimum; arb-eligible players (3-5) get a 1-yr arb deal.
 * Then AI clubs non-tender arb cases that cost more than they're worth, and shed
 * arb salary while over budget. The user's arb cases are left for the user.
 * Run after ageAndDevelop (service already incremented) and setBudgets.
 * @param {GameState} state
 * @returns {{freeAgents:string[], arb:string[], renewed:string[], nonTendered:string[]}}
 */
export function offseasonContracts(state) {
	const yr = contractYear(state);
	const out = { freeAgents: [], arb: [], renewed: [], nonTendered: [] };
	const level = setPriceLevel(state);
	for (const team of state.teams) {
		for (const d of team.deadMoney) d.years--;
		team.deadMoney = team.deadMoney.filter((d) => d.years > 0);
	}
	for (const p of Object.values(state.players)) {
		if (p.retired || !p.teamId || !p.contract) continue;
		p.contract.years--;
		if (p.contract.years > 0) continue;
		if (p.service >= CONTROL_YEARS) {
			const from = p.teamId;
			toFreeAgent(state, p);
			out.freeAgents.push(p.id);
			if (overall(p) >= 50) addNews(state, `${who(p)} becomes a free agent, leaving ${teamLabel(state, from)}`);
		} else if (p.service < CONFIG.preArbYears) {
			p.contract = { salary: CONFIG.minSalary, years: 1, kind: "min", signedYear: yr };
			out.renewed.push(p.id);
		} else {
			const prior = p.contract.salary;
			const salary = arbSalary(p, prior, level);
			p.contract = { salary, years: 1, kind: "arb", signedYear: yr, prevSalary: prior };
			out.arb.push(p.id);
			logMove(state, "arb", `${teamLabel(state, p.teamId)}: ${who(p)} gets ${fmtMoney(salary)} in arbitration (was ${fmtMoney(prior)})`, [p.teamId], [p.id]);
		}
	}
	// AI non-tenders.
	for (const team of state.teams) {
		if (team.id === state.userTeamId) continue;
		const cases = arbCases(state, team.id).map((c) => ({ ...c, surplus: c.war * CONFIG.dollarsPerWar - c.salary }));
		for (const c of cases) {
			if (c.salary > marketSalary(c.war) * level * 1.05 && c.war < 1.5) {
				nonTender(state, c.playerId);
				out.nonTendered.push(c.playerId);
			}
		}
		const left = cases.filter((c) => state.players[c.playerId].teamId === team.id).sort((a, b) => a.surplus - b.surplus);
		// Shed arb salary while over budget, keeping enough room to fill a 26-man
		// roster and the rest of the 40-man org at the minimum.
		const keep = () => Math.max(fillCost(state, team), CONFIG.minSalary * Math.max(0, ORG_MAX - orgPlayers(state, team.id).length));
		while (left.length && payroll(state, team.id) > team.budget - keep()) {
			const c = left.shift();
			nonTender(state, c.playerId);
			out.nonTendered.push(c.playerId);
		}
	}
	return out;
}

/**
 * Arb deals set this offseason for a team (they stay listed through the season).
 * @param {GameState} state
 * @param {string} teamId
 * @returns {{playerId:string, salary:number, prevSalary:number, arbYear:number, war:number}[]}
 */
export function arbCases(state, teamId) {
	const yr = contractYear(state);
	return Object.values(state.players)
		.filter((p) => p.teamId === teamId && !p.retired && p.contract?.kind === "arb" && p.contract.signedYear === yr && p.contract.prevSalary !== undefined)
		.map((p) => ({
			playerId: p.id,
			salary: p.contract.salary,
			prevSalary: p.contract.prevSalary,
			arbYear: p.service - CONFIG.preArbYears + 1,
			war: projectWar(p, 0),
		}));
}

/**
 * Decline to tender a contract to a pre-arb or arb player in the offseason: he
 * becomes a free agent and nothing stays on the books.
 * @param {GameState} state
 * @param {string} playerId
 * @returns {Result}
 */
export function nonTender(state, playerId) {
	const p = state.players[playerId];
	if (!p || !p.teamId || !p.contract) return { ok: false, error: "Player is not under contract." };
	if (state.phase !== "offseason" && state.phase !== "freeagency") return { ok: false, error: "Non-tenders happen in the offseason." };
	if ((p.contract.kind !== "arb" && p.contract.kind !== "min") || p.contract.signedYear !== contractYear(state))
		return { ok: false, error: `${fullName(p)} has a guaranteed deal; release him instead.` };
	const from = p.teamId;
	toFreeAgent(state, p);
	logMove(state, "nontender", `${teamLabel(state, from)} non-tender ${who(p)}`, [from], [p.id]);
	return { ok: true };
}

// ---------------------------------------------------------------- extensions / release

/** @param {number} years @param {number} salary */
export const presentValue = (years, salary) => {
	let t = 0;
	for (let y = 0; y < years; y++) t += salary / Math.pow(DISCOUNT, y);
	return t;
};

/**
 * What a player wants to extend now. Years under team control are priced at
 * roughly what control would cost (min-ish / arb share); free-agent years at
 * ~90% of market (a discount for the security). A guaranteed deal already in
 * place is the floor for the years it covers. Replaces the current deal from
 * this season (or next season, in the offseason).
 * @param {GameState} state
 * @param {string} playerId
 * @param {number} [years]  defaults to the length he'd prefer
 * @returns {{years:number, salary:number}|null}  null if not extendable
 */
export function extensionAsk(state, playerId, years) {
	const p = state.players[playerId];
	if (!p || !p.teamId || !p.contract || p.retired) return null;
	const war0 = projectWar(p, 0);
	let pref = clamp(Math.round(6 - (p.age - 25) / 1.5), 1, 6);
	if (war0 < 0.5) pref = Math.min(pref, 2);
	const yrs = clamp(Math.round(years ?? pref), 1, CONFIG.maxContractYears);
	const guaranteed = p.contract.kind === "fa" || p.contract.kind === "ext" ? p.contract.years : 0;
	const level = priceLevel(state);
	let total = 0;
	for (let y = 0; y < yrs; y++) {
		const s = p.service + y;
		const market = marketSalary(projectWar(p, y)) * level;
		let price;
		if (s < CONFIG.preArbYears) price = Math.max(CONFIG.minSalary * 1.3, 0.15 * market);
		else if (s < CONTROL_YEARS) price = ARB_SHARE[s - CONFIG.preArbYears] * market * 1.1;
		else price = market * 0.9;
		if (y < guaranteed) price = Math.max(price, p.contract.salary);
		total += price;
	}
	return { years: yrs, salary: clamp(round50(total / yrs), CONFIG.minSalary, CONFIG.maxSalary) };
}

/**
 * Offer an extension. Accepted if salary >= his ask for that length and the raise
 * (if any) fits the budget.
 * @param {GameState} state
 * @param {string} playerId
 * @param {number} years
 * @param {number} salary
 * @returns {Result}
 */
export function extend(state, playerId, years, salary) {
	const p = state.players[playerId];
	if (!p || !p.teamId || !p.contract) return { ok: false, error: "Player is not under contract." };
	if (!Number.isInteger(years) || years < 1 || years > CONFIG.maxContractYears) return { ok: false, error: `Years must be 1-${CONFIG.maxContractYears}.` };
	if (!Number.isFinite(salary) || salary < CONFIG.minSalary || salary > CONFIG.maxSalary) return { ok: false, error: "Salary out of range." };
	const ask = extensionAsk(state, playerId, years);
	if (salary < ask.salary) return { ok: false, error: `${fullName(p)} wants at least ${fmtMoney(ask.salary)}/yr over ${years} years.` };
	const raise = salary - p.contract.salary;
	if (raise > 0 && budgetRoom(state, p.teamId) < raise) return { ok: false, error: "That raise would put payroll over budget." };
	p.contract = { salary: Math.round(salary), years, kind: "ext", signedYear: contractYear(state) };
	logMove(state, "extend", `${teamLabel(state, p.teamId)} extend ${who(p)}: ${dealText(years, salary)}`, [p.teamId], [p.id]);
	return { ok: true };
}

/**
 * Release a player. The rest of his deal stays on the books as dead money.
 * @param {GameState} state
 * @param {string} playerId
 * @returns {Result}
 */
export function release(state, playerId) {
	const p = state.players[playerId];
	if (!p || !p.teamId) return { ok: false, error: "Player is not on a team." };
	const team = getTeam(state, p.teamId);
	if (p.contract) team.deadMoney.push({ playerId: p.id, salary: p.contract.salary, years: p.contract.years });
	const owed = p.contract ? p.contract.salary * p.contract.years : 0;
	toFreeAgent(state, p);
	logMove(state, "release", `${team.city} release ${who(p)}${owed > CONFIG.minSalary ? ` (${fmtMoney(owed)} dead money)` : ""}`, [team.id], [p.id]);
	return { ok: true };
}

// ---------------------------------------------------------------- roster moves

/** @param {GameState} state @param {string} playerId @returns {Result} */
export function promote(state, playerId) {
	const p = state.players[playerId];
	if (!p || !p.teamId || p.level !== "FARM") return { ok: false, error: "Only farm players can be promoted." };
	const c = rosterCounts(state, p.teamId);
	if (c.mlb >= CONFIG.mlbRoster) return { ok: false, error: `MLB roster is full (${CONFIG.mlbRoster}). Demote someone first.` };
	if (p.type === "P" && c.mlbPitchers >= CONFIG.mlbMaxPitchers) return { ok: false, error: `Already ${CONFIG.mlbMaxPitchers} pitchers on the MLB roster.` };
	p.level = "MLB";
	logMove(state, "promote", `${teamLabel(state, p.teamId)} promote ${who(p)}`, [p.teamId], [p.id]);
	return { ok: true };
}

/** @param {GameState} state @param {string} playerId @returns {Result} */
export function demote(state, playerId) {
	const p = state.players[playerId];
	if (!p || !p.teamId || p.level !== "MLB") return { ok: false, error: "Only MLB players can be demoted." };
	const c = rosterCounts(state, p.teamId);
	if (c.farm >= CONFIG.farmMax) return { ok: false, error: `Farm is full (${CONFIG.farmMax}). Release or promote someone first.` };
	p.level = "FARM";
	logMove(state, "demote", `${teamLabel(state, p.teamId)} send ${who(p)} to the farm`, [p.teamId], [p.id]);
	return { ok: true };
}

/**
 * Swap a farm player up and an MLB player down in one move (works when both
 * rosters are full).
 * @param {GameState} state @param {string} upId @param {string} downId @returns {Result}
 */
export function swapLevels(state, upId, downId) {
	const up = state.players[upId], down = state.players[downId];
	if (!up || !down || !up.teamId || up.teamId !== down.teamId) return { ok: false, error: "Both players must be on the same club." };
	if (up.level !== "FARM" || down.level !== "MLB") return { ok: false, error: "Pick one farm player and one MLB player." };
	const c = rosterCounts(state, up.teamId);
	const pitchersAfter = c.mlbPitchers + (up.type === "P" ? 1 : 0) - (down.type === "P" ? 1 : 0);
	if (pitchersAfter > CONFIG.mlbMaxPitchers) return { ok: false, error: `That makes ${pitchersAfter} MLB pitchers (max ${CONFIG.mlbMaxPitchers}).` };
	up.level = "MLB";
	down.level = "FARM";
	const t = teamLabel(state, up.teamId);
	logMove(state, "promote", `${t} promote ${who(up)}`, [up.teamId], [up.id]);
	logMove(state, "demote", `${t} send ${who(down)} to the farm`, [up.teamId], [down.id]);
	return { ok: true };
}

/**
 * Human-readable roster/budget problems for a team (empty = legal).
 * @param {GameState} state
 * @param {string} teamId
 * @returns {string[]}
 */
export function rosterProblems(state, teamId) {
	const c = rosterCounts(state, teamId);
	const out = [];
	if (c.mlb > CONFIG.mlbRoster) out.push(`MLB roster has ${c.mlb} players; the max is ${CONFIG.mlbRoster}.`);
	if (c.mlb < CONFIG.mlbRoster) out.push(`MLB roster has ${c.mlb} players; it needs ${CONFIG.mlbRoster}.`);
	if (c.mlbPitchers < CONFIG.mlbMinPitchers) out.push(`Only ${c.mlbPitchers} pitchers on the MLB roster; need at least ${CONFIG.mlbMinPitchers}.`);
	if (c.mlbPitchers > CONFIG.mlbMaxPitchers) out.push(`${c.mlbPitchers} pitchers on the MLB roster; the max is ${CONFIG.mlbMaxPitchers}.`);
	if (c.farm > CONFIG.farmMax) out.push(`Farm has ${c.farm} players; the max is ${CONFIG.farmMax}.`);
	const room = budgetRoom(state, teamId);
	if (room < 0) out.push(`Payroll is ${fmtMoney(-room)} over budget; shed salary before signing anyone.`);
	return out;
}

// ---------------------------------------------------------------- free agency

/** True while the FA bidding window is open. @param {GameState} state */
export const faOpen = (state) => !!openFa(state);

/** @param {GameState} state @returns {FreeAgencyState|null} */
const openFa = (state) => (state.freeAgency && !state.freeAgency.done ? state.freeAgency : null);

/**
 * Open free agency for the offseason.
 * @param {GameState} state
 */
export function startFreeAgency(state) {
	/** @type {FreeAgencyState} */
	const fa = { year: contractYear(state), round: 0, rounds: CONFIG.freeAgencyRounds, offers: [], signed: [], done: false, priceLevel: computePriceLevel(state) };
	state.freeAgency = fa;
	const n = faPool(state).length;
	addNews(state, `Free agency opens: ${n} players available`);
	return fa;
}

/**
 * A free agent's asking terms. Years from age and value; salary = average market
 * salary over those years x a multiplier that starts at 1.2 and falls 0.15 per
 * round (floor 0.45). Outside the FA window an unsigned player takes a 1-year
 * deal at 15% of market (min-ish).
 * @param {GameState} state
 * @param {string} playerId
 * @returns {{years:number, salary:number}}
 */
export function faAsk(state, playerId) {
	const p = state.players[playerId];
	const war = projectWar(p, 0);
	const fa = openFa(state);
	const level = priceLevel(state);
	if (!fa) return { years: 1, salary: clamp(round50(marketSalary(war) * level * POST_FA_SHARE), CONFIG.minSalary, CONFIG.maxSalary) };
	let years = war < 0.5 ? 1 : clamp(Math.round((33 - p.age) / 2 + war / 1.5), 1, 6);
	if (p.age >= 34) years = Math.min(years, 1);
	// Late in FA a player still waiting takes a shorter deal, not a fire sale.
	if (fa.round > 2) years = Math.max(1, years - (fa.round - 2));
	let sum = 0;
	for (let y = 0; y < years; y++) sum += marketSalary(projectWar(p, y)) * level;
	const mult = Math.max(ASK_FLOOR, ASK_START - ASK_STEP * fa.round);
	return { years, salary: clamp(round50((sum / years) * mult), CONFIG.minSalary, CONFIG.maxSalary) };
}

const ASK_START = 1.2, ASK_STEP = 0.1, ASK_FLOOR = 0.65, POST_FA_SHARE = 0.15;

/** Salary already promised in open offers. @param {GameState} state @param {string} teamId @param {string} [exceptPlayer] */
function pending(state, teamId, exceptPlayer) {
	const fa = openFa(state);
	let salary = 0, count = 0;
	if (fa) for (const o of fa.offers) if (o.teamId === teamId && o.playerId !== exceptPlayer) { salary += o.salary; count++; }
	return { salary, count };
}

/** @param {GameState} state @param {string} teamId @param {Player} p @param {number} years @param {number} salary */
function signPlayer(state, teamId, p, years, salary) {
	const c = rosterCounts(state, teamId);
	p.teamId = teamId;
	p.level = c.mlb < CONFIG.mlbRoster ? "MLB" : c.farm < CONFIG.farmMax ? "FARM" : "MLB";
	p.contract = { salary, years, kind: "fa", signedYear: contractYear(state) };
	logMove(state, "sign", `${teamLabel(state, teamId)} sign ${who(p)}: ${dealText(years, salary)}`, [teamId], [p.id]);
}

/**
 * Offer a free agent a contract. While FA is open the offer waits for the round
 * to resolve (one offer per team per player; a new one replaces the old). Outside
 * FA, it's accepted immediately if it meets his ask (by present value).
 * Rejected if invalid, the player isn't a free agent, the org is full, or payroll +
 * other open offers + this salary would exceed the budget.
 * @param {GameState} state
 * @param {string} teamId
 * @param {string} playerId
 * @param {number} years
 * @param {number} salary
 * @returns {Result & {signed?:boolean}}
 */
export function makeOffer(state, teamId, playerId, years, salary) {
	const p = state.players[playerId];
	const team = state.teams.find((t) => t.id === teamId);
	if (!team) return { ok: false, error: "Unknown team." };
	if (!p || p.retired || p.prospect || p.teamId) return { ok: false, error: "That player isn't a free agent." };
	if (!Number.isInteger(years) || years < 1 || years > CONFIG.maxContractYears) return { ok: false, error: `Years must be 1-${CONFIG.maxContractYears}.` };
	if (!Number.isInteger(salary) || salary < CONFIG.minSalary || salary > CONFIG.maxSalary)
		return { ok: false, error: `Salary must be ${fmtMoney(CONFIG.minSalary)}-${fmtMoney(CONFIG.maxSalary)}.` };
	const pend = pending(state, teamId, playerId);
	if (rosterCounts(state, teamId).org + pend.count >= ORG_MAX) return { ok: false, error: `No room on the 40-man org (counting open offers).` };
	if (payroll(state, teamId) + pend.salary + salary > team.budget) return { ok: false, error: "Not enough budget room (counting open offers)." };
	const fa = openFa(state);
	if (!fa && (state.phase === "offseason" || state.phase === "draft" || state.phase === "playoffs"))
		return { ok: false, error: "Free agents can't sign until free agency opens." };
	if (fa) {
		fa.offers = fa.offers.filter((o) => !(o.teamId === teamId && o.playerId === playerId));
		fa.offers.push({ teamId, playerId, years, salary });
		return { ok: true, signed: false };
	}
	const ask = faAsk(state, playerId);
	if (presentValue(years, salary) < presentValue(ask.years, ask.salary) - 1)
		return { ok: false, error: `${fullName(p)} wants ${dealText(ask.years, ask.salary)}.` };
	signPlayer(state, teamId, p, years, salary);
	return { ok: true, signed: true };
}

/**
 * Set a club's scouting level (0-4). Cost counts against payroll; raising it
 * must fit the budget.
 * @param {GameState} state @param {string} teamId @param {number} level
 * @returns {Result}
 */
export function setScoutLevel(state, teamId, level) {
	const team = getTeam(state, teamId);
	if (!Number.isInteger(level) || level < 0 || level > 4) return { ok: false, error: "Scouting level must be 0-4." };
	const extra = (level - team.scoutLevel) * CONFIG.scoutCostPerLevel;
	if (extra > 0 && payroll(state, teamId) + extra > team.budget) return { ok: false, error: "Not enough budget room for more scouts." };
	team.scoutLevel = level;
	return { ok: true };
}

/** Withdraw an open offer. @param {GameState} state @param {string} teamId @param {string} playerId */
export function withdrawOffer(state, teamId, playerId) {
	const fa = openFa(state);
	if (fa) fa.offers = fa.offers.filter((o) => !(o.teamId === teamId && o.playerId === playerId));
}

/** AI's noisy view of a player's projected WAR. @param {GameState} state @param {string} teamId @param {Player} p @param {number} [y] */
export function aiWar(state, teamId, p, y = 0) {
	const noise = stream(state.seed, "aiview", state.year, teamId, p.id).normal(0, 0.35);
	return projectWar(p, y) + noise;
}

/**
 * What a team needs, from its org's projected WAR: the marginal MLB player by
 * type (13th best) and the best at each hitter position.
 * @param {GameState} state @param {string} teamId
 */
function teamNeeds(state, teamId) {
	const org = orgPlayers(state, teamId);
	const hit = org.filter((p) => p.type === "H").map((p) => projectWar(p)).sort((a, b) => b - a);
	const pit = org.filter((p) => p.type === "P").map((p) => projectWar(p)).sort((a, b) => b - a);
	/** @type {Object<string, number>} */
	const bestAt = {};
	for (const p of org) if (p.type === "H") bestAt[p.pos] = Math.max(bestAt[p.pos] ?? -2, projectWar(p));
	const marginal = (/** @type {number[]} */ arr) => (arr.length >= 13 ? arr[12] : -1.5);
	return { hit, pit, bestAt, marginalH: marginal(hit), marginalP: marginal(pit) };
}

/** @param {ReturnType<typeof teamNeeds>} ctx @param {Player} p @param {number} war */
function needScore(ctx, p, war) {
	if (p.type === "P") return Math.max(0, war - ctx.marginalP) + (ctx.pit.length < 13 ? 0.5 : 0);
	return Math.max(0, war - ctx.marginalH) + 0.5 * Math.max(0, war - (ctx.bestAt[p.pos] ?? -1.5)) + (ctx.hit.length < 13 ? 0.5 : 0);
}

/**
 * Salary a team has committed to next season and beyond (multi-year deals and
 * dead money), plus scouting.
 * @param {GameState} state @param {Team} team
 */
function futureCommit(state, team) {
	let t = team.scoutLevel * CONFIG.scoutCostPerLevel;
	for (const p of Object.values(state.players)) if (p.teamId === team.id && p.contract && p.contract.years >= 2) t += p.contract.salary;
	for (const d of team.deadMoney) if (d.years >= 2) t += d.salary;
	return t;
}

/**
 * Budget an AI club holds back in FA: enough to fill its roster (by type) and
 * its whole 40-man org at the minimum (farmhands cost money too), plus ~2% of
 * budget for preseason bargains (leftover free agents at post-FA asks).
 * @param {GameState} state @param {Team} team
 */
function rosterReserve(state, team) {
	const orgHoles = Math.max(0, ORG_MAX - orgPlayers(state, team.id).length);
	return Math.max(fillCost(state, team) + CONFIG.minSalary, orgHoles * CONFIG.minSalary) + Math.round(team.budget * 0.02);
}

/**
 * Cost of filling the org to a legal roster (13 P, 13 H, 26+1 total) with
 * minimum-salary players.
 * @param {GameState} state @param {Team} team
 */
function fillCost(state, team) {
	const org = orgPlayers(state, team.id);
	const np = org.filter((p) => p.type === "P").length;
	const short = Math.max(0, 13 - np) + Math.max(0, 13 - (org.length - np));
	return CONFIG.minSalary * Math.max(1, short, CONFIG.mlbRoster + 1 - org.length);
}

/** Share of the base budget an AI club will commit to future seasons in multi-year deals. */
const FUTURE_SHARE = 0.6;

/** @param {GameState} state  AI clubs place this round's offers */
function aiBid(state) {
	const fa = openFa(state);
	const pool = faPool(state);
	const level = priceLevel(state);
	for (const team of state.teams) {
		if (team.id === state.userTeamId) continue;
		const c = rosterCounts(state, team.id);
		const pend = pending(state, team.id);
		let orgSpace = ORG_MAX - c.org - pend.count;
		const reserve = rosterReserve(state, team);
		let room = team.budget - payroll(state, team.id) - pend.salary - reserve;
		if (orgSpace <= 0 || room < CONFIG.minSalary) continue;
		const base = CONFIG.budgetByMarket[team.market];
		let future = futureCommit(state, team);
		const ctx = teamNeeds(state, team.id);
		const rng = stream(state.seed, "fabid", fa.year, fa.round, team.id);
		const cands = [];
		for (const p of pool) {
			const war = aiWar(state, team.id, p);
			const need = needScore(ctx, p, war);
			if (need < 0.25) continue;
			const ask = faAsk(state, p.id);
			const maxPay = round50(marketSalary(war) * level * (0.95 + Math.min(0.25, need * 0.08)));
			if (ask.salary > maxPay || ask.salary > room) continue;
			cands.push({ p, war, need, ask, maxPay, score: need + rng.next() * 0.3 });
		}
		cands.sort((a, b) => b.score - a.score);
		let made = 0;
		for (const k of cands) {
			if (made >= 3 || orgSpace <= 0) break;
			const salary = Math.min(k.maxPay, round50(k.ask.salary * rng.range(1.0, 1.08)));
			if (salary > room) continue;
			if (k.ask.years >= 2 && future + salary > base * FUTURE_SHARE) continue;
			fa.offers.push({ teamId: team.id, playerId: k.p.id, years: k.ask.years, salary });
			room -= salary;
			orgSpace--;
			if (k.ask.years >= 2) future += salary;
			made++;
		}
	}
}

/**
 * Resolve one FA round: AI clubs bid, then each free agent (best first) takes the
 * offer with the highest utility = PV of the money x (1 + small winning bump),
 * provided its PV clears his current ask. Ties go by a seeded draw. Unaccepted
 * offers expire; the round counter advances; after the last round FA is done.
 * @param {GameState} state
 * @returns {{round:number, signed:{teamId:string, playerId:string, years:number, salary:number}[]}}
 */
export function runFaRound(state) {
	const fa = openFa(state);
	if (!fa) return { round: -1, signed: [] };
	aiBid(state);
	const round = fa.round;
	const signed = [];
	const pool = faPool(state).sort((a, b) => projectWar(b) - projectWar(a) || (a.id < b.id ? -1 : 1));
	for (const p of pool) {
		const offers = fa.offers.filter((o) => o.playerId === p.id);
		if (!offers.length) continue;
		const ask = faAsk(state, p.id);
		const askPv = presentValue(ask.years, ask.salary) - 1;
		const rng = stream(state.seed, "fapick", fa.year, round, p.id);
		const valid = offers
			.filter((o) => presentValue(o.years, o.salary) >= askPv)
			.filter((o) => {
				const t = getTeam(state, o.teamId);
				const org = rosterCounts(state, o.teamId).org;
				// AI clubs also keep the minimum for the rest of their 40-man org.
				const keep = o.teamId === state.userTeamId ? 0 : CONFIG.minSalary * Math.max(0, ORG_MAX - org - 1);
				return payroll(state, o.teamId) + o.salary + keep <= t.budget && org < ORG_MAX;
			})
			.map((o) => ({ o, util: presentValue(o.years, o.salary) * (1 + (winPct(state, o.teamId) - 0.5) * 0.1), tie: rng.next() }))
			.sort((a, b) => b.util - a.util || b.tie - a.tie);
		if (!valid.length) continue;
		const { o } = valid[0];
		signPlayer(state, o.teamId, p, o.years, o.salary);
		const rec = { round, teamId: o.teamId, playerId: p.id, years: o.years, salary: o.salary };
		fa.signed.push(rec);
		signed.push(rec);
	}
	fa.offers = [];
	fa.round++;
	if (fa.round >= fa.rounds) fa.done = true;
	return { round, signed };
}

/**
 * Close free agency. Unsigned players stay free agents, signable any time at
 * their (min-ish) post-FA ask.
 * @param {GameState} state
 */
export function finishFreeAgency(state) {
	const fa = state.freeAgency;
	const n = fa ? fa.signed.length : 0;
	if (fa) {
		fa.done = true;
		fa.offers = [];
	}
	addNews(state, `Free agency closes: ${n} signed, ${faPool(state).length} still available`);
}

// ---------------------------------------------------------------- AI preseason roster fill

/**
 * Pick a legal MLB 26 from an org: best by current overall, 13 P / 13 H (12-14 P
 * if one side is short), at least one catcher if the org has one.
 * @param {Player[]} org
 * @returns {Set<string>}
 */
function bestMlb(org) {
	const byOvr = (/** @type {Player} */ a, /** @type {Player} */ b) => overall(b) - overall(a) || (a.id < b.id ? -1 : 1);
	const P = org.filter((p) => p.type === "P").sort(byOvr);
	const H = org.filter((p) => p.type === "H").sort(byOvr);
	let np = Math.min(13, P.length);
	let nh = Math.min(CONFIG.mlbRoster - np, H.length);
	np = Math.min(P.length, CONFIG.mlbMaxPitchers, CONFIG.mlbRoster - nh);
	const hit = H.slice(0, nh);
	if (!hit.some((p) => p.pos === "C")) {
		const c = H.find((p) => p.pos === "C");
		if (c && hit.length) hit[hit.length - 1] = c;
	}
	return new Set([...P.slice(0, np), ...hit].map((p) => p.id));
}

/**
 * Preseason: every AI club makes a legal roster within budget. Signs cheap free
 * agents when the org is short (one-year, post-FA asks), fills its farm back to
 * the 40-man org (budget permitting), sets the best 26 on the MLB roster
 * (12-14 P), and releases the worst farm players past the farm cap.
 * The user's club is never touched (its problems are reported) unless
 * `opts.includeUser` is set, e.g. for an "auto-fill my roster" button.
 * @param {GameState} state
 * @param {{includeUser?:boolean}} [opts]
 * @returns {{user:string[], signed:number, released:number}}
 */
export function aiFillRosters(state, opts = {}) {
	let signed = 0, released = 0;
	for (const team of state.teams) {
		if (team.id === state.userTeamId && !opts.includeUser) continue;
		const ai = team.id !== state.userTeamId;
		// 1. Fill the org to a legal MLB roster with cheap free agents.
		for (let guard = 0; guard < 40; guard++) {
			const org = orgPlayers(state, team.id);
			const np = org.filter((p) => p.type === "P").length;
			const nh = org.length - np;
			const needP = np < 13, needH = nh < 13;
			if (!needP && !needH && org.length >= CONFIG.mlbRoster) break;
			const want = needP && (!needH || np - 13 <= nh - 13) ? "P" : needH ? "H" : null;
			if (org.length >= ORG_MAX) {
				// Full org but lopsided: cut the weakest farm player of the other type.
				const cut = org.filter((p) => p.level === "FARM" && p.type !== want).sort((a, b) => farmValue(a) - farmValue(b))[0];
				if (!cut) break;
				release(state, cut.id);
				released++;
			}
			// Leave enough to fill the remaining holes at the minimum: the whole 40-man
			// org when the budget allows, else at least the legal roster.
			const legal = budgetRoom(state, team.id) - (fillCost(state, team) - CONFIG.minSalary);
			const full = budgetRoom(state, team.id) - (Math.max(fillCost(state, team), CONFIG.minSalary * (ORG_MAX - org.length)) - CONFIG.minSalary);
			const room = ai && full >= CONFIG.minSalary ? full : legal;
			const pick = faPool(state)
				.filter((p) => !want || p.type === want)
				.map((p) => ({ p, ask: faAsk(state, p.id), war: aiWar(state, team.id, p) }))
				.filter((x) => x.ask.salary <= room)
				.sort((a, b) => b.war - a.war || a.ask.salary - b.ask.salary)[0];
			if (!pick) break;
			signPlayer(state, team.id, pick.p, pick.ask.years, pick.ask.salary);
			signed++;
		}
		// 1b. Upgrades: a leftover free agent who beats the marginal MLB player by 0.3
		// WAR, if he fits the budget (cutting the weakest farm player for room).
		for (let n = 0; n < 6; n++) {
			const ctx = teamNeeds(state, team.id);
			// AI clubs keep the minimum for every other open org spot (step 1c fills them).
			const room = budgetRoom(state, team.id) - (ai ? CONFIG.minSalary * Math.max(0, ORG_MAX - orgPlayers(state, team.id).length - 1) : 0);
			const pick = faPool(state)
				.map((p) => ({ p, ask: faAsk(state, p.id), war: aiWar(state, team.id, p) }))
				.map((x) => ({ ...x, gain: x.war - (x.p.type === "P" ? ctx.marginalP : ctx.marginalH) }))
				.filter((x) => x.gain >= 0.3 && x.ask.salary <= room)
				.sort((a, b) => b.gain - a.gain)[0];
			if (!pick) break;
			const org = orgPlayers(state, team.id);
			if (org.length >= ORG_MAX) {
				const cut = org.filter((p) => p.level === "FARM" && p.contract?.kind === "min").sort((a, b) => farmValue(a) - farmValue(b))[0];
				if (!cut || pick.ask.salary + CONFIG.minSalary > room) break;
				release(state, cut.id);
				released++;
			}
			signPlayer(state, team.id, pick.p, pick.ask.years, pick.ask.salary);
			signed++;
		}
		// 1c. AI clubs fill the farm: the org back to 40 with the most promising
		// leftover free agents they can pay (post-FA asks; mostly the minimum),
		// thinner side first. The user's farm is the user's call.
		for (let guard = 0; ai && guard < ORG_MAX; guard++) {
			const org = orgPlayers(state, team.id);
			if (org.length >= ORG_MAX) break;
			const np = org.filter((p) => p.type === "P").length;
			const want = np * 2 < org.length ? "P" : np * 2 > org.length ? "H" : null;
			// Keep the minimum for the other open spots; short of that, minimum deals only.
			const spare = budgetRoom(state, team.id) - CONFIG.minSalary * (ORG_MAX - org.length - 1);
			const room = spare >= CONFIG.minSalary ? spare : Math.min(CONFIG.minSalary, budgetRoom(state, team.id));
			const pick = faPool(state)
				.map((p) => ({ p, ask: faAsk(state, p.id), v: farmValue(p) + (want && p.type === want ? 2 : 0) }))
				.filter((x) => x.ask.salary <= room)
				.sort((a, b) => b.v - a.v || a.ask.salary - b.ask.salary || (a.p.id < b.p.id ? -1 : 1))[0];
			if (!pick) break;
			signPlayer(state, team.id, pick.p, 1, pick.ask.salary);
			signed++;
		}
		// 2. Best 26 on the MLB roster.
		const org = orgPlayers(state, team.id);
		const mlb = bestMlb(org);
		const t = team.city;
		for (const p of org) {
			const want = mlb.has(p.id) ? "MLB" : "FARM";
			if (p.level === want) continue;
			p.level = want;
			if (want === "MLB") logMove(state, "promote", `${t} promote ${who(p)}`, [team.id], [p.id]);
			else logMove(state, "demote", `${t} send ${who(p)} to the farm`, [team.id], [p.id]);
		}
		// 3. Farm over the cap: release the least promising.
		const farm = org.filter((p) => p.level === "FARM").sort((a, b) => farmValue(a) - farmValue(b));
		while (farm.length > CONFIG.farmMax) {
			release(state, farm.shift().id);
			released++;
		}
	}
	return { user: state.teams.some((t) => t.id === state.userTeamId) ? rosterProblems(state, state.userTeamId) : [], signed, released };
}

/** How much a club wants to keep a farm player: potential matters more the younger he is. @param {Player} p */
export function farmValue(p) {
	const youth = clamp((27 - p.age) / 8, 0, 1);
	return overall(p) * (1 - youth * 0.6) + overall(p, "potential") * youth * 0.6;
}
