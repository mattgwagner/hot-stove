// @ts-check
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateLeague } from "../public/js/league.js";
import { overall } from "../public/js/players.js";
import { CONFIG } from "../public/js/config.js";
import {
	projectWar, marketSalary, surplusValue, teamValue, aiPerception, contentionStatus, warFromOverall,
	rawOverall, controlYears, orgPlayers, packageValue, yearZeroFraction, RP_WAR_CAP,
} from "../public/js/value.js";

const fresh = () => generateLeague("value-test", "ELM");

/** A synthetic player with flat ratings. */
function mk(o) {
	const flatH = (v) => ({ contact: v, power: v, eye: v, speed: v, defense: v });
	const type = o.type ?? "H";
	const v = o.ovr ?? 50;
	const pv = o.pot ?? v;
	const ratings = type === "H" ? flatH(v) : { stuff: v, control: v, stamina: o.role === "RP" ? 30 : v };
	const potential = type === "H" ? flatH(pv) : { stuff: pv, control: pv, stamina: o.role === "RP" ? 30 : pv };
	return /** @type {import("../public/js/types.js").Player} */ ({
		id: o.id ?? "z1", first: "Test", last: "Player", age: o.age ?? 28, type, pos: type === "H" ? (o.pos ?? "LF") : undefined,
		role: type === "P" ? (o.role ?? "SP") : undefined, ratings, potential, peakAge: o.peakAge ?? 28, volatility: o.vol ?? 1,
		teamId: o.teamId ?? null, level: o.level ?? "MLB", service: o.service ?? 0, drafted: null, stats: {}, retired: false,
		contract: o.contract === undefined ? { salary: CONFIG.minSalary, years: 1, kind: "min", signedYear: 2027 } : o.contract,
	});
}

test("rawOverall matches players.js overall after rounding", () => {
	const s = fresh();
	for (const p of Object.values(s.players)) {
		assert.equal(Math.round(rawOverall(p)), overall(p), p.id);
		assert.equal(Math.round(rawOverall(p, "potential")), overall(p, "potential"), p.id);
	}
});

test("WAR scale: 40 ~ replacement, 50 ~ 2, 60 ~ 4-5, 70 ~ 7+, relievers capped", () => {
	assert.ok(Math.abs(warFromOverall(40, "H")) < 0.3);
	assert.ok(warFromOverall(50, "H") > 1.6 && warFromOverall(50, "H") < 2.6);
	assert.ok(warFromOverall(60, "H") >= 4 && warFromOverall(60, "H") <= 5);
	assert.ok(warFromOverall(70, "H") >= 7);
	for (const o of [40, 55, 70, 80]) assert.ok(warFromOverall(o, "RP") <= RP_WAR_CAP);
	assert.ok(warFromOverall(80, "RP") >= 2);
	// SP beats RP for the same ratings
	const sp = mk({ type: "P", role: "SP", ovr: 60 });
	const rp = { ...sp, role: /** @type {const} */ ("RP") };
	assert.ok(projectWar(sp) > projectWar(rp) + 1);
});

test("development toward potential before peak, decline after", () => {
	const kid = mk({ age: 22, ovr: 45, pot: 62, peakAge: 28 });
	assert.ok(projectWar(kid, 3) > projectWar(kid, 0) + 1.2);
	assert.ok(projectWar(kid, 6) >= projectWar(kid, 3));
	const vet = mk({ age: 32, ovr: 60, pot: 60, peakAge: 28 });
	assert.ok(projectWar(vet, 0) > projectWar(vet, 2));
	assert.ok(projectWar(vet, 2) - projectWar(vet, 4) > projectWar(vet, 0) - projectWar(vet, 2), "decline accelerates");
	const peak = mk({ age: 28, ovr: 60, pot: 60, peakAge: 28 });
	assert.ok(Math.abs(projectWar(peak, 1) - projectWar(peak, 0)) < 0.01, "plateau year");
});

test("volatile / far-off prospects get less credit for their ceiling", () => {
	const steady = mk({ age: 20, ovr: 40, pot: 60, vol: 0.6 });
	const wild = mk({ age: 20, ovr: 40, pot: 60, vol: 1.8 });
	assert.ok(projectWar(steady, 8) > projectWar(wild, 8));
	assert.ok(projectWar(steady, 8) < warFromOverall(60, "H"));
});

test("marketSalary: floor, linear, capped", () => {
	assert.equal(marketSalary(-1), CONFIG.minSalary);
	assert.equal(marketSalary(0), CONFIG.minSalary);
	assert.equal(marketSalary(2), 2 * CONFIG.dollarsPerWar);
	assert.equal(marketSalary(20), CONFIG.maxSalary);
});

test("control years: pre-arb at min, arb at ~25/40/60% of market, free agent at 6", () => {
	const p = mk({ age: 25, ovr: 60, service: 1, peakAge: 28 });
	const cy = controlYears(p);
	assert.equal(cy.length, 5); // service 1..5
	assert.equal(cy[0].salary, CONFIG.minSalary);
	assert.equal(cy[1].salary, CONFIG.minSalary);
	const shares = [0.25, 0.4, 0.6];
	for (let i = 0; i < 3; i++) {
		const exp = shares[i] * marketSalary(cy[2 + i].war);
		assert.ok(Math.abs(cy[2 + i].salary - exp) <= 50, `arb year ${i}`);
	}
	const fa = mk({ age: 30, ovr: 60, service: 8, contract: { salary: 30000, years: 2, kind: "fa", signedYear: 2027 } });
	assert.equal(controlYears(fa).length, 2);
	// a bad arb player is non-tendered: control ends
	const scrub = mk({ age: 31, ovr: 38, service: 4, contract: { salary: 3000, years: 1, kind: "arb", signedYear: 2027 } });
	assert.equal(controlYears(scrub).length, 1);
});

test("surplusValue: cheap control beats a big contract; overpaid vets are negative; season-over years excluded", () => {
	const s = fresh();
	const young = mk({ age: 24, ovr: 58, pot: 62, service: 0 });
	const paid = mk({ age: 24, ovr: 58, pot: 62, service: 7, contract: { salary: 35000, years: 4, kind: "fa", signedYear: 2027 } });
	assert.ok(surplusValue(young, s) > 50000);
	assert.ok(surplusValue(paid, s) < 0);
	const oneYear = mk({ age: 30, ovr: 60, service: 8, contract: { salary: 10000, years: 1, kind: "fa", signedYear: 2027 } });
	assert.ok(surplusValue(oneYear, s) > 0);
	s.phase = "draft";
	assert.equal(yearZeroFraction(s), 0);
	assert.equal(surplusValue(oneYear, s), 0);
	s.phase = "regular";
	s.day = 100;
	const mid = surplusValue(oneYear, s);
	s.day = 0;
	assert.ok(mid < surplusValue(oneYear, s) && mid > 0, "deadline rental worth part of a season");
});

test("aiPerception: deterministic per (season, team, player), small, true for the user", () => {
	const s = fresh();
	const p = orgPlayers(s, "CAN")[0];
	const a = aiPerception(p, s, "BAY");
	const b = aiPerception(p, s, "BAY");
	assert.deepEqual(a.ratings, b.ratings);
	const c = aiPerception(p, s, "DRL");
	assert.notDeepEqual(a.ratings, c.ratings);
	s.year++;
	assert.notDeepEqual(aiPerception(p, s, "BAY").ratings, a.ratings);
	for (const k of Object.keys(p.ratings)) assert.ok(Math.abs(a.ratings[k] - p.ratings[k]) < 5);
	assert.equal(aiPerception(p, s, s.userTeamId), p);
	assert.notEqual(p.ratings, a.ratings, "never mutates the real player");
});

test("teamValue: roster fit (4th catcher worth little) ", () => {
	const s = fresh();
	const cand = mk({ id: "zc", age: 27, ovr: 55, pos: "C", service: 2, teamId: null, level: null });
	s.players.zc = cand;
	// Club A: no catchers at all. Club B: three good ones.
	for (const p of orgPlayers(s, "CAN")) if (p.pos === "C") p.teamId = null;
	let n = 0;
	for (const p of orgPlayers(s, "DRL")) if (p.pos === "C") p.ratings = { contact: 62, power: 62, eye: 62, speed: 62, defense: 62 };
	for (const id of ["zc1", "zc2", "zc3"]) {
		s.players[id] = mk({ id, age: 27, ovr: 62, pos: "C", teamId: "DRL", level: "FARM" });
		n++;
	}
	const opts = { perceive: false, status: /** @type {const} */ ("middle") };
	const toNeedy = teamValue(cand, s, "CAN", opts);
	const toFull = teamValue(cand, s, "DRL", opts);
	// fit is blended with raw value (DEPTH_W), so a backup still counts for something
	assert.ok(toNeedy > 1.5 * toFull, `${toNeedy} vs ${toFull}`);
	assert.ok(toFull < surplusValue(cand, s) * 0.6);
});

test("teamValue: contenders pay for now, rebuilders for later", () => {
	const s = fresh();
	const vet = mk({ id: "zv", age: 31, ovr: 62, service: 9, pos: "RF", contract: { salary: 20000, years: 1, kind: "fa", signedYear: 2027 } });
	const kid = mk({ id: "zk", age: 20, ovr: 40, pot: 64, pos: "RF", level: "FARM" });
	s.players.zv = vet;
	s.players.zk = kid;
	const v = (p, status) => packageValue(s, "CAN", [p.id], [], { perceive: false, status }).gets;
	assert.ok(v(vet, "contender") > v(vet, "rebuilding"));
	assert.ok(v(kid, "rebuilding") > v(kid, "contender"));
});

test("contentionStatus: offseason ranks by roster strength into three bands", () => {
	const s = fresh();
	const counts = { contender: 0, middle: 0, rebuilding: 0 };
	for (const t of s.teams) counts[contentionStatus(s, t.id)]++;
	assert.equal(counts.contender, 5);
	assert.equal(counts.rebuilding, 5);
	// in season, a great record makes you a contender
	s.phase = "regular";
	s.day = 80;
	const weak = s.teams.find((t) => contentionStatus(s, t.id) === "rebuilding");
	for (const t of s.teams) t.record = { wins: 40, losses: 40, rs: 0, ra: 0 };
	weak.record = { wins: 55, losses: 25, rs: 0, ra: 0 };
	s.day = 81; // new cache key
	assert.equal(contentionStatus(s, weak.id), "contender");
});
