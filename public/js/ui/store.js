// @ts-check
// UI state holder. The GameState lives in `app.state`; everything else here is
// view state (current screen, sort orders, open menus, selections) that never
// goes into the save. Every user action goes through act(): run, autosave, re-render.
import { save } from "../game.js";

/** @typedef {import("../types.js").GameState} GameState */

/**
 * @typedef {object} Panel
 * @property {"player"|"settings"} kind
 * @property {string} [id]
 */

/**
 * @typedef {object} Menu
 * @property {string} id       player id
 * @property {number} x
 * @property {number} y
 * @property {"menu"|"release"|"extend"|"nontender"|"swap"} mode
 * @property {{years:number, salary:number}} [ext]
 * @property {string} [msg]
 */

export const app = {
	/** @type {GameState|null} */
	state: null,
	/** "landing" | "newgame" | a screen id */
	view: "landing",
	/** @type {Object<string, {key:string, dir:1|-1}>} */
	sorts: {},
	/** @type {Panel|null} */
	panel: null,
	/** @type {Menu|null} */
	menu: null,
	/** @type {{kind:"ok"|"err"|"info", text:string}|null} */
	flash: null,
	/** Players the user flagged for trade (ids). Saved with the game as state.tradeBlock. */
	get tradeBlock() {
		return this.state ? (this.state.tradeBlock ??= []) : [];
	},
	set tradeBlock(/** @type {string[]} */ v) {
		if (this.state) this.state.tradeBlock = v;
	},
	/** Screen-specific scratch state, keyed by screen. */
	/** @type {Record<string, any>} */
	scratch: {},
	/** Set by main.js. */
	renderFn: () => {},
};

/**
 * Layout mode, from the input device and the viewport (main.js re-renders on change
 * and mirrors these as classes on <html> for the stylesheet).
 * - touch:   primary pointer is a finger (phones, tablets)
 * - compact: touch, or a narrow window: compact top bar + bottom action bar
 * - phone:   narrow enough that player tables become cards
 */
const mq = (/** @type {string} */ q) => (typeof matchMedia === "function" ? matchMedia(q) : null);
export const MQ = {
	touch: mq("(pointer: coarse)"),
	compact: mq("(pointer: coarse), (max-width: 1100px)"),
	phone: mq("(max-width: 700px)"),
};
export const layout = {
	get touch() { return !!MQ.touch?.matches; },
	get compact() { return !!MQ.compact?.matches; },
	get phone() { return !!MQ.phone?.matches; },
};

/** Scratch object for one screen (created on first use). @param {string} key */
export function scratch(key) {
	if (!app.scratch[key]) app.scratch[key] = {};
	return app.scratch[key];
}

export function rerender() {
	app.renderFn();
}

/** @param {"ok"|"err"|"info"} kind @param {string} text */
export function flash(kind, text) {
	app.flash = { kind, text };
}

/**
 * Run a state-changing action, autosave, re-render. The action may return a
 * Result-like {ok, error}; a failure becomes an error flash. Thrown errors
 * (e.g. a phase assertion) are flashed instead of crashing the page.
 * @param {(state: GameState) => any} fn
 * @param {string} [okText]  flash shown on success
 */
export function act(fn, okText) {
	const state = app.state;
	if (!state) return;
	app.flash = null;
	app.menu = null;
	try {
		const r = fn(state);
		if (r && typeof r === "object" && r.ok === false) flash("err", r.error || "That didn't work.");
		else if (okText) flash("ok", okText);
	} catch (e) {
		flash("err", e instanceof Error ? e.message : String(e));
	}
	if (!save(state)) flash("err", "Autosave failed: browser storage is full or blocked. Export your save from Settings.");
	rerender();
}

/** View-only change (no save). @param {() => void} fn */
export function ui(fn) {
	fn();
	rerender();
}
