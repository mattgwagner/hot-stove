// @ts-check
// Player card (side panel): ratings with fog, potential, contract, career stats, transactions.
import { CONFIG } from "../config.js";
import { getTeam } from "../contracts.js";
import { fullName, posLabel, ratingKeys } from "../players.js";
import { isTradeWindowOpen } from "../trade.js";
import { yearTotals } from "../stats.js";
import { h } from "./dom.js";
import { app, ui, scratch } from "./store.js";
import { money, view, ovrRange, rating, season, warText, kindLabel, teamChip, RATING_LABEL, avg, obp, slg, ops, era, whip, ipDisplay, rate3, k9 } from "./format.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */

/** @param {GameState} state @param {string} id */
export function playerPanel(state, id) {
	const p = state.players[id];
	const v = view(state, p);
	const team = p.teamId ? getTeam(state, p.teamId) : null;
	const mine = p.teamId === state.userTeamId;
	const close = () => ui(() => (app.panel = null));
	const status = p.retired ? "Retired" : p.prospect ? "Draft prospect" : !p.teamId ? "Free agent" : `${team.city} ${team.name} · ${p.level === "FARM" ? "farm" : p.level === "MLB" ? "MLB" : "drafted"}`;

	const ratingsTable = h(
		"table",
		{ class: "grid card-ratings" },
		h("thead", null, h("tr", null, h("th", null, "Rating"), h("th", { class: "num" }, v.currentFogged ? "Now (scouted)" : "Now"), h("th", { class: "num" }, "Potential"))),
		h(
			"tbody",
			null,
			h("tr", { class: "strong" }, h("td", null, "Overall"), h("td", { class: "num" }, rating(ovrRange(state, p))), h("td", { class: "num" }, rating(v.potentialOverall))),
			ratingKeys(p).map((k) => h("tr", null, h("td", null, RATING_LABEL[k]), h("td", { class: "num" }, rating(v.ratings[k])), h("td", { class: "num" }, rating(v.potential[k])))),
		),
	);

	const c = p.contract;
	const facts = h(
		"dl",
		{ class: "kv" },
		h("dt", null, "Age"), h("dd", null, `${p.age}`),
		h("dt", null, "Position"), h("dd", null, posLabel(p) || "—"),
		h("dt", null, "Contract"), h("dd", null, c ? `${money(c.salary)} × ${c.years} yr (${kindLabel(c)}, from ${c.signedYear})` : "None"),
		h("dt", null, "Service"), h("dd", null, `${p.service} yr${p.service === 6 ? "" : ""}${p.service >= 6 ? " · free agent when the deal ends" : p.service >= CONFIG.preArbYears ? " · arbitration" : " · pre-arb"}`),
		h("dt", null, "Drafted"), h("dd", null, p.drafted ? `${p.drafted.year}, round ${p.drafted.round}, pick ${p.drafted.pick} by ${p.drafted.teamId}` : "Undrafted"),
	);

	const canTrade = !mine && p.teamId && !p.retired && p.level && isTradeWindowOpen(state);
	const actions = h(
		"div",
		{ class: "row" },
		canTrade
			? h("button", { type: "button", onclick: () => ui(() => {
					const sc = scratch("trade");
					if (sc.partner !== p.teamId) { sc.partner = p.teamId; sc.give = []; sc.get = []; }
					if (!sc.get.includes(p.id)) sc.get.push(p.id);
					sc.result = null;
					app.view = "trade";
					app.panel = null;
				}) }, "Ask about a trade")
			: null,
		!p.teamId && !p.prospect && !p.retired ? h("button", { type: "button", onclick: () => ui(() => { app.view = "fa"; app.panel = null; scratch("fa").offerFor = p.id; }) }, "Make an offer") : null,
	);

	const tx = state.transactions.filter((t) => t.players.includes(p.id)).slice(-40).reverse();
	return h(
		"aside",
		{ class: "panel", role: "dialog", "aria-label": `Player card: ${fullName(p)}`, id: "player-card" },
		h("header", { class: "panel-head" },
			h("div", null,
				h("h2", null, fullName(p)),
				h("div", { class: "panel-sub" }, teamChip(state, p.teamId), " ", `${posLabel(p) || ""} · ${status}`),
			),
			h("button", { type: "button", class: "x", "aria-label": "Close", onclick: close }, "×"),
		),
		h("div", { class: "panel-body" },
			h("div", { class: "card-top" }, ratingsTable, h("div", null, facts, actions)),
			v.currentFogged || !mine ? h("p", { class: "dim small" }, `Ranges are your scouts' read (level ${getTeam(state, state.userTeamId).scoutLevel} of 4). The truth sits inside each range.`) : null,
			h("h3", null, "Career"),
			careerTable(state, p),
			h("h3", null, "Transactions"),
			tx.length ? h("ol", { class: "news" }, tx.map((t) => h("li", null, h("span", { class: "dim" }, `${t.year} `), t.text))) : h("p", { class: "dim" }, "None on record."),
		),
	);
}

/** @param {GameState} state @param {Player} p */
function careerTable(state, p) {
	const years = Object.keys(p.stats).map(Number).sort((a, b) => a - b).filter((y) => (p.stats[y] || []).length);
	if (!years.length) return h("p", { class: "dim" }, "No MLB stats yet.");
	const pitcher = p.type === "P";
	const teamsOf = (/** @type {number} */ y) => [...new Set(p.stats[y].map((e) => e.teamId))].join("/");
	if (pitcher) {
		const head = ["Year", "Tm", "G", "GS", "W", "L", "SV", "IP", "H", "ER", "BB", "K", "HR", "ERA", "WHIP", "K/9", "WAR"];
		/** @type {any} */ let tot = null;
		let wsum = 0;
		const rows = years.map((y) => {
			const s = season(state, p, y);
			const l = s.pit || yearTotals(p, y).pit;
			if (!l) return null;
			tot = add(tot, l);
			wsum += s.war || 0;
			return pitRow(String(y), teamsOf(y), l, s.war);
		});
		return wrap(head, rows, years.length > 1 && tot ? pitRow("Career", "", tot, wsum) : null);
	}
	const head = ["Year", "Tm", "G", "PA", "AB", "H", "2B", "3B", "HR", "R", "RBI", "BB", "K", "SB", "AVG", "OBP", "SLG", "OPS", "WAR"];
	/** @type {any} */ let tot = null;
	let wsum = 0;
	const rows = years.map((y) => {
		const s = season(state, p, y);
		const l = s.bat;
		if (!l) return null;
		tot = add(tot, l);
		wsum += s.war || 0;
		return batRow(String(y), teamsOf(y), l, s.war);
	});
	return wrap(head, rows, years.length > 1 && tot ? batRow("Career", "", tot, wsum) : null);
}

/** @param {any} into @param {any} from */
function add(into, from) {
	const o = into || {};
	for (const k in from) o[k] = (o[k] || 0) + from[k];
	return o;
}

/** @param {string[]} head @param {(HTMLElement|null)[]} rows @param {HTMLElement|null} total */
function wrap(head, rows, total) {
	return h("div", { class: "tablewrap" }, h("table", { class: "grid career" },
		h("thead", null, h("tr", null, head.map((x, i) => h("th", { class: i > 1 ? "num" : null }, x)))),
		h("tbody", null, rows),
		total ? h("tfoot", null, total) : null,
	));
}

/** @param {string} y @param {string} tm @param {import("../types.js").BatLine} b @param {number|null} war */
function batRow(y, tm, b, war) {
	const cells = [b.g, b.pa, b.ab, b.h, b.d, b.t, b.hr, b.r, b.rbi, b.bb, b.so, b.sb, rate3(avg(b)), rate3(obp(b)), rate3(slg(b)), rate3(ops(b)), warText(war)];
	return h("tr", null, h("td", null, y), h("td", null, tm), cells.map((x) => h("td", { class: "num" }, x)));
}

/** @param {string} y @param {string} tm @param {import("../types.js").PitLine} l @param {number|null} war */
function pitRow(y, tm, l, war) {
	const cells = [l.g, l.gs, l.w, l.l, l.sv, ipDisplay(l.outs), l.h, l.er, l.bb, l.so, l.hr, era(l).toFixed(2), whip(l).toFixed(2), k9(l).toFixed(1), warText(war)];
	return h("tr", null, h("td", null, y), h("td", null, tm), cells.map((x) => h("td", { class: "num" }, x)));
}
