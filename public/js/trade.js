// @ts-check
// Trade AI: evaluation, counters, "what would it take", execution, trade window.
//
// The AI values both sides with value.js packageValue (contention + roster fit +
// its own scouting noise) and must WIN the deal by a margin. On top of that:
//   - roster-spot cost for taking more bodies than it sends (kills 2-for-1 junk-for-star),
//   - a consolidation premium when the best player in the deal is the AI's,
//   - payroll budget check (AI and user can't trade into a payroll over budget),
//   - 40-man legality for the AI (it won't end up over 40 or short of arms/bats),
//   - the trade window (closed after the deadline until the playoffs end),
//   - "fatigue": re-proposing tweaks of the same deal on the same day raises the bar,
//     and AI noise is fixed per (season, club, player), so probing can't re-roll it.
//
// Coordination notes for other modules:
//   - The UI submits every user proposal through proposeTrade(), which records it
//     (that's what makes fatigue work) and, on a no, attaches what would get it done:
//     a counter, a whatWouldItTake package, or a plain no-deal line. Use
//     evaluateTrade `{record:false}` only for previews the user didn't submit.
//   - payroll() below mirrors contracts.js payroll() (contracts + dead money +
//     scouting). It's local to keep this module self-contained; keep the formulas
//     in sync or switch to contracts.js payroll once that's settled.
//   - Trade deadline: tradeDeadlineDay(state) = round(seasonDays * tradeDeadlineFraction),
//     seasonDays = schedule's last day + 1 (150 before a schedule exists). The window
//     is open in the regular season while state.day <= deadline day, closed in the
//     playoffs, open from the draft through preseason. sim.js "sim to the deadline"
//     should stop with state.day === tradeDeadlineDay(state).
//   - Fatigue lives in state.tradeTalks (optional field, see types.js).
import { CONFIG } from "./config.js";
import { fullName, posLabel } from "./players.js";
import { packageValue, perceivedSurplus, orgPlayers, contentionStatus, seasonDays, aiPerception, projectWar } from "./value.js";

export { contentionStatus } from "./value.js";

/** @typedef {import("./types.js").GameState} GameState */
/** @typedef {import("./types.js").Player} Player */
/** @typedef {import("./types.js").Team} Team */

/**
 * @typedef {object} Proposal
 * @property {string} fromTeam   the user's club
 * @property {string} toTeam     the AI club
 * @property {string[]} give     player ids the user sends
 * @property {string[]} get      player ids the user receives
 */

/**
 * @typedef {object} Evaluation
 * @property {boolean} accept
 * @property {number} margin      $K the AI clears its bar by (negative = short)
 * @property {string} reason      short GM-voice line
 * @property {number} aiGives     $K value the AI loses (its perspective)
 * @property {number} aiGets      $K value the AI gains (its perspective)
 * @property {number} required    $K the AI needs to win by
 * @property {string[]} issues    hard blockers (budget, roster, window, invalid)
 * @property {string[]} userRosterWarnings  roster problems the user would have to fix after
 * @property {{base:number, spot:number, consolidation:number, outgain:number, fatigue:number}} [parts]  $K pieces of `required`
 */

const ORG_MAX = CONFIG.mlbRoster + CONFIG.farmMax;
// Money thresholds are in WAR-equivalents (x CONFIG.dollarsPerWar, read at call time).
/** AI must clear: MARGIN_BASE_WAR x $/WAR + MARGIN_RATE x what it gives up (+ premiums). */
// Tuned with the fair-offer gate in scripts/exploit.mjs: a 10%+ true-surplus overpay that
// fits the club should usually clear, while every exploit bot stays under its gate.
export const MARGIN_BASE_WAR = 0.05;
export const MARGIN_RATE = 0.03;
const SPOT_COST_WAR = 0.25; // per extra body the AI takes on
/** The AI must also out-gain the user (as it estimates the user's gain): share of that gain. */
export const OUTGAIN = 0.5;
const CONSOLIDATION = 0.15; // x (best AI player - best user player), standalone
const FATIGUE_FREE = 2; // attempts per deal per day before the bar rises
const FATIGUE_RATE = 0.05; // x aiGives per extra attempt
const FATIGUE_FLAT_WAR = 0.1; // per extra attempt
const FATIGUE_MAX = 8; // attempts after which the AI stops listening for the day

// ---------------------------------------------------------------- helpers

/** @param {GameState} state @param {string} id */
function team(state, id) {
	const t = state.teams.find((t) => t.id === id);
	if (!t) throw new Error(`unknown team ${id}`);
	return t;
}

/**
 * Payroll against the budget: contracts + dead money + scouting.
 * Mirrors contracts.js payroll(); see header note.
 * @param {GameState} state @param {string} teamId
 */
export function payroll(state, teamId) {
	const t = team(state, teamId);
	let total = t.scoutLevel * CONFIG.scoutCostPerLevel;
	for (const id in state.players) {
		const p = state.players[id];
		if (p.teamId === teamId && p.contract && !p.retired) total += p.contract.salary;
	}
	for (const d of t.deadMoney) total += d.salary;
	return total;
}

/**
 * Last regular-season day on which trades are allowed.
 * @param {GameState} state
 */
export function tradeDeadlineDay(state) {
	return Math.round(seasonDays(state) * CONFIG.tradeDeadlineFraction);
}

/**
 * Trades allowed now? Regular season through the deadline day, closed in the
 * playoffs, open from the draft through preseason.
 * @param {GameState} state
 * @param {number} [deadlineDay]
 */
export function isTradeWindowOpen(state, deadlineDay = tradeDeadlineDay(state)) {
	if (state.phase === "playoffs") return false;
	if (state.phase === "regular") return state.day <= deadlineDay;
	return true;
}

/**
 * "Same deal" = same AI club and same headline piece (the highest-paid/most valuable
 * player the user asks for, else the one offered), so throw-ins don't reset fatigue.
 * @param {Proposal} pr
 * @param {GameState} state
 */
function dealKey(pr, state) {
	const ids = pr.get.length ? pr.get : pr.give;
	let best = ids[0];
	let bestV = -Infinity;
	for (const id of ids) {
		const p = state.players[id];
		const v = p ? projectWar(p, 0) * CONFIG.dollarsPerWar + (p.contract?.salary ?? 0) : 0;
		if (v > bestV) {
			bestV = v;
			best = id;
		}
	}
	return `${pr.toTeam}:${pr.get.length ? "get" : "give"}:${best}`;
}
/** @param {GameState} state */
const windowKey = (state) => `${state.year}|${state.phase}|${state.day}`;

/** @param {GameState} state @param {Proposal} pr */
function talksCount(state, pr) {
	const t = state.tradeTalks;
	if (!t || t.window !== windowKey(state)) return 0;
	return t.counts[dealKey(pr, state)] ?? 0;
}

/** @param {GameState} state @param {Proposal} pr */
function recordTalk(state, pr) {
	const w = windowKey(state);
	if (!state.tradeTalks || state.tradeTalks.window !== w) state.tradeTalks = { window: w, counts: {} };
	const k = dealKey(pr, state);
	state.tradeTalks.counts[k] = (state.tradeTalks.counts[k] ?? 0) + 1;
}

/** @param {string} s */
function pickLine(s, lines) {
	let h = 0;
	for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
	return lines[Math.abs(h) % lines.length];
}

/**
 * Validate a proposal. Returns an error string or null.
 * @param {GameState} state @param {Proposal} pr
 */
function invalid(state, pr) {
	if (!pr || !Array.isArray(pr.give) || !Array.isArray(pr.get)) return "That's not a proposal.";
	if (pr.fromTeam === pr.toTeam) return "Can't trade with yourself.";
	if (!state.teams.some((t) => t.id === pr.toTeam) || !state.teams.some((t) => t.id === pr.fromTeam)) return "Unknown club.";
	if (!pr.give.length && !pr.get.length) return "There's nothing in it.";
	const all = [...pr.give, ...pr.get];
	if (new Set(all).size !== all.length) return "A player is listed twice.";
	for (const [ids, owner] of [[pr.give, pr.fromTeam], [pr.get, pr.toTeam]]) {
		for (const id of /** @type {string[]} */ (ids)) {
			const p = state.players[id];
			if (!p || p.retired || p.prospect || p.teamId !== owner || (p.level !== "MLB" && p.level !== "FARM")) return "One of those players isn't available.";
		}
	}
	return null;
}

/** @param {GameState} state @param {string[]} ids */
const salaryOf = (state, ids) => ids.reduce((s, id) => s + (state.players[id].contract?.salary ?? 0), 0);

/**
 * Org counts after a trade for one side.
 * @param {GameState} state @param {string} teamId @param {string[]} inIds @param {string[]} outIds
 */
function orgAfter(state, teamId, inIds, outIds) {
	const out = new Set(outIds);
	const org = orgPlayers(state, teamId).filter((p) => !out.has(p.id)).concat(inIds.map((id) => state.players[id]));
	let pitchers = 0;
	let mlb = 0;
	for (const p of org) {
		if (p.type === "P") pitchers++;
		if (p.level === "MLB") mlb++;
	}
	return { total: org.length, pitchers, hitters: org.length - pitchers, mlb };
}

// ---------------------------------------------------------------- evaluation

/**
 * Would the AI club accept? From the AI's perspective using its perceived values.
 * Records the attempt for fatigue unless `opts.record === false`.
 * @param {GameState} state
 * @param {Proposal} proposal
 * @param {{record?:boolean, extraAttempts?:number}} [opts]
 * @returns {Evaluation}
 */
export function evaluateTrade(state, proposal, opts = {}) {
	/** @type {Evaluation} */
	const res = { accept: false, margin: 0, reason: "", aiGives: 0, aiGets: 0, required: 0, issues: [], userRosterWarnings: [] };
	const bad = invalid(state, proposal);
	if (bad) return { ...res, reason: bad, issues: [bad] };
	if (!isTradeWindowOpen(state)) {
		const r = "The deadline's passed. Call us after the season.";
		return { ...res, reason: r, issues: [r] };
	}
	const { fromTeam, toTeam, give, get } = proposal;
	const prior = talksCount(state, proposal);
	if (opts.record !== false) recordTalk(state, proposal);
	const attempt = prior + 1 + (opts.extraAttempts ?? 0);
	if (attempt > FATIGUE_MAX) {
		const r = "We've been over this one enough today.";
		return { ...res, reason: r, issues: [r] };
	}

	// Hard checks: AI roster legality, budgets.
	const ai = orgAfter(state, toTeam, give, get);
	if (ai.total > ORG_MAX) res.issues.push("We don't have the 40-man room for that many bodies.");
	else if (ai.pitchers < CONFIG.mlbMinPitchers) res.issues.push("That leaves us short of arms.");
	else if (ai.hitters < CONFIG.mlbRoster - CONFIG.mlbMaxPitchers) res.issues.push("That leaves us short of bats.");
	const salIn = salaryOf(state, give);
	const salOut = salaryOf(state, get);
	const aiPay = payroll(state, toTeam);
	const aiPayAfter = aiPay - salOut + salIn;
	if (aiPayAfter > team(state, toTeam).budget && aiPayAfter > aiPay) res.issues.push("That's too much salary for us.");
	const userPay = payroll(state, fromTeam);
	const userPayAfter = userPay - salIn + salOut;
	if (userPayAfter > team(state, fromTeam).budget && userPayAfter > userPay) res.issues.push("That would put you over your payroll budget.");
	const user = orgAfter(state, fromTeam, get, give);
	if (user.total > ORG_MAX) res.userRosterWarnings.push(`Your 40-man would be at ${user.total}; you'd have to release ${user.total - ORG_MAX}.`);
	if (user.mlb > CONFIG.mlbRoster) res.userRosterWarnings.push(`Your MLB roster would be at ${user.mlb}; you'd have to send ${user.mlb - CONFIG.mlbRoster} down.`);

	// Valuation.
	const pv = packageValue(state, toTeam, give, get);
	res.aiGets = pv.gets;
	res.aiGives = pv.gives;
	const W = CONFIG.dollarsPerWar;
	const givesBase = Math.max(0, pv.gives);
	let required = MARGIN_BASE_WAR * W + MARGIN_RATE * givesBase;
	const extraBodies = give.length - get.length;
	const spot = extraBodies > 0 ? SPOT_COST_WAR * W * extraBodies : 0;
	required += spot;
	const sv = (id) => perceivedSurplus(state.players[id], state, toTeam);
	const bestAi = get.length ? Math.max(...get.map(sv)) : 0;
	const bestUser = give.length ? Math.max(...give.map(sv)) : 0;
	const consolidation = bestAi > bestUser && bestAi > 0 ? CONSOLIDATION * (bestAi - Math.max(0, bestUser)) : 0;
	required += consolidation;
	// Win the deal: if it helps the user a lot (fills a hole), the AI wants its cut.
	const userEst = packageValue(state, fromTeam, get, give, { viewer: toTeam, status: "middle" });
	const outgain = OUTGAIN * Math.max(0, userEst.net);
	required += outgain;
	const fatigue = attempt > FATIGUE_FREE ? (attempt - FATIGUE_FREE) * (FATIGUE_FLAT_WAR * W + FATIGUE_RATE * givesBase) : 0;
	required += fatigue;
	res.parts = { base: Math.round(MARGIN_BASE_WAR * W + MARGIN_RATE * givesBase), spot: Math.round(spot), consolidation: Math.round(consolidation), outgain: Math.round(outgain), fatigue: Math.round(fatigue) };
	res.required = Math.round(required);
	res.margin = Math.round(pv.net - required);
	res.accept = res.issues.length === 0 && res.margin >= 0;

	// Reason: the single biggest thing standing in the way, in GM voice.
	const seed = `${state.seed}|${dealKey(proposal, state)}|${give.join(",")}`;
	if (res.accept) {
		res.reason = pickLine(seed, ["You've got a deal.", "We can do that.", "Done. Pleasure doing business.", "We'll take it."]);
	} else if (res.issues.length) {
		res.reason = res.issues[0];
	} else if (fatigue > 0 && pv.net - (required - fatigue) >= 0) {
		res.reason = "We've been around on this one enough today. Our answer's no.";
	} else {
		res.reason = whyNot(state, proposal, pv, { short: -res.margin, required, spot, consolidation, outgain, seed });
	}
	return res;
}

/**
 * The main reason a valuation came up short (no hard issues).
 * @param {GameState} state @param {Proposal} pr
 * @param {{gets:number, gives:number, net:number, status:import("./value.js").Contention}} pv
 * @param {{short:number, required:number, spot:number, consolidation:number, outgain:number, seed:string}} o
 */
function whyNot(state, pr, pv, o) {
	const W = CONFIG.dollarsPerWar;
	const { toTeam, give, get } = pr;
	const sv = (/** @type {string} */ id) => perceivedSurplus(state.players[id], state, toTeam);
	const seen = (/** @type {string} */ id) => aiPerception(state.players[id], state, toTeam);
	const war0 = (/** @type {string[]} */ ids) => ids.reduce((s, id) => s + Math.max(0, projectWar(seen(id), 0)), 0);
	const salIn = salaryOf(state, give);
	const salOut = salaryOf(state, get);
	const sumIn = give.reduce((s, id) => s + Math.max(0, sv(id)), 0);
	const bestAi = get.length ? Math.max(...get.map(sv)) : 0;
	const youngStar = get.map(seen).find((p) => p.age <= 25 && projectWar(p, 3) > projectWar(p, 0) + 0.8 && sv(p.id) > 1.9 * W);
	if (give.length > get.length && sumIn >= bestAi && o.spot + o.consolidation > o.short * 0.4) return "We'd rather have one good player than a handful of okay ones.";
	if (pv.gets < 0) return salIn > salOut ? "That's too much salary for us." : "We'd be taking on a contract we don't want.";
	if (pv.status === "contender" && war0(get) >= 1 && war0(give) < 0.85 * war0(get)) return "We're contending; we need help now, not prospects.";
	if (pv.status === "rebuilding" && salIn > salOut + 0.2 * W) return "We're rebuilding. That's too much salary for us.";
	if (pv.status === "rebuilding" && give.some((id) => state.players[id].age >= 30)) return "We're rebuilding; we want young players, not veterans.";
	if (o.outgain > o.short * 0.6 && o.outgain > 0.4 * W) return "You need this more than we do. That costs extra.";
	if (o.consolidation > o.short * 0.5) return "He's the best player in the deal. You'll have to pay for that.";
	if (give.length && sumIn > 0.5 * W && pv.gets < 0.6 * sumIn) return give.length === 1 ? "We don't have a spot for him." : "We don't have spots for those guys.";
	if (youngStar) return "We'd be selling low on him.";
	if (o.short < Math.max(0.3 * W, 0.15 * o.required)) return "Close. You're not quite there.";
	return pickLine(o.seed, ["Not enough coming back for us.", "We need more than that.", "That doesn't move the needle for us."]);
}

// ---------------------------------------------------------------- counters

/**
 * The user's cost of a piece, for picking the cheapest ask: the AI's standalone view
 * of him, with a nudge toward prospects/young surplus (what AI clubs ask for).
 * @param {GameState} state @param {string} toTeam @param {Player} p
 */
function askCost(state, toTeam, p) {
	const v = Math.max(0, perceivedSurplus(p, state, toTeam));
	return p.level === "FARM" || p.age <= 25 ? v * 0.9 : v;
}

/**
 * If the AI club would end up over 40, add its least valuable players (farm first)
 * to the user's side as throw-ins to make room.
 * @param {GameState} state @param {Proposal} pr
 * @returns {Proposal}
 */
function withRoom(state, pr) {
	const over = orgAfter(state, pr.toTeam, pr.give, pr.get).total - ORG_MAX;
	if (over <= 0) return pr;
	const inDeal = new Set([...pr.give, ...pr.get]);
	const fillers = orgPlayers(state, pr.toTeam)
		.filter((p) => !inDeal.has(p.id))
		.map((p) => ({ p, v: perceivedSurplus(p, state, pr.toTeam) - (p.level === "FARM" ? 500 : 0) }))
		.sort((a, b) => a.v - b.v)
		.slice(0, over)
		.map((x) => x.p.id);
	return { ...pr, get: [...pr.get, ...fillers] };
}

/**
 * A modified proposal the AI would accept: usually one more piece from the user
 * (the cheapest that closes the gap, preferring prospects/young surplus), or one
 * fewer piece from the AI's side, or a better single piece in place of one offered.
 * When the AI needs the 40-man room it adds a throw-in of its own. Returns the proposal itself if already acceptable,
 * or null if no single change gets there. Doesn't record fatigue.
 * @param {GameState} state
 * @param {Proposal} proposal
 * @returns {Proposal|null}
 */
export function counterOffer(state, proposal) {
	const ev = evaluateTrade(state, proposal, { record: false });
	if (ev.accept) return proposal;
	if (invalid(state, proposal) || !isTradeWindowOpen(state) || talksCount(state, proposal) >= FATIGUE_MAX) return null;
	/** @type {{pr:Proposal|null, cost:number, margin:number}} */
	const best = { pr: null, cost: Infinity, margin: Infinity };
	/** @param {Proposal} pr @param {number} cost */
	const consider = (pr, cost) => {
		const e = evaluateTrade(state, pr, { record: false, extraAttempts: 1 });
		if (!e.accept) return;
		if (cost < best.cost || (cost === best.cost && e.margin < best.margin)) Object.assign(best, { pr, cost, margin: e.margin });
	};
	const inDeal = new Set([...proposal.give, ...proposal.get]);
	const mine = orgPlayers(state, proposal.fromTeam).filter((p) => !inDeal.has(p.id));
	const cost = (/** @type {Player} */ p) => askCost(state, proposal.toTeam, p);
	// one more piece from the user (with an AI throw-in if it needs the 40-man spot)
	for (const p of mine) consider(withRoom(state, { ...proposal, give: [...proposal.give, p.id] }), cost(p));
	// a different piece from the user instead of one of theirs
	for (const old of proposal.give) {
		const oldCost = cost(state.players[old]);
		for (const p of mine) {
			const c = cost(p) - oldCost;
			if (c > 0) consider({ ...proposal, give: proposal.give.map((x) => (x === old ? p.id : x)) }, c);
		}
	}
	// one fewer piece from the AI
	if (proposal.get.length > 1) {
		for (const id of proposal.get) consider({ ...proposal, get: proposal.get.filter((x) => x !== id) }, cost(state.players[id]));
	}
	// blocked only by roster room or payroll: the same deal with an AI throw-in, or one
	// fewer piece from the user (a better deal for them, so it only clears when value wasn't the problem)
	if (ev.issues.length) {
		const roomy = withRoom(state, proposal);
		if (roomy !== proposal) consider(roomy, 0);
		if (proposal.give.length > 1 || proposal.get.length) {
			for (const id of proposal.give) consider({ ...proposal, give: proposal.give.filter((x) => x !== id) }, -cost(state.players[id]));
		}
	}
	return best.pr;
}

/**
 * Suggested package from the user's org for the AI players `getIds`: greedy build
 * (cheapest single closer, else the biggest step toward acceptance), max 4 pieces,
 * then prunes anything not needed. Records one attempt on this deal for fatigue.
 * @param {GameState} state
 * @param {string} toTeam
 * @param {string[]} getIds
 * @returns {{proposal:Proposal, evaluation:Evaluation}|null}
 */
export function whatWouldItTake(state, toTeam, getIds) {
	return buildPackage(state, toTeam, getIds, true);
}

/**
 * whatWouldItTake's search; `record` says whether the ask counts toward fatigue.
 * @param {GameState} state @param {string} toTeam @param {string[]} getIds @param {boolean} record
 * @returns {{proposal:Proposal, evaluation:Evaluation}|null}
 */
function buildPackage(state, toTeam, getIds, record) {
	const fromTeam = state.userTeamId;
	/** @type {Proposal} */
	let pr = { fromTeam, toTeam, give: [], get: [...getIds] };
	if (!isTradeWindowOpen(state) || toTeam === fromTeam || !state.teams.some((t) => t.id === toTeam) || !getIds.length) return null;
	for (const id of getIds) {
		const p = state.players[id];
		if (!p || p.teamId !== toTeam) return null;
	}
	if (record) recordTalk(state, pr);
	const pool = orgPlayers(state, fromTeam);
	for (let step = 0; step < 4; step++) {
		let closer = null;
		let closerCost = Infinity;
		let stepper = null;
		let stepMargin = -Infinity;
		for (const p of pool) {
			if (pr.give.includes(p.id)) continue;
			const cand = withRoom(state, { ...pr, give: [...pr.give, p.id] });
			const e = evaluateTrade(state, cand, { record: false });
			if (e.issues.length && !e.issues[0].startsWith("We've been")) continue;
			const cost = askCost(state, toTeam, p);
			if (e.accept && cost < closerCost) {
				closer = cand;
				closerCost = cost;
			}
			// progress per unit of user cost, so we don't throw in the franchise player
			const score = e.margin - 0.5 * cost;
			if (score > stepMargin) {
				stepMargin = score;
				stepper = cand;
			}
		}
		if (closer) {
			pr = closer;
			break;
		}
		if (!stepper) return null;
		pr = stepper;
	}
	let ev = evaluateTrade(state, pr, { record: false });
	if (!ev.accept) return null;
	// Prune: drop the costliest piece that isn't needed, repeat.
	let pruned = true;
	while (pruned && pr.give.length > 1) {
		pruned = false;
		const order = pr.give.slice().sort((a, b) => askCost(state, toTeam, state.players[b]) - askCost(state, toTeam, state.players[a]));
		for (const id of order) {
			const cand = { ...pr, give: pr.give.filter((x) => x !== id) };
			const e = evaluateTrade(state, cand, { record: false });
			if (e.accept) {
				pr = cand;
				ev = e;
				pruned = true;
				break;
			}
		}
	}
	return { proposal: pr, evaluation: ev };
}

// ---------------------------------------------------------------- the user's proposal

/**
 * @typedef {object} TradeResponse
 * @property {Evaluation} evaluation   the recorded evaluation of the proposal as made
 * @property {Proposal|null} counter    a modified deal the AI would accept (null when accepted or none found)
 * @property {Proposal|null} package    what it would take for the same players, when no one-change counter works
 * @property {string} ask               what would get it done, in GM voice ("" when accepted)
 */

/**
 * The user submits a proposal: evaluate it (recorded for fatigue) and, on a no, say what
 * would get it done: a one-change counter the AI would accept, else a whatWouldItTake
 * package for the same players, else a plain "we're not moving him".
 * @param {GameState} state
 * @param {Proposal} proposal
 * @returns {TradeResponse}
 */
export function proposeTrade(state, proposal) {
	const evaluation = evaluateTrade(state, proposal);
	/** @type {TradeResponse} */
	const out = { evaluation, counter: null, package: null, ask: "" };
	if (evaluation.accept) return out;
	if (invalid(state, proposal)) return out;
	if (!isTradeWindowOpen(state)) return { ...out, ask: "The window reopens at the draft." };
	if (talksCount(state, proposal) > FATIGUE_MAX) return { ...out, ask: "Call us tomorrow if you want to talk again." };
	const c = counterOffer(state, proposal);
	if (c && c !== proposal) return { ...out, counter: c, ask: askLine(state, proposal, c, evaluation.issues[0]) };
	const pkg = proposal.get.length ? buildPackage(state, proposal.toTeam, proposal.get, false) : null;
	if (pkg && evaluateTrade(state, pkg.proposal, { record: false, extraAttempts: 1 }).accept) {
		return { ...out, package: pkg.proposal, ask: `For ${names(state, proposal.get)}, we'd want ${names(state, pkg.proposal.give)}.` };
	}
	// counters are checked as the next attempt; near the daily limit that's what fails
	if (talksCount(state, proposal) + 1 >= FATIGUE_MAX) return { ...out, ask: "Call us tomorrow if you want to talk again." };
	const issue = evaluation.issues[0] ?? "";
	if (/your payroll/.test(issue)) return { ...out, ask: "Clear some payroll first, then call us back." };
	if (/salary/.test(issue)) return { ...out, ask: "We can't add payroll right now, so there's no deal here." };
	if (/40-man/.test(issue)) return { ...out, ask: "We can't make the roster room for that." };
	if (!proposal.get.length) return { ...out, ask: "We're not interested at any price." };
	return { ...out, ask: proposal.get.length === 1 ? "We're not moving him." : "We're not moving those guys." };
}

/** @param {GameState} state @param {string[]} ids */
const names = (state, ids) => ids.map((id) => fullName(state.players[id])).join(" and ");

/**
 * What kind of player the AI wants back, from the piece its counter adds.
 * @param {GameState} state @param {string} toTeam @param {Player} p
 */
function wantLine(state, toTeam, p) {
	const kind = p.type === "P" ? "arm" : "bat";
	if (contentionStatus(state, toTeam) === "contender" && p.level === "MLB" && projectWar(p, 0) >= 1.5) return `We'd need a big-league ${kind} back.`;
	if (p.age <= 25) return `We'd need a young ${kind} back.`;
	return `We'd need ${kind === "arm" ? "an arm" : "a bat"} back.`;
}

/**
 * The counter in one sentence or two: what changes from the user's proposal. When a
 * hard issue (payroll, 40-man) blocked the deal, the counter is about fixing that.
 * @param {GameState} state @param {Proposal} pr @param {Proposal} c @param {string} [issue]
 */
function askLine(state, pr, c, issue) {
	const addGive = c.give.filter((id) => !pr.give.includes(id));
	const dropGive = pr.give.filter((id) => !c.give.includes(id));
	const addGet = c.get.filter((id) => !pr.get.includes(id));
	const dropGet = pr.get.filter((id) => !c.get.includes(id));
	const money = issue !== undefined && /salary|payroll/.test(issue);
	const why = (/** @type {string} */ id) => (issue === undefined || /short of/.test(issue) ? [wantLine(state, c.toTeam, state.players[id])] : []);
	const done = money ? "to make the money work and it's done." : "and it's done.";
	/** @type {string[]} */
	const parts = [];
	if (addGive.length && dropGive.length) parts.push(...why(addGive[0]), `Make it ${names(state, addGive)} instead of ${names(state, dropGive)} ${done}`);
	else if (addGive.length) parts.push(...why(addGive[0]), `Add ${names(state, addGive)} ${done}`);
	else if (dropGive.length) parts.push(`Leave ${names(state, dropGive)} out of it and it's done.`);
	if (dropGet.length) parts.push(`We keep ${names(state, dropGet)}, and it's done.`);
	if (addGet.length) parts.push(`We'd send ${names(state, addGet)} along to clear the roster spot.`);
	return parts.join(" ");
}

// ---------------------------------------------------------------- execution

/**
 * Keep an AI club's levels legal after a trade: MLB <= 26, farm <= 14,
 * 12-14 MLB pitchers when the org allows. The user's roster is never auto-fixed.
 * @param {GameState} state @param {string} teamId
 */
function tidyAiLevels(state, teamId) {
	const org = orgPlayers(state, teamId);
	const w = (p) => projectWar(p, 0);
	const mlb = org.filter((p) => p.level === "MLB").sort((a, b) => w(a) - w(b));
	const farm = org.filter((p) => p.level === "FARM").sort((a, b) => w(b) - w(a));
	while (mlb.length > CONFIG.mlbRoster) {
		const p = /** @type {Player} */ (mlb.shift());
		p.level = "FARM";
		farm.push(p);
	}
	farm.sort((a, b) => w(b) - w(a));
	while (mlb.length < CONFIG.mlbRoster && farm.length) {
		const p = /** @type {Player} */ (farm.shift());
		p.level = "MLB";
		mlb.push(p);
	}
	// Pitcher balance: swap worst MLB of the surplus type for best farm of the short type.
	for (let guard = 0; guard < 6; guard++) {
		const pit = mlb.filter((p) => p.type === "P").length;
		const need = pit < CONFIG.mlbMinPitchers ? "P" : pit > CONFIG.mlbMaxPitchers ? "H" : null;
		if (!need) break;
		const up = farm.filter((p) => p.type === need).sort((a, b) => w(b) - w(a))[0];
		const down = mlb.filter((p) => p.type !== need).sort((a, b) => w(a) - w(b))[0];
		if (!up || !down) break;
		up.level = "MLB";
		down.level = "FARM";
		mlb.splice(mlb.indexOf(down), 1, up);
		farm.splice(farm.indexOf(up), 1, down);
	}
}

/** @param {Player} p */
const who = (p) => `${posLabel(p)} ${fullName(p)}`;

/**
 * Execute a trade (no re-evaluation: call evaluateTrade first). Players keep their
 * level (MLB->MLB, FARM->FARM). The AI club's levels are tidied; the user's are
 * not: overflow comes back as rosterProblems for the user to fix. Logs a Transaction
 * and a news line.
 * @param {GameState} state
 * @param {Proposal} proposal
 * @returns {{ok:boolean, error?:string, rosterProblems:string[]}}
 */
export function executeTrade(state, proposal) {
	const bad = invalid(state, proposal);
	if (bad) return { ok: false, error: bad, rosterProblems: [] };
	const { fromTeam, toTeam, give, get } = proposal;
	const move = (/** @type {string} */ id, /** @type {string} */ to, /** @type {string} */ from) => {
		const p = state.players[id];
		p.teamId = to;
		const t = team(state, from);
		t.lineup = t.lineup.filter((x) => x !== id);
		t.rotation = t.rotation.filter((x) => x !== id);
	};
	for (const id of give) move(id, toTeam, fromTeam);
	for (const id of get) move(id, fromTeam, toTeam);
	if (toTeam !== state.userTeamId) tidyAiLevels(state, toTeam);
	if (fromTeam !== state.userTeamId) tidyAiLevels(state, fromTeam);

	const names = (ids) => (ids.length ? ids.map((id) => who(state.players[id])).join(", ") : "nothing");
	const fromT = team(state, fromTeam);
	const toT = team(state, toTeam);
	const text = `Trade: ${fromT.city} send ${names(give)} to ${toT.city} for ${names(get)}`;
	state.transactions.push({ year: state.year, phase: state.phase, kind: "trade", text, teams: [fromTeam, toTeam], players: [...give, ...get] });
	state.news.unshift(text);

	/** @type {string[]} */
	const rosterProblems = [];
	const userId = state.userTeamId;
	if (userId === fromTeam || userId === toTeam) {
		const org = orgPlayers(state, userId);
		const mlb = org.filter((p) => p.level === "MLB");
		const farm = org.length - mlb.length;
		const pit = mlb.filter((p) => p.type === "P").length;
		if (org.length > ORG_MAX) rosterProblems.push(`40-man is at ${org.length}: release ${org.length - ORG_MAX}.`);
		if (mlb.length > CONFIG.mlbRoster) rosterProblems.push(`MLB roster is at ${mlb.length}: send ${mlb.length - CONFIG.mlbRoster} down.`);
		if (mlb.length < CONFIG.mlbRoster) rosterProblems.push(`MLB roster is at ${mlb.length}: call up ${CONFIG.mlbRoster - mlb.length}.`);
		if (farm > CONFIG.farmMax && org.length <= ORG_MAX) rosterProblems.push(`Farm is at ${farm}: promote or release ${farm - CONFIG.farmMax}.`);
		if (pit < CONFIG.mlbMinPitchers || pit > CONFIG.mlbMaxPitchers) rosterProblems.push(`MLB staff has ${pit} pitchers (need ${CONFIG.mlbMinPitchers}-${CONFIG.mlbMaxPitchers}).`);
	}
	return { ok: true, rosterProblems };
}

