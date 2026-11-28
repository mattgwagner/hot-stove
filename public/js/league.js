// @ts-check
// New-league generation: 16 fictional clubs, 40-man orgs (26 MLB + farm), a
// free-agent pool, and starting contracts. Pure: returns a fresh GameState.
import { stream, clamp } from "./rng.js";
import { CONFIG } from "./config.js";
import { makePlayer } from "./players.js";
import { projectWar, marketSalary } from "./value.js";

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

	for (const c of CLUBS) {
		/** @type {Team} */
		const team = {
			id: c.id, city: c.city, name: c.name, market: /** @type {any} */ (c.market),
			budget: CONFIG.budgetByMarket[c.market],
			scoutLevel: CONFIG.startingScoutLevel,
			record: { wins: 0, losses: 0, rs: 0, ra: 0 },
			lineup: [], rotation: [], rotationIndex: 0, deadMoney: [],
		};
		state.teams.push(team);
		const teamTilt = rng.normal(0, 0.75); // some clubs start better than others
		for (const [type, slot, count] of MLB_TEMPLATE) {
			for (let i = 0; i < /** @type {number} */ (count); i++) {
				const age = Math.round(clamp(rng.normal(28.5 + MARKET_AGE_SHIFT[c.market], 3.5), 22, 38));
				const quality = clamp(rng.normal(50 + teamTilt + (i === 0 ? 2 : -3), 4.5), 30, 78);
				const readiness = age >= 27 ? 1 : clamp(0.78 + (age - 22) * 0.045, 0.6, 1);
				const p = makePlayer(rng, {
					id: newId(), age, type: /** @type {any} */ (type), quality, readiness,
					pos: type === "H" ? /** @type {any} */ (slot) : undefined,
					role: type === "P" ? /** @type {any} */ (slot) : undefined,
				});
				add(p, c.id, "MLB");
			}
		}
		// Farm: 14 young players, mostly fringe, a couple of real prospects.
		for (let i = 0; i < CONFIG.farmMax; i++) {
			const age = rng.int(19, 25);
			const quality = clamp(rng.normal(i < 2 ? 56 : 45, 7), 30, 78);
			const readiness = clamp(0.45 + (age - 19) * 0.08, 0.4, 0.95);
			const p = makePlayer(rng, { id: newId(), age, type: rng.chance(0.5) ? "H" : "P", quality, readiness });
			add(p, c.id, "FARM");
		}
	}

	// Free-agent pool: leftover vets and fringe guys so there's someone to sign.
	for (let i = 0; i < 40; i++) {
		const age = rng.int(26, 36);
		const p = makePlayer(rng, { id: newId(), age, type: rng.chance(0.5) ? "H" : "P", quality: clamp(rng.normal(43, 5), 30, 60), readiness: 1 });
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
