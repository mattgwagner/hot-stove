// @ts-check
// Display helpers: money, ranges, stat lines, the fogged view of a player, and
// column builders shared by every player table.
import { fmtMoney, getTeam } from "../contracts.js";
import { overall, fullName, posLabel, HITTER_KEYS, PITCHER_KEYS } from "../players.js";
import { scoutView } from "../draft.js";
import { yearTotals, leagueTotals, battingWar, pitchingWar, avg, obp, slg, ops, era, whip, ipDisplay, rate3, fip, k9 } from "../stats.js";
import { h } from "./dom.js";
import { app, ui } from "./store.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */
/** @typedef {import("../types.js").BatLine} BatLine */
/** @typedef {import("../types.js").PitLine} PitLine */
/** @typedef {import("./dom.js").Child} Child */
/** @template T @typedef {import("./dom.js").Col<T>} Col */

export const money = fmtMoney;
/** Signed money: +$1.2M / −$500K. @param {number} k */
export const moneyDelta = (k) => (k > 0 ? "+" : k < 0 ? "−" : "±") + fmtMoney(Math.abs(k));

export const PHASE_LABEL = {
	preseason: "Preseason",
	regular: "Regular season",
	playoffs: "Playoffs",
	draft: "Draft",
	offseason: "Offseason",
	freeagency: "Free agency",
};

/** @param {{lo:number, hi:number}} r */
export const rangeText = (r) => (r.lo === r.hi ? String(r.lo) : `${r.lo}–${r.hi}`);
/** Sort value for a range: midpoint. @param {{lo:number, hi:number}} r */
export const rangeMid = (r) => (r.lo + r.hi) / 2;

/** Rating cell: exact number or a fogged range, tinted by grade. @param {{lo:number, hi:number}} r */
export function rating(r) {
	const mid = rangeMid(r);
	const grade = mid >= 70 ? "g7" : mid >= 60 ? "g6" : mid >= 50 ? "g5" : mid >= 40 ? "g4" : "g3";
	return h("span", { class: `rt ${grade}${r.lo !== r.hi ? " fog" : ""}` }, rangeText(r));
}

/** Season whose stats tables show: last year's in preseason (nothing played yet). @param {GameState} state */
export const statYear = (state) => (state.phase === "preseason" && state.history.some((x) => x.year === state.year - 1) ? state.year - 1 : state.year);

/** @type {{key:string, lg:any}} */
const lgCache = { key: "", lg: null };
/** League totals, cached per (year, day, phase). @param {GameState} state @param {number} year */
function lg(state, year) {
	const key = `${state.seed}|${year}|${state.day}|${state.phase}|${state.year}`;
	if (lgCache.key !== key) {
		lgCache.key = key;
		lgCache.lg = leagueTotals(state, year);
	}
	return lgCache.lg;
}

/**
 * A player's season: totals across teams, WAR (stored at season end, computed
 * on the fly mid-season).
 * @param {GameState} state @param {Player} p @param {number} year
 * @returns {{bat:BatLine|null, pit:PitLine|null, war:number|null}}
 */
export function season(state, p, year) {
	const list = p.stats[year];
	if (!list || !list.length) return { bat: null, pit: null, war: null };
	const t = yearTotals(p, year);
	let war = t.war;
	if (list.some((e) => e.war === undefined)) {
		const L = lg(state, year);
		war = 0;
		for (const e of list) war += e.war !== undefined ? e.war : (e.bat ? battingWar(e.bat, p, L) : 0) + (e.pit ? pitchingWar(e.pit, L) : 0);
	}
	return { bat: t.bat && t.bat.pa ? t.bat : null, pit: t.pit && t.pit.outs + t.pit.bf > 0 ? t.pit : null, war };
}

/** @param {number|null} w */
export const warText = (w) => (w === null ? "—" : (Math.round(w * 10) / 10).toFixed(1));

/** The fogged view of a player, cached per render pass. */
let viewCache = new Map();
export function resetViewCache() {
	viewCache = new Map();
}
/** @param {GameState} state @param {Player} p @returns {import("../draft.js").ScoutView} */
export function view(state, p) {
	let v = viewCache.get(p.id);
	if (!v) {
		v = scoutView(state, p);
		viewCache.set(p.id, v);
	}
	return v;
}

/** Current overall as the user sees it (exact or range). @param {GameState} state @param {Player} p */
export function ovrRange(state, p) {
	const v = view(state, p);
	return v.currentFogged ? v.overall : { lo: overall(p), hi: overall(p) };
}

/** @param {Player} p */
export const name = (p) => fullName(p);

/** Clickable player name: opens the player card. @param {Player} p @param {string} [extra] */
export function plink(p, extra) {
	return h(
		"button",
		{ type: "button", class: "plink", "data-pid": p.id, onclick: (/** @type {Event} */ e) => { e.stopPropagation(); ui(() => { app.panel = { kind: "player", id: p.id }; app.menu = null; }); } },
		fullName(p),
		extra ? h("span", { class: "dim" }, " " + extra) : null,
	);
}

/** Team code chip. @param {GameState} state @param {string|null} id */
export function teamChip(state, id) {
	if (!id) return h("span", { class: "dim" }, "FA");
	const t = getTeam(state, id);
	return h("span", { class: "tm" + (id === state.userTeamId ? " mine" : ""), title: `${t.city} ${t.name}` }, id);
}

/** @param {GameState} state @param {string} id */
export const teamName = (state, id) => {
	const t = getTeam(state, id);
	return `${t.city} ${t.name}`;
};

/** @param {import("../types.js").Contract|null} c */
export const kindLabel = (c) => (!c ? "—" : { min: "pre-arb", arb: "arb", fa: "FA", ext: "ext" }[c.kind]);

// ---------------------------------------------------------------- column builders

/** @param {GameState} state @param {{team?:boolean, level?:boolean}} [o] @returns {Col<Player>[]} */
export function bioCols(state, o = {}) {
	/** @type {Col<Player>[]} */
	const cols = [{ key: "name", label: "Player", cls: "namecol", sort: (p) => p.last + " " + p.first, cell: (p) => plink(p) }];
	if (o.team) cols.push({ key: "team", label: "Tm", sort: (p) => p.teamId || "~", cell: (p) => teamChip(state, p.teamId) });
	if (o.level) cols.push({ key: "lvl", label: "Lvl", sort: (p) => p.level || "", cell: (p) => (p.level === "FARM" ? "Farm" : p.level || "—") });
	cols.push(
		{ key: "age", label: "Age", num: true, asc: true, sort: (p) => p.age, cell: (p) => p.age },
		{ key: "pos", label: "Pos", sort: (p) => posLabel(p), cell: (p) => posLabel(p) },
	);
	return cols;
}

/** @param {GameState} state @param {boolean} [rule] @returns {Col<Player>[]} */
export function gradeCols(state, rule = true) {
	return [
		{ key: "ovr", label: "OVR", title: "Current overall (20–80). Ranges are scouting estimates.", num: true, sort: (p) => rangeMid(ovrRange(state, p)), cell: (p) => rating(ovrRange(state, p)) },
		{ key: "pot", label: "POT", title: "Potential overall at peak, as your scouts see it", num: true, rule, sort: (p) => rangeMid(view(state, p).potentialOverall), cell: (p) => rating(view(state, p).potentialOverall) },
	];
}

const LABEL = { contact: "CON", power: "POW", eye: "EYE", speed: "SPD", defense: "DEF", stuff: "STF", control: "CTL", stamina: "STA" };
const LONG = { contact: "Contact", power: "Power", eye: "Eye", speed: "Speed", defense: "Defense", stuff: "Stuff", control: "Control", stamina: "Stamina" };
export const RATING_LABEL = LONG;

/** Current rating columns for hitters or pitchers. @param {GameState} state @param {"H"|"P"} type @param {boolean} [rule] @returns {Col<Player>[]} */
export function ratingCols(state, type, rule = true) {
	const keys = type === "H" ? HITTER_KEYS : PITCHER_KEYS;
	return keys.map((k, i) => ({
		key: "r_" + k,
		label: LABEL[k],
		title: LONG[k],
		num: true,
		rule: rule && i === keys.length - 1,
		sort: (/** @type {Player} */ p) => rangeMid(view(state, p).ratings[k]),
		cell: (/** @type {Player} */ p) => rating(view(state, p).ratings[k]),
	}));
}

/** @param {GameState} state @param {number} year @param {boolean} [rule] @returns {Col<Player>[]} */
export function batCols(state, year, rule = true) {
	const b = (/** @type {Player} */ p) => season(state, p, year).bat;
	const r = (/** @type {(x:BatLine)=>number} */ f) => (/** @type {Player} */ p) => (b(p) ? f(b(p)) : null);
	const cell = (/** @type {(x:BatLine)=>string|number} */ f) => (/** @type {Player} */ p) => (b(p) ? f(b(p)) : h("span", { class: "dim" }, "—"));
	return [
		{ key: "pa", label: "PA", title: "Plate appearances", num: true, sort: r((x) => x.pa), cell: cell((x) => x.pa) },
		{ key: "avg", label: "AVG", num: true, sort: r(avg), cell: cell((x) => rate3(avg(x))) },
		{ key: "obp", label: "OBP", num: true, sort: r(obp), cell: cell((x) => rate3(obp(x))) },
		{ key: "slg", label: "SLG", num: true, sort: r(slg), cell: cell((x) => rate3(slg(x))) },
		{ key: "hr", label: "HR", num: true, sort: r((x) => x.hr), cell: cell((x) => x.hr) },
		{ key: "sb", label: "SB", num: true, sort: r((x) => x.sb), cell: cell((x) => x.sb) },
		warCol(state, year, rule),
	];
}

/** @param {GameState} state @param {number} year @param {boolean} [rule] @returns {Col<Player>[]} */
export function pitCols(state, year, rule = true) {
	const b = (/** @type {Player} */ p) => season(state, p, year).pit;
	const r = (/** @type {(x:PitLine)=>number} */ f) => (/** @type {Player} */ p) => (b(p) ? f(b(p)) : null);
	const cell = (/** @type {(x:PitLine)=>string|number} */ f) => (/** @type {Player} */ p) => (b(p) ? f(b(p)) : h("span", { class: "dim" }, "—"));
	return [
		{ key: "era", label: "ERA", num: true, asc: true, sort: r(era), cell: cell((x) => era(x).toFixed(2)) },
		{ key: "ip", label: "IP", num: true, sort: r((x) => x.outs), cell: cell((x) => ipDisplay(x.outs)) },
		{ key: "so", label: "K", title: "Strikeouts", num: true, sort: r((x) => x.so), cell: cell((x) => x.so) },
		{ key: "bb", label: "BB", title: "Walks", num: true, asc: true, sort: r((x) => x.bb), cell: cell((x) => x.bb) },
		warCol(state, year, rule),
	];
}

/** @param {GameState} state @param {number} year @param {boolean} [rule] @returns {Col<Player>} */
export function warCol(state, year, rule = true) {
	return {
		key: "war",
		label: "WAR",
		title: "Wins above replacement",
		num: true,
		rule,
		sort: (p) => season(state, p, year).war,
		cell: (p) => {
			const w = season(state, p, year).war;
			return h("span", { class: w !== null && w < 0 ? "neg" : null }, warText(w));
		},
	};
}

/** @param {{service?:boolean}} [o] @returns {Col<Player>[]} */
export function contractCols(o = {}) {
	/** @type {Col<Player>[]} */
	const cols = [
		{ key: "sal", label: "Salary", num: true, sort: (p) => p.contract?.salary ?? 0, cell: (p) => (p.contract ? money(p.contract.salary) : "—") },
		{ key: "yrs", label: "Yrs", title: "Years left, including this season", num: true, sort: (p) => p.contract?.years ?? 0, cell: (p) => (p.contract ? p.contract.years : "—") },
		{ key: "kind", label: "Deal", sort: (p) => kindLabel(p.contract), cell: (p) => kindLabel(p.contract) },
	];
	if (o.service !== false) cols.push({ key: "svc", label: "Svc", title: "MLB service years (6 = free agent when the deal ends)", num: true, sort: (p) => p.service, cell: (p) => p.service });
	return cols;
}

/** Full rate line helpers re-exported for the card and leaders. */
export { avg, obp, slg, ops, era, whip, ipDisplay, rate3, fip, k9 };
