// @ts-check
// What just happened: the view after every Sim action (state.lastSim from game.js).
import { CONFIG } from "../config.js";
import { getTeam } from "../contracts.js";
import { standings } from "../sim.js";
import { h, table, section } from "./dom.js";
import { app, ui, scratch, layout } from "./store.js";
import { teamChip, rate3 } from "./format.js";
import { newsLines } from "./dashboard.js";
import { openOffers } from "../trade.js";

/** @typedef {import("../types.js").GameState} GameState */
/**
 * @typedef {object} LastSim
 * @property {number} fromDay
 * @property {number} toDay
 * @property {number} wins
 * @property {number} losses
 * @property {string} streak
 * @property {{day:number, opp:string, home:boolean, us:number, them:number, win:boolean}[]} games
 * @property {string[]} news
 * @property {import("../types.js").Transaction[]} transactions
 * @property {boolean} seasonOver
 * @property {string[]} [offers]   ids of trade offers that came in during this sim
 */

/** @param {GameState} state */
export function simReport(state) {
	/** @type {LastSim|undefined} */
	const ls = state.lastSim;
	if (!ls) return h("p", { class: "dim" }, "Nothing simmed yet.");
	const team = getTeam(state, state.userTeamId);
	const sc = scratch("sim");
	const before = sc.before || null;
	const news = newsLines(state, sc.news || ls.news);
	const txAll = sc.tx || ls.transactions;
	const rec = sc.beforeRec || null;
	const rows = standings(state).map((r, i) => ({ ...r, rank: i + 1, prev: before ? before[r.teamId] : null, sw: rec && rec[r.teamId] ? r.wins - rec[r.teamId].w : null, sl: rec && rec[r.teamId] ? r.losses - rec[r.teamId].l : null }));
	const me = rows.find((r) => r.teamId === team.id);
	const days = ls.toDay - ls.fromDay;
	const span = days === 1 ? `Day ${ls.fromDay}` : `Days ${ls.fromDay}–${ls.toDay - 1}`;
	const rs = ls.games.reduce((s, g) => s + g.us, 0), ra = ls.games.reduce((s, g) => s + g.them, 0);
	const moved = me && me.prev ? me.prev - me.rank : 0;

	const headline = h(
		"section",
		{ class: "simhead", id: "sim-report" },
		h("div", { class: "simhead-span" }, span, ls.seasonOver ? " · regular season over" : ""),
		h(
			"div",
			{ class: "simhead-line" },
			h("span", { class: "big-rec " + (ls.wins >= ls.losses ? "up" : "down") }, `${ls.wins}–${ls.losses}`),
			h("span", { class: "simhead-facts" },
				h("span", null, `Season ${team.record.wins}–${team.record.losses}`),
				me ? h("span", null, `${me.rank}${suffix(me.rank)} place${moved ? ` (${moved > 0 ? "up" : "down"} ${Math.abs(moved)})` : ""}`) : null,
				ls.streak ? h("span", { class: ls.streak.startsWith("W") ? "up" : "down" }, `Streak ${ls.streak}`) : null,
				h("span", null, `Runs ${rs}–${ra}`),
			),
		),
		ls.seasonOver
			? h("p", { class: "simhead-note" }, me && me.rank <= CONFIG.playoffTeams ? `You're in the playoffs. Play them from the ${layout.compact ? "bar below" : "top bar"}.` : "You missed the playoffs. Play them out, then it's draft time.")
			: null,
	);

	const strip = h(
		"div",
		{ class: "gamestrip", "aria-label": "Game results" },
		ls.games.map((g) =>
			h("div", { class: "g " + (g.win ? "w" : "l"), title: `Day ${g.day}: ${g.home ? "vs" : "at"} ${getTeam(state, g.opp).city}, ${g.us}–${g.them}` },
				h("span", { class: "g-opp" }, (g.home ? "vs " : "@ ") + g.opp),
				h("span", { class: "g-score" }, h("b", { class: "g-wl" }, g.win ? "W" : "L"), ` ${g.us}–${g.them}`),
			),
		),
	);

	const standingsTable = table(
		"sim-standings",
		[
			{ key: "rank", label: "#", num: true, asc: true, sort: (r) => r.rank, cell: (r) => r.rank },
			{ key: "mv", label: "Move", title: "Places gained or lost in this sim", num: true, sort: (r) => (r.prev ? r.prev - r.rank : 0), cell: (r) => { const d = r.prev ? r.prev - r.rank : 0; return h("span", { class: d > 0 ? "up" : d < 0 ? "down" : "dim" }, d > 0 ? `▲${d}` : d < 0 ? `▼${-d}` : "–"); } },
			{ key: "team", label: "Club", sort: (r) => r.teamId, cell: (r) => h("span", null, teamChip(state, r.teamId), " ", getTeam(state, r.teamId).city) },
			{ key: "st", label: "Stretch", title: "Record in this sim", num: true, rule: true, sort: (r) => (r.sw === null ? null : r.sw - r.sl), cell: (r) => (r.sw === null ? h("span", { class: "dim" }, "—") : h("span", { class: r.sw > r.sl ? "up" : r.sw < r.sl ? "down" : null }, `${r.sw}–${r.sl}`)) },
			{ key: "w", label: "W", num: true, sort: (r) => r.wins, cell: (r) => r.wins },
			{ key: "l", label: "L", num: true, asc: true, sort: (r) => r.losses, cell: (r) => r.losses },
			{ key: "pct", label: "Pct", num: true, sort: (r) => r.pct, cell: (r) => rate3(r.pct) },
			{ key: "gb", label: "GB", num: true, asc: true, sort: (r) => r.gb, cell: (r) => (r.gb === 0 ? "—" : r.gb.toFixed(1)) },
		],
		rows,
		{ defaultSort: { key: "rank", dir: 1 }, rowClass: (r) => [r.teamId === team.id ? "mine" : "", r.rank === CONFIG.playoffTeams ? "cutline" : ""].filter(Boolean).join(" ") || undefined },
	);

	const tx = txAll.filter((t) => t.kind !== "promote" && t.kind !== "demote");
	const fresh = new Set(ls.offers ?? []);
	const newOffers = openOffers(state).filter((o) => fresh.has(o.id));
	const offerBox = newOffers.length
		? section(`Trade offers (${newOffers.length})`, h("button", { type: "button", class: "link", id: "sim-see-offers", onclick: () => ui(() => (app.view = "trade")) }, "See offers"),
				h("ul", { class: "news", id: "sim-offers" }, newOffers.map((o) => h("li", null, o.note))))
		: null;
	return h(
		"div",
		{ class: "simreport" },
		headline,
		offerBox,
		section(`Your games (${ls.games.length})`, null, ls.games.length ? strip : h("p", { class: "dim" }, "No games for you in this stretch.")),
		h(
			"div",
			{ class: "sim-cols" },
			section("Standings", null, standingsTable),
			section(
				"Around the league",
				h("button", { type: "button", class: "link", onclick: () => ui(() => (app.view = "dash")) }, "Front office"),
				news.length ? h("ol", { class: "news" }, news.slice(0, 40).map((n) => h("li", null, n))) : h("p", { class: "dim" }, "No league news in this stretch."),
				tx.length ? h("div", { class: "mini" }, h("h3", null, `Transactions (${tx.length})`), h("ol", { class: "news" }, tx.slice(-30).reverse().map((t) => h("li", null, h("span", { class: "kind" }, t.kind), " ", t.text)))) : null,
			),
		),
	);
}

/** @param {number} n */
const suffix = (n) => (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
