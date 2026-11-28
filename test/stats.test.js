import { test } from "node:test";
import assert from "node:assert/strict";
import { generateLeague } from "../public/js/league.js";
import { buildSchedule, simToEnd } from "../public/js/sim.js";
import {
	avg, obp, slg, ops, era, whip, fip, kPct, bbPct, ipDisplay, rate3,
	leagueTotals, computeSeasonWar, awards, yearTotals, isRookieEligible,
} from "../public/js/stats.js";

const bat = { g: 10, pa: 45, ab: 40, h: 12, d: 3, t: 1, hr: 2, bb: 4, so: 9, r: 6, rbi: 7, sb: 1, cs: 0 };
const pit = { g: 5, gs: 5, outs: 92, h: 28, er: 12, r: 13, bb: 9, so: 30, hr: 3, w: 2, l: 1, sv: 0, bf: 125 };

test("rate helpers", () => {
	assert.equal(avg(bat), 0.3);
	assert.equal(obp(bat), 16 / 45);
	assert.equal(slg(bat), (12 + 3 + 2 + 6) / 40);
	assert.equal(ops(bat), obp(bat) + slg(bat));
	assert.equal(era(pit), (12 * 27) / 92);
	assert.equal(whip(pit), (37 * 3) / 92);
	assert.equal(fip(pit, 3), ((13 * 3 + 27 - 60) * 3) / 92 + 3);
	assert.equal(kPct(bat), 9 / 45);
	assert.equal(kPct(pit), 30 / 125);
	assert.equal(bbPct(pit), 9 / 125);
	assert.equal(ipDisplay(92), "30.2");
	assert.equal(ipDisplay(18), "6.0");
	assert.equal(rate3(0.2634), ".263");
	// Empty lines don't divide by zero.
	const z = { g: 0, pa: 0, ab: 0, h: 0, d: 0, t: 0, hr: 0, bb: 0, so: 0, r: 0, rbi: 0, sb: 0, cs: 0 };
	assert.equal(avg(z), 0);
	assert.equal(ops(z), 0);
});

const s = generateLeague("stats", "BAY");
buildSchedule(s);
simToEnd(s);
const lg = computeSeasonWar(s, s.year);

test("league totals and WAR: average-ish league, war written on every entry, FIP constant matches ERA", () => {
	const lt = leagueTotals(s, s.year);
	assert.equal(lt.teamGames, s.schedule.length * 2);
	assert.ok(Math.abs(fip(lt.pit, lt.fipConst) - lt.era) < 1e-9);
	let total = 0, entries = 0;
	for (const p of Object.values(s.players)) {
		for (const e of p.stats[s.year] || []) { assert.equal(typeof e.war, "number"); total += e.war; entries++; }
	}
	assert.ok(entries > 16 * 22, `entries ${entries}`);
	// Replacement level: ~16 teams x a ~.300 replacement club gap. Roughly 25-45 WAR per club.
	assert.ok(total > 16 * 20 && total < 16 * 50, `total WAR ${total}`);
	assert.ok(lg.runsPerWin > 8 && lg.runsPerWin < 12);
});

test("WAR tracks quality: better hitters by OPS earn more WAR", () => {
	const rows = Object.values(s.players)
		.filter((p) => p.type === "H")
		.map((p) => yearTotals(p, s.year))
		.filter((t) => t.bat && t.bat.pa >= 400)
		.sort((a, b) => ops(b.bat) - ops(a.bat));
	const n = Math.floor(rows.length / 4);
	const mean = (arr) => arr.reduce((a, t) => a + t.war, 0) / arr.length;
	assert.ok(mean(rows.slice(0, n)) > mean(rows.slice(-n)) + 1.5);
});

test("awards: MVP has the most WAR, Cy is a pitcher, ROY is a qualifying rookie", () => {
	const a = awards(s, s.year);
	assert.ok(a.mvp && a.cy);
	const maxWar = Math.max(...Object.values(s.players).map((p) => yearTotals(p, s.year).war));
	assert.equal(yearTotals(s.players[a.mvp], s.year).war, maxWar);
	assert.equal(s.players[a.cy].type, "P");
	if (a.roy) {
		const r = s.players[a.roy];
		assert.ok(isRookieEligible(r, s.year));
		const t = yearTotals(r, s.year);
		assert.ok((t.bat?.pa || 0) >= 200 || (t.pit?.outs || 0) >= 120);
	}
	// Stable.
	assert.deepEqual(awards(s, s.year), a);
});

test("rookie eligibility: service and prior playing time disqualify", () => {
	const p = structuredClone(Object.values(s.players).find((x) => x.type === "H"));
	p.service = 0;
	p.stats = {};
	assert.equal(isRookieEligible(p, 2030), true);
	p.stats[2029] = [{ teamId: "BAY", bat: { ...bat, ab: 150 } }];
	assert.equal(isRookieEligible(p, 2030), false);
	p.stats = {};
	p.service = 1;
	assert.equal(isRookieEligible(p, 2030), false);
});
