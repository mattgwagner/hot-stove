import { test } from "node:test";
import assert from "node:assert/strict";
import { generateLeague } from "../public/js/league.js";
import {
	buildSchedule, autoManage, simGame, simDays, simToDay, simToEnd, standings,
	isRegularSeasonOver, tradeDeadlineDay, startPlayoffs, simPlayoffs,
} from "../public/js/sim.js";
import { CONFIG } from "../public/js/config.js";

const fresh = (seed = "t1") => {
	const s = generateLeague(seed, "BAY");
	buildSchedule(s);
	return s;
};

// One shared full season for the read-only checks.
const season = fresh("season");
simToEnd(season);

test("schedule: 150 games per team, 10 per pair split 5/5, one game per team per day", () => {
	const s = fresh();
	const perTeam = {};
	const pair = {};
	const byDay = {};
	for (const g of s.schedule) {
		perTeam[g.home] = (perTeam[g.home] || 0) + 1;
		perTeam[g.away] = (perTeam[g.away] || 0) + 1;
		const k = [g.home, g.away].sort().join("-");
		pair[k] = pair[k] || {};
		pair[k][g.home] = (pair[k][g.home] || 0) + 1;
		const d = (byDay[g.day] = byDay[g.day] || new Set());
		assert.ok(!d.has(g.home) && !d.has(g.away), `team twice on day ${g.day}`);
		d.add(g.home); d.add(g.away);
	}
	const games = (CONFIG.teams - 1) * CONFIG.gamesPerOpponent;
	for (const t of s.teams) assert.equal(perTeam[t.id], games);
	assert.equal(Object.keys(pair).length, (CONFIG.teams * (CONFIG.teams - 1)) / 2);
	for (const k in pair) assert.deepEqual(Object.values(pair[k]).sort(), [5, 5]);
	for (let i = 1; i < s.schedule.length; i++) assert.ok(s.schedule[i].day >= s.schedule[i - 1].day);
	// Seeded by (seed, year).
	assert.deepEqual(fresh().schedule, s.schedule);
	const s2 = generateLeague("t1", "BAY");
	s2.year++;
	assert.notDeepEqual(buildSchedule(s2), s.schedule);
});

test("autoManage: 9 distinct batters, one per position, 5-man rotation", () => {
	const s = fresh();
	for (const t of s.teams) {
		autoManage(s, t.id);
		assert.equal(t.lineup.length, 9);
		assert.equal(new Set(t.lineup).size, 9);
		assert.deepEqual([...t.lineupPos].sort(), ["1B", "2B", "3B", "C", "CF", "DH", "LF", "RF", "SS"]);
		assert.equal(t.rotation.length, CONFIG.rotationSize);
		for (const id of t.rotation) assert.equal(s.players[id].type, "P");
		for (const id of t.lineup) assert.equal(s.players[id].teamId, t.id);
	}
});

test("autoManage + simGame survive odd rosters (no catcher, one SP, 7 hitters)", () => {
	const s = fresh();
	const t = s.teams[0];
	const mine = Object.values(s.players).filter((p) => p.teamId === t.id && p.level === "MLB");
	for (const p of mine) {
		if ((p.type === "H" && p.pos === "C") || (p.type === "P" && p.role === "SP")) p.level = "FARM";
	}
	const sp = mine.find((p) => p.type === "P" && p.role === "SP");
	sp.level = "MLB";
	autoManage(s, t.id);
	assert.equal(t.lineup.length, 9);
	assert.ok(t.lineupPos.includes("C"));
	assert.equal(t.rotation.length, CONFIG.rotationSize);
	// Strip hitters down to 7: pitchers fill the lineup.
	const hitters = mine.filter((p) => p.type === "H" && p.level === "MLB");
	for (const p of hitters.slice(7)) p.level = "FARM";
	autoManage(s, t.id);
	assert.equal(t.lineup.length, 9);
	const g = { day: 0, home: t.id, away: s.teams[1].id, score: null };
	const r = simGame(s, g);
	assert.ok(r.home !== r.away);
});

test("determinism: same seed gives an identical season; rng doesn't depend on sim chunking", () => {
	const a = fresh("det");
	const b = fresh("det");
	simToEnd(a);
	// Different chunking of sim calls must not change anything.
	simDays(b, 7);
	simToDay(b, 60);
	simDays(b, 1);
	simToEnd(b);
	assert.deepEqual(a.schedule, b.schedule);
	assert.deepEqual(a.teams.map((t) => t.record), b.teams.map((t) => t.record));
	assert.deepEqual(a.players, b.players);
	const c = fresh("other");
	simToEnd(c);
	assert.notDeepEqual(a.teams.map((t) => t.record), c.teams.map((t) => t.record));
});

test("stat accumulation: runs, wins, outs and decisions add up", () => {
	const s = season;
	const year = s.year;
	assert.ok(isRegularSeasonOver(s));
	const games = s.schedule.length;
	let teamRs = 0, teamRa = 0, wins = 0, losses = 0;
	for (const t of s.teams) { teamRs += t.record.rs; teamRa += t.record.ra; wins += t.record.wins; losses += t.record.losses; }
	assert.equal(wins, games);
	assert.equal(losses, games);
	assert.equal(teamRs, teamRa);
	const scheduleRuns = s.schedule.reduce((a, g) => a + g.score.home + g.score.away, 0);
	assert.equal(teamRs, scheduleRuns);

	const byTeam = {};
	for (const t of s.teams) byTeam[t.id] = { r: 0, ra: 0, outs: 0, w: 0, l: 0, gs: 0, er: 0 };
	for (const p of Object.values(s.players)) {
		for (const e of p.stats[year] || []) {
			const bt = byTeam[e.teamId];
			if (e.bat) bt.r += e.bat.r;
			if (e.pit) { bt.ra += e.pit.r; bt.outs += e.pit.outs; bt.w += e.pit.w; bt.l += e.pit.l; bt.gs += e.pit.gs; bt.er += e.pit.er; }
			if (e.bat) assert.ok(e.bat.ab + e.bat.bb <= e.bat.pa && e.bat.h >= e.bat.d + e.bat.t + e.bat.hr);
		}
	}
	const perTeamGames = (CONFIG.teams - 1) * CONFIG.gamesPerOpponent;
	for (const t of s.teams) {
		const bt = byTeam[t.id];
		assert.equal(bt.r, t.record.rs, `${t.id} batter runs`);
		assert.equal(bt.ra, t.record.ra, `${t.id} pitcher runs`);
		assert.ok(bt.er <= bt.ra);
		assert.equal(bt.w, t.record.wins);
		assert.equal(bt.l, t.record.losses);
		assert.equal(bt.gs, perTeamGames);
		// Each game is 27 outs, give or take: home team skips the 9th, walk-offs, extras.
		const outsPerGame = bt.outs / perTeamGames;
		assert.ok(outsPerGame > 25.5 && outsPerGame < 28.5, `${t.id} outs/game ${outsPerGame}`);
	}
});

test("standings: sorted by pct then run differential; deadline and season-end helpers", () => {
	const rows = standings(season);
	assert.equal(rows.length, CONFIG.teams);
	for (let i = 1; i < rows.length; i++) {
		const a = rows[i - 1], b = rows[i];
		assert.ok(a.pct > b.pct || (a.pct === b.pct && a.rs - a.ra >= b.rs - b.ra));
	}
	assert.equal(rows[0].gb, 0);
	// Tie on record: run differential decides.
	const s = fresh();
	for (const t of s.teams) t.record = { wins: 10, losses: 10, rs: 80, ra: 80 };
	s.teams[5].record.rs = 99;
	assert.equal(standings(s)[0].teamId, s.teams[5].id);
	assert.equal(tradeDeadlineDay(s), Math.floor(150 * CONFIG.tradeDeadlineFraction));
	assert.equal(isRegularSeasonOver(s), false);
});

test("playoffs: top 4 seeded 1v4 / 2v3, champion crowned, season stats untouched", () => {
	const s = structuredClone(season);
	const before = JSON.stringify(Object.values(s.players).map((p) => p.stats));
	const recBefore = JSON.stringify(s.teams.map((t) => t.record));
	const po = startPlayoffs(s);
	const top = standings(s).slice(0, 4).map((r) => r.teamId);
	assert.deepEqual(po.seeds, top);
	assert.deepEqual([po.series[0].high, po.series[0].low], [top[0], top[3]]);
	assert.deepEqual([po.series[1].high, po.series[1].low], [top[1], top[2]]);
	const res = simPlayoffs(s);
	assert.ok(top.includes(res.champion) && top.includes(res.runnerUp) && res.champion !== res.runnerUp);
	for (const ser of s.playoffs.series) {
		const need = Math.ceil(ser.bestOf / 2);
		assert.equal(ser.wins[ser.winner], need);
		assert.ok(ser.games.length >= need && ser.games.length <= ser.bestOf);
	}
	assert.equal(s.playoffs.series.find((x) => x.round === "final").bestOf, CONFIG.finalBestOf);
	assert.equal(JSON.stringify(Object.values(s.players).map((p) => p.stats)), before);
	assert.equal(JSON.stringify(s.teams.map((t) => t.record)), recBefore);
	// Deterministic.
	const s2 = structuredClone(season);
	assert.deepEqual(simPlayoffs(s2), res);
});

test("performance: a full season sims well under 2 seconds", () => {
	const s = fresh("perf");
	const t0 = performance.now();
	simToEnd(s);
	const ms = performance.now() - t0;
	assert.ok(ms < 1500, `season took ${ms.toFixed(0)} ms`);
});
