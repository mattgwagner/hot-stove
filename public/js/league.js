// @ts-check
// New-league generation: 16 fictional clubs, 40-man orgs (26 MLB + farm), a
// free-agent pool, and starting contracts. Pure: returns a fresh GameState.
import { stream, clamp } from "./rng.js";
import { CONFIG } from "./config.js";
import { makePlayer, talentDraw } from "./players.js";
import { projectWar, marketSalary, warFromOverall } from "./value.js";

/** @typedef {import("./types.js").GameState} GameState */
/** @typedef {import("./types.js").Team} Team */
/** @typedef {import("./types.js").Player} Player */

export const CLUBS = [
	{ id: "BAY", city: "Bayport", name: "Gulls", market: "large" },
	{ id: "CAN", city: "Canton Falls", name: "Millers", market: "small" },
	{ id: "DRL", city: "Dry Lake", name: "Prospectors", market: "small" },
	{ id: "ELM", city: "Elmhurst", name: "Owls", market: "mid" },
	{ id: "FOX", city: "Fox River", name: "Rapids", market: "mid" },
	{ id: "GRN", city: "Granite City", name: "Quarrymen", market: "small" },
	{ id: "HBR", city: "Harbor Point", name: "Lighthouse", market: "large" },
	{ id: "IRN", city: "Iron Valley", name: "Forge", market: "mid" },
	{ id: "KEY", city: "Keystone", name: "Barons", market: "large" },
	{ id: "LKS", city: "Lakeshore", name: "Pike", market: "mid" },
	{ id: "MSA", city: "Mesa Verde", name: "Scorpions", market: "mid" },
	{ id: "NPT", city: "Northport", name: "Mariners", market: "mid" },
	{ id: "PIN", city: "Pine Bluff", name: "Lumberjacks", market: "small" },
	{ id: "RDG", city: "Ridgeview", name: "Hawks", market: "mid" },
	{ id: "SVC", city: "Silver Creek", name: "Miners", market: "large" },
	{ id: "TMB", city: "Timber Bay", name: "Otters", market: "small" },
];

// Org template: [type, pos/role, count, level]
const MLB_TEMPLATE = [
	["H", "C", 2], ["H", "1B", 1], ["H", "2B", 1], ["H", "3B", 1], ["H", "SS", 2],
	["H", "LF", 1], ["H", "CF", 2], ["H", "RF", 1], ["H", "DH", 1], ["H", "2B", 1],
	["P", "SP", 6], ["P", "RP", 7],
];

/** Small markets run younger (more cheap pre-arb players), big markets older. */
const MARKET_AGE_SHIFT = { small: -1.6, mid: 0, large: 0.6 };
/** Starting payroll lands in this band of budget. */
const PAYROLL_TARGET = [0.87, 0.97];
const ARB_SHARE = [0.25, 0.4, 0.6];
/** Young free agents in the starting pool. */
const YOUNG_FA = 50;
/** Sd of a club's starting talent tilt (wins spread at the start). */
const TEAM_TILT_SD = 0.4;
/** Share of a club's MLB talent luck (projected WAR of its draws vs. its tilt) taken back from its non-stars. */
const TEAM_BALANCE = 1;
/** Farm talent tail: thinner than the MLB one (players.js TALENT_TAIL), since
 * every young ceiling also gets development swings on the way up. */
export const FARM_TAIL = [{ rate: 0.06, lift: 16, sd: 4 }];
const round50 = (x) => Math.round(x / 50) * 50;

/**
 * @param {string} seed
 * @param {string} userTeamId
 * @returns {GameState}
 */
export function generateLeague(seed, userTeamId) {
	const rng = stream(seed, "league");
	/** @type {GameState} */
	const state = {
		version: 1,
		seed,
		year: CONFIG.startYear,
		phase: "preseason",
		day: 0,
		userTeamId,
		teams: [],
		players: {},
		schedule: [],
		playoffs: null,
		draft: null,
		freeAgency: null,
		transactions: [],
		history: [],
		news: [],
		nextPlayerId: 1,
	};
	const newId = () => `p${state.nextPlayerId++}`;

	const add = (p, teamId, level) => {
		p.teamId = teamId;
		p.level = level;
		state.players[p.id] = p;
		return p;
	};

	// MLB talent for every club first, so each club's luck can be measured
	// against the league before anyone is created.
	const drafts = CLUBS.map((c) => {
		const teamTilt = rng.normal(0, TEAM_TILT_SD); // some clubs start better than others
		/** @type {{type:"H"|"P", slot:string, kind:"H"|"SP"|"RP", age:number, quality:number, base:number}[]} */
		const slots = [];
		for (const [type, slot, count] of MLB_TEMPLATE) {
			for (let i = 0; i < /** @type {number} */ (count); i++) {
				const age = Math.round(clamp(rng.normal(28.5 + MARKET_AGE_SHIFT[c.market], 3.5), 22, 38));
				const base = 50 + teamTilt + (i === 0 ? 2 : -3);
				const kind = type === "H" ? "H" : /** @type {"SP"|"RP"} */ (slot);
				slots.push({ type: /** @type {any} */ (type), slot: /** @type {string} */ (slot), kind, age, base, quality: talentDraw(rng, base, 4.5) });
			}
		}
		return slots;
	});
	// Stars land where they land, but a club's supporting cast pays for its luck:
	// everyone but the stars (10+ over base) shifts so the club's projected WAR
	// (convex in talent, so a star counts for more than his rating excess) moves
	// TEAM_BALANCE of the way from what it drew to its tilt plus the league-wide
	// average luck. Stars widen the player spread, not the win spread.
	const isStar = (v) => v.quality >= v.base + 10;
	const war = (slots, d, useBase = false) => slots.reduce((s, v) => s + warFromOverall(useBase ? v.base : v.quality - (isStar(v) ? 0 : d), v.kind), 0);
	const luck = drafts.map((slots) => war(slots, 0) - war(slots, 0, true));
	const avgLuck = luck.reduce((a, b) => a + b, 0) / luck.length;

	CLUBS.forEach((c, ci) => {
		/** @type {Team} */
		const team = {
			id: c.id, city: c.city, name: c.name, market: /** @type {any} */ (c.market),
			budget: CONFIG.budgetByMarket[c.market],
			scoutLevel: CONFIG.startingScoutLevel,
			record: { wins: 0, losses: 0, rs: 0, ra: 0 },
			lineup: [], rotation: [], rotationIndex: 0, deadMoney: [],
		};
		state.teams.push(team);
		const slots = drafts[ci];
		const target = war(slots, 0) - TEAM_BALANCE * (luck[ci] - avgLuck);
		let lo = -15, hi = 15;
		for (let it = 0; it < 30; it++) {
			const mid = (lo + hi) / 2;
			if (war(slots, mid) > target) lo = mid; else hi = mid;
		}
		const shift = (lo + hi) / 2;
		for (const v of slots) {
			const quality = clamp(v.quality - (isStar(v) ? 0 : shift), 30, 84);
			const readiness = v.age >= 27 ? 1 : clamp(0.78 + (v.age - 22) * 0.045, 0.6, 1);
			const p = makePlayer(rng, {
				id: newId(), age: v.age, type: v.type, quality, readiness,
				pos: v.type === "H" ? /** @type {any} */ (v.slot) : undefined,
				role: v.type === "P" ? /** @type {any} */ (v.slot) : undefined,
			});
			add(p, c.id, "MLB");
		}
		// Farm: 14 young players, mostly fringe, a couple of real prospects.
		for (let i = 0; i < CONFIG.farmMax; i++) {
			const age = rng.int(19, 25);
			const quality = clamp(talentDraw(rng, i < 2 ? 56 : 45, 7, FARM_TAIL), 30, 84);
			const readiness = clamp(0.45 + (age - 19) * 0.08, 0.4, 0.95);
			const p = makePlayer(rng, { id: newId(), age, type: rng.chance(0.5) ? "H" : "P", quality, readiness });
			add(p, c.id, "FARM");
		}
	});

	// Free-agent pool: leftover vets and fringe guys so there's someone to sign,
	// plus young org filler (the first offseason's farm refill, before any
	// undrafted free agents exist).
	for (let i = 0; i < 40; i++) {
		const age = rng.int(26, 36);
		const p = makePlayer(rng, { id: newId(), age, type: rng.chance(0.5) ? "H" : "P", quality: clamp(rng.normal(43, 5), 30, 60), readiness: 1 });
		add(p, null, null);
	}
	const yrng = stream(seed, "league", "young-fa"); // own stream: the rest of the league doesn't shift
	for (let i = 0; i < YOUNG_FA; i++) {
		const age = yrng.int(20, 24);
		const p = makePlayer(yrng, { id: newId(), age, type: yrng.chance(0.5) ? "H" : "P", quality: clamp(yrng.normal(47, 4), 30, 60), readiness: clamp(0.45 + (age - 19) * 0.08, 0.4, 0.95) });
		add(p, null, null);
	}

	// Service time.
	for (const p of Object.values(state.players)) {
		p.service = clamp(p.age - 23 + rng.int(-2, 1), 0, 15);
		if (p.level === "FARM") p.service = 0;
	}
	assignStartingContracts(state);
	return state;
}

/**
 * Starting contracts, fit to each club's budget. Pre-arb players earn the minimum;
 * arb players start from their arb share of market and veterans from roughly
 * market (value.js marketSalary of projected WAR, +/-15% for deals that aged well
 * or badly). Then every non-minimum salary is scaled by one factor so the payroll
 * (incl. scouting) lands at 87-97% of budget: the league's price level at the
 * start is a design choice, relative pay between players comes from value.js.
 * @param {GameState} state
 */
function assignStartingContracts(state) {
	const rng = stream(state.seed, "league", "contracts");
	for (const team of state.teams) {
		const roster = Object.values(state.players).filter((p) => p.teamId === team.id);
		let fixed = team.scoutLevel * CONFIG.scoutCostPerLevel;
		/** @type {{p: Player, raw: number}[]} */
		const paid = [];
		for (const p of roster) {
			const market = marketSalary(projectWar(p, 0));
			if (p.service < CONFIG.preArbYears) {
				p.contract = { salary: CONFIG.minSalary, years: 1, kind: "min", signedYear: state.year };
				fixed += CONFIG.minSalary;
			} else if (p.service < CONFIG.preArbYears + CONFIG.arbYears) {
				p.contract = { salary: CONFIG.minSalary, years: 1, kind: "arb", signedYear: state.year };
				paid.push({ p, raw: market * ARB_SHARE[p.service - CONFIG.preArbYears] });
			} else {
				const years = rng.int(1, Math.min(5, Math.max(1, 36 - p.age)));
				p.contract = { salary: CONFIG.minSalary, years, kind: "fa", signedYear: state.year };
				paid.push({ p, raw: market * rng.range(0.85, 1.15) });
			}
		}
		const target = team.budget * rng.range(PAYROLL_TARGET[0], PAYROLL_TARGET[1]);
		const rawSum = paid.reduce((s, v) => s + v.raw, 0);
		// One scale factor; salaries floor at the minimum, so correct a few times.
		let f = rawSum > 0 ? (target - fixed) / rawSum : 1;
		for (let pass = 0; pass < 4; pass++) {
			let total = fixed;
			for (const v of paid) {
				v.p.contract.salary = clamp(round50(v.raw * Math.max(0, f)), CONFIG.minSalary, CONFIG.maxSalary);
				total += v.p.contract.salary;
			}
			if (Math.abs(total - target) < team.budget * 0.02 || f <= 0) break;
			f *= (target - fixed) / Math.max(1, total - fixed);
		}
	}
}
