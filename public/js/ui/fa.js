// @ts-check
// Free agency: the pool with asks, offers (validated by makeOffer), open offers,
// round results. Leftover free agents sign instantly in preseason / regular season.
import { CONFIG } from "../config.js";
import { getTeam, payroll, faPool, faAsk, makeOffer, withdrawOffer, rosterCounts } from "../contracts.js";
import * as G from "../game.js";
import { fullName } from "../players.js";
import { h, table, section, seg } from "./dom.js";
import { act, ui, scratch, flash } from "./store.js";
import { money, bioCols, gradeCols, warCol, plink, teamChip, statYear } from "./format.js";
import { playerCard, keyStats } from "./cards.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */

/** @param {GameState} state */
export function faScreen(state) {
	const sc = scratch("fa");
	const me = getTeam(state, state.userTeamId);
	const fa = state.freeAgency;
	const open = G.isFreeAgencyOpen(state);
	const instant = state.phase === "preseason" || state.phase === "regular";
	const canOffer = open || instant;
	const why = canOffer ? "" : state.phase === "offseason" ? "Free agency opens after the offseason. Offers open then." : state.phase === "freeagency" ? "Free agency is closed. Unsigned players can be signed in the preseason at small one-year asks." : "Leftover free agents can be signed in the preseason and during the regular season.";
	const myOffers = open && fa ? fa.offers.filter((/** @type {any} */ o) => o.teamId === me.id) : [];
	const pending = myOffers.reduce((/** @type {number} */ s, /** @type {any} */ o) => s + o.salary, 0);
	const pay = payroll(state, me.id);
	const c = rosterCounts(state, me.id);
	const yr = statYear(state);
	const filter = sc.filter || "all";
	const pool = faPool(state).filter((p) => filter === "all" || p.type === filter);

	/** @type {import("./dom.js").Col<Player>[]} */
	const cols = [
		...bioCols(state),
		...gradeCols(state),
		warCol(state, yr),
		{ key: "ask", label: "Ask", title: open ? "Asking terms this round (they fall each round)" : "One-year asking price", num: true, sort: (p) => faAsk(state, p.id).salary, cell: (p) => { const a = faAsk(state, p.id); return `${a.years} × ${money(a.salary)}`; } },
		{ key: "offer", label: "Your offer", sort: (p) => myOffers.find((/** @type {any} */ o) => o.playerId === p.id)?.salary ?? 0, cell: (p) => { const o = myOffers.find((/** @type {any} */ o) => o.playerId === p.id); return o ? h("span", { class: "tag" }, `${o.years} × ${money(o.salary)}`) : ""; } },
		{ key: "act", label: "", nosort: true, cls: "act", cell: (p) => offerBtn(p) },
	];
	/** @param {Player} p */
	function offerBtn(p) {
		return h("button", { type: "button", class: "small", "data-pid": p.id, "data-act": "offer", disabled: !canOffer, title: why || null, onclick: () => {
			ui(() => { sc.offerFor = p.id; sc.msg = null; const a = faAsk(state, p.id); sc.years = a.years; sc.salary = a.salary; });
			// The offer form renders above the list: bring it into view.
			document.getElementById("offer-box")?.scrollIntoView({ block: "nearest" });
		} }, open ? "Offer" : "Sign");
	}
	/** @param {Player} p */
	const card = (p) => {
		const a = faAsk(state, p.id);
		const o = myOffers.find((/** @type {any} */ x) => x.playerId === p.id);
		return playerCard(state, p, {
			meta: [o ? h("span", { class: "tag" }, `your offer ${o.years} × ${money(o.salary)}`) : null],
			stats: keyStats(state, p, yr),
			money: h("span", null, h("span", { class: "dim" }, "asks "), `${a.years} × ${money(a.salary)}`),
			act: offerBtn(p),
		});
	};

	const target = sc.offerFor && state.players[sc.offerFor] && !state.players[sc.offerFor].teamId ? state.players[sc.offerFor] : null;
	const lastRound = fa && fa.round > 0 ? fa.signed.filter((/** @type {any} */ s) => s.round === fa.round - 1) : [];

	return h(
		"div",
		{ class: "fa" },
		h("div", { class: "screen-head" },
			h("h1", null, "Free agents"),
			h("div", { class: "counts" },
				open && fa ? h("span", { id: "fa-round" }, `Round ${fa.round + 1} of ${fa.rounds}`) : h("span", null, state.phase === "freeagency" ? "Free agency closed" : "Off-cycle signings"),
				h("span", null, `Budget room ${money(me.budget - pay)}`),
				open ? h("span", null, `after open offers ${money(me.budget - pay - pending)}`) : null,
				h("span", null, `40-man ${c.org}/40`),
			),
			h("p", { class: "dim small" }, open ? "Offers resolve when you run the round. Each player takes the best offer that clears his ask (money first, a small bump for winning clubs). Asks fall every round." : instant ? "Off-cycle: a free agent signs right away if your offer meets his ask. One-year deals, small money." : why),
		),
		!canOffer ? h("div", { class: "banner", role: "status" }, why) : null,
		target ? offerBox(state, target, sc, open) : null,
		open && myOffers.length
			? section(`Your open offers (${myOffers.length})`, null, table("fa-mine", [
					{ key: "p", label: "Player", cell: (o) => plink(state.players[o.playerId]) },
					{ key: "y", label: "Years", num: true, sort: (o) => o.years, cell: (o) => o.years },
					{ key: "s", label: "Salary", num: true, sort: (o) => o.salary, cell: (o) => money(o.salary) },
					{ key: "a", label: "His ask", num: true, cell: (o) => { const a = faAsk(state, o.playerId); return `${a.years} × ${money(a.salary)}`; } },
					{ key: "w", label: "", nosort: true, cell: (o) => h("button", { type: "button", class: "small", "aria-label": `Withdraw offer to ${fullName(state.players[o.playerId])}`, onclick: () => act((s) => withdrawOffer(s, me.id, o.playerId), "Offer withdrawn.") }, "Withdraw") },
				], myOffers))
			: null,
		fa && fa.round > 0 && state.phase === "freeagency"
			? section(`Round ${fa.round} results: ${lastRound.length} signed`, null, signedTable(state, "fa-last", lastRound))
			: null,
		section(
			`Available (${pool.length})`,
			seg([{ label: "All", value: "all" }, { label: "Hitters", value: "H" }, { label: "Pitchers", value: "P" }], filter, (v) => ui(() => (sc.filter = v))),
			table("fa-pool", cols, pool, { defaultSort: { key: "ovr", dir: -1 }, limit: 200, card, key: true, rowClass: (p) => (myOffers.some((/** @type {any} */ o) => o.playerId === p.id) ? "picked" : undefined), empty: "No free agents available." }),
		),
		fa && fa.signed.length && state.phase === "freeagency" ? section(`All signings this winter (${fa.signed.length})`, null, signedTable(state, "fa-all", fa.signed)) : null,
	);
}

/** @param {GameState} state @param {string} id @param {any[]} rows */
function signedTable(state, id, rows) {
	return table(id, [
		{ key: "r", label: "Rd", num: true, sort: (s) => s.round, cell: (s) => s.round + 1 },
		{ key: "t", label: "Club", sort: (s) => s.teamId, cell: (s) => teamChip(state, s.teamId) },
		{ key: "p", label: "Player", cell: (s) => (state.players[s.playerId] ? plink(state.players[s.playerId]) : "—") },
		{ key: "y", label: "Years", num: true, sort: (s) => s.years, cell: (s) => s.years },
		{ key: "s", label: "Salary", num: true, sort: (s) => s.salary, cell: (s) => money(s.salary) },
		{ key: "tot", label: "Total", num: true, sort: (s) => s.salary * s.years, cell: (s) => money(s.salary * s.years) },
	], rows, { defaultSort: { key: "s", dir: -1 }, rowClass: (s) => (s.teamId === state.userTeamId ? "mine" : undefined), empty: "Nobody signed." });
}

/** Inline offer form. @param {GameState} state @param {Player} p @param {any} sc @param {boolean} open */
function offerBox(state, p, sc, open) {
	const ask = faAsk(state, p.id);
	const submit = () => {
		const y = Math.round(Number(/** @type {HTMLInputElement} */ (document.getElementById("offer-years")).value));
		const s = Math.round(Number(/** @type {HTMLInputElement} */ (document.getElementById("offer-salary")).value));
		sc.years = y;
		sc.salary = s;
		act((st) => {
			const r = makeOffer(st, st.userTeamId, p.id, y, s);
			if (!r.ok) {
				sc.msg = r.error;
				return { ok: true };
			}
			sc.offerFor = null;
			sc.msg = null;
			flash("ok", r.signed ? `${fullName(p)} signs: ${y} yr at ${money(s)}.` : `Offer to ${fullName(p)} is in: ${y} yr at ${money(s)}. It resolves with the round.`);
			return { ok: true };
		});
	};
	return h(
		"div",
		{ class: "offerbox", id: "offer-box" },
		h("div", { class: "offer-title" }, open ? "Offer to " : "Sign ", plink(p), h("span", { class: "dim" }, ` · asks ${ask.years} × ${money(ask.salary)}`)),
		h("label", null, "Years ", h("input", { type: "number", id: "offer-years", min: 1, max: CONFIG.maxContractYears, value: sc.years ?? ask.years })),
		h("label", null, "Salary $K/yr ", h("input", { type: "number", id: "offer-salary", min: CONFIG.minSalary, max: CONFIG.maxSalary, step: 50, value: sc.salary ?? ask.salary })),
		h("button", { type: "button", class: "primary", id: "offer-submit", onclick: submit }, open ? "Make offer" : "Sign him"),
		h("button", { type: "button", onclick: () => ui(() => { sc.offerFor = null; sc.msg = null; }) }, "Cancel"),
		sc.msg ? h("div", { class: "neg small offer-msg", role: "alert" }, sc.msg) : h("div", { class: "dim small offer-msg" }, open ? "He compares offers by total value, discounted for later years." : "Meet his ask (by total value) and he signs on the spot."),
	);
}
