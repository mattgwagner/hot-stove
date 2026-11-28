// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateLeague } from "../public/js/league.js";
import { CONFIG } from "../public/js/config.js";
import { orgPlayers, packageValue, perceivedSurplus, surplusValue } from "../public/js/value.js";
import {
	evaluateTrade, counterOffer, whatWouldItTake, executeTrade, isTradeWindowOpen, tradeDeadlineDay, contentionStatus, payroll,
	proposeTrade, MARGIN_BASE_WAR,
} from "../public/js/trade.js";

const USER = "ELM";
const AI = "CAN";
const fresh = () => generateLeague("trade-test", USER);
/** @param {any} s @param {string} t */
const bySurplus = (s, t) => orgPlayers(s, t).sort((a, b) => surplusValue(b, s) - surplusValue(a, s));
/** Free n of a club's 40-man spots (drop its worst farm guys). */
function makeRoom(s, t, n) {
	const farm = orgPlayers(s, t).filter((p) => p.level === "FARM").sort((a, b) => surplusValue(a, s) - surplusValue(b, s));
	for (let i = 0; i < n; i++) {
		farm[i].teamId = null;
		farm[i].level = null;
	}
}

test("trade window: open through the deadline, shut until the playoffs end", () => {
	const s = fresh();
	assert.equal(tradeDeadlineDay(s), Math.round(150 * CONFIG.tradeDeadlineFraction));
	s.schedule = [{ day: 0, home: "BAY", away: "CAN", score: null }, { day: 119, home: "BAY", away: "CAN", score: null }];
	assert.equal(tradeDeadlineDay(s), 80);
	for (const ph of ["preseason", "draft", "offseason", "freeagency"]) {
		s.phase = /** @type {any} */ (ph);
		assert.ok(isTradeWindowOpen(s), ph);
	}
	s.phase = "regular";
	s.day = 80;
	assert.ok(isTradeWindowOpen(s));
	s.day = 81;
	assert.ok(!isTradeWindowOpen(s));
	const ev = evaluateTrade(s, { fromTeam: USER, toTeam: AI, give: [bySurplus(s, USER)[0].id], get: [] });
	assert.equal(ev.accept, false);
	assert.match(ev.reason, /deadline/i);
	s.phase = "playoffs";
	assert.ok(!isTradeWindowOpen(s));
	assert.ok(isTradeWindowOpen(s, 9999) === false);
});

test("accept implies the AI wins by its required margin; even trades are declined", () => {
	const s = fresh();
	const mine = orgPlayers(s, USER);
	const theirs = orgPlayers(s, AI);
	let accepted = 0;
	let evenDeclined = 0;
	for (let i = 0; i < 60; i++) {
		const pr = { fromTeam: USER, toTeam: AI, give: [mine[i % mine.length].id], get: [theirs[(i * 7) % theirs.length].id] };
		const ev = evaluateTrade(s, pr, { record: false });
		if (ev.accept) {
			accepted++;
			assert.ok(ev.margin >= 0 && ev.aiGets - ev.aiGives >= ev.required && ev.required > 0);
		}
		// dead even = inside the AI's flat margin
		if (Math.abs(ev.aiGets - ev.aiGives) < MARGIN_BASE_WAR * CONFIG.dollarsPerWar) {
			assert.equal(ev.accept, false, "dead-even deal accepted");
			evenDeclined++;
		}
		assert.ok(typeof ev.reason === "string" && ev.reason.length > 3);
	}
	assert.ok(accepted > 0, "AI accepted nothing");
});

test("lopsided deals: a gift is accepted, a star for nothing is not", () => {
	const s = fresh();
	const star = bySurplus(s, AI)[0];
	const ask = evaluateTrade(s, { fromTeam: USER, toTeam: AI, give: [], get: [star.id] }, { record: false });
	assert.equal(ask.accept, false);
	const myBest = bySurplus(s, USER)[0];
	const theirWorst = bySurplus(s, AI).at(-1);
	const gift = evaluateTrade(s, { fromTeam: USER, toTeam: AI, give: [myBest.id], get: [theirWorst.id] }, { record: false });
	assert.equal(gift.accept, true, gift.reason);
});

test("quantity for quality: three decent players don't buy a club's best player", () => {
	const s = fresh();
	makeRoom(s, AI, 3);
	let tried = 0;
	// the club's best few players (the very best can be out of reach of any trio)
	for (const star of bySurplus(s, AI).slice(0, 4)) {
	const v = perceivedSurplus(star, s, AI);
	const pool = bySurplus(s, USER).filter((p) => perceivedSurplus(p, s, AI) < 0.5 * v && perceivedSurplus(p, s, AI) > 0.15 * v);
	for (let i = 0; i + 2 < pool.length && tried < 15; i++) {
		for (let j = i + 1; j + 1 < pool.length && tried < 15; j++) {
			const trio = [pool[i], pool[j], pool[j + 1]];
			const sum = trio.reduce((a, p) => a + perceivedSurplus(p, s, AI), 0);
			if (sum < 1.0 * v || sum > 1.3 * v) continue;
			tried++;
			const ev = evaluateTrade(s, { fromTeam: USER, toTeam: AI, give: trio.map((p) => p.id), get: [star.id] }, { record: false });
			assert.equal(ev.accept, false, `3-for-1 at ${(sum / v).toFixed(2)}x accepted`);
		}
	}
	}
	assert.ok(tried > 0, "no 3-for-1 packages found to test");
});

test("40-man legality and payroll budget are hard blockers", () => {
	const s = fresh();
	assert.equal(orgPlayers(s, AI).length, 40);
	const mine = bySurplus(s, USER);
	const theirWorst = bySurplus(s, AI).at(-1);
	const ev = evaluateTrade(s, { fromTeam: USER, toTeam: AI, give: [mine[0].id, mine[1].id], get: [theirWorst.id] }, { record: false });
	assert.equal(ev.accept, false);
	assert.match(ev.reason, /40-man/);

	const s2 = fresh();
	const ai = s2.teams.find((t) => t.id === AI);
	ai.budget = payroll(s2, AI);
	const pricey = orgPlayers(s2, USER).sort((a, b) => b.contract.salary - a.contract.salary)[0];
	const cheap = orgPlayers(s2, AI).filter((p) => p.contract.salary === CONFIG.minSalary)[0];
	const ev2 = evaluateTrade(s2, { fromTeam: USER, toTeam: AI, give: [pricey.id], get: [cheap.id] }, { record: false });
	assert.equal(ev2.accept, false);
	assert.match(ev2.reason, /salary/i);
});

test("probing: noise is fixed (no re-rolls) and repeated tweaks raise the bar", () => {
	const s = fresh();
	const pr = { fromTeam: USER, toTeam: AI, give: [bySurplus(s, USER)[3].id], get: [bySurplus(s, AI)[2].id] };
	const a = evaluateTrade(s, pr, { record: false });
	const b = evaluateTrade(s, pr, { record: false });
	assert.deepEqual(a, b);
	const evs = [];
	for (let i = 0; i < 5; i++) evs.push(evaluateTrade(s, pr));
	assert.ok(evs[4].required > evs[0].required, "fatigue");
	assert.ok(evs[4].margin < evs[0].margin);
	// a new day resets it
	s.phase = "regular";
	s.day = 5;
	assert.equal(evaluateTrade(s, pr, { record: false }).required < evs[4].required, true);
});

test("counterOffer returns an acceptable modification", () => {
	const s = fresh();
	const target = bySurplus(s, AI)[4];
	let found = 0;
	for (const p of bySurplus(s, USER).slice(5, 25)) {
		const pr = { fromTeam: USER, toTeam: AI, give: [p.id], get: [target.id] };
		const ev = evaluateTrade(s, pr, { record: false });
		if (ev.accept) continue;
		const c = counterOffer(s, pr);
		if (!c) continue;
		found++;
		assert.notDeepEqual(c, pr);
		assert.ok(c.get.includes(target.id) || c.get.length < pr.get.length);
		assert.ok(c.give.length <= pr.give.length + 1);
		assert.equal(evaluateTrade(s, c, { record: false }).accept, true);
	}
	assert.ok(found > 0, "no counters produced");
});

test("whatWouldItTake builds a package the AI accepts", () => {
	const s = fresh();
	const target = bySurplus(s, AI)[6];
	const w = whatWouldItTake(s, AI, [target.id]);
	assert.ok(w, "no package");
	assert.equal(w.evaluation.accept, true);
	assert.ok(w.proposal.give.length >= 1 && w.proposal.give.length <= 4);
	assert.equal(w.proposal.get[0], target.id);
	// anything else on their side is a throw-in for 40-man room
	for (const id of w.proposal.get.slice(1)) assert.equal(s.players[id].teamId, AI);
	assert.ok(orgPlayers(s, AI).length - w.proposal.get.length + w.proposal.give.length <= CONFIG.mlbRoster + CONFIG.farmMax);
});

test("proposeTrade: every no says why and what would get it done", () => {
	const s = fresh();
	const mine = orgPlayers(s, USER);
	const theirs = orgPlayers(s, AI);
	let nos = 0, counters = 0, packages = 0;
	for (let i = 0; i < 40; i++) {
		const give = [mine[(i * 3) % mine.length].id];
		if (i % 3 === 0) give.push(mine[(i * 5 + 1) % mine.length].id);
		const pr = { fromTeam: USER, toTeam: AI, give: [...new Set(give)], get: [theirs[(i * 7) % theirs.length].id] };
		s.tradeTalks = undefined;
		const r = proposeTrade(s, pr);
		assert.ok(r.evaluation.reason.length > 3);
		if (r.evaluation.accept) {
			assert.equal(r.counter, null);
			assert.equal(r.ask, "");
			continue;
		}
		nos++;
		assert.ok(r.ask.length > 3, `no ask for "${r.evaluation.reason}"`);
		const deal = r.counter ?? r.package;
		if (deal) {
			if (r.counter) counters++;
			else packages++;
			// it's a real offer: the AI takes it as the user's next attempt
			assert.equal(evaluateTrade(s, deal).accept, true, r.ask);
			// and the ask names who's added
			for (const id of deal.give.filter((x) => !pr.give.includes(x))) assert.ok(r.ask.includes(s.players[id].last), r.ask);
		} else assert.match(r.ask, /not moving|not interested|tomorrow|payroll|roster room/);
	}
	assert.ok(nos > 0 && counters > 0, `${nos} nos, ${counters} counters, ${packages} packages`);
});

test("proposeTrade: roster-blocked deals still get a counter", () => {
	const s = fresh();
	assert.equal(orgPlayers(s, AI).length, 40);
	const mine = bySurplus(s, USER);
	const theirWorst = bySurplus(s, AI).at(-1);
	const r = proposeTrade(s, { fromTeam: USER, toTeam: AI, give: [mine[0].id, mine[1].id], get: [theirWorst.id] });
	assert.equal(r.evaluation.accept, false);
	assert.match(r.evaluation.reason, /40-man/);
	assert.ok(r.counter, r.ask);
	assert.equal(evaluateTrade(s, r.counter, { record: false }).issues.length, 0);
});

test("proposeTrade: says so plainly when nothing works", () => {
	const s = fresh();
	const star = bySurplus(s, AI)[0];
	// strip the user's org down to its least valuable players
	for (const p of bySurplus(s, USER).slice(0, -6)) {
		p.teamId = null;
		p.level = null;
	}
	const r = proposeTrade(s, { fromTeam: USER, toTeam: AI, give: [], get: [star.id] });
	assert.equal(r.evaluation.accept, false);
	assert.equal(r.counter, null);
	assert.equal(r.package, null);
	assert.equal(r.ask, "We're not moving him.");
});

test("executeTrade moves players, keeps levels, logs, and flags user roster problems", () => {
	const s = fresh();
	makeRoom(s, AI, 1);
	const mine = orgPlayers(s, USER).filter((p) => p.level === "MLB");
	const theirs = orgPlayers(s, AI).filter((p) => p.level === "FARM");
	const g1 = mine[0], g2 = mine[1], r1 = theirs[0];
	const r = executeTrade(s, { fromTeam: USER, toTeam: AI, give: [g1.id, g2.id], get: [r1.id] });
	assert.ok(r.ok);
	assert.equal(g1.teamId, AI);
	assert.equal(g2.teamId, AI);
	assert.equal(r1.teamId, USER);
	assert.equal(r1.level, "FARM");
	assert.equal(s.transactions.at(-1).kind, "trade");
	assert.match(s.news[0], /Trade/);
	// AI club stays legal
	const aiOrg = orgPlayers(s, AI);
	assert.ok(aiOrg.filter((p) => p.level === "MLB").length <= CONFIG.mlbRoster);
	assert.ok(aiOrg.filter((p) => p.level === "FARM").length <= CONFIG.farmMax);
	// the user is now short on the MLB roster: flagged, not auto-fixed
	assert.ok(r.rosterProblems.some((x) => /MLB roster/.test(x)));
	// players can't be traded twice
	assert.equal(executeTrade(s, { fromTeam: USER, toTeam: AI, give: [g1.id], get: [] }).ok, false);
});

test("contentionStatus is re-exported and valid", () => {
	const s = fresh();
	for (const t of s.teams) assert.ok(["contender", "middle", "rebuilding"].includes(contentionStatus(s, t.id)));
	// the AI's view of a package is cheap to compute
	const t0 = performance.now();
	for (let i = 0; i < 50; i++) packageValue(s, AI, [orgPlayers(s, USER)[i % 30].id], [orgPlayers(s, AI)[i % 30].id]);
	assert.ok(performance.now() - t0 < 2000);
});
