// @ts-check
// Front office: standings, club summary, what's next, news, league leaders.
import * as G from "../game.js";
import { CONFIG } from "../config.js";
import { getTeam, payroll, rosterCounts, orgPlayers, faPool } from "../contracts.js";
import { standings } from "../sim.js";
import { onTheClock } from "../draft.js";
import { isTradeWindowOpen, tradeDeadlineDay } from "../trade.js";
import { h, table, section } from "./dom.js";
import { app, ui, layout } from "./store.js";
import { money, season, statYear, plink, teamChip, warText, rate3, avg, era, ipDisplay } from "./format.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */

/** @param {GameState} state */
export function dashboard(state) {
	if (layout.phone) return feed(state);
	return h(
		"div",
		{ class: "dash" },
		h("div", { class: "dash-col" }, nextUp(state), standingsBlock(state, true)),
		h("div", { class: "dash-col" }, clubBlock(state), leadersBlock(state)),
		h("div", { class: "dash-col" }, newsBlock(state)),
	);
}

/**
 * The phone front office: one column, read top to bottom. What's next and your
 * record, the clubs around you, the last sim, then news.
 * @param {GameState} state
 */
function feed(state) {
	const team = getTeam(state, state.userTeamId);
	const rows = standings(state).map((r, i) => ({ ...r, rank: i + 1 }));
	const played = rows.some((r) => r.wins + r.losses > 0);
	const last = state.history.at(-1);
	const src = played || !last ? rows : last.standings.map((r, i) => ({ teamId: r.teamId, wins: r.wins, losses: r.losses, gb: (last.standings[0].wins - r.wins + r.losses - last.standings[0].losses) / 2, rank: i + 1 }));
	const i = Math.max(0, src.findIndex((r) => r.teamId === team.id));
	const from = Math.max(0, Math.min(i - 2, src.length - 5));
	const near = src.slice(from, from + 5);
	const me = src[i];
	const pay = payroll(state, team.id);
	const ls = state.lastSim;
	const ranked = played || !!last;
	const recLine = h("div", { class: "feed-rec" },
		h("span", { class: "big-rec" }, me ? `${me.wins}–${me.losses}` : "0–0"),
		h("span", { class: "feed-rec-facts" },
			me && ranked ? h("span", null, `${played ? "" : `${last.year} final: `}${me.rank}${suffix(me.rank)} of ${src.length}${me.gb === 0 ? ", first place" : `, ${me.gb.toFixed(1)} GB`}`) : h("span", null, `${state.year}: no games yet`),
			h("span", { class: pay > team.budget ? "neg" : "dim" }, `Payroll ${money(pay)} of ${money(team.budget)}`),
		),
	);
	return h(
		"div",
		{ class: "dash feed" },
		h("div", { class: "feed-top" }, recLine, nextUp(state)),
		!ranked ? null : section(
			played ? "Around you in the standings" : `Around you, ${last.year}`,
			h("button", { type: "button", class: "link", onclick: () => ui(() => { app.view = "league"; app.scratch.league = { ...(app.scratch.league || {}), tab: "standings" }; }) }, "Full standings"),
			table("feed-standings", [
				{ key: "rank", label: "#", num: true, nosort: true, cell: (r) => r.rank },
				{ key: "team", label: "Club", nosort: true, cell: (r) => h("span", null, teamChip(state, r.teamId), " ", getTeam(state, r.teamId).city) },
				{ key: "w", label: "W", num: true, nosort: true, cell: (r) => r.wins },
				{ key: "l", label: "L", num: true, nosort: true, cell: (r) => r.losses },
				{ key: "gb", label: "GB", num: true, nosort: true, cell: (r) => (r.gb === 0 ? "—" : r.gb.toFixed(1)) },
			], near, { rowClass: (r) => [r.teamId === team.id ? "mine" : "", r.rank === CONFIG.playoffTeams ? "cutline" : ""].filter(Boolean).join(" ") || undefined }),
			h("p", { class: "dim small" }, `Top ${CONFIG.playoffTeams} make the playoffs (red line).`),
		),
		ls
			? section(
					"Last sim",
					h("button", { type: "button", class: "link", onclick: () => ui(() => (app.view = "sim")) }, "Open it"),
					h("p", { class: "feed-sim" },
						h("b", { class: ls.wins >= ls.losses ? "up" : "down" }, `${ls.wins}–${ls.losses}`),
						` ${ls.toDay - ls.fromDay === 1 ? `on day ${ls.fromDay}` : `over days ${ls.fromDay}–${ls.toDay - 1}`}`,
						ls.streak ? `, streak ${ls.streak}` : "",
						ls.seasonOver ? ". The regular season is over." : ".",
					),
				)
			: null,
		newsBlock(state, 20),
	);
}

/** @param {number} n */
const suffix = (n) => (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");

/** Standings table (shared with the League screen). @param {GameState} state @param {boolean} [compact] */
export function standingsBlock(state, compact = false) {
	const rows = standings(state).map((r, i) => ({ ...r, rank: i + 1 }));
	const played = rows.some((r) => r.wins + r.losses > 0);
	const last = state.history.at(-1);
	const title = played ? `${state.year} standings` : last ? `${last.year} final standings` : "Standings";
	const src = played || !last ? rows : last.standings.map((r, i) => ({ teamId: r.teamId, wins: r.wins, losses: r.losses, rs: 0, ra: 0, pct: r.wins / Math.max(1, r.wins + r.losses), gb: (last.standings[0].wins - r.wins + r.losses - last.standings[0].losses) / 2, rank: i + 1 }));
	/** @type {import("./dom.js").Col<any>[]} */
	const cols = [
		{ key: "rank", label: "#", num: true, asc: true, sort: (r) => r.rank, cell: (r) => r.rank },
		{ key: "team", label: "Club", sort: (r) => r.teamId, cell: (r) => h("span", null, teamChip(state, r.teamId), " ", compact ? getTeam(state, r.teamId).city : `${getTeam(state, r.teamId).city} ${getTeam(state, r.teamId).name}`) },
		{ key: "w", label: "W", num: true, sort: (r) => r.wins, cell: (r) => r.wins },
		{ key: "l", label: "L", num: true, asc: true, sort: (r) => r.losses, cell: (r) => r.losses },
		{ key: "pct", label: "Pct", num: true, sort: (r) => r.pct, cell: (r) => rate3(r.pct) },
		{ key: "gb", label: "GB", num: true, asc: true, sort: (r) => r.gb, cell: (r) => (r.gb === 0 ? "—" : r.gb.toFixed(1)) },
	];
	if (played) cols.push({ key: "rd", label: "Diff", title: "Run differential", num: true, sort: (r) => r.rs - r.ra, cell: (r) => { const d = r.rs - r.ra; return h("span", { class: d < 0 ? "neg" : null }, (d > 0 ? "+" : "") + d); } });
	if (!compact && played) cols.push({ key: "rs", label: "RS", num: true, sort: (r) => r.rs, cell: (r) => r.rs }, { key: "ra", label: "RA", num: true, asc: true, sort: (r) => r.ra, cell: (r) => r.ra });
	return section(
		title,
		h("span", { class: "dim" }, `Top ${CONFIG.playoffTeams} make the playoffs`),
		table(compact ? "dash-standings" : "standings", cols, src, {
			defaultSort: { key: "rank", dir: 1 },
			rowClass: (r) => [r.teamId === state.userTeamId ? "mine" : "", r.rank === CONFIG.playoffTeams ? "cutline" : ""].filter(Boolean).join(" ") || undefined,
		}),
	);
}

/** @param {GameState} state */
function clubBlock(state) {
	const team = getTeam(state, state.userTeamId);
	const c = rosterCounts(state, team.id);
	const pay = payroll(state, team.id);
	const yr = statYear(state);
	const org = orgPlayers(state, team.id);
	const top = org
		.map((p) => ({ p, war: season(state, p, yr).war }))
		.filter((x) => x.war !== null)
		.sort((a, b) => (b.war ?? 0) - (a.war ?? 0))
		.slice(0, 6);
	const dead = team.deadMoney.reduce((s, d) => s + d.salary, 0);
	const scout = team.scoutLevel * CONFIG.scoutCostPerLevel;
	return section(
		"Your club",
		h("button", { type: "button", class: "link", onclick: () => ui(() => (app.view = "roster")) }, "Open roster"),
		h(
			"dl",
			{ class: "kv cols2" },
			h("dt", null, "MLB roster"), h("dd", { class: c.mlb !== CONFIG.mlbRoster ? "neg" : null }, `${c.mlb}/${CONFIG.mlbRoster} (${c.mlbPitchers} P)`),
			h("dt", null, "Farm"), h("dd", null, `${c.farm}/${CONFIG.farmMax}`),
			h("dt", null, "Payroll"), h("dd", { class: pay > team.budget ? "neg" : null }, money(pay)),
			h("dt", null, "Budget"), h("dd", null, money(team.budget)),
			h("dt", null, "Room"), h("dd", { class: pay > team.budget ? "neg" : null }, money(team.budget - pay)),
			h("dt", null, "Dead money"), h("dd", null, money(dead)),
			h("dt", null, "Scouting"), h("dd", null, `level ${team.scoutLevel} (${money(scout)})`),
			h("dt", null, "Market"), h("dd", null, team.market),
		),
		top.length
			? h("div", { class: "mini" },
					h("h3", null, `Top performers, ${yr}`),
					h("ol", { class: "plist" }, top.map((x) => h("li", null, plink(x.p), h("span", { class: "num" }, warText(x.war) + " WAR")))),
				)
			: null,
	);
}

/** What to do next in this phase. @param {GameState} state */
function nextUp(state) {
	/** @type {(string|Node)[]} */
	const lines = [];
	const b = G.blockers(state);
	switch (state.phase) {
		case "preseason":
			lines.push("Set your 26-man roster (12–14 pitchers), sign leftover free agents, make trades.");
			lines.push(`${faPool(state).length} unsigned free agents are available at small one-year asks.`);
			break;
		case "regular": {
			const dl = tradeDeadlineDay(state);
			lines.push(isTradeWindowOpen(state) ? `Trades are open through day ${dl}. Today is day ${state.day}.` : "The trade deadline has passed. Promote, demote and release still work.");
			lines.push("Sim a day, a week, a month, to the deadline or to the end.");
			break;
		}
		case "playoffs":
			lines.push(state.playoffs ? `Playoff field: ${state.playoffs.seeds.map((/** @type {string} */ id, /** @type {number} */ i) => `${i + 1}. ${getTeam(state, id).city}`).join(", ")}.` : "The playoffs are next.");
			lines.push("Semis are best of 5 (1 v 4, 2 v 3); the final is best of 7.");
			break;
		case "draft": {
			const c = onTheClock(state);
			lines.push(c ? (c.teamId === state.userTeamId ? `You're on the clock at pick ${c.overall}. Pick from the Draft board.` : `${getTeam(state, c.teamId).city} are on the clock.`) : "The draft is done. Start the offseason.");
			break;
		}
		case "offseason":
			lines.push("Players aged and developed; contracts ticked down; arbitration salaries are set.");
			lines.push("Review arbitration cases, non-tender anyone not worth it, extend the keepers. Then open free agency.");
			break;
		case "freeagency":
			lines.push(G.isFreeAgencyOpen(state) ? "Make offers, then resolve the round. Asking prices fall every round." : "Free agency is closed. Start the next season when ready.");
			break;
	}
	const last = state.history.at(-1);
	return section(
		"What's next",
		null,
		h("ul", { class: "next" }, lines.map((l) => h("li", null, l))),
		b.length ? h("ul", { class: "next problems" }, b.map((x) => h("li", null, x))) : null,
		last ? h("p", { class: "dim small" }, `Last champion: ${getTeam(state, last.champion).city} ${getTeam(state, last.champion).name} (${last.year}).`) : null,
	);
}

/** @param {GameState} state @param {number} [n] */
function newsBlock(state, n = 40) {
	return section(
		"News",
		null,
		h("ol", { class: "news" }, newsLines(state).slice(0, n).map((x) => h("li", null, x))),
	);
}

/** @param {GameState} state */
function leadersBlock(state) {
	const yr = statYear(state);
	const players = Object.values(state.players).filter((p) => p.stats[yr]);
	if (!players.length) return section("League leaders", null, h("p", { class: "dim" }, "No games played yet."));
	const lines = players.map((p) => ({ p, s: season(state, p, yr) }));
	const teamGames = Math.max(1, ...state.teams.map((t) => t.record.wins + t.record.losses)) || 150;
	const gp = state.phase === "preseason" ? 150 : teamGames;
	/** @param {string} title @param {(x:any)=>number|null} val @param {(x:any)=>string} fmt @param {boolean} [asc] */
	const board = (title, val, fmt, asc) => {
		const list = lines.map((x) => ({ x, v: val(x) })).filter((y) => y.v !== null).sort((a, b) => (asc ? a.v - b.v : b.v - a.v)).slice(0, 5);
		return h("div", { class: "leader" }, h("h3", null, title), h("ol", { class: "plist" }, list.map((y) => h("li", null, plink(y.x.p), teamChip(state, y.x.p.teamId), h("span", { class: "num" }, fmt(y.v))))));
	};
	return section(
		`League leaders, ${yr}`,
		h("button", { type: "button", class: "link", onclick: () => ui(() => { app.view = "league"; app.scratch.league = { ...(app.scratch.league || {}), tab: "leaders" }; }) }, "All stats"),
		h(
			"div",
			{ class: "leaders" },
			board("Home runs", (x) => (x.s.bat ? x.s.bat.hr : null), (v) => String(v)),
			board("Batting avg", (x) => (x.s.bat && x.s.bat.pa >= 3.1 * gp ? avg(x.s.bat) : null), (v) => rate3(v)),
			board("WAR", (x) => x.s.war, (v) => warText(v)),
			board("ERA", (x) => (x.s.pit && x.s.pit.outs >= 3 * gp ? era(x.s.pit) : null), (v) => v.toFixed(2), true),
			board("Strikeouts", (x) => (x.s.pit ? x.s.pit.so : null), (v) => String(v)),
			board("Innings", (x) => (x.s.pit ? x.s.pit.outs : null), (v) => ipDisplay(v)),
		),
	);
}

/**
 * News minus other clubs' routine shuttling between MLB and the farm (the engine
 * logs every AI promotion/demotion as news, which buries everything else).
 * @param {GameState} state
 * @param {string[]} [list]
 */
export function newsLines(state, list = state.news) {
	const mine = getTeam(state, state.userTeamId).city;
	return list.filter((n) => n.startsWith(mine) || !(/ promote .+\)$/.test(n) || / to the farm$/.test(n)));
}
