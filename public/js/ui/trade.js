// @ts-check
// Trade screen: offers from AI clubs, partner club, two org tables with checkboxes,
// live payroll impact, an inline release picker when you'd end over 40, Propose
// (proposeTrade, recorded), counter offers, and "What would it take?".
import { CONFIG } from "../config.js";
import { getTeam, orgPlayers, payroll } from "../contracts.js";
import { fullName, posLabel } from "../players.js";
import { proposeTrade, whatWouldItTake, executeTrade, isTradeWindowOpen, tradeDeadlineDay, contentionStatus, userReleaseNeeds, openOffers, acceptOffer, declineOffer, counterFromOffer } from "../trade.js";
import { surplusValue } from "../value.js";
import { h, table, section } from "./dom.js";
import { app, act, ui, scratch, layout } from "./store.js";
import { money, moneyDelta, plink, gradeCols, warCol, statYear } from "./format.js";
import { playerCard, dealText, keyStats } from "./cards.js";

/** @typedef {import("../types.js").GameState} GameState */
/** @typedef {import("../types.js").Player} Player */
/** @typedef {import("../trade.js").Proposal} Proposal */
/** @typedef {import("../types.js").TradeOffer} TradeOffer */
/**
 * @typedef {object} TradeResult
 * @property {"rejected"|"done"|"wwit"|"none"} kind
 * @property {string} reason
 * @property {Proposal} [proposal]
 * @property {Proposal|null} [counter]
 * @property {Proposal|null} [package]  what it would take for the same players (when no one-change counter works)
 * @property {string} [ask]             what would get it done, or a plain no-deal line
 * @property {string[]} [problems]
 */

const ORG_MAX = CONFIG.mlbRoster + CONFIG.farmMax;

/** @param {GameState} state */
export function tradeScreen(state) {
	const sc = scratch("trade");
	const me = state.userTeamId;
	if (!sc.partner || sc.partner === me) sc.partner = state.teams.find((t) => t.id !== me)?.id;
	sc.give = (sc.give || []).filter((/** @type {string} */ id) => state.players[id]?.teamId === me && state.players[id].level);
	sc.get = (sc.get || []).filter((/** @type {string} */ id) => state.players[id]?.teamId === sc.partner && state.players[id].level);
	const partner = getTeam(state, sc.partner);
	const open = isTradeWindowOpen(state);
	/** @type {Proposal} */
	const base = { fromTeam: me, toTeam: partner.id, give: sc.give, get: sc.get };
	// Ending over 40? Pick who goes, inside the deal (preselected: the cheapest farmhands).
	const need = userReleaseNeeds(state, base);
	if (need.count) {
		const ok = (/** @type {string} */ id) => state.players[id]?.teamId === me && !sc.give.includes(id);
		if (!Array.isArray(sc.releases)) sc.releases = [...need.suggested];
		sc.releases = sc.releases.filter(ok);
	} else sc.releases = undefined;
	/** @type {Proposal} */
	const pr = need.count ? { ...base, userReleases: [...sc.releases] } : base;
	const picker40 = need.count && open ? releaseBox(state, pr, need.count, sc.releases, (id) => ui(() => toggleIn(sc.releases, id)), "trade-release") : null;
	const offers = open ? offersBox(state, sc) : null;

	const picker = h(
		"div",
		{ class: "teampick", "data-hscroll": "trade-teams" },
		state.teams.filter((t) => t.id !== me).map((t) =>
			h("button", { type: "button", class: "tm-btn" + (t.id === partner.id ? " on" : ""), title: `${t.city} ${t.name} (${contentionStatus(state, t.id)})`, "data-team": t.id, onclick: () => ui(() => { if (sc.partner !== t.id) { sc.partner = t.id; sc.get = []; sc.result = null; } }) }, t.id),
		),
	);

	const closedWhy = state.phase === "playoffs" ? "Trades are closed during the playoffs. The window reopens at the draft." : `The trade deadline (day ${tradeDeadlineDay(state)}) has passed. The window reopens at the draft.`;

	const head = h("div", { class: "screen-head" },
		h("h1", null, "Trades"),
		picker,
		h("p", { class: "dim small" }, `${partner.city} ${partner.name}: ${contentionStatus(state, partner.id)}. Contenders want help now; rebuilders want youth and cheap control.`),
	);
	const addBlock = app.tradeBlock.some((id) => state.players[id]?.teamId === me) ? h("button", { type: "button", class: "link", onclick: () => ui(() => { sc.give = [...new Set([...sc.give, ...app.tradeBlock.filter((id) => state.players[id]?.teamId === me)])]; }) }, "Add trade block") : null;

	if (layout.phone) {
		// Two steps on a phone: who you want (their org), then what you give (yours).
		const step = sc.step === "give" ? "give" : "get";
		const go = (/** @type {string} */ v) => ui(() => (sc.step = v));
		return h(
			"div",
			{ class: "trade phone-trade" },
			head,
			open ? null : h("div", { class: "banner", role: "status", id: "trade-closed" }, closedWhy),
			offers,
			sc.result ? resultBox(state, sc.result, sc) : null,
			h("div", { class: "seg steps", role: "group", "aria-label": "Trade steps" },
				h("button", { type: "button", class: step === "get" ? "on" : null, "aria-pressed": step === "get" ? "true" : "false", "data-step": "get", onclick: () => go("get") }, `1. Who you want (${sc.get.length})`),
				h("button", { type: "button", class: step === "give" ? "on" : null, "aria-pressed": step === "give" ? "true" : "false", "data-step": "give", onclick: () => go("give") }, `2. What you give (${sc.give.length})`),
			),
			step === "get"
				? section(`${partner.city}: tap to pick`, null, side(state, partner.id, sc.get, open, "t-theirs"))
				: section("Your org: tap to send", addBlock, side(state, me, sc.give, open, "t-mine")),
			picker40,
			summary(state, pr, open, sc, step),
		);
	}

	return h(
		"div",
		{ class: "trade" },
		head,
		open ? null : h("div", { class: "banner", role: "status", id: "trade-closed" }, closedWhy),
		offers,
		summary(state, pr, open, sc),
		picker40,
		sc.result ? resultBox(state, sc.result, sc) : null,
		h(
			"div",
			{ class: "trade-cols" },
			section(`Your org: you send (${sc.give.length})`, addBlock, side(state, me, sc.give, open, "t-mine")),
			section(`${partner.city}: you get (${sc.get.length})`, null, side(state, partner.id, sc.get, open, "t-theirs")),
		),
	);
}

/** One side's org table with checkboxes. @param {GameState} state @param {string} teamId @param {string[]} picked @param {boolean} open @param {string} id */
function side(state, teamId, picked, open, id) {
	const org = orgPlayers(state, teamId);
	const yr = statYear(state);
	const toggle = (/** @type {Player} */ p) => ui(() => { const i = picked.indexOf(p.id); if (i >= 0) picked.splice(i, 1); else picked.push(p.id); scratch("trade").result = null; });
	const box = (/** @type {Player} */ p) => h("label", { class: "chk" }, h("input", { type: "checkbox", checked: picked.includes(p.id), disabled: !open, "aria-label": `Include ${fullName(p)}`, "data-pid": p.id, onchange: () => toggle(p) }));
	return table(
		id,
		[
			{ key: "pick", label: "", nosort: true, cls: "chk", cell: box },
			{ key: "name", label: "Player", cls: "namecol", sort: (p) => p.last, cell: (p) => plink(p) },
			{ key: "lvl", label: "Lvl", sort: (p) => p.level, cell: (p) => (p.level === "FARM" ? "Farm" : "MLB") },
			{ key: "pos", label: "Pos", sort: (p) => posLabel(p), cell: (p) => posLabel(p) },
			{ key: "age", label: "Age", num: true, asc: true, sort: (p) => p.age, cell: (p) => p.age },
			...gradeCols(state, false),
			warCol(state, yr, false),
			{ key: "sal", label: "Salary", num: true, sort: (p) => p.contract?.salary ?? 0, cell: (p) => (p.contract ? money(p.contract.salary) : "—") },
			{ key: "yrs", label: "Yrs", num: true, sort: (p) => p.contract?.years ?? 0, cell: (p) => (p.contract ? p.contract.years : "—") },
			{ key: "svc", label: "Svc", title: "MLB service years", num: true, sort: (p) => p.service, cell: (p) => p.service },
		],
		org,
		{
			defaultSort: { key: "ovr", dir: -1 },
			rowClass: (p) => [picked.includes(p.id) ? "picked" : "", app.tradeBlock.includes(p.id) ? "blocked" : ""].filter(Boolean).join(" ") || undefined,
			// Tapping anywhere on a row (or card) toggles the player in or out of the deal.
			onRow: open ? toggle : undefined,
			card: (p) => playerCard(state, p, { meta: [p.level === "FARM" ? "farm" : "MLB", `svc ${p.service}`], stats: keyStats(state, p, yr), money: dealText(p), act: box(p) }),
		},
	);
}

/**
 * Live payroll / roster impact and the action buttons. On a phone (`step` set) it's
 * a dock pinned above the action bar, with the step's buttons.
 * @param {GameState} state @param {Proposal} pr @param {boolean} open @param {any} sc @param {"get"|"give"} [step]
 */
function summary(state, pr, open, sc, step) {
	const sal = (/** @type {string[]} */ ids) => ids.reduce((s, id) => s + (state.players[id].contract?.salary ?? 0), 0);
	const out = sal(pr.give), inn = sal(pr.get);
	const me = getTeam(state, pr.fromTeam), them = getTeam(state, pr.toTeam);
	const myPay = payroll(state, me.id), theirPay = payroll(state, them.id);
	const myAfter = myPay - out + inn, theirAfter = theirPay - inn + out;
	const myOrg = orgPlayers(state, me.id).length - pr.give.length + pr.get.length - (pr.userReleases?.length ?? 0);
	const theirOrg = orgPlayers(state, them.id).length - pr.get.length + pr.give.length;
	const empty = !pr.give.length && !pr.get.length;
	const line = (/** @type {string} */ who, /** @type {number} */ before, /** @type {number} */ after, /** @type {number} */ budget, /** @type {number} */ org) =>
		h("div", { class: "impact" },
			h("span", { class: "impact-who" }, who),
			h("span", { class: "num" }, money(before), " → ", h("b", { class: after > budget ? "neg" : null }, money(after))),
			h("span", { class: "num dim" }, ` (${moneyDelta(after - before)}) of ${money(budget)}`),
			h("span", { class: "num" + (org > ORG_MAX ? " neg" : "") }, ` · 40-man ${org}/${ORG_MAX}`),
		);
	const short = myOrg > ORG_MAX;
	const proposeBtn = h("button", { type: "button", class: "primary", id: "trade-propose", disabled: !open || empty || short, title: empty ? "Pick players on either side" : short ? "Pick who you'd release to fit 40" : null, onclick: () => propose(pr) }, "Propose");
	const wwitBtn = h("button", { type: "button", id: "trade-wwit", disabled: !open || !pr.get.length, title: pr.get.length ? "Ask what they'd want from your org for the players you picked on their side" : "Pick at least one of their players", onclick: () => askWhatItTakes(pr) }, "What would it take?");
	const clearBtn = h("button", { type: "button", id: "trade-clear", disabled: empty, onclick: () => ui(() => { sc.give = []; sc.get = []; sc.result = null; }) }, "Clear");
	// Touch screens have no tooltips: say what the buttons need in plain text.
	const hint = !open ? null : empty ? "Pick players on either side to propose a deal." : short ? `You'd be at ${myOrg}/${ORG_MAX}: pick who to release.` : !pr.get.length ? "Pick one of their players to ask what it would take." : null;
	if (step) {
		const next = h("button", { type: "button", id: "trade-next", onclick: () => ui(() => (sc.step = step === "get" ? "give" : "get")) }, step === "get" ? "Next: your side" : "Back");
		return h(
			"div",
			{ class: "trade-summary dock", id: "trade-dock" },
			h("div", { class: "impacts" },
				h("div", { class: "deal-line" }, `You get ${pr.get.length} (${money(inn)}) · send ${pr.give.length} (${money(out)})`),
				line("You", myPay, myAfter, me.budget, myOrg),
				hint ? h("div", { class: "dim small" }, hint) : null,
			),
			h("div", { class: "trade-actions" }, step === "get" ? [clearBtn, wwitBtn, next] : [clearBtn, next, proposeBtn]),
		);
	}
	return h(
		"div",
		{ class: "trade-summary" },
		h("div", { class: "impacts" },
			h("div", { class: "deal-line" }, `You send ${pr.give.length} (${money(out)}) · you get ${pr.get.length} (${money(inn)})`),
			line("You", myPay, myAfter, me.budget, myOrg),
			line(them.city, theirPay, theirAfter, them.budget, theirOrg),
			hint && layout.touch ? h("div", { class: "dim small" }, hint) : null,
		),
		h("div", { class: "trade-actions" }, proposeBtn, wwitBtn, clearBtn),
	);
}

/** Submit a proposal (recorded for fatigue). Accepted deals execute immediately. @param {Proposal} pr */
function propose(pr) {
	const p = { ...pr, give: [...pr.give], get: [...pr.get], ...(pr.userReleases ? { userReleases: [...pr.userReleases] } : {}) };
	act((s) => respond(s, p));
	showResult();
}

/** The answer renders above the lists; scroll it into view if the user is further down. */
function showResult() {
	document.getElementById("trade-result")?.scrollIntoView({ block: "nearest" });
}

/** Evaluate (recorded) and either execute or store the rejection with its counter / package. @param {GameState} s @param {Proposal} p */
function respond(s, p) {
	const sc = scratch("trade");
	const r = proposeTrade(s, p);
	if (r.evaluation.accept) return done(s, p, r.evaluation.reason);
	/** @type {TradeResult} */
	sc.result = { kind: "rejected", reason: r.evaluation.reason, proposal: p, counter: r.counter, package: r.package, ask: r.ask };
}

/** @param {GameState} s @param {Proposal} p @param {string} reason */
function done(s, p, reason) {
	const sc = scratch("trade");
	const r = executeTrade(s, p);
	if (!r.ok) {
		sc.result = { kind: "none", reason: r.error || "The trade didn't go through." };
		return;
	}
	sc.result = { kind: "done", reason, proposal: p, problems: r.rosterProblems };
	sc.give = [];
	sc.get = [];
	sc.releases = undefined;
}

/** Accept a counter / suggested package: re-evaluate (recorded), then execute. @param {Proposal} p */
function acceptDeal(p) {
	act((s) => respond(s, p));
	showResult();
}

/** @param {Proposal} pr */
function askWhatItTakes(pr) {
	const sc = scratch("trade");
	act((s) => {
		const r = whatWouldItTake(s, pr.toTeam, [...pr.get]);
		sc.result = r
			? { kind: "wwit", reason: "Here's what we'd want for that.", proposal: r.proposal }
			: { kind: "none", reason: "Nothing in your org gets that done. Try fewer of their players." };
	});
	showResult();
}

/** @param {GameState} state @param {TradeResult} r @param {any} sc */
function resultBox(state, r, sc) {
	const names = (/** @type {string[]} */ ids) => ids.map((id) => state.players[id]).filter(Boolean);
	const list = (/** @type {string[]} */ ids) => (ids.length ? names(ids).map((p, i) => h("span", null, i ? ", " : "", plink(p))) : h("span", { class: "dim" }, "nothing"));
	if (r.kind === "done" && r.proposal) {
		return h("div", { class: "result ok", id: "trade-result", role: "status" },
			h("div", { class: "result-reason" }, `“${r.reason}”`),
			h("p", null, "Trade complete. You sent ", list(r.proposal.give), " and got ", list(r.proposal.get), "."),
			r.proposal.userReleases?.length ? h("p", { class: "small" }, "Released to make room: ", list(r.proposal.userReleases), ".") : null,
			r.problems && r.problems.length ? h("ul", { class: "problems" }, r.problems.map((x) => h("li", null, x)), h("li", null, h("button", { type: "button", class: "link", onclick: () => ui(() => (app.view = "roster")) }, "Fix it on the Roster screen"))) : null,
		);
	}
	if (r.kind === "rejected" && r.proposal) {
		const c = r.counter;
		const pkg = r.package;
		/** @type {import("./dom.js").Child[]} */
		const diff = [];
		if (c) {
			const addGive = c.give.filter((id) => !r.proposal.give.includes(id));
			const dropGive = r.proposal.give.filter((id) => !c.give.includes(id));
			const addGet = c.get.filter((id) => !r.proposal.get.includes(id));
			const dropGet = r.proposal.get.filter((id) => !c.get.includes(id));
			if (addGive.length) diff.push(h("li", null, dropGive.length ? "Instead of " : "They also want ", dropGive.length ? list(dropGive) : null, dropGive.length ? ", they want " : null, list(addGive)));
			else if (dropGive.length) diff.push(h("li", null, "You keep ", list(dropGive)));
			if (dropGet.length) diff.push(h("li", null, "They keep ", list(dropGet)));
			if (addGet.length) diff.push(h("li", null, "They add ", list(addGet), " (they need the roster room)"));
		}
		const deal = c || pkg;
		return h("div", { class: "result no", id: "trade-result", role: "status" },
			h("div", { class: "result-reason" }, `“${r.reason}”`),
			r.ask ? h("p", { class: "result-ask", id: "trade-ask" }, r.ask) : null,
			deal
				? h("div", { class: "counter" },
						h("h3", null, c ? "Their counter" : "What it would take"),
						diff.length ? h("ul", null, diff) : null,
						h("p", { class: "small" }, "Full deal: you send ", list(deal.give), "; you get ", list(deal.get), "."),
						h("div", { class: "row" },
							h("button", { type: "button", class: "primary", id: "trade-accept-counter", onclick: () => acceptDeal(deal) }, c ? "Accept counter" : "Make this trade"),
							h("button", { type: "button", onclick: () => ui(() => { sc.give = [...deal.give]; sc.get = [...deal.get]; sc.releases = deal.userReleases ? [...deal.userReleases] : undefined; sc.result = null; }) }, "Load it to edit"),
						),
					)
				: null,
		);
	}
	if (r.kind === "wwit" && r.proposal) {
		const p = r.proposal;
		return h("div", { class: "result info", id: "trade-result", role: "status" },
			h("div", { class: "result-reason" }, `“${r.reason}”`),
			h("p", null, "You send ", list(p.give), "; you get ", list(p.get), "."),
			h("div", { class: "row" },
				h("button", { type: "button", class: "primary", id: "trade-accept-wwit", onclick: () => acceptDeal(p) }, "Make this trade"),
				h("button", { type: "button", onclick: () => ui(() => { sc.give = [...p.give]; sc.get = [...p.get]; sc.result = null; }) }, "Load it to edit"),
			),
		);
	}
	return h("div", { class: "result no", id: "trade-result", role: "status" }, h("div", { class: "result-reason" }, r.reason));
}

/** @param {string[]} arr @param {string} id */
function toggleIn(arr, id) {
	const i = arr.indexOf(id);
	if (i >= 0) arr.splice(i, 1);
	else arr.push(id);
}

/** Dead money a release leaves on the books (salary x years left). @param {Player} p */
const deadMoney = (p) => (p.contract ? p.contract.salary * p.contract.years : 0);

/**
 * Inline release picker: who goes to fit 40, cheapest first (minimum-salary farmhands
 * lead), each with the dead money it leaves.
 * @param {GameState} state @param {Proposal} pr @param {number} count @param {string[]} picked
 * @param {(id:string) => void} onToggle @param {string} id
 */
function releaseBox(state, pr, count, picked, onToggle, id) {
	const deal = new Set([...pr.give, ...pr.get]);
	const org = orgPlayers(state, pr.fromTeam).filter((p) => !deal.has(p.id));
	const cheap = (/** @type {Player} */ p) => p.level === "FARM" && (p.contract?.salary ?? 0) <= CONFIG.minSalary;
	const ranked = org.sort((a, b) => Number(cheap(b)) - Number(cheap(a)) || surplusValue(a, state) - surplusValue(b, state));
	const shown = ranked.filter((p, i) => i < Math.max(6, count + 3) || picked.includes(p.id));
	const left = count - picked.length;
	return h("div", { class: "result info release-pick", id, role: "group", "aria-label": "Players to release" },
		h("div", { class: "result-reason" }, `You'd be over the 40-man by ${count}. Pick ${count === 1 ? "one player" : `${count} players`} to release as part of the deal.`),
		h("p", { class: "small" + (left > 0 ? " neg" : "") }, left > 0 ? `${left} more to pick.` : `Releasing ${picked.length}: dead money ${money(picked.reduce((a, x) => a + deadMoney(state.players[x]), 0))}.`),
		h("ul", { class: "release-list", style: "list-style:none;padding-left:0;margin:4px 0" },
			shown.map((p) =>
				h("li", null,
					h("label", { class: "chk" }, h("input", { type: "checkbox", checked: picked.includes(p.id), "aria-label": `Release ${fullName(p)}`, "data-release": p.id, onchange: () => onToggle(p.id) })),
					" ", plink(p), ` ${posLabel(p)}, ${p.level === "FARM" ? "farm" : "MLB"}, age ${p.age} · dead money ${money(deadMoney(p))}`,
				),
			),
		),
	);
}

/**
 * Offers from AI clubs: what you give, what you get, payroll impact, any releases
 * you'd need, and Accept / Decline / Counter.
 * @param {GameState} state @param {any} sc
 */
function offersBox(state, sc) {
	const offers = openOffers(state);
	if (!offers.length) return null;
	sc.offerRel ??= {};
	const me = getTeam(state, state.userTeamId);
	const myPay = payroll(state, me.id);
	const sal = (/** @type {string[]} */ ids) => ids.reduce((a, id) => a + (state.players[id].contract?.salary ?? 0), 0);
	const list = (/** @type {string[]} */ ids) => ids.map((id, i) => h("span", null, i ? ", " : "", plink(state.players[id])));
	const when = (/** @type {TradeOffer} */ o) => (o.expiresDay !== null ? `Stands through day ${o.expiresDay}.` : "Stands until the next phase.");
	return section(`Offers (${offers.length})`, null,
		h("div", { class: "offers", id: "trade-offers" },
			offers.map((o) => {
				const them = getTeam(state, o.fromTeam);
				const after = myPay - sal(o.give) + sal(o.get);
				const pr = { fromTeam: me.id, toTeam: o.fromTeam, give: o.give, get: o.get };
				const need = userReleaseNeeds(state, pr);
				if (need.count && !Array.isArray(sc.offerRel[o.id])) sc.offerRel[o.id] = [...(o.userReleases ?? need.suggested)];
				const rel = need.count ? sc.offerRel[o.id].filter((/** @type {string} */ id) => state.players[id]?.teamId === me.id && !o.give.includes(id)) : undefined;
				return h("div", { class: "result info offer", "data-offer": o.id },
					h("div", { class: "result-reason" }, o.note, o.unsolicited ? h("span", { class: "dim small" }, " (not on your block)") : null),
					h("p", null, "You give ", list(o.give), ". You get ", list(o.get), "."),
					h("p", { class: "small" },
						"Your payroll ", money(myPay), " → ", h("b", { class: after > me.budget ? "neg" : null }, money(after)), ` (${moneyDelta(after - myPay)}) of ${money(me.budget)}. `,
						`${them.city} are ${contentionStatus(state, them.id) === "contender" ? "contending" : contentionStatus(state, them.id) === "rebuilding" ? "rebuilding" : "in the middle"}. ${when(o)}`,
					),
					need.count && rel ? releaseBox(state, { ...pr, userReleases: rel }, need.count, rel, (id) => ui(() => toggleIn(sc.offerRel[o.id], id)), `offer-release-${o.id}`) : null,
					h("div", { class: "trade-actions" },
						h("button", { type: "button", class: "primary", "data-offer-accept": o.id, disabled: !!(need.count && rel && rel.length < need.count), onclick: () => takeOffer(o, rel) }, "Accept"),
						h("button", { type: "button", "data-offer-decline": o.id, onclick: () => act((s) => { declineOffer(s, o.id); }) }, "Decline"),
						h("button", { type: "button", "data-offer-counter": o.id, onclick: () => ui(() => loadOffer(state, o.id)) }, "Counter"),
					),
				);
			}),
		),
	);
}

/** Accept an offer (re-checked by the engine); the answer shows in the result box. @param {TradeOffer} o @param {string[]|undefined} rel */
function takeOffer(o, rel) {
	const sc = scratch("trade");
	act((s) => {
		const r = acceptOffer(s, o.id, rel);
		sc.result = r.ok
			? { kind: "done", reason: r.reason, proposal: { fromTeam: s.userTeamId, toTeam: o.fromTeam, give: o.give, get: o.get, ...(rel ? { userReleases: rel } : {}) }, problems: r.rosterProblems }
			: { kind: "none", reason: r.reason };
	});
	showResult();
}

/** Counter: load the offer into the trade builder to edit. @param {GameState} state @param {string} id */
function loadOffer(state, id) {
	const sc = scratch("trade");
	const c = counterFromOffer(state, id);
	if (!c) return;
	sc.partner = c.toTeam;
	sc.give = [...c.give];
	sc.get = [...c.get];
	sc.releases = c.userReleases ? [...c.userReleases] : undefined;
	sc.result = null;
	sc.step = "give";
}
