// Plays N full years through game.js with the user's club on autopilot. Usage: node scripts/loop.mjs [years] [seed]
import * as G from "../public/js/game.js";
import { rosterProblems, payroll } from "../public/js/contracts.js";
const years = Number(process.argv[2] || 3), seed = process.argv[3] || "loop-1";
const t0 = Date.now();
const s = G.newGame(seed, "BAY");
for (let y = 0; y < years; y++) {
	G.autoFillUser(s);
	const r = G.startSeason(s); if (!r.ok) throw new Error(r.error);
	G.sim(s, 30); G.sim(s, "deadline"); G.sim(s, "end");
	G.playPlayoffs(s);
	G.finishDraftPhase(s);
	G.openFreeAgency(s);
	while (G.isFreeAgencyOpen(s)) G.freeAgencyRound(s);
	const h = s.history.at(-1);
	const u = h.standings.find((x) => x.teamId === "BAY");
	console.log(h.year, "champ", h.champion, "BAY", u.wins + "-" + u.losses, "payroll", payroll(s, "BAY"), "budget", s.teams[0].budget, "save KB", (JSON.stringify(s).length / 1024) | 0);
	G.nextPreseason(s);
}
console.log("ms", Date.now() - t0, "problems", rosterProblems(s, "BAY"));
