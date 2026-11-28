// Acceptance gate 3: the economy holds over 10 seasons.
// Runs draft -> develop/retire -> budgets/contracts -> free agency -> preseason
// roster fill for every club (no user club: all 16 run on AI). The season itself is
// FAKED here (records weighted by MLB roster strength) so this gate doesn't depend
// on sim.js; swap fakeSeason() for the real sim once it lands.
//
// Also gated: every preseason the league stays near 40-man orgs (>= 620 total,
// no club under 38), and after six seasons the star supply holds (65+ / 70+
// counts, same targets as the new-game check in balance.mjs).
//
// Usage: node scripts/economy.mjs [seasons=10] [seeds=econ-1,econ-2,econ-3] [--verbose] [--real-sim]
//   --real-sim  play each season with sim.js (simToEnd) instead of the fake records
//   DPW=4500    env override of CONFIG.dollarsPerWar, to check the economy holds at other price levels
import { CONFIG } from "../public/js/config.js";
if (process.env.DPW) CONFIG.dollarsPerWar = Number(process.env.DPW);
import { stream } from "../public/js/rng.js";
import { overall } from "../public/js/players.js";
import { projectWar } from "../public/js/value.js";
import { generateLeague } from "../public/js/league.js";
import { ageAndDevelop, retirements } from "../public/js/develop.js";
import {
	payroll, setBudgets, offseasonContracts, arbCases, startFreeAgency, runFaRound, finishFreeAgency,
	aiFillRosters, rosterCounts, faPool, lastStandings, ORG_MAX,
} from "../public/js/contracts.js";
import { generateDraftClass, startDraft, simDraftToUser, finishDraft } from "../public/js/draft.js";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const verbose = process.argv.includes("--verbose");
const realSim = process.argv.includes("--real-sim") ? await import("../public/js/sim.js") : null;
const SEASONS = Number(args[0] ?? 10);
const SEEDS = (args[1] ?? "econ-1,econ-2,econ-3").split(",");

/** @param {import("../public/js/types.js").GameState} state */
function fakeSeason(state) {
	const games = CONFIG.gamesPerOpponent * (CONFIG.teams - 1);
	const rng = stream(state.seed, "fakeseason", state.year);
	const str = state.teams.map((t) => {
		const mlb = Object.values(state.players).filter((p) => p.teamId === t.id && p.level === "MLB");
		return mlb.reduce((s, p) => s + Math.max(-1, projectWar(p)), 0);
	});
	const mean = str.reduce((a, b) => a + b, 0) / str.length;
	state.teams.forEach((t, i) => {
		const wins = Math.round(Math.min(games - 45, Math.max(45, games / 2 + (str[i] - mean) * 1.2 + rng.normal(0, 5))));
		t.record = { wins, losses: games - wins, rs: 0, ra: 0 };
	});
	const st = lastStandings(state);
	state.history.push({ year: state.year, standings: st, champion: st[rng.int(0, 3)].teamId, runnerUp: st[3].teamId, awards: { mvp: "", cy: "", roy: "" } });
}

/** All the invariants; returns a list of failures. */
function check(state, label) {
	const fails = [];
	const players = Object.values(state.players);
	const ids = new Set();
	for (const p of players) {
		if (ids.has(p.id)) fails.push(`${label}: duplicate player id ${p.id}`);
		ids.add(p.id);
		if (p.retired && (p.teamId || p.contract)) fails.push(`${label}: retired ${p.id} still on ${p.teamId}`);
		if (p.teamId && !state.teams.some((t) => t.id === p.teamId)) fails.push(`${label}: ${p.id} on unknown team ${p.teamId}`);
		if (p.teamId && (!p.contract || !p.level)) fails.push(`${label}: ${p.id} on ${p.teamId} without contract/level`);
		if (!p.teamId && (p.contract || p.level)) fails.push(`${label}: free agent ${p.id} has contract/level`);
	}
	// "No player on two teams": rosters built from scratch per team must be disjoint.
	const seen = new Map();
	for (const t of state.teams) {
		for (const p of players.filter((q) => q.teamId === t.id)) {
			if (seen.has(p.id)) fails.push(`${label}: ${p.id} on ${seen.get(p.id)} and ${t.id}`);
			seen.set(p.id, t.id);
		}
		const c = rosterCounts(state, t.id);
		if (c.mlb !== CONFIG.mlbRoster) fails.push(`${label}: ${t.id} MLB roster ${c.mlb}`);
		if (c.mlbPitchers < CONFIG.mlbMinPitchers || c.mlbPitchers > CONFIG.mlbMaxPitchers) {
			const orgP = players.filter((q) => q.teamId === t.id && q.type === "P").length;
			fails.push(`${label}: ${t.id} MLB pitchers ${c.mlbPitchers} (org ${c.org}, org P ${orgP}, room ${t.budget - payroll(state, t.id)}, budget ${t.budget}, ${["min", "arb", "fa", "ext"].map((k) => k + " " + players.filter((q) => q.teamId === t.id && q.contract?.kind === k).reduce((x, q) => x + q.contract.salary, 0)).join(", ")}, dead ${t.deadMoney.reduce((x, d) => x + d.salary, 0)})`);
		}
		if (c.farm > CONFIG.farmMax) fails.push(`${label}: ${t.id} farm ${c.farm}`);
		// Budget: over only by this offseason's arb raises.
		const arbRaise = arbCases(state, t.id).reduce((s, a) => s + Math.max(0, a.salary - a.prevSalary), 0);
		const pay = payroll(state, t.id);
		if (pay - arbRaise > t.budget) fails.push(`${label}: ${t.id} payroll ${pay} > budget ${t.budget} (arb raises ${arbRaise})`);
	}
	return fails;
}

function snapshot(state) {
	const org = Object.values(state.players).filter((p) => p.teamId);
	const mlb = org.filter((p) => p.level === "MLB");
	const mean = (a) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
	const fa = faPool(state);
	const ratios = state.teams.map((t) => payroll(state, t.id) / t.budget);
	return {
		year: state.year,
		mlbAge: mean(mlb.map((p) => p.age)),
		orgAge: mean(org.map((p) => p.age)),
		mlbOld: mlb.filter((p) => p.age >= 36).length / mlb.length,
		mlbYoung: mlb.filter((p) => p.age <= 23).length / mlb.length,
		mlbOvr: mean(mlb.map((p) => overall(p))),
		org: org.length,
		minOrg: Math.min(...state.teams.map((t) => org.filter((p) => p.teamId === t.id).length)),
		fa: fa.length,
		faGood: fa.filter((p) => projectWar(p) >= 2).length,
		goodList: fa.filter((p) => projectWar(p) >= 2).map((p) => `${p.id}:${p.age}/${overall(p)}/${projectWar(p).toFixed(1)}/${p.type === "H" ? p.pos : p.role}`).join(" "),
		payMin: Math.min(...ratios),
		payAvg: mean(ratios),
		payMax: Math.max(...ratios),
		rooms: state.teams.map((t) => t.budget - payroll(state, t.id)).join(","),
		active: Object.values(state.players).filter((p) => !p.retired).length,
		stars65: org.filter((p) => overall(p) >= 65).length,
		stars70: org.filter((p) => overall(p) >= 70).length,
		best: Math.max(...org.map((p) => overall(p))),
	};
}

const f2 = (x) => x.toFixed(2);
let allFails = [];
// Star supply after STAR_YEAR seasons of the real offseason loop (draft, development,
// retirement, contracts, FA), averaged over the seeds. Same targets as the new-game
// check in balance.mjs: the league keeps its stars instead of regressing to the middle.
const STAR_YEAR = 6;
/** Preseason org floors: league-wide total and per club (all clubs are AI here). */
const ORG_FLOOR_LEAGUE = 620, ORG_FLOOR_CLUB = 38;
const STAR_RANGES = { stars65: [25, 40], stars70: [6, 12] };
/** @type {{seed:string, stars65:number, stars70:number, best:number}[]} */
const starRows = [];
for (const seed of SEEDS) {
	const state = generateLeague(seed, "");
	state.userTeamId = ""; // every club on AI
	const snaps = [];
	const log = [];
	// Year 1 preseason.
	generateDraftClass(state);
	aiFillRosters(state);
	allFails.push(...check(state, `${seed} ${state.year} start`));
	snaps.push(snapshot(state));
	for (let s = 0; s < SEASONS; s++) {
		state.phase = "regular";
		if (realSim) {
			state.schedule = [];
			state.day = 0;
			realSim.simToEnd(state);
			const st = lastStandings(state);
			state.history.push({ year: state.year, standings: st, champion: st[0].teamId, runnerUp: st[1].teamId, awards: { mvp: "", cy: "", roy: "" } });
		} else fakeSeason(state);
		state.phase = "draft";
		startDraft(state);
		simDraftToUser(state);
		finishDraft(state);
		state.phase = "offseason";
		const dev = ageAndDevelop(state);
		const ret = retirements(state);
		setBudgets(state);
		const oc = offseasonContracts(state);
		state.phase = "freeagency";
		startFreeAgency(state);
		const poolStart = faPool(state).length;
		let signedFa = 0;
		for (let r = 0; r < CONFIG.freeAgencyRounds; r++) signedFa += runFaRound(state).signed.length;
		finishFreeAgency(state);
		state.year++;
		state.phase = "preseason";
		for (const t of state.teams) t.record = { wins: 0, losses: 0, rs: 0, ra: 0 };
		generateDraftClass(state);
		const fill = aiFillRosters(state);
		allFails.push(...check(state, `${seed} ${state.year} start`));
		const snap = snapshot(state);
		snaps.push(snap);
		log.push({ year: state.year, retired: ret.length, busts: dev.busts.length, breakouts: dev.breakouts.length, newFA: oc.freeAgents.length, arb: oc.arb.length, nonTender: oc.nonTendered.length, poolStart, signedFa, fillSigned: fill.signed, fillReleased: fill.released });
	}
	console.log(`\nseed ${seed}`);
	console.log("year  mlbAge orgAge  36+   <=23  mlbOvr  org(min)  FA(war2+)  pay/budget min/avg/max   active  65+/70+/best");
	for (const s of snaps)
		console.log(`${s.year}  ${s.mlbAge.toFixed(1)}   ${s.orgAge.toFixed(1)}   ${f2(s.mlbOld)}  ${f2(s.mlbYoung)}  ${s.mlbOvr.toFixed(1)}   ${s.org}(${s.minOrg})  ${s.fa}(${s.faGood})    ${f2(s.payMin)}/${f2(s.payAvg)}/${f2(s.payMax)}    ${s.active}   ${s.stars65}/${s.stars70}/${s.best}`);
	if (snaps.length > STAR_YEAR) starRows.push({ seed, ...snaps[STAR_YEAR] });
	if (verbose) for (const l of log) console.log(JSON.stringify(l));
	// Stability gates on the series.
	const first = snaps[0], last = snaps.at(-1);
	for (const s of snaps) {
		if (s.mlbAge < 26 || s.mlbAge > 31) allFails.push(`${seed} ${s.year}: MLB mean age ${s.mlbAge.toFixed(1)} outside 26-31`);
		if (s.mlbOld > 0.1) allFails.push(`${seed} ${s.year}: ${f2(s.mlbOld)} of MLB players are 36+`);
		if (s.mlbYoung > 0.25) allFails.push(`${seed} ${s.year}: ${f2(s.mlbYoung)} of MLB players are 23 or younger`);
		if (s.fa > 150) allFails.push(`${seed} ${s.year}: FA pool ${s.fa} after preseason (max 150)`);
		if (process.env.DEBUG && s.faGood > 0) console.log(s.year, "rooms", s.rooms, s.goodList);
		if (s.faGood > 4) allFails.push(`${seed} ${s.year}: ${s.faGood} unsigned 2+ WAR free agents`);
		if (s.org < CONFIG.teams * CONFIG.mlbRoster || s.org > CONFIG.teams * ORG_MAX) allFails.push(`${seed} ${s.year}: org total ${s.org}`);
		// Farms refill: the league stays near 40-man orgs (draft + undrafted and leftover free agents).
		if (s.org < ORG_FLOOR_LEAGUE) allFails.push(`${seed} ${s.year}: org total ${s.org} below ${ORG_FLOOR_LEAGUE}`);
		if (s.minOrg < ORG_FLOOR_CLUB) allFails.push(`${seed} ${s.year}: a club's org is ${s.minOrg} (min ${ORG_FLOOR_CLUB})`);
	}
	if (Math.abs(last.mlbAge - first.mlbAge) > 2) allFails.push(`${seed}: MLB mean age drifted ${f2(first.mlbAge)} -> ${f2(last.mlbAge)}`);
	if (Math.abs(last.mlbOvr - first.mlbOvr) > 4) allFails.push(`${seed}: MLB mean overall drifted ${f2(first.mlbOvr)} -> ${f2(last.mlbOvr)}`);
}

if (starRows.length) {
	const avgOf = (k) => starRows.reduce((a, r) => a + r[k], 0) / starRows.length;
	console.log(`\nstars after ${STAR_YEAR} seasons: ${starRows.map((r) => `${r.seed} ${r.stars65}/${r.stars70}/${r.best}`).join(", ")} (65+/70+/best)`);
	for (const [k, [lo, hi]] of Object.entries(STAR_RANGES)) {
		const v = avgOf(k);
		console.log(`  ${k} avg ${v.toFixed(1)} (target ${lo}-${hi})`);
		if (v < lo || v > hi) allFails.push(`players ${k === "stars65" ? "65+" : "70+"} after ${STAR_YEAR} seasons: avg ${v.toFixed(1)} outside ${lo}-${hi}`);
	}
}

if (allFails.length) {
	console.log(`\nECONOMY GATE FAILED (${allFails.length}):`);
	for (const f of allFails.slice(0, 40)) console.log("  " + f);
	process.exit(1);
}
console.log("\neconomy gate: OK");
