// @ts-check
// New-league generation: 16 fictional clubs, 40-man orgs (26 MLB + farm), a
// free-agent pool, and starting contracts. Pure: returns a fresh GameState.
import { stream, clamp } from "./rng.js";
import { CONFIG } from "./config.js";
import { makePlayer } from "./players.js";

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

/**
 * Salary for a veteran contract at league creation, from overall and age.
 * Placeholder curve; value.js owns market pricing once the game runs.
 */
function startingSalary(ovr, service) {
	if (service < CONFIG.preArbYears) return CONFIG.minSalary;
	const war = Math.max(0, (ovr - 42) / 5);
	const market = war * CONFIG.dollarsPerWar;
	const arbShare = service < CONFIG.preArbYears + CONFIG.arbYears ? [0.25, 0.4, 0.6][service - CONFIG.preArbYears] : 0.9;
	return Math.round(clamp(market * arbShare, CONFIG.minSalary, CONFIG.maxSalary) / 50) * 50;
}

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
		const teamTilt = rng.normal(0, 2.5); // some clubs start better than others
		for (const [type, slot, count] of MLB_TEMPLATE) {
			for (let i = 0; i < /** @type {number} */ (count); i++) {
				const age = Math.round(clamp(rng.normal(28.5, 3.5), 22, 38));
				const quality = clamp(rng.normal(50 + teamTilt + (i === 0 ? 2 : -3), 6), 30, 78);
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

	// Service time and contracts.
	for (const p of Object.values(state.players)) {
		p.service = clamp(p.age - 23 + rng.int(-2, 1), 0, 15);
		if (p.level === "FARM") p.service = 0;
		if (!p.teamId) continue;
		const ovrNow = (() => {
			const r = /** @type {any} */ (p.ratings);
			return p.type === "H" ? (r.contact + r.power + r.eye + r.speed + r.defense) / 5 : (r.stuff + r.control) / 2;
		})();
		const salary = startingSalary(ovrNow, p.service);
		const kind = p.service < CONFIG.preArbYears ? "min" : p.service < CONFIG.preArbYears + CONFIG.arbYears ? "arb" : "fa";
		const years = kind === "fa" ? rng.int(1, Math.min(6, Math.max(1, 36 - p.age))) : 1;
		p.contract = { salary, years, kind, signedYear: state.year };
	}
	return state;
}
