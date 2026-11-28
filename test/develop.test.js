import { test } from "node:test";
import assert from "node:assert/strict";
import { stream } from "../public/js/rng.js";
import { makePlayer, overall } from "../public/js/players.js";
import { generateLeague } from "../public/js/league.js";
import { generateDraftClass } from "../public/js/draft.js";
import { ageAndDevelop, retirements, retireChance, developPlayer } from "../public/js/develop.js";

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

/** A cohort of identical-profile players at one age. */
function cohort(age, type, n = 300, readiness = 0.6) {
	const rng = stream("cohort", age, type);
	return Array.from({ length: n }, (_, i) => {
		const p = makePlayer(rng, { id: `c${i}`, age, type, quality: 55, readiness });
		p.peakAge = 28;
		return p;
	});
}

test("young players grow toward potential; veterans decline", () => {
	const young = cohort(21, "H");
	const gapBefore = mean(young.map((p) => overall(p, "potential") - overall(p)));
	young.forEach((p, i) => { p.age++; developPlayer(p, stream("y", i)); });
	const gapAfter = mean(young.map((p) => overall(p, "potential") - overall(p)));
	assert.ok(gapAfter < gapBefore, `${gapAfter} < ${gapBefore}`);

	const old = cohort(33, "P", 300, 1);
	const before = mean(old.map((p) => overall(p)));
	old.forEach((p, i) => { p.age++; developPlayer(p, stream("o", i)); });
	assert.ok(mean(old.map((p) => overall(p))) < before - 1);
});

test("speed/defense fade before contact/power", () => {
	const ps = cohort(30, "H", 400, 1);
	const b = { speed: mean(ps.map((p) => p.ratings.speed)), power: mean(ps.map((p) => p.ratings.power)) };
	ps.forEach((p, i) => { p.age++; developPlayer(p, stream("s", i)); });
	const dSpeed = b.speed - mean(ps.map((p) => p.ratings.speed));
	const dPower = b.power - mean(ps.map((p) => p.ratings.power));
	assert.ok(dSpeed > dPower + 0.5, `speed -${dSpeed.toFixed(2)} vs power -${dPower.toFixed(2)}`);
});

test("busts and breakouts happen to young players", () => {
	const ps = cohort(20, "P", 600);
	let bust = 0, boom = 0;
	ps.forEach((p, i) => {
		const ev = developPlayer(p, stream("ev", i));
		if (ev === "bust") bust++;
		if (ev === "breakout") boom++;
		assert.ok(overall(p, "potential") >= 20);
		for (const k of Object.keys(p.ratings)) assert.ok(p.potential[k] >= p.ratings[k]);
	});
	assert.ok(bust > 5 && boom > 5, `bust ${bust} breakout ${boom}`);
});

test("ageAndDevelop: age +1 for everyone active, service +1 only on an MLB roster, prospects untouched", () => {
	const s = generateLeague("dev", "BAY");
	generateDraftClass(s);
	const snap = Object.fromEntries(Object.values(s.players).map((p) => [p.id, { age: p.age, service: p.service, level: p.level, prospect: p.prospect }]));
	s.phase = "offseason";
	ageAndDevelop(s);
	for (const p of Object.values(s.players)) {
		const b = snap[p.id];
		if (b.prospect) {
			assert.equal(p.age, b.age);
			continue;
		}
		assert.equal(p.age, b.age + 1);
		assert.equal(p.service, b.service + (b.level === "MLB" ? 1 : 0));
	}
	// Deterministic.
	const t = generateLeague("dev", "BAY");
	generateDraftClass(t);
	t.phase = "offseason";
	ageAndDevelop(t);
	assert.deepEqual(t.players.p1.ratings, s.players.p1.ratings);
});

test("retireChance: 40+ always, poor old free agents very likely, young regulars never", () => {
	const rng = stream("rc");
	const old = makePlayer(rng, { id: "a", age: 40, type: "H", quality: 70, readiness: 1 });
	old.teamId = "BAY";
	assert.equal(retireChance(old), 1);
	const fa = makePlayer(rng, { id: "b", age: 35, type: "P", quality: 38, readiness: 1 });
	assert.ok(retireChance(fa) >= 0.75);
	const reg = makePlayer(rng, { id: "c", age: 27, type: "H", quality: 55, readiness: 1 });
	reg.teamId = "BAY";
	assert.equal(retireChance(reg), 0);
});

test("retirements clear team and contract and log a transaction", () => {
	const s = generateLeague("ret", "BAY");
	s.phase = "offseason";
	const vet = Object.values(s.players).find((p) => p.teamId && p.level === "MLB");
	vet.age = 41;
	const out = retirements(s);
	assert.ok(out.includes(vet.id));
	assert.deepEqual([vet.retired, vet.teamId, vet.level, vet.contract], [true, null, null, null]);
	assert.ok(s.transactions.some((t) => t.kind === "retire" && t.players.includes(vet.id)));
	// Most of the league stays.
	assert.ok(out.length < Object.keys(s.players).length * 0.15);
});
