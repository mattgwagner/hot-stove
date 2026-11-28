// @ts-check
// Draft: scouting budget, the class board (fogged, sortable, visible all season),
// and the live draft (on the clock, picks so far, your picks, Draft buttons).
import { CONFIG } from "../config.js";
import { getTeam, payroll, setScoutLevel } from "../contracts.js";
import { availableProspects, onTheClock, makePick } from "../draft.js";
import * as G from "../game.js";
import { fullName } from "../players.js";
import { h, table, section, seg } from "./dom.js";
import { act, ui, scratch, layout } from "./store.js";
import { money, bioCols, gradeCols, ratingCols, plink, teamChip, view, rangeText, RATING_LABEL } from "./format.js";
import { playerCard } from "./cards.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */

/** @param {GameState} state */
export function draftScreen(state) {
	const sc = scratch("draft");
	const d = state.draft;
	const live = state.phase === "draft";
	const clock = live ? onTheClock(state) : null;
	const myTurn = !!clock && clock.teamId === state.userTeamId;
	const classYear = d ? d.year : state.year;
	const pool = d && d.year === (live ? state.year : state.year) ? availableProspects(state) : [];
	const filter = sc.filter || "all";
	const rows = pool.filter((p) => filter === "all" || p.type === filter);

	/** @type {import("./dom.js").Col<Player>[]} */
	const cols = [...bioCols(state), ...gradeCols(state, filter === "all")];
	if (filter !== "all") cols.push(...ratingCols(state, /** @type {"H"|"P"} */ (filter)));
	if (filter === "all") cols.push({ key: "tools", label: "Best tool (now)", nosort: true, cell: (p) => bestTool(state, p) });
	const draftBtn = (/** @type {Player} */ p) => h("button", { type: "button", class: "small draft-btn", "data-pid": p.id, onclick: () => act((s) => { const r = makePick(s, s.userTeamId, p.id); if (r.ok) G.draftContinue(s); return r; }, `You drafted ${fullName(p)}.`) }, "Draft");
	if (myTurn) cols.unshift({ key: "draft", label: "", nosort: true, cls: "act", cell: draftBtn });
	const card = (/** @type {Player} */ p) => playerCard(state, p, { stats: h("span", null, h("span", { class: "dim" }, "Best tool "), bestTool(state, p)), act: myTurn ? draftBtn(p) : null });

	const picks = live && d ? d.picks.filter((/** @type {any} */ pk) => pk.playerId) : [];
	const mine = d ? d.picks.filter((/** @type {any} */ pk) => pk.teamId === state.userTeamId) : [];

	return h(
		"div",
		{ class: "draft" },
		h("div", { class: "screen-head" },
			h("h1", null, `${classYear} draft class`),
			scouting(state),
		),
		live
			? h("div", { class: "clock" + (myTurn ? " me" : ""), id: "draft-clock" },
					clock
						? myTurn
							? `You're on the clock: round ${clock.round}, pick ${clock.pick} (#${clock.overall} overall). ${layout.touch ? "Tap" : "Click"} Draft on a player.`
							: `${getTeam(state, clock.teamId).city} on the clock: round ${clock.round}, pick ${clock.pick}`
						: `The draft is complete. Start the offseason from the ${layout.compact ? "bar below" : "top bar"}.`,
				)
			: h("p", { class: "dim small" }, state.phase === "offseason" || state.phase === "freeagency" ? "The next class is announced when spring training opens." : `The draft follows the playoffs: ${CONFIG.draftRounds} rounds, reverse order of the standings. Scout the class all season.`),
		h(
			"div",
			{ class: live ? "draft-cols" : "" },
			section(
				`Available (${pool.length})`,
				seg([{ label: "All", value: "all" }, { label: "Hitters", value: "H" }, { label: "Pitchers", value: "P" }], filter, (v) => ui(() => (sc.filter = v))),
				table("draft-board", cols, rows, { defaultSort: { key: "pot", dir: -1 }, card, key: true, empty: pool.length ? "No one matches." : "No class to show right now." }),
			),
			live
				? h("div", null,
						section(`Your picks (${mine.filter((/** @type {any} */ pk) => pk.playerId).length}/${mine.length})`, null,
							h("ol", { class: "plist picks" }, mine.map((/** @type {any} */ pk) => h("li", null, h("span", { class: "dim num" }, `R${pk.round} #${pk.overall}`), pk.playerId && state.players[pk.playerId] ? plink(state.players[pk.playerId]) : h("span", { class: "dim" }, "—")))),
						),
						section(`Picks made (${picks.length})`, null,
							table("draft-picks", [
								{ key: "o", label: "#", num: true, asc: true, sort: (pk) => pk.overall, cell: (pk) => pk.overall },
								{ key: "r", label: "Rd", num: true, sort: (pk) => pk.round, cell: (pk) => pk.round },
								{ key: "t", label: "Club", sort: (pk) => pk.teamId, cell: (pk) => teamChip(state, pk.teamId) },
								{ key: "p", label: "Player", cell: (pk) => (state.players[pk.playerId] ? plink(state.players[pk.playerId]) : "—") },
								{ key: "pos", label: "Pos", cell: (pk) => { const p = state.players[pk.playerId]; return p ? (p.type === "H" ? p.pos : p.role) : ""; } },
								{ key: "pot", label: "POT", num: true, cell: (pk) => { const p = state.players[pk.playerId]; return p ? rangeText(view(state, p).potentialOverall) : ""; } },
							], picks, { defaultSort: { key: "o", dir: -1 } }),
						),
					)
				: null,
		),
	);
}

/** Best current tool as a range. @param {GameState} state @param {Player} p */
function bestTool(state, p) {
	const v = view(state, p);
	const k = Object.keys(v.ratings).sort((a, b) => v.ratings[b].hi + v.ratings[b].lo - (v.ratings[a].hi + v.ratings[a].lo))[0];
	return `${RATING_LABEL[k] || k} ${rangeText(v.ratings[k])}`;
}

/** Scouting budget control (contracts.setScoutLevel). @param {GameState} state */
function scouting(state) {
	const team = getTeam(state, state.userTeamId);
	const room = team.budget - payroll(state, team.id);
	return h(
		"div",
		{ class: "scouting" },
		h("span", { class: "scout-label" }, "Scouting budget"),
		seg(
			[0, 1, 2, 3, 4].map((l) => ({ label: `${l}`, value: String(l), title: `Level ${l}: ${money(l * CONFIG.scoutCostPerLevel)}/yr` })),
			String(team.scoutLevel),
			(v) => {
				const lvl = Number(v);
				const delta = (lvl - team.scoutLevel) * CONFIG.scoutCostPerLevel;
				act(() => {
					if (delta > 0 && delta > room) return { ok: false, error: `Level ${lvl} costs ${money(delta)} more a year; you have ${money(Math.max(0, room))} of budget room.` };
					return setScoutLevel(state, team.id, lvl);
				}, `Scouting set to level ${lvl} (${money(lvl * CONFIG.scoutCostPerLevel)}/yr).`);
			},
			"scout-seg",
		),
		h("span", { class: "dim small" }, `Level ${team.scoutLevel}: ${money(team.scoutLevel * CONFIG.scoutCostPerLevel)}/yr against payroll. Each level costs ${money(CONFIG.scoutCostPerLevel)}/yr; higher levels narrow every range you see.`),
	);
}
