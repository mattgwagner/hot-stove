// Balance gate (DESIGN.md acceptance gate 1): 5 seeds x 3 seasons, league stats
// must land in range. Writes the report to docs/balance.md; exits 1 on failure.
// Between seasons it does a crude carry-over only (age +1, reset records); real
// development/contracts live in develop.js / contracts.js.
// Also checks the star supply of a new game (game.js newGame, so AI rosters are
// filled as the player sees them) and of the draft classes. The same star counts
// after six seasons of the real offseason loop are gated in economy.mjs.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateLeague } from "../public/js/league.js";
import { buildSchedule, simToEnd, standings } from "../public/js/sim.js";
import { computeSeasonWar, yearTotals, avg, obp, slg, ops, era, fip } from "../public/js/stats.js";
import { overall } from "../public/js/players.js";
import { newGame } from "../public/js/game.js";
import { generateDraftClass } from "../public/js/draft.js";

const SEEDS = ["alpha", "bravo", "charlie", "delta", "echo"];
const SEASONS = 3;
const GAMES = 150;

const RANGES = {
	avg: [0.24, 0.265],
	obp: [0.305, 0.335],
	rpg: [4.1, 4.9],
	era: [3.8, 4.6],
	hrLeader: [32, 55],
	kPct: [19, 25],
	bbPct: [7.5, 9.5],
	// Team wins spread "about 60 to 100" per 162, scaled to 150 games: season min/max averaged
	// over all seasons, and no single season's extreme past ~50 / ~100.
	minWins: [58, 66],
	maxWins: [86, 95],
	floorWins: [50, 75],
	ceilWins: [75, 100],
	// Stars (org players by current overall), averaged over the seeds at new game.
	stars65: [25, 40],
	stars70: [6, 12],
	bestPlayer: [74, 80],
	// Draft prospects with 70+ true potential, per class (3 classes per seed).
	draft70: [2, 6],
	draft70min: [1, 20],
};
const DRAFT_CLASSES = 3;

const t0 = performance.now();
const seasons = [];
/** regression samples: [overall, ops, war/600] for hitters with 300+ PA; [overall, era, fip] for SP 100+ IP */
const hitters = [];
const starters = [];

for (const seed of SEEDS) {
	const state = generateLeague(seed, "BAY");
	for (let s = 0; s < SEASONS; s++) {
		const year = state.year;
		// Overall at season start (ratings don't change in-season).
		const ovr = new Map(Object.values(state.players).map((p) => [p.id, overall(p)]));
		buildSchedule(state);
		const ts = performance.now();
		simToEnd(state);
		const simMs = performance.now() - ts;
		const lg = computeSeasonWar(state, year);
		const b = lg.bat, p = lg.pit;
		let hrLeader = 0;
		for (const pl of Object.values(state.players)) {
			const t = yearTotals(pl, year);
			if (t.bat) hrLeader = Math.max(hrLeader, t.bat.hr);
			if (pl.type === "H" && t.bat && t.bat.pa >= 300) hitters.push([ovr.get(pl.id), ops(t.bat), (t.war * 600) / t.bat.pa]);
			if (pl.type === "P" && pl.role === "SP" && t.pit && t.pit.outs >= 300) starters.push([ovr.get(pl.id), era(t.pit), fip(t.pit, lg.fipConst)]);
		}
		const wins = standings(state).map((r) => r.wins);
		seasons.push({
			seed, year, simMs,
			avg: avg(b), obp: obp(b), slg: slg(b), rpg: lg.rpg, era: lg.era,
			hrLeader, kPct: (100 * b.so) / b.pa, bbPct: (100 * b.bb) / b.pa,
			sbpg: b.sb / lg.teamGames, minWins: Math.min(...wins), maxWins: Math.max(...wins),
		});
		// Crude carry-over.
		state.year++;
		state.day = 0;
		state.schedule = [];
		for (const t of state.teams) {
			t.record = { wins: 0, losses: 0, rs: 0, ra: 0 };
			t.rotationIndex = 0;
			t.pitcherLog = {};
		}
		for (const pl of Object.values(state.players)) pl.age++;
	}
}

const mean = (k) => seasons.reduce((a, s) => a + s[k], 0) / seasons.length;

/** Star supply at new game and in the draft, per seed. */
const stars = SEEDS.map((seed) => {
	const g = newGame(seed, "BAY");
	const org = Object.values(g.players).filter((p) => p.teamId).map((p) => overall(p));
	const classes = [];
	for (let k = 0; k < DRAFT_CLASSES; k++) {
		if (k > 0) g.draft = null;
		const ids = generateDraftClass(g, g.year + k);
		classes.push(ids.filter((id) => overall(g.players[id], "potential") >= 70).length);
	}
	return { seed, s65: org.filter((o) => o >= 65).length, s70: org.filter((o) => o >= 70).length, best: Math.max(...org), classes };
});
const starMean = (k) => stars.reduce((a, s) => a + s[k], 0) / stars.length;
const draftCounts = stars.flatMap((s) => s.classes);

/** least squares y = a + b x, evaluated at x */
function fit(rows, yi) {
	const n = rows.length;
	const mx = rows.reduce((a, r) => a + r[0], 0) / n;
	const my = rows.reduce((a, r) => a + r[yi], 0) / n;
	let sxy = 0, sxx = 0;
	for (const r of rows) { sxy += (r[0] - mx) * (r[yi] - my); sxx += (r[0] - mx) ** 2; }
	const slope = sxx ? sxy / sxx : 0;
	return (x) => my + slope * (x - mx);
}
const opsAt = fit(hitters, 1), warAt = fit(hitters, 2), eraAt = fit(starters, 1);
const quality = {
	ops60: opsAt(60), ops45: opsAt(45), war60: warAt(60), war45: warAt(45), era60: eraAt(60), era45: eraAt(45),
};

const checks = [];
const check = (name, value, [lo, hi], fmt) => checks.push({ name, value, lo, hi, ok: value >= lo && value <= hi, fmt });
const f3 = (x) => x.toFixed(3), f2 = (x) => x.toFixed(2), f1 = (x) => x.toFixed(1);
check("AVG", mean("avg"), RANGES.avg, f3);
check("OBP", mean("obp"), RANGES.obp, f3);
check("R/G", mean("rpg"), RANGES.rpg, f2);
check("ERA", mean("era"), RANGES.era, f2);
check("HR leader", mean("hrLeader"), RANGES.hrLeader, f1);
check("K%", mean("kPct"), RANGES.kPct, f1);
check("BB%", mean("bbPct"), RANGES.bbPct, f1);
check("Fewest wins (avg)", mean("minWins"), RANGES.minWins, f1);
check("Most wins (avg)", mean("maxWins"), RANGES.maxWins, f1);
check("Fewest wins (any season)", Math.min(...seasons.map((s) => s.minWins)), RANGES.floorWins, (x) => x.toFixed(0));
check("Most wins (any season)", Math.max(...seasons.map((s) => s.maxWins)), RANGES.ceilWins, (x) => x.toFixed(0));
// Every individual season's HR leader also stays sane.
check("HR leader (min season)", Math.min(...seasons.map((s) => s.hrLeader)), [RANGES.hrLeader[0] - 6, RANGES.hrLeader[1]], f1);
check("HR leader (max season)", Math.max(...seasons.map((s) => s.hrLeader)), [RANGES.hrLeader[0], RANGES.hrLeader[1] + 6], f1);
check("OPS gap 60 vs 45 OVR", quality.ops60 - quality.ops45, [0.18, 0.4], f3);
check("WAR/600 gap 60 vs 45 OVR", quality.war60 - quality.war45, [2.5, 9], f2);
check("SP ERA gap 45 vs 60 OVR", quality.era45 - quality.era60, [0.7, 3], f2);
check("Players 65+ at new game (avg)", starMean("s65"), RANGES.stars65, f1);
check("Players 70+ at new game (avg)", starMean("s70"), RANGES.stars70, f1);
check("Best player at new game (avg)", starMean("best"), RANGES.bestPlayer, f1);
check("Draft 70+ potential per class (avg)", draftCounts.reduce((a, b) => a + b, 0) / draftCounts.length, RANGES.draft70, f1);
check("Draft 70+ potential (thinnest class)", Math.min(...draftCounts), RANGES.draft70min, (x) => x.toFixed(0));
const maxSimMs = Math.max(...seasons.map((s) => s.simMs));
check("Season sim ms (max)", maxSimMs, [0, 2000], (x) => x.toFixed(0));

const ok = checks.every((c) => c.ok);
const lines = [];
lines.push("# Balance report", "");
lines.push(`Generated by \`npm run balance\`: ${SEEDS.length} seeds x ${SEASONS} seasons, ${GAMES}-game schedule. Result: **${ok ? "PASS" : "FAIL"}**.`, "");
lines.push("| Check | Value | Range | |", "|---|---|---|---|");
for (const c of checks) lines.push(`| ${c.name} | ${c.fmt(c.value)} | ${c.fmt(c.lo)} – ${c.fmt(c.hi)} | ${c.ok ? "ok" : "**FAIL**"} |`);
lines.push("", `Hitters with 300+ PA (fit): 60 OVR → OPS ${f3(quality.ops60)}, ${f1(quality.war60)} WAR/600; 45 OVR → OPS ${f3(quality.ops45)}, ${f1(quality.war45)} WAR/600 (n=${hitters.length}).`);
lines.push(`Starters with 100+ IP (fit): 60 OVR → ERA ${f2(quality.era60)}; 45 OVR → ERA ${f2(quality.era45)} (n=${starters.length}).`, "");
lines.push("## Stars at new game", "", "Org players by current overall; draft = prospects with 70+ true potential in each of the first three classes. After six seasons: see `npm run economy`.", "");
lines.push("| Seed | 65+ | 70+ | Best | Draft 70+ |", "|---|---|---|---|---|");
for (const s of stars) lines.push(`| ${s.seed} | ${s.s65} | ${s.s70} | ${s.best} | ${s.classes.join(" / ")} |`);
lines.push("");
lines.push("## Per season", "", "| Seed | Year | AVG | OBP | SLG | R/G | ERA | HR ldr | K% | BB% | SB/G | W min | W max |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const s of seasons) {
	lines.push(`| ${s.seed} | ${s.year} | ${f3(s.avg)} | ${f3(s.obp)} | ${f3(s.slg)} | ${f2(s.rpg)} | ${f2(s.era)} | ${s.hrLeader} | ${f1(s.kPct)} | ${f1(s.bbPct)} | ${f2(s.sbpg)} | ${s.minWins} | ${s.maxWins} |`);
}
const report = lines.join("\n") + "\n";
writeFileSync(fileURLToPath(new URL("../docs/balance.md", import.meta.url)), report);
console.log(report);
console.log(`total ${(performance.now() - t0).toFixed(0)} ms`);
process.exit(ok ? 0 : 1);
