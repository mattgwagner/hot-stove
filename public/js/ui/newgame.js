// @ts-check
// First load (continue / new / import) and the new-game club picker.
import * as G from "../game.js";
import { generateLeague } from "../league.js";
import { overall } from "../players.js";
import { payroll } from "../contracts.js";
import { h, table } from "./dom.js";
import { app, ui, scratch, flash, layout } from "./store.js";
import { money, PHASE_LABEL } from "./format.js";

/** @typedef {import("../types.js").GameState} GameState */

/** @type {GameState|null|undefined} */
let saved;
function savedGame() {
	if (saved === undefined) saved = G.load();
	return saved;
}
/** Forget the cached save (after new game / import). */
export function forgetSaved() {
	saved = undefined;
}

const WORDS = ["ivy", "chalk", "rosin", "bunt", "dugout", "pennant", "bullpen", "slider", "knuckle", "hotcorner", "fungo", "eephus"];
export const randomSeed = () => `${WORDS[Math.floor(Math.random() * WORDS.length)]}-${Math.floor(Math.random() * 9000 + 1000)}`;

export function landing() {
	const s = savedGame();
	const sc = scratch("landing");
	const club = s ? s.teams.find((t) => t.id === s.userTeamId) : null;
	return h(
		"div",
		{ class: "front" },
		h("h1", { class: "front-title" }, "Hot Stove"),
		h("p", { class: "front-sub" }, "Run a ball club's front office in a 16-team league. Draft, develop, sign, trade and pay players. The games play themselves."),
		h(
			"div",
			{ class: "front-actions" },
			s && club
				? h(
						"button",
						{ type: "button", class: "big primary", id: "continue", onclick: () => ui(() => { app.state = s; app.view = "dash"; app.panel = null; }) },
						h("span", null, "Continue"),
						h("small", null, `${club.city} ${club.name} · ${s.year} ${PHASE_LABEL[s.phase].toLowerCase()}`),
					)
				: null,
			h("button", { type: "button", class: "big" + (s ? "" : " primary"), id: "newgame", onclick: () => ui(() => { app.view = "newgame"; app.panel = null; }) }, h("span", null, "New game"), h("small", null, s ? "Replaces the saved game when you start" : "Pick a club and a seed")),
			h("button", { type: "button", class: "big", id: "import-open", onclick: () => ui(() => (sc.importing = !sc.importing)) }, h("span", null, "Import save"), h("small", null, "Paste an exported save")),
		),
		sc.importing
			? h(
					"div",
					{ class: "front-import" },
					h("textarea", { id: "landing-import", rows: 6, placeholder: "Paste the JSON from Settings → Export", spellcheck: "false" }),
					h("div", { class: "row" },
						h("button", { type: "button", class: "primary", onclick: () => {
							const ta = /** @type {HTMLTextAreaElement} */ (document.getElementById("landing-import"));
							try {
								const st = G.importSave(ta.value.trim());
								G.save(st);
								forgetSaved();
								ui(() => { app.state = st; app.view = "dash"; sc.importing = false; flash("ok", "Save imported."); });
							} catch (e) {
								ui(() => flash("err", e instanceof Error ? `Import failed: ${e.message}` : "Import failed."));
							}
						} }, "Load save"),
					),
					app.flash ? h("div", { class: "flash " + app.flash.kind }, app.flash.text) : null,
				)
			: null,
	);
}

/** @type {{seed:string, state:GameState}|null} */
let preview = null;
/** @param {string} seed */
function previewLeague(seed) {
	if (!preview || preview.seed !== seed) preview = { seed, state: generateLeague(seed, "BAY") };
	return preview.state;
}

export function newGameScreen() {
	const sc = scratch("newgame");
	if (!sc.seed) sc.seed = randomSeed();
	const lg = previewLeague(sc.seed);
	const rows = lg.teams.map((t) => {
		const mlb = Object.values(lg.players).filter((p) => p.teamId === t.id && p.level === "MLB");
		const ovr = mlb.length ? mlb.reduce((s, p) => s + overall(p), 0) / mlb.length : 0;
		const top = mlb.slice().sort((a, b) => overall(b) - overall(a))[0];
		return { t, ovr, top, pay: payroll(lg, t.id) };
	});
	if (!sc.club) sc.club = rows.slice().sort((a, b) => a.ovr - b.ovr)[7].t.id;
	const pick = rows.find((r) => r.t.id === sc.club);
	const startBtn = pick
		? h("button", { type: "button", class: "primary big adv", id: "start-game", onclick: () => {
				const st = G.newGame(sc.seed, sc.club);
				G.save(st);
				forgetSaved();
				ui(() => { app.state = st; app.view = "dash"; app.flash = { kind: "ok", text: `Welcome to ${pick.t.city}. Set the roster, then start the season.` }; app.scratch = {}; app.sorts = {}; app.tradeBlock = []; });
			} }, `Take over the ${pick.t.name}`)
		: null;
	return h(
		"div",
		{ class: "newgame" },
		h("header", { class: "ng-head" },
			h("h1", null, "Pick your club"),
			h("button", { type: "button", class: "link", onclick: () => ui(() => (app.view = "landing")) }, "Back"),
		),
		h("div", { class: "ng-grid" },
			table(
				"newgame",
				[
					{ key: "pick", label: "", nosort: true, cell: (r) => h("label", { class: "chk" }, h("input", { type: "radio", name: "club", value: r.t.id, checked: r.t.id === sc.club, "aria-label": `${r.t.city} ${r.t.name}`, onchange: () => ui(() => (sc.club = r.t.id)) })) },
					{ key: "id", label: "Code", cell: (r) => h("span", { class: "tm" }, r.t.id) },
					{ key: "city", label: "City", cell: (r) => r.t.city },
					{ key: "name", label: "Club", cell: (r) => h("b", null, r.t.name) },
					{ key: "market", label: "Market", sort: (r) => ({ small: 0, mid: 1, large: 2 })[r.t.market], cell: (r) => r.t.market },
					{ key: "budget", label: "Budget", num: true, sort: (r) => r.t.budget, cell: (r) => money(r.t.budget) },
					{ key: "pay", label: "Payroll", num: true, sort: (r) => r.pay, cell: (r) => money(r.pay) },
					{ key: "ovr", label: "Roster OVR", title: "Average overall of the 26-man roster", num: true, sort: (r) => r.ovr, cell: (r) => r.ovr.toFixed(1) },
					{ key: "top", label: "Best player", sort: (r) => (r.top ? overall(r.top) : 0), cell: (r) => (r.top ? `${r.top.first} ${r.top.last} (${overall(r.top)})` : "—") },
				],
				rows,
				{ defaultSort: { key: "ovr", dir: -1 }, rowClass: (r) => (r.t.id === sc.club ? "picked" : undefined), onRow: (r) => ui(() => (sc.club = r.t.id)), key: true },
			),
			h("aside", { class: "ng-side" },
				h("label", { class: "field" }, h("span", null, "League seed"),
					h("div", { class: "row" },
						h("input", { type: "text", id: "seed", value: sc.seed, spellcheck: "false", onchange: (/** @type {Event} */ e) => ui(() => (sc.seed = /** @type {HTMLInputElement} */ (e.target).value.trim() || randomSeed())) }),
						h("button", { type: "button", onclick: () => ui(() => (sc.seed = randomSeed())) }, "Reroll"),
					),
				),
				h("p", { class: "dim small" }, "The same seed builds the same league, players and draft classes."),
				pick ? h("div", { class: "ng-pick" },
					h("div", { class: "ng-pick-name" }, `${pick.t.city} ${pick.t.name}`),
					h("dl", { class: "kv" },
						h("dt", null, "Market"), h("dd", null, pick.t.market),
						h("dt", null, "Budget"), h("dd", null, money(pick.t.budget)),
						h("dt", null, "Payroll"), h("dd", null, money(pick.pay)),
						h("dt", null, "Roster OVR"), h("dd", null, pick.ovr.toFixed(1)),
					),
					layout.compact ? null : startBtn,
				) : null,
			),
		),
		// Touch / narrow: the start button sits in the bottom bar, reachable after picking a row anywhere in the list.
		layout.compact && startBtn ? h("div", { class: "actionbar" }, h("div", { class: "advance" }, h("div", { class: "adv-note" }, `${pick.t.city} ${pick.t.name} · ${pick.t.market} market · budget ${money(pick.t.budget)}`), h("div", { class: "adv-row" }, startBtn))) : null,
	);
}
