// @ts-check
// The persistent scoreboard strip: club, year, phase, record, payroll vs budget,
// and the contextual "advance" control for the phase.
import * as G from "../game.js";
import { payroll, getTeam, rosterCounts } from "../contracts.js";
import { standings } from "../sim.js";
import { onTheClock, aiPick } from "../draft.js";
import { tradeDeadlineDay, isTradeWindowOpen } from "../trade.js";
import { CONFIG } from "../config.js";
import { h } from "./dom.js";
import { app, act, ui, scratch, layout } from "./store.js";
import { money, PHASE_LABEL } from "./format.js";

/** @typedef {import("../types.js").GameState} GameState */

/** @param {GameState} state */
export function topbar(state) {
	const team = getTeam(state, state.userTeamId);
	const pay = payroll(state, team.id);
	const over = pay > team.budget;
	const pct = Math.min(100, (pay / team.budget) * 100);
	const rows = standings(state);
	const rank = rows.findIndex((r) => r.teamId === team.id) + 1;
	const played = team.record.wins + team.record.losses > 0;
	const last = state.history.at(-1)?.standings.find((r) => r.teamId === team.id);
	const rec = played ? team.record : last && state.phase === "preseason" ? null : team.record;

	return h(
		"header",
		{ class: "board", id: "topbar" },
		h(
			"div",
			{ class: "board-id" },
			h("span", { class: "board-code" }, team.id),
			h("div", { class: "board-club" }, h("div", { class: "board-city" }, team.city), h("div", { class: "board-name" }, team.name)),
		),
		tile("Year", String(state.year), null, "year"),
		tile("Phase", PHASE_LABEL[state.phase] + phaseDetail(state), "wide", "phase"),
		tile("Record", rec ? `${rec.wins}–${rec.losses}` : "0–0", null, "record", played ? `${ordinal(rank)} of ${rows.length}` : last ? `last year ${last.wins}–${last.losses}` : ""),
		h(
			"div",
			{ class: "tile pay" + (over ? " over" : ""), title: "Payroll (contracts + dead money + scouting) against the budget" },
			h("div", { class: "tile-label" }, "Payroll"),
			h("div", { class: "tile-value", id: "tb-payroll" }, money(pay), h("span", { class: "of" }, " / " + money(team.budget))),
			h("div", { class: "meter" }, h("span", { style: `width:${pct.toFixed(1)}%` })),
		),
		layout.compact ? null : h("div", { class: "board-advance" }, advance(state)),
		h(
			"button",
			{ type: "button", class: "board-gear", title: "Save, export, import, new game", "aria-label": "Settings", onclick: () => ui(() => (app.panel = app.panel?.kind === "settings" ? null : { kind: "settings" })) },
			"Settings",
		),
	);
}

/**
 * Compact layouts (touch, narrow windows): the phase's advance controls live in a
 * bar fixed to the bottom of the screen, within thumb reach.
 * @param {GameState} state
 */
export function actionBar(state) {
	return h("div", { class: "actionbar", id: "actionbar", role: "region", "aria-label": "Advance" }, advance(state));
}

/** @param {string} label @param {string} value @param {string|null} [cls] @param {string} [id] @param {string} [sub] */
function tile(label, value, cls, id, sub) {
	return h("div", { class: "tile" + (cls ? " " + cls : "") }, h("div", { class: "tile-label" }, label), h("div", { class: "tile-value", id: id ? "tb-" + id : null }, value), sub ? h("div", { class: "tile-sub" }, sub) : null);
}

/** @param {number} n */
const ordinal = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");

/** @param {GameState} state */
function phaseDetail(state) {
	if (state.phase === "regular") {
		const total = state.schedule.length ? state.schedule[state.schedule.length - 1].day + 1 : 150;
		return ` · day ${state.day}/${total}`;
	}
	if (state.phase === "freeagency" && state.freeAgency) {
		const fa = state.freeAgency;
		return fa.done ? " · closed" : ` · round ${fa.round + 1}/${fa.rounds}`;
	}
	if (state.phase === "draft") {
		const c = onTheClock(state);
		return c ? ` · pick ${c.overall}` : " · done";
	}
	return "";
}

/** @param {string} label @param {() => void} onclick @param {{primary?:boolean, disabled?:boolean, title?:string, id?:string}} [o] */
function btn(label, onclick, o = {}) {
	return h("button", { type: "button", class: "adv" + (o.primary ? " primary" : ""), disabled: o.disabled, title: o.title, id: o.id, onclick }, label);
}

/** The phase's advance control, with blockers and the auto-fill fix. @param {GameState} state */
function advance(state) {
	const blockers = G.blockers(state);
	const blocked = blockers.length > 0;
	const why = blocked ? blockers.join(" ") : undefined;
	/** @type {HTMLElement[]} */
	const buttons = [];
	let note = "";

	switch (state.phase) {
		case "preseason":
			buttons.push(btn("Start season", () => act((s) => G.startSeason(s), `The ${state.year} season is underway.`), { primary: true, disabled: blocked, title: why, id: "adv-start" }));
			break;
		case "regular": {
			const dl = tradeDeadlineDay(state);
			const beforeDl = state.day < dl;
			const s = (/** @type {number|"end"} */ n, /** @type {string} */ label, /** @type {string} */ id) => btn(label, () => simAct((st) => G.sim(st, n)), { disabled: blocked, title: why, id });
			buttons.push(s(1, "Day", "adv-day"), s(7, "Week", "adv-week"), s(30, "Month", "adv-month"));
			buttons.push(
				btn("To deadline", () => simAct((st) => G.sim(st, "deadline")), {
					disabled: blocked || !beforeDl,
					title: blocked ? why : beforeDl ? `Sim to day ${dl}; trades stay open through deadline day` : "The deadline is behind you",
					id: "adv-deadline",
				}),
			);
			buttons.push(s("end", "To end", "adv-end"));
			note = isTradeWindowOpen(state) ? (state.day === dl ? "Deadline day: last chance to trade" : `Trade deadline: day ${dl}${layout.compact ? " (trades stay open through it)" : ""}`) : "Trade window closed";
			break;
		}
		case "playoffs":
			buttons.push(btn("Play playoffs", () => act((s) => G.playPlayoffs(s)), { primary: true, id: "adv-playoffs" }));
			note = state.playoffs ? `Seeds: ${state.playoffs.seeds.join(", ")}` : "";
			break;
		case "draft": {
			const c = onTheClock(state);
			const mine = c && c.teamId === state.userTeamId;
			const left = state.draft ? state.draft.picks.slice(state.draft.current).filter((/** @type {any} */ p) => p.teamId === state.userTeamId).length : 0;
			if (mine) {
				buttons.push(btn("Auto-pick for me", () => act((s) => { aiPick(s); G.draftContinue(s); }), { id: "adv-autopick" }));
				note = `You're on the clock: round ${c.round}, pick ${c.pick}`;
			} else note = c ? `${getTeam(state, c.teamId).city} on the clock` : "Draft complete";
			if (layout.compact && c && left) note += `. Sim rest auto-picks your ${left} remaining pick${left > 1 ? "s" : ""}, then runs the offseason`;
			buttons.push(
				btn(c ? "Sim rest of draft" : "Start offseason", () => act((s) => { const r = G.finishDraftPhase(s); app.view = "offseason"; scratch("offseason").tab = "dev"; return r; }), {
					primary: !mine,
					id: "adv-finishdraft",
					title: c && left ? `Auto-picks your ${left} remaining pick${left > 1 ? "s" : ""}, then runs the offseason` : "Close the draft and run the offseason",
				}),
			);
			break;
		}
		case "offseason":
			buttons.push(btn("Open free agency", () => act((s) => G.openFreeAgency(s), "Free agency is open. Offers resolve each round."), { primary: true, id: "adv-openfa" }));
			note = "Settle arbitration, extensions and non-tenders first";
			break;
		case "freeagency": {
			const open = G.isFreeAgencyOpen(state);
			if (open) buttons.push(btn("Next FA round", () => act((s) => { const r = G.freeAgencyRound(s); app.scratch.fa = { ...(app.scratch.fa || {}), lastRound: r }; }), { primary: true, id: "adv-faround" }));
			buttons.push(btn("Start next season", () => act((s) => G.nextPreseason(s), `Spring training is open.`), { primary: !open, id: "adv-nextseason", title: open ? "Closes free agency now; unsigned players stay available at small asks" : undefined }));
			const fa = state.freeAgency;
			note = open && fa ? `${fa.offers.filter((/** @type {any} */ o) => o.teamId === state.userTeamId).length} offer(s) out` : "Free agency closed";
			if (layout.compact && open) note += ". Starting the season closes free agency";
			break;
		}
	}

	const c = rosterCounts(state, state.userTeamId);
	return h(
		"div",
		{ class: "advance" },
		h("div", { class: "adv-row" }, buttons),
		blocked
			? h(
					"div",
					{ class: "adv-block", role: "status", id: "adv-blockers" },
					h("span", null, blockers[0] + (blockers.length > 1 ? ` (+${blockers.length - 1} more)` : "")),
					h("button", { type: "button", class: "fix", id: "adv-autofill", onclick: () => act((s) => { G.autoFillUser(s); }, "Roster filled the way an AI club would.") }, "Auto-fill roster"),
				)
			: h("div", { class: "adv-note" }, note || `MLB ${c.mlb}/${CONFIG.mlbRoster} · farm ${c.farm}/${CONFIG.farmMax}`),
	);
}

/**
 * A sim action: snapshot the standings first (for "how the standings moved"),
 * run it, then land on the what-just-happened screen.
 * @param {(s: GameState) => any} fn
 */
function simAct(fn) {
	act((st) => {
		const sc = scratch("sim");
		const played = st.teams.some((t) => t.record.wins + t.record.losses > 0);
		sc.before = played ? Object.fromEntries(standings(st).map((r, i) => [r.teamId, i + 1])) : null;
		sc.beforeRec = Object.fromEntries(st.teams.map((t) => [t.id, { w: t.record.wins, l: t.record.losses }]));
		// Capture what's new by identity: game.js lastSim.news/transactions count by length,
		// which reads 0 once those logs hit their caps.
		const newsTop = st.news[0], txLast = st.transactions[st.transactions.length - 1];
		const r = fn(st);
		const ni = newsTop === undefined ? st.news.length : st.news.indexOf(newsTop);
		sc.news = st.news.slice(0, ni < 0 ? 40 : ni);
		const ti = txLast ? st.transactions.lastIndexOf(txLast) : -1;
		sc.tx = st.transactions.slice(ti + 1);
		if (r && r.ok !== false) app.view = "sim";
		return r;
	});
}
