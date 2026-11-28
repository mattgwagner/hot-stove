// @ts-check
// Offseason: arbitration cases (with non-tender), expiring deals, extension
// candidates, and the development report (state.devReport from game.js).
import { CONFIG } from "../config.js";
import { arbCases, orgPlayers, extensionAsk, nonTender, contractYear } from "../contracts.js";
import { fullName, posLabel, HITTER_KEYS, PITCHER_KEYS } from "../players.js";
import { h, table, section, seg } from "./dom.js";
import { act, ui, scratch } from "./store.js";
import { money, moneyDelta, plink, bioCols, gradeCols, contractCols, kindLabel } from "./format.js";
import { menuCol, dotsButton } from "./roster.js";
import { playerCard, dealText } from "./cards.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */

/** @param {GameState} state */
export function offseasonScreen(state) {
	const sc = scratch("offseason");
	const tab = sc.tab || (state.phase === "offseason" ? "contracts" : "contracts");
	return h(
		"div",
		{ class: "offseason" },
		h("div", { class: "screen-head" },
			h("h1", null, "Offseason"),
			seg([{ label: "Contracts", value: "contracts" }, { label: state.devReport ? `Development report ${state.devReport.year}` : "Development report", value: "dev" }], tab, (v) => ui(() => (sc.tab = v)), "off-tabs"),
		),
		tab === "dev" ? devReport(state) : contracts(state, sc),
	);
}

/** @param {GameState} state @param {any} sc */
function contracts(state, sc) {
	const me = state.userTeamId;
	const inOff = state.phase === "offseason" || state.phase === "freeagency";
	const cases = arbCases(state, me).filter((c) => state.players[c.playerId]?.teamId === me);
	const org = orgPlayers(state, me);
	const expiring = org.filter((p) => p.contract && p.contract.years === 1);
	const cands = org.filter((p) => p.contract && (p.service < 6 || p.contract.years === 1) && extensionAsk(state, p.id));
	const nextYr = contractYear(state);

	const arb = table(
		"off-arb",
		[
			{ key: "p", label: "Player", cls: "namecol", sort: (c) => state.players[c.playerId].last, cell: (c) => plink(state.players[c.playerId]) },
			{ key: "pos", label: "Pos", cell: (c) => posLabel(state.players[c.playerId]) },
			{ key: "age", label: "Age", num: true, sort: (c) => state.players[c.playerId].age, cell: (c) => state.players[c.playerId].age },
			{ key: "yr", label: "Arb yr", title: "Arbitration year (1–3)", num: true, sort: (c) => c.arbYear, cell: (c) => c.arbYear },
			{ key: "prev", label: "Was", num: true, sort: (c) => c.prevSalary, cell: (c) => money(c.prevSalary) },
			{ key: "sal", label: "Award", num: true, sort: (c) => c.salary, cell: (c) => h("b", null, money(c.salary)) },
			{ key: "raise", label: "Raise", num: true, sort: (c) => c.salary - c.prevSalary, cell: (c) => moneyDelta(c.salary - c.prevSalary) },
			{ key: "war", label: "Proj WAR", title: "Projected WAR next season", num: true, rule: true, sort: (c) => c.war, cell: (c) => c.war.toFixed(1) },
			{ key: "nt", label: "", nosort: true, cls: "act", cell: ntCell },
		],
		cases,
		{ defaultSort: { key: "sal", dir: -1 }, key: true, empty: inOff ? "No arbitration cases this winter." : "Arbitration is set in the offseason.", card: (c) => {
			const p = state.players[c.playerId];
			return playerCard(state, p, { meta: [`arb year ${c.arbYear}`], stats: h("span", null, `was ${money(c.prevSalary)} · projected ${c.war.toFixed(1)} WAR`), money: h("span", null, h("span", { class: "dim" }, "award "), h("b", null, money(c.salary))), act: ntCell(c) });
		} },
	);
	/** The non-tender control, with an inline confirm. @param {any} c */
	function ntCell(c) {
		if (!inOff) return h("span", { class: "dim small" }, "set");
		if (sc.confirmNT !== c.playerId) return h("button", { type: "button", class: "small", onclick: () => ui(() => (sc.confirmNT = c.playerId)) }, "Non-tender…");
		return h("span", { class: "row" },
			h("button", { type: "button", class: "danger small", onclick: () => act((s) => nonTender(s, c.playerId), `${fullName(state.players[c.playerId])} non-tendered.`) }, "Confirm non-tender"),
			h("button", { type: "button", class: "small", onclick: () => ui(() => (sc.confirmNT = null)) }, "Keep"),
		);
	}

	const thenText = (/** @type {Player} */ p) => (p.service + 1 >= 6 ? h("span", { class: "neg" }, "free agent") : p.service + 1 >= CONFIG.preArbYears ? "arbitration" : "pre-arb");
	const expTable = table(
		"off-exp",
		[...bioCols(state), ...gradeCols(state), ...contractCols(), { key: "next", label: "Then", title: `What happens when this deal ends after ${nextYr}`, sort: (p) => p.service, cell: thenText }, menuCol()],
		expiring,
		{ defaultSort: { key: "ovr", dir: -1 }, key: true, empty: "No deals end after this season.", card: (p) => playerCard(state, p, { meta: [kindLabel(p.contract)], stats: h("span", null, "then ", thenText(p)), money: dealText(p), act: dotsButton(p) }) },
	);

	const candTable = table(
		"off-ext",
		[
			...bioCols(state),
			...gradeCols(state),
			{ key: "deal", label: "Now", sort: (p) => p.contract?.salary ?? 0, cell: (p) => (p.contract ? `${p.contract.years} × ${money(p.contract.salary)} ${kindLabel(p.contract)}` : "—") },
			{ key: "svc", label: "Svc", num: true, sort: (p) => p.service, cell: (p) => p.service },
			{ key: "ask", label: "Extension ask", title: "His preferred length and salary", num: true, sort: (p) => extensionAsk(state, p.id)?.salary ?? 0, cell: (p) => { const a = extensionAsk(state, p.id); return a ? `${a.years} × ${money(a.salary)}` : "—"; } },
			menuCol(),
		],
		cands,
		{ defaultSort: { key: "ovr", dir: -1 }, limit: 40, key: true, empty: "No extension candidates.", card: (p) => {
			const a = extensionAsk(state, p.id);
			return playerCard(state, p, { meta: [kindLabel(p.contract), `svc ${p.service}`], stats: h("span", null, "now ", dealText(p)), money: a ? h("span", null, h("span", { class: "dim" }, "asks "), `${a.years} × ${money(a.salary)}`) : "—", act: dotsButton(p) });
		} },
	);

	return h(
		"div",
		null,
		state.phase !== "offseason" ? h("p", { class: "dim small" }, state.phase === "freeagency" ? "Non-tenders still work during free agency." : "Arbitration and non-tenders happen in the offseason. Extensions work any time on a player under team control.") : null,
		section(`Arbitration (${cases.length})`, h("span", { class: "dim" }, "Non-tender a case and he walks with nothing owed"), arb),
		section(`Deals ending after ${nextYr} (${expiring.length})`, h("span", { class: "dim" }, "Use ⋯ on a player to extend him"), expTable),
		section(`Extension candidates (${cands.length})`, h("span", { class: "dim" }, "Players under team control or in their last year"), candTable),
	);
}

/** @param {GameState} state */
function devReport(state) {
	const r = state.devReport;
	if (!r) return h("p", { class: "dim" }, "The development report comes out when the offseason opens: who grew, who stalled, who broke out.");
	/** @type {any[]} */
	const list = r.players;
	const breakouts = list.filter((x) => x.tag === "breakout");
	const busts = list.filter((x) => x.tag === "bust");
	const retired = list.filter((x) => x.tag === "retired");
	const risers = list.filter((x) => x.tag === "rose").length, fallers = list.filter((x) => x.tag === "fell").length;
	const link = (/** @type {any} */ x) => (state.players[x.id] ? plink(state.players[x.id]) : h("span", null, x.name));
	const callout = (/** @type {string} */ title, /** @type {any[]} */ xs, /** @type {string} */ cls) =>
		h("div", { class: "callout " + cls },
			h("h3", null, `${title} (${xs.length})`),
			xs.length ? h("ul", null, xs.map((x) => h("li", null, link(x), h("span", { class: "num" }, ` ${x.before} → ${x.after} (${x.delta > 0 ? "+" : ""}${x.delta})`)))) : h("p", { class: "dim small" }, "None this year."),
		);
	const ratingDiff = (/** @type {any} */ x) => {
		const p = state.players[x.id];
		const keys = p ? (p.type === "H" ? HITTER_KEYS : PITCHER_KEYS) : Object.keys(x.ratingsAfter);
		const short = { contact: "CON", power: "POW", eye: "EYE", speed: "SPD", defense: "DEF", stuff: "STF", control: "CTL", stamina: "STA" };
		return h("span", { class: "rdiff" }, keys.map((k) => {
			const b = x.ratingsBefore[k], a = x.ratingsAfter[k], d = a - b;
			return h("span", { class: d > 0 ? "up" : d < 0 ? "down" : "dim" }, `${short[k] || k} ${b}→${a}`);
		}));
	};
	return h(
		"div",
		{ class: "devreport", id: "dev-report" },
		h("p", { class: "lede" }, `${r.year} → ${r.year + 1}: ${breakouts.length} breakout${breakouts.length === 1 ? "" : "s"}, ${busts.length} bust${busts.length === 1 ? "" : "s"}, ${risers} rose, ${fallers} fell${retired.length ? `, ${retired.length} retired` : ""}.`),
		h("div", { class: "callouts" }, callout("Breakouts", breakouts, "up"), callout("Busts", busts, "down")),
		section("Everyone in your org", null, table("off-dev", [
			{ key: "p", label: "Player", cls: "namecol", sort: (x) => x.name, cell: link },
			{ key: "lvl", label: "Lvl", sort: (x) => x.level || "", cell: (x) => (x.level === "FARM" ? "Farm" : x.level || "—") },
			{ key: "age", label: "Age", num: true, sort: (x) => x.ageBefore, cell: (x) => `${x.ageBefore}→${x.ageBefore + 1}` },
			{ key: "b", label: "Before", num: true, sort: (x) => x.before, cell: (x) => x.before },
			{ key: "a", label: "After", num: true, sort: (x) => x.after, cell: (x) => h("b", null, x.after) },
			{ key: "d", label: "Change", num: true, rule: true, sort: (x) => x.delta, cell: (x) => h("span", { class: x.delta > 0 ? "up" : x.delta < 0 ? "down" : "dim" }, `${x.delta > 0 ? "+" : ""}${x.delta}`) },
			{ key: "tag", label: "Verdict", sort: (x) => x.tag, cell: (x) => (x.tag === "steady" ? h("span", { class: "dim" }, "steady") : h("span", { class: "tag " + x.tag }, x.tag)) },
			{ key: "r", label: "Ratings", nosort: true, cell: ratingDiff },
		], list, { defaultSort: { key: "d", dir: -1 }, rowClass: (x) => (x.tag === "breakout" || x.tag === "bust" ? x.tag : undefined) })),
	);
}
