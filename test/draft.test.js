import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG } from "../public/js/config.js";
import { generateLeague } from "../public/js/league.js";
import { overall, ratingKeys } from "../public/js/players.js";
import { orgPlayers, rosterCounts, faPool } from "../public/js/contracts.js";
import {
	generateDraftClass, scoutView, isFogged, startDraft, onTheClock, makePick, aiPick, simDraftToUser, finishDraft, availableProspects,
} from "../public/js/draft.js";

const USER = "PIN";
const fresh = (seed = "d-test") => generateLeague(seed, USER);

/** Standings: team i wins 50 + 3i. */
function seasonOver(s) {
	s.teams.forEach((t, i) => (t.record = { wins: 50 + i * 3, losses: 100 - i * 3, rs: 0, ra: 0 }));
	s.phase = "draft";
}

test("draft class: size, ages, prospects, a few stars, seeded and idempotent", () => {
	const s = fresh();
	const ids = generateDraftClass(s);
	assert.equal(ids.length, CONFIG.draftClassSize);
	const ps = ids.map((id) => s.players[id]);
	for (const p of ps) {
		assert.ok(p.age >= 18 && p.age <= 22);
		assert.equal(p.prospect, true);
		assert.equal(p.teamId, null);
		assert.ok(overall(p) < overall(p, "potential") + 1);
	}
	const pots = ps.map((p) => overall(p, "potential")).sort((a, b) => b - a);
	assert.ok(pots[0] >= 60, `top potential ${pots[0]}`);
	assert.ok(pots[Math.floor(pots.length / 2)] < 52, `median potential ${pots[Math.floor(pots.length / 2)]}`);
	assert.equal(generateDraftClass(s), ids, "second call returns the same class");
	const t = fresh();
	const ids2 = generateDraftClass(t);
	assert.deepEqual(ids2.map((id) => t.players[id].potential), ps.map((p) => p.potential));
});

test("scoutView: truth inside the range, deterministic, narrower with better scouting", () => {
	const s = fresh();
	const ids = generateDraftClass(s);
	const user = s.teams.find((t) => t.id === USER);
	const width = (lvl) => {
		user.scoutLevel = lvl;
		let w = 0;
		for (const id of ids) {
			const p = s.players[id];
			const v = scoutView(s, p);
			for (const k of ratingKeys(p)) {
				const r = /** @type {any} */ (p.ratings)[k], pt = /** @type {any} */ (p.potential)[k];
				assert.ok(v.ratings[k].lo <= r && r <= v.ratings[k].hi, `cur ${k}`);
				assert.ok(v.potential[k].lo <= pt && pt <= v.potential[k].hi, `pot ${k}`);
				w += v.potential[k].hi - v.potential[k].lo;
			}
			assert.ok(v.overall.lo <= overall(p) && overall(p) <= v.overall.hi);
			assert.ok(v.potentialOverall.lo <= v.potentialOverall.hi);
		}
		return w;
	};
	assert.ok(width(0) > width(2) && width(2) > width(4));
	user.scoutLevel = 2;
	const p = s.players[ids[0]];
	assert.deepEqual(scoutView(s, p), scoutView(s, p));
	// Not always centered: truth position within the range varies.
	const offsets = new Set(ids.slice(0, 30).map((id) => {
		const q = s.players[id];
		const k = ratingKeys(q)[0];
		const r = scoutView(s, q).ratings[k];
		return /** @type {any} */ (q.ratings)[k] - r.lo;
	}));
	assert.ok(offsets.size > 3);
});

test("fog rules: own org exact current, other MLB exact current, potential always ranged", () => {
	const s = fresh();
	const own = orgPlayers(s, USER).find((p) => p.level === "MLB");
	const other = orgPlayers(s, "BAY").find((p) => p.level === "MLB");
	const otherFarm = orgPlayers(s, "BAY").find((p) => p.level === "FARM");
	assert.equal(isFogged(s, own, "ratings"), false);
	assert.equal(isFogged(s, other, "ratings"), false);
	assert.equal(isFogged(s, otherFarm, "ratings"), true);
	assert.equal(isFogged(s, own, "potential"), true);
	const vo = scoutView(s, own), vx = scoutView(s, other);
	for (const k of ratingKeys(own)) assert.equal(vo.ratings[k].lo, vo.ratings[k].hi);
	for (const k of ratingKeys(other)) assert.equal(vx.ratings[k].lo, /** @type {any} */ (other.ratings)[k]);
	const w = (v) => Object.values(v.potential).reduce((a, r) => a + r.hi - r.lo, 0) / Object.keys(v.potential).length;
	// Own-org potential ranges are narrower on average than other clubs'.
	const ownW = orgPlayers(s, USER).reduce((a, p) => a + w(scoutView(s, p)), 0) / 40;
	const othW = orgPlayers(s, "BAY").reduce((a, p) => a + w(scoutView(s, p)), 0) / 40;
	assert.ok(ownW < othW, `${ownW} < ${othW}`);
});

test("draft order is reverse standings; picks validated; sim stops at the user", () => {
	const s = fresh();
	generateDraftClass(s);
	seasonOver(s);
	const d = startDraft(s);
	assert.equal(d.picks.length, CONFIG.draftRounds * CONFIG.teams);
	assert.equal(d.order[0], s.teams[0].id, "worst record picks first");
	assert.equal(d.order.at(-1), s.teams.at(-1).id);
	const clock = onTheClock(s);
	assert.equal(clock.teamId, s.teams[0].id);
	const pid = availableProspects(s)[0].id;
	assert.equal(makePick(s, "BAY", pid).ok, s.teams[0].id === "BAY");
	const n = simDraftToUser(s);
	assert.ok(n > 0);
	assert.equal(onTheClock(s).teamId, USER);
	const mine = availableProspects(s)[0];
	assert.equal(makePick(s, USER, mine.id).ok, true);
	assert.equal(mine.teamId, USER);
	assert.equal(mine.prospect, false);
	assert.equal(makePick(s, USER, mine.id).ok, false, "already taken");
});

test("finishDraft: draftees on the farm with min deals, farm capped, best undrafted become free agents", () => {
	const s = fresh();
	const ids = generateDraftClass(s);
	seasonOver(s);
	startDraft(s);
	finishDraft(s);
	assert.equal(onTheClock(s), null);
	const drafted = ids.filter((id) => s.players[id]?.drafted);
	assert.equal(drafted.length, CONFIG.draftRounds * CONFIG.teams);
	const undrafted = ids.filter((id) => s.players[id] && !s.players[id].drafted).map((id) => s.players[id]);
	assert.ok(undrafted.length > 0 && undrafted.length <= 2 * CONFIG.teams, `${undrafted.length} undrafted kept`);
	for (const p of undrafted) {
		assert.ok(!p.prospect && !p.teamId && !p.contract, `${p.id} is a plain free agent`);
		assert.ok(faPool(s).includes(p));
	}
	assert.deepEqual(s.draft.classIds.sort(), drafted.sort(), "the class record keeps only draftees");
	for (const id of drafted) {
		const p = s.players[id];
		assert.equal(p.level, "FARM");
		assert.equal(p.contract.salary, CONFIG.minSalary);
		assert.equal(p.contract.kind, "min");
		assert.ok(p.drafted && p.drafted.teamId === p.teamId);
	}
	for (const t of s.teams) assert.ok(rosterCounts(s, t.id).farm <= CONFIG.farmMax, t.id);
	assert.ok(s.transactions.filter((t) => t.kind === "draft").length === drafted.length);
	assert.ok(s.transactions.some((t) => t.kind === "release"), "full farms cut someone");
});

test("AI boards disagree: the first picks don't follow the consensus order", () => {
	// Each class has a few clear headliners, so #1 often goes #1; the boards still
	// disagree on the order of the top five.
	let offConsensus = 0;
	for (let i = 0; i < 8; i++) {
		const s = fresh(`board-${i}`);
		generateDraftClass(s);
		seasonOver(s);
		startDraft(s);
		const top = availableProspects(s).sort((a, b) => overall(b, "potential") - overall(a, "potential")).slice(0, 5).map((p) => p.id);
		const picks = Array.from({ length: 5 }, () => aiPick(s));
		if (picks.some((id, k) => id !== top[k])) offConsensus++;
	}
	assert.ok(offConsensus > 0);
});
