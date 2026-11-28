// @ts-check
// League: standings, every club's roster (with fog), leaderboards, transaction log, history.
import { getTeam, orgPlayers, payroll, rosterCounts } from "../contracts.js";
import { contentionStatus } from "../trade.js";
import { fullName } from "../players.js";
import { h, table, section, seg } from "./dom.js";
import { app, ui, scratch } from "./store.js";
import { standingsBlock } from "./dashboard.js";
import { money, bioCols, gradeCols, ratingCols, batCols, pitCols, contractCols, statYear, season, plink, teamChip, warText, rate3, avg, obp, slg, ops, era, whip, ipDisplay, fip, k9, teamName } from "./format.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */

const TABS = [
	{ label: "Standings", value: "standings" },
	{ label: "Teams", value: "teams" },
	{ label: "Leaders", value: "leaders" },
	{ label: "Transactions", value: "tx" },
	{ label: "History", value: "history" },
];

/** @param {GameState} state */
export function leagueScreen(state) {
	const sc = scratch("league");
	const tab = sc.tab || "standings";
	const body = tab === "teams" ? teams(state, sc) : tab === "leaders" ? leaders(state, sc) : tab === "tx" ? transactions(state, sc) : tab === "history" ? history(state) : standingsBlock(state, false);
	return h("div", { class: "league" }, h("div", { class: "screen-head" }, h("h1", null, "League"), seg(TABS, tab, (v) => ui(() => (sc.tab = v)), "league-tabs")), body);
}

/** @param {GameState} state @param {any} sc */
function teams(state, sc) {
	const id = sc.team || state.teams.find((t) => t.id !== state.userTeamId)?.id;
	const t = getTeam(state, id);
	const org = orgPlayers(state, id);
	const c = rosterCounts(state, id);
	const yr = statYear(state);
	const H = org.filter((p) => p.type === "H"), P = org.filter((p) => p.type === "P");
	return h(
		"div",
		null,
		h("div", { class: "teampick", "data-hscroll": "league-teams" }, state.teams.map((x) => h("button", { type: "button", class: "tm-btn" + (x.id === id ? " on" : "") + (x.id === state.userTeamId ? " mine" : ""), title: `${x.city} ${x.name}`, onclick: () => ui(() => (sc.team = x.id)) }, x.id))),
		h("div", { class: "screen-head" },
			h("h2", { class: "team-title" }, `${t.city} ${t.name}`),
			h("div", { class: "counts" },
				h("span", null, `${t.record.wins}–${t.record.losses}`),
				h("span", null, `${t.market} market`),
				h("span", null, `Payroll ${money(payroll(state, id))} / ${money(t.budget)}`),
				h("span", null, `MLB ${c.mlb} · farm ${c.farm}`),
				id !== state.userTeamId ? h("span", null, `Front office mood: ${contentionStatus(state, id)}`) : null,
			),
		),
		section(`Hitters (${H.length})`, null, table("lg-team-h", [...bioCols(state, { level: true }), ...gradeCols(state), ...ratingCols(state, "H"), ...batCols(state, yr), ...contractCols()], H, { defaultSort: { key: "lvl", dir: 1 }, key: true })),
		section(`Pitchers (${P.length})`, null, table("lg-team-p", [...bioCols(state, { level: true }), ...gradeCols(state), ...ratingCols(state, "P"), ...pitCols(state, yr), ...contractCols()], P, { defaultSort: { key: "lvl", dir: 1 }, key: true })),
	);
}

/** @param {GameState} state @param {any} sc */
function leaders(state, sc) {
	const years = [...new Set(Object.values(state.players).flatMap((p) => Object.keys(p.stats).filter((y) => p.stats[y].length)))].map(Number).sort((a, b) => b - a);
	if (!years.length) return h("p", { class: "dim" }, "No games played yet. Leaderboards fill in once the season starts.");
	const yr = sc.year && years.includes(sc.year) ? sc.year : years.includes(statYear(state)) ? statYear(state) : years[0];
	const kind = sc.kind || "bat";
	const qual = sc.qual !== false;
	const done = state.history.some((x) => x.year === yr);
	const gp = done || yr < state.year ? 150 : Math.max(1, ...state.teams.map((t) => t.record.wins + t.record.losses));
	const ps = Object.values(state.players).filter((p) => (p.stats[yr] || []).length);
	const controls = h("div", { class: "row controls" },
		h("label", null, "Season ", h("select", { onchange: (/** @type {Event} */ e) => ui(() => (sc.year = Number(/** @type {HTMLSelectElement} */ (e.target).value))) }, years.map((y) => h("option", { value: y, selected: y === yr }, String(y))))),
		seg([{ label: "Hitting", value: "bat" }, { label: "Pitching", value: "pit" }], kind, (v) => ui(() => (sc.kind = v))),
		h("label", { class: "check" }, h("input", { type: "checkbox", checked: qual, onchange: (/** @type {Event} */ e) => ui(() => (sc.qual = /** @type {HTMLInputElement} */ (e.target).checked)) }), kind === "bat" ? ` Qualified (3.1 PA per team game, ${Math.ceil(3.1 * gp)} PA)` : ` Qualified (1 IP per team game, ${gp} IP)`),
	);
	if (kind === "bat") {
		const rows = ps.map((p) => ({ p, s: season(state, p, yr) })).filter((x) => x.s.bat && (!qual || x.s.bat.pa >= 3.1 * gp));
		/** @type {import("./dom.js").Col<any>[]} */
		const cols = [
			{ key: "name", label: "Player", cls: "namecol", sort: (x) => x.p.last, cell: (x) => plink(x.p) },
			{ key: "tm", label: "Tm", sort: (x) => lastTeam(x.p, yr), cell: (x) => teamChip(state, lastTeam(x.p, yr)) },
			{ key: "pos", label: "Pos", cell: (x) => x.p.pos || x.p.role || "" },
			{ key: "age", label: "Age", num: true, asc: true, sort: (x) => x.p.age, cell: (x) => x.p.age, rule: true },
			...statCols([
				["g", "G", (b) => b.g], ["pa", "PA", (b) => b.pa], ["avg", "AVG", avg, rate3], ["obp", "OBP", obp, rate3], ["slg", "SLG", slg, rate3], ["ops", "OPS", ops, rate3],
				["hr", "HR", (b) => b.hr], ["rbi", "RBI", (b) => b.rbi], ["r", "R", (b) => b.r], ["sb", "SB", (b) => b.sb], ["bb", "BB", (b) => b.bb], ["so", "K", (b) => b.so, null, true],
			], (x) => x.s.bat),
			{ key: "war", label: "WAR", num: true, sort: (x) => x.s.war, cell: (x) => warText(x.s.war) },
		];
		return h("div", null, controls, table(`lead-bat`, cols, rows, { defaultSort: { key: "war", dir: -1 }, limit: 150, rowClass: (x) => (x.p.teamId === state.userTeamId ? "mine" : undefined), empty: "Nobody qualifies yet." }));
	}
	const rows = ps.map((p) => ({ p, s: season(state, p, yr) })).filter((x) => x.s.pit && x.p.type === "P" && (!qual || x.s.pit.outs >= 3 * gp));
	/** @type {import("./dom.js").Col<any>[]} */
	const cols = [
		{ key: "name", label: "Player", cls: "namecol", sort: (x) => x.p.last, cell: (x) => plink(x.p) },
		{ key: "tm", label: "Tm", sort: (x) => lastTeam(x.p, yr), cell: (x) => teamChip(state, lastTeam(x.p, yr)) },
		{ key: "pos", label: "Role", cell: (x) => x.p.role || "" },
		{ key: "age", label: "Age", num: true, asc: true, sort: (x) => x.p.age, cell: (x) => x.p.age, rule: true },
		...statCols([
			["g", "G", (l) => l.g], ["gs", "GS", (l) => l.gs], ["ip", "IP", (l) => l.outs, (v) => ipDisplay(v)], ["w", "W", (l) => l.w], ["l", "L", (l) => l.l, null, true], ["sv", "SV", (l) => l.sv],
			["era", "ERA", era, (v) => v.toFixed(2), true], ["whip", "WHIP", whip, (v) => v.toFixed(2), true], ["so", "K", (l) => l.so], ["bb", "BB", (l) => l.bb, null, true], ["hr", "HR", (l) => l.hr, null, true],
			["k9", "K/9", k9, (v) => v.toFixed(1)], ["fip", "FIP", (l) => fip(l), (v) => v.toFixed(2), true],
		], (x) => x.s.pit),
		{ key: "war", label: "WAR", num: true, sort: (x) => x.s.war, cell: (x) => warText(x.s.war) },
	];
	return h("div", null, controls, table(`lead-pit`, cols, rows, { defaultSort: { key: "war", dir: -1 }, limit: 150, rowClass: (x) => (x.p.teamId === state.userTeamId ? "mine" : undefined), empty: "Nobody qualifies yet." }));
}

/**
 * @param {[string, string, (l:any)=>number, ((v:number)=>string)|null|undefined, boolean|undefined][]|any[]} defs  [key, label, value, format, ascending]
 * @param {(x:any)=>any} line
 * @returns {import("./dom.js").Col<any>[]}
 */
function statCols(defs, line) {
	return defs.map(([key, label, val, fmt, asc]) => ({ key, label, num: true, asc: !!asc, sort: (x) => val(line(x)), cell: (x) => (fmt ? fmt(val(line(x))) : val(line(x))) }));
}

/** @param {Player} p @param {number} yr */
const lastTeam = (p, yr) => (p.stats[yr] || []).at(-1)?.teamId || p.teamId;

/** @param {GameState} state @param {any} sc */
function transactions(state, sc) {
	const kinds = ["all", "trade", "sign", "release", "draft", "extend", "arb", "nontender", "retire"];
	const kind = sc.txKind || "all";
	const mine = !!sc.txMine;
	const list = state.transactions
		.filter((t) => (kind === "all" ? t.kind !== "promote" && t.kind !== "demote" : t.kind === kind) && (!mine || t.teams.includes(state.userTeamId)))
		.slice(-400)
		.reverse();
	return h(
		"div",
		null,
		h("div", { class: "row controls" },
			seg(kinds.map((k) => ({ label: k === "nontender" ? "non-tender" : k, value: k })), kind, (v) => ui(() => (sc.txKind = v))),
			h("label", { class: "check" }, h("input", { type: "checkbox", checked: mine, onchange: (/** @type {Event} */ e) => ui(() => (sc.txMine = /** @type {HTMLInputElement} */ (e.target).checked)) }), " My club only"),
		),
		table(
			"lg-tx",
			[
				{ key: "yr", label: "Year", num: true, sort: (t) => t.i, cell: (t) => t.t.year },
				{ key: "ph", label: "Phase", sort: (t) => t.t.phase, cell: (t) => t.t.phase },
				{ key: "k", label: "Type", sort: (t) => t.t.kind, cell: (t) => h("span", { class: "kind" }, t.t.kind) },
				{ key: "tm", label: "Clubs", sort: (t) => t.t.teams.join(","), cell: (t) => t.t.teams.map((x) => teamChip(state, x)) },
				{ key: "txt", label: "Move", nosort: true, cell: (t) => t.t.text },
				{ key: "pl", label: "Players", nosort: true, cell: (t) => t.t.players.map((id) => state.players[id]).filter(Boolean).map((p) => plink(p)) },
			],
			list.map((t, i) => ({ t, i: list.length - i })),
			{ defaultSort: { key: "yr", dir: -1 }, limit: 300, empty: "No transactions yet." },
		),
	);
}

/** @param {GameState} state */
function history(state) {
	if (!state.history.length) return h("p", { class: "dim" }, "No completed seasons yet. Champions and awards land here after each postseason.");
	const awardee = (/** @type {string|null} */ id, /** @type {number} */ yr) => {
		if (!id || !state.players[id]) return h("span", { class: "dim" }, "—");
		const p = state.players[id];
		const s = season(state, p, yr);
		return h("span", null, plink(p), " ", teamChip(state, lastTeam(p, yr)), h("span", { class: "dim" }, ` ${warText(s.war)}`));
	};
	return table(
		"lg-history",
		[
			{ key: "yr", label: "Year", num: true, sort: (x) => x.year, cell: (x) => x.year },
			{ key: "ch", label: "Champion", sort: (x) => x.champion, cell: (x) => h("b", null, teamName(state, x.champion)) },
			{ key: "ru", label: "Runner-up", sort: (x) => x.runnerUp, cell: (x) => teamName(state, x.runnerUp) },
			{ key: "best", label: "Best record", nosort: true, cell: (x) => `${x.standings[0].teamId} ${x.standings[0].wins}–${x.standings[0].losses}` },
			{ key: "you", label: "You", nosort: true, cell: (x) => { const i = x.standings.findIndex((r) => r.teamId === state.userTeamId); const r = x.standings[i]; return r ? `${r.wins}–${r.losses} (${i + 1})` : "—"; } },
			{ key: "mvp", label: "MVP", nosort: true, cell: (x) => awardee(x.awards.mvp, x.year) },
			{ key: "cy", label: "Cy Young", nosort: true, cell: (x) => awardee(x.awards.cy, x.year) },
			{ key: "roy", label: "Rookie of the Year", nosort: true, cell: (x) => awardee(x.awards.roy, x.year) },
		],
		state.history,
		{ defaultSort: { key: "yr", dir: -1 } },
	);
}
