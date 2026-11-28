import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../public/js/config.js";
import { generateLeague } from "../public/js/league.js";
import { projectWar, marketSalary } from "../public/js/value.js";
import {
	payroll, budgetRoom, setBudgets, offseasonContracts, arbCases, nonTender, extensionAsk, extend, release,
	promote, demote, swapLevels, rosterProblems, rosterCounts, startFreeAgency, faAsk, makeOffer, runFaRound,
	finishFreeAgency, aiFillRosters, orgPlayers, faPool, faOpen, presentValue, priceLevel,
} from "../public/js/contracts.js";

const USER = "CAN";
const fresh = (seed = "c-test") => generateLeague(seed, USER);
const teamOf = (s, id) => s.teams.find((t) => t.id === id);
const players = (s) => Object.values(s.players);

test("starting payrolls land at 85-100% of budget; small markets carry more pre-arb players", () => {
	for (const seed of ["s1", "s2", "s3"]) {
		const s = generateLeague(seed, USER);
		const preArb = { small: [], mid: [], large: [] };
		for (const t of s.teams) {
			const r = payroll(s, t.id) / t.budget;
			assert.ok(r >= 0.85 && r <= 1, `${seed} ${t.id} payroll/budget ${r.toFixed(2)}`);
			preArb[t.market].push(players(s).filter((p) => p.teamId === t.id && p.level === "MLB" && p.service < CONFIG.preArbYears).length);
		}
		const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
		assert.ok(avg(preArb.small) > avg(preArb.large), `${seed}: small ${avg(preArb.small)} vs large ${avg(preArb.large)}`);
	}
});

test("payroll counts contracts, dead money and scouting", () => {
	const s = fresh();
	const t = teamOf(s, "BAY");
	const contracts = players(s).filter((p) => p.teamId === "BAY").reduce((x, p) => x + p.contract.salary, 0);
	t.deadMoney.push({ playerId: "x", salary: 1234, years: 2 });
	assert.equal(payroll(s, "BAY"), contracts + 1234 + t.scoutLevel * CONFIG.scoutCostPerLevel);
	assert.equal(budgetRoom(s, "BAY"), t.budget - payroll(s, "BAY"));
});

test("setBudgets: market base nudged by record, within +/-10%", () => {
	const s = fresh();
	s.teams.forEach((t, i) => (t.record = { wins: 50 + i * 3, losses: 100 - i * 3, rs: 0, ra: 0 }));
	setBudgets(s);
	for (const t of s.teams) {
		const base = CONFIG.budgetByMarket[t.market];
		assert.ok(t.budget >= base * 0.9 && t.budget <= base * 1.1, `${t.id} ${t.budget}`);
	}
	const best = s.teams.at(-1), worst = s.teams[0];
	assert.ok(best.budget / CONFIG.budgetByMarket[best.market] > worst.budget / CONFIG.budgetByMarket[worst.market]);
});

test("offseasonContracts: expiring vets leave, pre-arb renew at min, arb >= 80% of prior", () => {
	const s = fresh();
	s.phase = "offseason";
	const before = Object.fromEntries(players(s).filter((p) => p.contract).map((p) => [p.id, { ...p.contract, service: p.service, teamId: p.teamId }]));
	const out = offseasonContracts(s);
	for (const [id, c] of Object.entries(before)) {
		const p = s.players[id];
		if (c.years > 1) {
			if (p.teamId) assert.equal(p.contract.years, c.years - 1);
			continue;
		}
		if (c.service >= 6) {
			assert.equal(p.teamId, null);
			assert.equal(p.contract, null);
			assert.ok(out.freeAgents.includes(id));
		} else if (c.service < CONFIG.preArbYears) {
			assert.equal(p.contract.kind, "min");
			assert.equal(p.contract.salary, CONFIG.minSalary);
			assert.equal(p.contract.signedYear, s.year + 1);
		} else if (p.teamId) {
			assert.equal(p.contract.kind, "arb");
			assert.ok(p.contract.salary >= Math.round((c.salary * 0.8) / 50) * 50, `${id} ${p.contract.salary} vs prior ${c.salary}`);
			assert.equal(p.contract.prevSalary, c.salary);
		}
	}
	assert.ok(out.arb.length > 0 && out.freeAgents.length > 0);
	const user = arbCases(s, USER);
	for (const a of user) assert.equal(s.players[a.playerId].teamId, USER);
	// The user's arb cases are never non-tendered by the AI.
	assert.ok(!out.nonTendered.some((id) => before[id].teamId === USER));
});

test("nonTender: only this offseason's arb/min deals, no dead money", () => {
	const s = fresh();
	s.phase = "offseason";
	offseasonContracts(s);
	const arb = arbCases(s, USER)[0];
	assert.ok(arb, "user has an arb case");
	const dead = teamOf(s, USER).deadMoney.length;
	assert.equal(nonTender(s, arb.playerId).ok, true);
	assert.equal(s.players[arb.playerId].teamId, null);
	assert.equal(teamOf(s, USER).deadMoney.length, dead);
	const vet = players(s).find((p) => p.teamId === USER && p.contract.kind === "fa");
	if (vet) assert.equal(nonTender(s, vet.id).ok, false);
	assert.equal(s.transactions.at(-1).kind, "nontender");
});

test("extensions: ask discounts for control, offer at ask accepted, below rejected", () => {
	const s = fresh();
	const p = players(s).find((q) => q.teamId === USER && q.level === "MLB" && projectWar(q) > 1.5 && q.service < 3);
	assert.ok(p);
	const askControl = extensionAsk(s, p.id, 5);
	const svc = p.service;
	p.service = 6;
	const askFree = extensionAsk(s, p.id, 5);
	p.service = svc;
	assert.ok(askControl.salary < askFree.salary, `${askControl.salary} < ${askFree.salary}`);
	teamOf(s, USER).budget += 50000;
	const low = extend(s, p.id, 5, askControl.salary - 500);
	assert.equal(low.ok, false);
	assert.match(low.error, /wants at least/);
	assert.equal(extend(s, p.id, 5, askControl.salary).ok, true);
	assert.deepEqual([p.contract.kind, p.contract.years, p.contract.salary], ["ext", 5, askControl.salary]);
	assert.equal(s.transactions.at(-1).kind, "extend");
	assert.ok(s.news[0].includes(p.last));
});

test("release puts the rest of the deal on the books and it pays down", () => {
	const s = fresh();
	const p = players(s).find((q) => q.teamId === "BAY" && q.contract.years >= 2);
	const { salary, years } = p.contract;
	const before = payroll(s, "BAY");
	assert.equal(release(s, p.id).ok, true);
	assert.equal(p.teamId, null);
	assert.equal(payroll(s, "BAY"), before);
	s.phase = "offseason";
	offseasonContracts(s);
	const d = teamOf(s, "BAY").deadMoney.find((x) => x.playerId === p.id);
	if (years > 1) assert.deepEqual([d.salary, d.years], [salary, years - 1]);
});

test("promote/demote legality and rosterProblems", () => {
	const s = fresh();
	const farmP = orgPlayers(s, USER).find((p) => p.level === "FARM");
	assert.equal(promote(s, farmP.id).ok, false, "26-man roster is full");
	const mlbH = orgPlayers(s, USER).find((p) => p.level === "MLB" && p.type === "H");
	assert.equal(demote(s, mlbH.id).ok, false, "farm is full");
	// Swap works with both full.
	const farmH = orgPlayers(s, USER).find((p) => p.level === "FARM" && p.type === "H");
	assert.equal(swapLevels(s, farmH.id, mlbH.id).ok, true);
	assert.equal(rosterCounts(s, USER).mlb, 26);
	// Make farm room, then demote leaves MLB at 25 -> a problem.
	release(s, orgPlayers(s, USER).find((p) => p.level === "FARM").id);
	assert.equal(demote(s, farmH.id).ok, true);
	assert.ok(rosterProblems(s, USER).some((m) => /needs 26/.test(m)));
	// Pitcher cap.
	const c = rosterCounts(s, USER);
	if (c.mlbPitchers >= CONFIG.mlbMaxPitchers) {
		const fp = orgPlayers(s, USER).find((p) => p.level === "FARM" && p.type === "P");
		if (fp) assert.equal(promote(s, fp.id).ok, false);
	}
	teamOf(s, USER).budget = 1000;
	assert.ok(rosterProblems(s, USER).some((m) => /over budget/.test(m)));
});

test("free agency: asks fall each round; offers validated against budget and roster", () => {
	const s = fresh();
	s.phase = "freeagency";
	startFreeAgency(s);
	assert.ok(faOpen(s));
	const fa = faPool(s).sort((a, b) => projectWar(b) - projectWar(a))[0];
	const a0 = faAsk(s, fa.id);
	s.freeAgency.round = 3;
	const a3 = faAsk(s, fa.id);
	assert.ok(a3.salary <= a0.salary);
	s.freeAgency.round = 0;
	assert.equal(makeOffer(s, USER, fa.id, 0, 1000).ok, false);
	assert.equal(makeOffer(s, USER, fa.id, 2, 100).ok, false);
	assert.equal(makeOffer(s, USER, "nope", 1, 1000).ok, false);
	const signedGuy = players(s).find((p) => p.teamId === "BAY");
	assert.equal(makeOffer(s, USER, signedGuy.id, 1, 1000).ok, false);
	assert.match(makeOffer(s, USER, fa.id, 1, 1000).error, /40-man/);
	release(s, orgPlayers(s, USER).find((q) => q.level === "FARM").id);
	teamOf(s, USER).budget = payroll(s, USER) + 500;
	assert.match(makeOffer(s, USER, fa.id, 1, 1000).error, /budget/);
	teamOf(s, USER).budget += 5000;
	assert.deepEqual(makeOffer(s, USER, fa.id, 1, 1000), { ok: true, signed: false });
	assert.match(makeOffer(s, USER, faPool(s).find((q) => q.id !== fa.id).id, 1, 1000).error, /40-man/, "open offers hold org spots");
});

test("runFaRound: best PV offer that clears the ask wins; deterministic", () => {
	const run = () => {
		const s = fresh("fa-run");
		s.phase = "freeagency";
		// Shut AI clubs out of the market so only the two test offers exist.
		for (const t of s.teams) t.budget = payroll(s, t.id);
		startFreeAgency(s);
		const p = faPool(s).sort((a, b) => projectWar(b) - projectWar(a))[0];
		const ask = faAsk(s, p.id);
		const user = teamOf(s, USER), rival = teamOf(s, "BAY");
		// Make org room for both.
		release(s, orgPlayers(s, USER).find((q) => q.level === "FARM").id);
		release(s, orgPlayers(s, "BAY").find((q) => q.level === "FARM").id);
		user.budget = payroll(s, USER) + ask.salary + 2000;
		rival.budget = payroll(s, "BAY") + ask.salary + 1000;
		assert.equal(makeOffer(s, USER, p.id, ask.years, ask.salary + 2000).ok, true);
		assert.equal(makeOffer(s, "BAY", p.id, ask.years, ask.salary + 1000).ok, true);
		const r = runFaRound(s);
		return { s, p, r };
	};
	const a = run(), b = run();
	assert.equal(a.p.teamId, USER);
	assert.equal(a.p.contract.kind, "fa");
	assert.deepEqual(a.r, b.r);
	assert.equal(a.s.freeAgency.offers.length, 0, "offers expire each round");
	assert.equal(a.s.freeAgency.round, 1);
});

test("an offer below the ask waits; after FA, leftovers sign at min-ish", () => {
	const s = fresh();
	s.phase = "freeagency";
	for (const t of s.teams) t.budget = payroll(s, t.id);
	startFreeAgency(s);
	const p = faPool(s).sort((a, b) => projectWar(b) - projectWar(a))[0];
	const ask = faAsk(s, p.id);
	release(s, orgPlayers(s, USER).find((q) => q.level === "FARM").id);
	teamOf(s, USER).budget = payroll(s, USER) + ask.salary * 2;
	makeOffer(s, USER, p.id, 1, Math.max(CONFIG.minSalary, Math.round(ask.salary / 4 / 50) * 50));
	runFaRound(s);
	assert.equal(p.teamId, null);
	for (let i = 1; i < CONFIG.freeAgencyRounds; i++) runFaRound(s);
	finishFreeAgency(s);
	assert.equal(faOpen(s), false);
	const post = faAsk(s, p.id);
	assert.equal(post.years, 1);
	assert.ok(post.salary <= Math.max(CONFIG.minSalary, marketSalary(projectWar(p)) * priceLevel(s) * 0.2));
	const r = makeOffer(s, USER, p.id, post.years, post.salary);
	assert.deepEqual(r, { ok: true, signed: true });
	assert.equal(p.teamId, USER);
});

test("full FA keeps AI clubs within budget and orgs within 40", () => {
	const s = fresh("fa-full");
	s.phase = "offseason";
	offseasonContracts(s);
	s.phase = "freeagency";
	startFreeAgency(s);
	let signed = 0;
	for (let i = 0; i < CONFIG.freeAgencyRounds; i++) signed += runFaRound(s).signed.length;
	finishFreeAgency(s);
	assert.ok(signed > 10, `signed ${signed}`);
	for (const t of s.teams) {
		assert.ok(payroll(s, t.id) <= t.budget || arbCases(s, t.id).length, `${t.id} over budget`);
		assert.ok(rosterCounts(s, t.id).org <= 40);
	}
});

test("aiFillRosters: AI clubs legal and within budget; the user's club untouched", () => {
	const s = fresh("fill");
	// Punch holes: retire a few MLB pitchers and hitters on every club.
	for (const t of s.teams) {
		const mlb = orgPlayers(s, t.id).filter((p) => p.level === "MLB");
		for (const p of [...mlb.filter((p) => p.type === "P").slice(0, 3), ...mlb.filter((p) => p.type === "H").slice(0, 3)]) {
			p.retired = true;
			p.teamId = null;
			p.level = null;
			p.contract = null;
		}
	}
	const userLevels = orgPlayers(s, USER).map((p) => `${p.id}:${p.level}`).sort();
	s.phase = "preseason";
	const out = aiFillRosters(s);
	for (const t of s.teams) {
		if (t.id === USER) continue;
		const probs = rosterProblems(s, t.id);
		assert.deepEqual(probs, [], `${t.id}: ${probs.join("; ")}`);
	}
	assert.deepEqual(orgPlayers(s, USER).map((p) => `${p.id}:${p.level}`).sort(), userLevels);
	assert.ok(out.user.some((m) => /needs 26/.test(m)));
	assert.ok(s.transactions.some((t) => t.kind === "sign"));
});

test("present value discounts later years", () => {
	assert.equal(presentValue(1, 1000), 1000);
	assert.ok(presentValue(3, 1000) < 3000 && presentValue(3, 1000) > 2500);
});

test("aiFillRosters can fill the user's club on request", () => {
	const s = fresh("fill-user");
	for (const p of orgPlayers(s, USER).filter((p) => p.level === "MLB").slice(0, 4)) release(s, p.id);
	s.phase = "preseason";
	assert.ok(aiFillRosters(s).user.length > 0);
	aiFillRosters(s, { includeUser: true });
	assert.deepEqual(rosterProblems(s, USER).filter((m) => !/budget/.test(m)), []);
});
