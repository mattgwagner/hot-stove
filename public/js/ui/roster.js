// @ts-check
// Your club: MLB and farm tables, and the per-player ⋯ menu (promote/demote,
// release with dead money, extend, non-tender, trade block).
import { CONFIG } from "../config.js";
import { getTeam, rosterCounts, orgPlayers, promote, demote, swapLevels, release, extend, extensionAsk, nonTender, contractYear } from "../contracts.js";
import { fullName, overall, posLabel } from "../players.js";
import { h, frag, table, section } from "./dom.js";
import { app, act, ui, layout } from "./store.js";
import { money, bioCols, gradeCols, ratingCols, batCols, pitCols, contractCols, statYear, kindLabel } from "./format.js";
import { playerCard, dealText, dealKind, keyStats } from "./cards.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */
/** @typedef {import("./store.js").Menu} Menu */

/** @param {GameState} state */
export function rosterScreen(state) {
	const team = getTeam(state, state.userTeamId);
	const org = orgPlayers(state, team.id);
	const c = rosterCounts(state, team.id);
	const yr = statYear(state);
	const mlbH = org.filter((p) => p.level === "MLB" && p.type === "H");
	const mlbP = org.filter((p) => p.level === "MLB" && p.type === "P");
	const farmH = org.filter((p) => p.level === "FARM" && p.type === "H");
	const farmP = org.filter((p) => p.level === "FARM" && p.type === "P");
	const yrNote = yr !== state.year ? ` (stats: ${yr})` : "";
	const card = (/** @type {Player} */ p) => playerCard(state, p, { meta: [dealKind(p)], stats: keyStats(state, p, yr), money: dealText(p), act: dotsButton(p) });
	const hit = (/** @type {string} */ id, /** @type {Player[]} */ rows, /** @type {boolean} */ farm) =>
		table(id, [...bioCols(state), ...gradeCols(state), ...ratingCols(state, "H"), ...(farm ? [] : batCols(state, yr)), ...contractCols(), menuCol()], rows, { defaultSort: { key: farm ? "pot" : "ovr", dir: -1 }, rowClass: rowCls, empty: "Nobody here.", card, key: id === "r-mlbh" });
	const pit = (/** @type {string} */ id, /** @type {Player[]} */ rows, /** @type {boolean} */ farm) =>
		table(id, [...bioCols(state), ...gradeCols(state), ...ratingCols(state, "P"), ...(farm ? [] : pitCols(state, yr)), ...contractCols(), menuCol()], rows, { defaultSort: { key: farm ? "pot" : "ovr", dir: -1 }, rowClass: rowCls, empty: "Nobody here.", card, key: id === "r-mlbp" });

	const mlbBad = c.mlb !== CONFIG.mlbRoster || c.mlbPitchers < CONFIG.mlbMinPitchers || c.mlbPitchers > CONFIG.mlbMaxPitchers;
	return h(
		"div",
		{ class: "roster" },
		h("div", { class: "screen-head" },
			h("h1", null, `${team.city} ${team.name}`),
			h("div", { class: "counts" },
				h("span", { class: mlbBad ? "neg" : null }, `MLB ${c.mlb}/${CONFIG.mlbRoster}`),
				h("span", { class: c.mlbPitchers < CONFIG.mlbMinPitchers || c.mlbPitchers > CONFIG.mlbMaxPitchers ? "neg" : null }, `${c.mlbPitchers} pitchers (${CONFIG.mlbMinPitchers}–${CONFIG.mlbMaxPitchers})`),
				h("span", { class: c.farm > CONFIG.farmMax ? "neg" : null }, `Farm ${c.farm}/${CONFIG.farmMax}`),
				h("span", null, `40-man ${c.org}/40`),
				app.tradeBlock.length ? h("span", null, `Trade block: ${app.tradeBlock.filter((id) => state.players[id]?.teamId === team.id).length}`) : null,
			),
			h("p", { class: "dim small" }, "Use ⋯ on a player to move, extend or release him. Lineup, batting order and rotation are set automatically from the MLB roster."),
		),
		section(`MLB hitters (${mlbH.length})${yrNote}`, null, hit("r-mlbh", mlbH, false)),
		section(`MLB pitchers (${mlbP.length})${yrNote}`, null, pit("r-mlbp", mlbP, false)),
		section(`Farm hitters (${farmH.length})`, null, hit("r-farmh", farmH, true)),
		section(`Farm pitchers (${farmP.length})`, null, pit("r-farmp", farmP, true)),
		team.deadMoney.length
			? section("Dead money", null, table("r-dead", [
					{ key: "p", label: "Player", cell: (d) => state.players[d.playerId] ? fullName(state.players[d.playerId]) : "Retired player" },
					{ key: "s", label: "Per year", num: true, sort: (d) => d.salary, cell: (d) => money(d.salary) },
					{ key: "y", label: "Years left", num: true, sort: (d) => d.years, cell: (d) => d.years },
				], team.deadMoney, { defaultSort: { key: "s", dir: -1 } }))
			: null,
	);
}

/** @param {Player} p */
const rowCls = (p) => (app.tradeBlock.includes(p.id) ? "blocked" : undefined);

/** The ⋯ column. @returns {import("./dom.js").Col<Player>} */
export function menuCol() {
	return { key: "menu", label: "", nosort: true, cls: "menucell", cell: (p) => dotsButton(p) };
}

/** The ⋯ button that opens a player's menu (a popover on desktop, a bottom sheet on touch). @param {Player} p */
export function dotsButton(p) {
	return h("button", {
		type: "button",
		class: "dots",
		"aria-label": `Actions for ${fullName(p)}`,
		"aria-haspopup": "menu",
		"data-menu": p.id,
		onclick: (/** @type {MouseEvent} */ e) => {
			const r = /** @type {HTMLElement} */ (e.currentTarget).getBoundingClientRect();
			const w = 280;
			const x = Math.max(8, Math.min(r.right - w, document.documentElement.clientWidth - w - 8)) + window.scrollX;
			ui(() => (app.menu = app.menu?.id === p.id ? null : { id: p.id, x, y: r.bottom + window.scrollY + 2, mode: "menu" }));
		},
	}, "⋯");
}

/** Can the user non-tender him right now? @param {GameState} state @param {Player} p */
function canNonTender(state, p) {
	return (state.phase === "offseason" || state.phase === "freeagency") && !!p.contract && (p.contract.kind === "arb" || p.contract.kind === "min") && p.contract.signedYear === contractYear(state);
}

/** The floating ⋯ menu for one of the user's players. @param {GameState} state @param {Menu} m */
export function playerMenu(state, m) {
	const p = state.players[m.id];
	const mine = p.teamId === state.userTeamId;
	const set = (/** @type {Partial<Menu>} */ patch) => ui(() => (app.menu = { ...m, ...patch }));
	/** @type {import("./dom.js").Child} */
	let body;
	if (m.mode === "release") {
		const owed = p.contract ? p.contract.salary * p.contract.years : 0;
		body = [
			h("p", null, `Release ${fullName(p)}?`),
			h("p", { class: "small" }, owed ? `${money(owed)} stays on the books as dead money (${money(p.contract.salary)} × ${p.contract.years} yr).` : "No money is owed."),
			h("div", { class: "row" },
				h("button", { type: "button", class: "danger", id: "confirm-release", onclick: () => act((s) => release(s, p.id), `${fullName(p)} released.`) }, "Release"),
				h("button", { type: "button", onclick: () => set({ mode: "menu" }) }, "Cancel"),
			),
		];
	} else if (m.mode === "nontender") {
		body = [
			h("p", null, `Non-tender ${fullName(p)}?`),
			h("p", { class: "small" }, "He becomes a free agent. Nothing stays on the books."),
			h("div", { class: "row" },
				h("button", { type: "button", class: "danger", onclick: () => act((s) => nonTender(s, p.id), `${fullName(p)} non-tendered.`) }, "Non-tender"),
				h("button", { type: "button", onclick: () => set({ mode: "menu" }) }, "Cancel"),
			),
		];
	} else if (m.mode === "swap") {
		// Full rosters: a call-up has to send someone down in the same move (and vice versa).
		const up = p.level === "FARM";
		const others = orgPlayers(state, p.teamId)
			.filter((q) => q.level === (up ? "MLB" : "FARM"))
			.sort((a, b) => (a.type === p.type ? 0 : 1) - (b.type === p.type ? 0 : 1) || (up ? overall(a) - overall(b) : overall(b) - overall(a)))
			.slice(0, 10);
		body = [
			h("p", null, up ? `The MLB roster is full. Call up ${fullName(p)} and send down:` : `The farm is full. Send down ${fullName(p)} and call up:`),
			h("div", { class: "swaplist" },
				others.map((q) =>
					h("button", {
						type: "button", role: "menuitem",
						onclick: () => act((s) => (up ? swapLevels(s, p.id, q.id) : swapLevels(s, q.id, p.id)), up ? `${fullName(p)} called up; ${fullName(q)} sent down.` : `${fullName(q)} called up; ${fullName(p)} sent down.`),
					}, `${fullName(q)} · ${q.type === "H" ? q.pos : q.role} · ${overall(q)}`),
				),
			),
			h("button", { type: "button", onclick: () => set({ mode: "menu" }) }, "Cancel"),
		];
	} else if (m.mode === "extend") {
		body = extendForm(state, p, m, set);
	} else {
		// A disabled item says why in visible text (no hover tooltips on touch screens).
		const item = (/** @type {string} */ label, /** @type {() => void} */ fn, disabled = false, why = "") =>
			h("button", { type: "button", role: "menuitem", disabled, onclick: fn }, label, disabled && why ? h("span", { class: "why" }, why) : null);
		const ext = mine ? extensionAsk(state, p.id) : null;
		body = [
			layout.touch ? null : h("div", { class: "pmenu-title" }, fullName(p), h("span", { class: "dim" }, ` · ${p.level === "FARM" ? "farm" : p.level || "—"} · ${kindLabel(p.contract)}`)),
			item("Player card", () => ui(() => { app.panel = { kind: "player", id: p.id }; app.menu = null; })),
			mine && p.level === "FARM"
				? rosterCounts(state, p.teamId).mlb >= CONFIG.mlbRoster
					? item("Call up for…", () => set({ mode: "swap" }))
					: item("Promote to MLB", () => act((s) => promote(s, p.id), `${fullName(p)} called up.`))
				: null,
			mine && p.level === "MLB"
				? rosterCounts(state, p.teamId).farm >= CONFIG.farmMax
					? item("Send down for…", () => set({ mode: "swap" }))
					: item("Send to the farm", () => act((s) => demote(s, p.id), `${fullName(p)} sent down.`))
				: null,
			mine ? item("Extend…", () => set({ mode: "extend", ext: ext ? { ...ext } : { years: 1, salary: CONFIG.minSalary }, msg: "" }), !ext, ext ? "" : "Not extendable") : null,
			mine && canNonTender(state, p) ? item("Non-tender…", () => set({ mode: "nontender" })) : null,
			mine ? item("Release…", () => set({ mode: "release" })) : null,
			mine
				? item(app.tradeBlock.includes(p.id) ? "Remove from trade block" : "Add to trade block", () => act(() => {
						// saved with the game: AI clubs call about players on the block
						app.tradeBlock = app.tradeBlock.includes(p.id) ? app.tradeBlock.filter((x) => x !== p.id) : [...app.tradeBlock, p.id];
						app.menu = null;
					}))
				: null,
		];
	}
	if (!layout.touch) return h("div", { class: "pmenu", role: "menu", style: `left:${m.x}px;top:${m.y}px`, id: "pmenu" }, body);
	// Touch: a bottom sheet over a scrim (a tap on the scrim closes it via the global click handler).
	return frag(
		h("div", { class: "scrim", "aria-hidden": "true" }),
		h("div", { class: "pmenu sheet", role: "menu", "aria-label": `Actions for ${fullName(p)}`, id: "pmenu" },
			h("div", { class: "sheet-head" },
				h("div", { class: "sheet-title" }, fullName(p), h("span", { class: "dim" }, ` · ${posLabel(p)} · ${p.level === "FARM" ? "farm" : p.level || "—"} · ${kindLabel(p.contract)}`)),
				h("button", { type: "button", class: "x", "aria-label": "Close", onclick: () => ui(() => (app.menu = null)) }, "×"),
			),
			body,
		),
	);
}

/** @param {GameState} state @param {Player} p @param {Menu} m @param {(patch: Partial<Menu>) => void} set */
function extendForm(state, p, m, set) {
	const e = m.ext || { years: 1, salary: CONFIG.minSalary };
	const ask = extensionAsk(state, p.id, e.years);
	const cur = p.contract;
	return [
		h("p", null, `Extend ${fullName(p)}`),
		h("p", { class: "small dim" }, cur ? `Now: ${money(cur.salary)} × ${cur.years} yr (${kindLabel(cur)}), service ${p.service}. The new deal replaces it from ${contractYear(state)}.` : ""),
		h("div", { class: "formgrid" },
			h("label", null, "Years",
				h("input", { type: "number", min: 1, max: CONFIG.maxContractYears, value: e.years, id: "ext-years", onchange: (/** @type {Event} */ ev) => {
					const y = Math.max(1, Math.min(CONFIG.maxContractYears, Math.round(Number(/** @type {HTMLInputElement} */ (ev.target).value) || 1)));
					const a = extensionAsk(state, p.id, y);
					set({ ext: { years: y, salary: a ? a.salary : e.salary }, msg: "" });
				} })),
			h("label", null, "Salary ($K/yr)",
				h("input", { type: "number", min: CONFIG.minSalary, step: 50, value: e.salary, id: "ext-salary", onchange: (/** @type {Event} */ ev) => { e.salary = Math.round(Number(/** @type {HTMLInputElement} */ (ev.target).value) || 0); } })),
		),
		h("p", { class: "small" }, ask ? `His ask for ${e.years} yr: ${money(ask.salary)}/yr (${money(ask.salary * e.years)} total).` : "Not extendable."),
		m.msg ? h("p", { class: "small neg", role: "alert" }, m.msg) : null,
		h("div", { class: "row" },
			h("button", { type: "button", class: "primary", id: "confirm-extend", onclick: () => {
				const sal = Number(/** @type {HTMLInputElement} */ (document.getElementById("ext-salary")).value);
				const r = extend(state, p.id, e.years, Math.round(sal));
				if (r.ok) act(() => r, `${fullName(p)} extended: ${e.years} yr at ${money(Math.round(sal))}.`);
				else set({ ext: { years: e.years, salary: Math.round(sal) }, msg: `Declined. ${r.error}` });
			} }, "Offer extension"),
			h("button", { type: "button", onclick: () => set({ mode: "menu" }) }, "Cancel"),
		),
	];
}
