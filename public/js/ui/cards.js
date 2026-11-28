// @ts-check
// Phone cards for player lists (roster, free agents, draft board, trades): one
// ledger line per player. Identity on the left, the red margin rule, then the grades.
import { posLabel } from "../players.js";
import { h } from "./dom.js";
import { money, plink, rating, ovrRange, view, season, warText, kindLabel, rate3, avg, era } from "./format.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */
/** @typedef {import("./dom.js").Child} Child */

/**
 * @param {GameState} state
 * @param {Player} p
 * @param {object} o
 * @param {Child[]} [o.meta]     extra bits on the position/age line (level, deal)
 * @param {Child} [o.stats]      the key-stats line
 * @param {Child} [o.money]      right side of the bottom line (salary, ask)
 * @param {Child} [o.act]        the action control (⋯, Offer, Draft, checkbox)
 * @param {boolean} [o.pot]      show POT (default true)
 */
export function playerCard(state, p, o = {}) {
	const meta = [posLabel(p), `age ${p.age}`, ...(o.meta || [])].filter((x) => x !== null && x !== undefined && x !== "");
	return [
		h("div", { class: "card-name" }, plink(p)),
		h("div", { class: "card-grades" },
			h("span", { class: "cg" }, h("span", { class: "cg-l" }, "OVR"), rating(ovrRange(state, p))),
			o.pot === false ? null : h("span", { class: "cg" }, h("span", { class: "cg-l" }, "POT"), rating(view(state, p).potentialOverall)),
		),
		h("div", { class: "card-meta" }, meta.map((m, i) => [i ? " · " : "", m])),
		o.stats ? h("div", { class: "card-stats" }, o.stats) : null,
		o.money ? h("div", { class: "card-money" }, o.money) : null,
		o.act ? h("div", { class: "card-act" }, o.act) : null,
	];
}

/** "$1.2M × 3 yr" (or "—"). @param {Player} p */
export function dealText(p) {
	return p.contract ? `${money(p.contract.salary)} × ${p.contract.years} yr` : "—";
}

/** Contract kind for the meta line. @param {Player} p */
export const dealKind = (p) => (p.contract ? kindLabel(p.contract) : null);

/** Key stats for the season: AVG, HR, WAR or ERA, WAR. @param {GameState} state @param {Player} p @param {number} yr */
export function keyStats(state, p, yr) {
	const s = season(state, p, yr);
	/** @type {string[]} */
	const bits = [];
	if (p.type === "H" && s.bat) bits.push(`${rate3(avg(s.bat))} AVG`, `${s.bat.hr} HR`);
	if (p.type === "P" && s.pit) bits.push(`${era(s.pit).toFixed(2)} ERA`);
	if (s.war !== null) bits.push(`${warText(s.war)} WAR`);
	return bits.length ? bits.map((b, i) => [i ? h("span", { class: "dim" }, " · ") : null, h("span", { class: "stat" }, b)]) : h("span", { class: "dim" }, `No ${yr} stats`);
}
