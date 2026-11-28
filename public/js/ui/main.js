// @ts-check
// Boot, navigation and the render loop. Every render rebuilds the page from
// app.state (fast: tables are a few hundred rows at most).
import * as G from "../game.js";
import { getTeam } from "../contracts.js";
import { openOffers } from "../trade.js";
import { h } from "./dom.js";
import { app, ui, layout, MQ } from "./store.js";
import { resetViewCache, PHASE_LABEL } from "./format.js";
import { topbar, actionBar } from "./topbar.js";
import { landing, newGameScreen } from "./newgame.js";
import { dashboard } from "./dashboard.js";
import { simReport } from "./simreport.js";
import { rosterScreen, playerMenu } from "./roster.js";
import { playerPanel } from "./player.js";
import { leagueScreen } from "./league.js";
import { tradeScreen } from "./trade.js";
import { draftScreen } from "./draft.js";
import { faScreen } from "./fa.js";
import { offseasonScreen } from "./offseason.js";
import { settingsPanel } from "./settings.js";

/** @typedef {import("../types.js").GameState} GameState */

const SCREENS = [
	{ id: "dash", label: "Front office", render: dashboard },
	{ id: "roster", label: "Roster", render: rosterScreen },
	{ id: "trade", label: "Trades", render: tradeScreen },
	{ id: "draft", label: "Draft", render: draftScreen },
	{ id: "fa", label: "Free agents", render: faScreen },
	{ id: "offseason", label: "Offseason", render: offseasonScreen },
	{ id: "league", label: "League", render: leagueScreen },
];

const root = /** @type {HTMLElement} */ (document.getElementById("app"));

const html = document.documentElement;
/** Keeps --abar (the bottom action bar's height) current, for the toast and page padding. */
const barSize = typeof ResizeObserver === "function" ? new ResizeObserver((es) => { for (const e of es) html.style.setProperty("--abar", `${Math.ceil(e.borderBoxSize?.[0]?.blockSize ?? /** @type {HTMLElement} */ (e.target).offsetHeight)}px`); }) : null;

function render() {
	resetViewCache();
	const scrollY = window.scrollY;
	const prevView = root.dataset.view;
	// Sideways scrollers (tab strip, club picker, segmented controls) keep their position across renders.
	/** @type {Record<string, number>} */
	const hscroll = {};
	root.querySelectorAll("[data-hscroll]").forEach((el) => { if (el.scrollLeft) hscroll[/** @type {HTMLElement} */ (el).dataset.hscroll || ""] = el.scrollLeft; });
	html.classList.toggle("touch", layout.touch);
	html.classList.toggle("compact", layout.compact);
	html.classList.toggle("phone", layout.phone);
	barSize?.disconnect();
	root.replaceChildren();
	const state = app.state;
	if (!state || app.view === "landing" || app.view === "newgame") {
		root.dataset.view = app.view;
		html.style.setProperty("--abar", "0px");
		root.append(app.view === "newgame" ? newGameScreen() : landing());
		if (app.panel?.kind === "settings") root.append(settingsPanel());
		return;
	}
	const screen = app.view === "sim" ? null : SCREENS.find((s) => s.id === app.view) || SCREENS[0];
	root.dataset.view = screen ? screen.id : "sim";
	root.append(topbar(state));
	root.append(nav(state, screen ? screen.id : "sim"));
	if (app.flash) root.append(h("div", { class: "flash " + app.flash.kind, role: app.flash.kind === "err" ? "alert" : "status", id: "flash" }, app.flash.text, h("button", { type: "button", class: "x", "aria-label": "Dismiss", onclick: () => ui(() => (app.flash = null)) }, "×")));
	const main = h("main", { class: "screen", id: "screen-" + (screen ? screen.id : "sim") });
	main.append(screen ? screen.render(state) : simReport(state));
	root.append(main);
	if (layout.compact) {
		const bar = actionBar(state);
		root.append(bar);
		html.style.setProperty("--abar", `${bar.offsetHeight}px`);
		barSize?.observe(bar);
	} else html.style.setProperty("--abar", "0px");
	if (app.panel?.kind === "player" && app.panel.id && state.players[app.panel.id]) root.append(playerPanel(state, app.panel.id));
	if (app.panel?.kind === "settings") root.append(settingsPanel());
	if (app.menu && state.players[app.menu.id]) root.append(playerMenu(state, app.menu));
	// Keep the scroll position across re-renders of the same screen.
	if (prevView === root.dataset.view) window.scrollTo(0, scrollY);
	else window.scrollTo(0, 0);
	// Restore the sideways scrollers and keep their selected item in view.
	/** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll("[data-hscroll]")).forEach((el) => {
		if (el.scrollWidth <= el.clientWidth) return;
		el.scrollLeft = hscroll[el.dataset.hscroll || ""] || 0;
		const on = /** @type {HTMLElement|null} */ (el.querySelector(":scope > .on"));
		if (!on) return;
		const box = el.getBoundingClientRect(), it = on.getBoundingClientRect();
		const l = it.left - box.left + el.scrollLeft, r = l + it.width;
		if (l < el.scrollLeft || r > el.scrollLeft + el.clientWidth) el.scrollLeft = l - 32;
	});
}

/** @param {GameState} state @param {string} current */
function nav(state, current) {
	const t = getTeam(state, state.userTeamId);
	return h(
		"nav",
		{ class: "tabs", "aria-label": "Screens", "data-hscroll": "tabs" },
		SCREENS.map((s) =>
			h(
				"button",
				{ type: "button", class: "tab" + (s.id === current ? " on" : ""), "aria-current": s.id === current ? "page" : null, "data-screen": s.id, onclick: () => ui(() => { app.view = s.id; app.menu = null; }) },
				s.label,
				badge(state, s.id),
			),
		),
		state.lastSim ? h("button", { type: "button", class: "tab" + (current === "sim" ? " on" : ""), "data-screen": "sim", onclick: () => ui(() => (app.view = "sim")) }, "Last sim") : null,
		h("span", { class: "tabs-meta" }, `${t.city} ${t.name} · ${state.year} ${PHASE_LABEL[state.phase].toLowerCase()}`),
	);
}

/** Small "needs you" marker on a tab. @param {GameState} state @param {string} id */
function badge(state, id) {
	let on = false;
	if (id === "roster") on = (state.phase === "preseason" || state.phase === "regular") && G.blockers(state).length > 0;
	if (id === "draft") on = state.phase === "draft" && state.draft?.picks?.[state.draft.current]?.teamId === state.userTeamId;
	if (id === "fa") on = state.phase === "freeagency" && G.isFreeAgencyOpen(state);
	if (id === "offseason") on = state.phase === "offseason";
	if (id === "trade") {
		const n = openOffers(state).length;
		if (n) return h("span", { class: "tab-count", id: "trade-offer-count", "aria-label": `${n} trade offer${n === 1 ? "" : "s"}` }, h("span", { class: "dot" }), ` ${n}`);
	}
	return on ? h("span", { class: "dot", title: "Needs your attention" }) : null;
}

// ---------------------------------------------------------------- global listeners

document.addEventListener("keydown", (e) => {
	if (e.key === "Escape" && (app.menu || app.panel)) ui(() => { if (app.menu) app.menu = null; else app.panel = null; });
});
document.addEventListener("click", (e) => {
	if (!app.menu) return;
	const t = /** @type {HTMLElement} */ (e.target);
	if (t.closest && (t.closest(".pmenu") || t.closest(".dots"))) return;
	ui(() => (app.menu = null));
});

// Crossing a layout breakpoint (rotation, window resize, attaching a mouse) re-renders.
for (const q of Object.values(MQ)) q?.addEventListener("change", () => ui(() => (app.menu = null)));

app.renderFn = render;
render();
