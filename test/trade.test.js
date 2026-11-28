// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateLeague } from "../public/js/league.js";
import { CONFIG } from "../public/js/config.js";
import { orgPlayers, packageValue, perceivedSurplus, surplusValue } from "../public/js/value.js";
import {
	evaluateTrade, counterOffer, whatWouldItTake, executeTrade, isTradeWindowOpen, tradeDeadlineDay, contentionStatus, payroll,
	proposeTrade, MARGIN_BASE_WAR, generateOffers, openOffers, acceptOffer, declineOffer, counterFromOffer,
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

test("a full AI club cuts a minimum-salary farmhand to take an extra body", () => {
	const s = fresh();
	assert.equal(orgPlayers(s, AI).length, 40);
	const mine = bySurplus(s, USER);
	const theirWorst = bySurplus(s, AI).at(-1);
	const pr = { fromTeam: USER, toTeam: AI, give: [mine[0].id, mine[1].id], get: [theirWorst.id] };
	const ev = evaluateTrade(s, pr, { record: false });
	assert.equal(ev.accept, true, ev.reason);
	assert.equal(ev.aiReleases.length, 1);
	const cut = s.players[ev.aiReleases[0]];
	assert.equal(cut.teamId, AI);
	assert.equal(cut.level, "FARM");
	assert.equal(cut.contract.salary, CONFIG.minSalary);
	assert.ok(ev.reason.includes(`We'd release ${cut.first} ${cut.last} to make room.`), ev.reason);
	// he's valued in the AI's math, at about nothing
	assert.ok(Math.abs(packageValue(s, AI, [], [cut.id]).gives) < 0.3 * CONFIG.dollarsPerWar);
	const dead = s.teams.find((t) => t.id === AI).deadMoney.length;
	const r = executeTrade(s, pr);
	assert.ok(r.ok);
	assert.equal(cut.teamId, null);
	assert.equal(orgPlayers(s, AI).length, 40);
	assert.equal(s.teams.find((t) => t.id === AI).deadMoney.length, dead + 1);
	assert.ok(s.transactions.some((t) => t.kind === "release" && t.players.includes(cut.id)));
});

test("a user who'd end over 40 must name releases; then the trade releases them", () => {
	const s = fresh();
	assert.equal(orgPlayers(s, USER).length, 40);
	makeRoom(s, AI, 1); // so the AI side isn't the constraint
	const mine = bySurplus(s, USER);
	const theirs = bySurplus(s, AI);
	const pr = { fromTeam: USER, toTeam: AI, give: [mine[0].id], get: [theirs.at(-1).id, theirs.at(-2).id] };
	const ev = evaluateTrade(s, pr, { record: false });
	assert.equal(ev.accept, false);
	assert.equal(ev.userMustRelease, 1);
	assert.equal(ev.suggestedUserReleases.length, 1);
	assert.match(ev.reason, /release a player to fit 40/);
	const sug = s.players[ev.suggestedUserReleases[0]];
	assert.equal(sug.level, "FARM");
	assert.equal(sug.contract.salary, CONFIG.minSalary);
	// the AI would take it: the counter is the same deal with the suggested cut
	const r = proposeTrade(s, pr);
	assert.deepEqual(r.counter?.userReleases, ev.suggestedUserReleases);
	assert.match(r.ask, /to fit 40/);
	// releases must be the user's own players
	assert.equal(evaluateTrade(s, { ...pr, userReleases: [theirs[5].id] }, { record: false }).accept, false);
	const ok = { ...pr, userReleases: ev.suggestedUserReleases };
	assert.equal(evaluateTrade(s, ok, { record: false }).accept, true);
	assert.ok(executeTrade(s, ok).ok);
	assert.equal(sug.teamId, null);
	assert.equal(orgPlayers(s, USER).length, 40);
});

test("payroll blocks are hard and say how much", () => {
	const s = fresh();
	const ai = s.teams.find((t) => t.id === AI);
	ai.budget = payroll(s, AI);
	const pricey = orgPlayers(s, USER).sort((a, b) => b.contract.salary - a.contract.salary)[0];
	const cheap = orgPlayers(s, AI).filter((p) => p.contract.salary === CONFIG.minSalary)[0];
	const ev = evaluateTrade(s, { fromTeam: USER, toTeam: AI, give: [pricey.id], get: [cheap.id] }, { record: false });
	assert.equal(ev.accept, false);
	const over = ((pricey.contract.salary - cheap.contract.salary) / 1000).toFixed(1);
	assert.equal(ev.reason, `That puts us $${over}M over budget.`);

	const s2 = fresh();
	const me = s2.teams.find((t) => t.id === USER);
	me.budget = payroll(s2, USER);
	const theirPricey = orgPlayers(s2, AI).sort((a, b) => b.contract.salary - a.contract.salary)[0];
	const myCheap = orgPlayers(s2, USER).filter((p) => p.contract.salary === CONFIG.minSalary)[0];
	const ev2 = evaluateTrade(s2, { fromTeam: USER, toTeam: AI, give: [myCheap.id], get: [theirPricey.id] }, { record: false });
	assert.ok(ev2.issues.some((x) => /^That puts you \$[\d.]+M over your budget\.$/.test(x)), ev2.issues.join(" | "));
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
	assert.deepEqual(w.proposal.get, [target.id]);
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

// ---------------------------------------------------------------- AI offers

/** A league in season with 3 of the user's useful players on the block. */
function blockState() {
	const s = fresh();
	s.phase = "regular";
	s.day = 20;
	s.tradeBlock = bySurplus(s, USER).slice(3, 6).map((p) => p.id);
	s.tradeOffers = [];
	return s;
}

test("generateOffers: deterministic, offers the club itself would accept", () => {
	const a = blockState();
	const b = blockState();
	const oa = generateOffers(a, { days: 30 });
	const ob = generateOffers(b, { days: 30 });
	assert.ok(oa.length >= 1 && oa.length <= 3, `${oa.length} offers`);
	assert.deepEqual(oa, ob);
	for (const o of oa) {
		assert.ok(o.give.length >= 1 && o.get.length >= 1);
		assert.ok(o.note.length > 5 && a.news.includes(o.note));
		const ev = evaluateTrade(a, { fromTeam: USER, toTeam: o.fromTeam, give: o.give, get: o.get, userReleases: o.userReleases }, { record: false });
		assert.equal(ev.accept, true, ev.reason);
		if (!o.unsolicited) assert.ok(o.give.every((id) => a.tradeBlock.includes(id)));
	}
	// nothing on the block, no deadline: only the rare unsolicited bid
	const c = blockState();
	c.tradeBlock = [];
	assert.ok(generateOffers(c, { days: 30 }).every((o) => o.unsolicited));
	// window shut: nothing, and the open offers go away
	a.day = tradeDeadlineDay(a) + 1;
	assert.deepEqual(generateOffers(a, { days: 7 }), []);
	assert.equal(openOffers(a).length, 0);
});

test("offers expire: 7 game days in season, the next phase in the offseason", () => {
	const s = blockState();
	const made = generateOffers(s, { days: 30 });
	assert.ok(made.length);
	s.day += 7;
	assert.equal(openOffers(s).length, made.length);
	s.day += 1;
	assert.equal(openOffers(s).length, 0);

	const o = blockState();
	o.phase = "offseason";
	o.day = 0;
	let got = [];
	for (let y = 0; y < 6 && !got.length; y++) {
		o.year += y ? 1 : 0;
		got = generateOffers(o);
	}
	assert.ok(got.length, "no offseason offers");
	assert.ok(got.every((x) => x.expiresDay === null && x.expiresPhase === "offseason"));
	o.phase = "freeagency";
	assert.equal(openOffers(o).length, 0);
});

test("acceptOffer re-validates: moved players, a changed mind, then a clean accept", () => {
	const s = blockState();
	const offers = generateOffers(s, { days: 30 });
	assert.ok(offers.length >= 1);
	const [first] = offers;
	// one of their players moves elsewhere: off the table
	const theirs = s.players[first.get[0]];
	const home = theirs.teamId;
	theirs.teamId = s.teams.find((t) => t.id !== home && t.id !== USER).id;
	const r1 = acceptOffer(s, first.id);
	assert.equal(r1.ok, false);
	assert.match(r1.reason, /off the table|gone/);
	theirs.teamId = home;

	// fresh offers; the user's player collapses before the user says yes: the club pulls it
	const s2 = blockState();
	const o2 = generateOffers(s2, { days: 30 })[0];
	const mine = s2.players[o2.give[0]];
	for (const k of Object.keys(mine.ratings)) mine.ratings[k] = 20;
	for (const k of Object.keys(mine.potential)) mine.potential[k] = 20;
	const r2 = acceptOffer(s2, o2.id);
	assert.equal(r2.ok, false);
	assert.match(r2.reason, /pulled the offer/);
	assert.ok(!openOffers(s2).some((x) => x.id === o2.id));

	// a clean accept executes, clears the offer and the block entry
	const s3 = blockState();
	const o3 = generateOffers(s3, { days: 30 })[0];
	const r3 = acceptOffer(s3, o3.id);
	assert.equal(r3.ok, true, r3.reason);
	for (const id of o3.give) assert.equal(s3.players[id].teamId, o3.fromTeam);
	for (const id of o3.get) assert.equal(s3.players[id].teamId, USER);
	assert.ok(!openOffers(s3).some((x) => x.id === o3.id));
	assert.ok(o3.give.every((id) => !s3.tradeBlock.includes(id)));
	assert.ok(s3.transactions.some((t) => t.kind === "trade"));

	// decline and counter
	const s4 = blockState();
	const o4 = generateOffers(s4, { days: 30 })[0];
	const c = counterFromOffer(s4, o4.id);
	assert.deepEqual(c?.give, o4.give);
	assert.equal(c?.toTeam, o4.fromTeam);
	assert.deepEqual(declineOffer(s4, o4.id), { ok: true });
	assert.ok(!openOffers(s4).some((x) => x.id === o4.id));
});
