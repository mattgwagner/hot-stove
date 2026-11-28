// @ts-check
// League-wide constants. Money is integer thousands of dollars ($K) everywhere.

export const CONFIG = {
	teams: 16,
	gamesPerOpponent: 10, // 15 opponents x 10 = 150-game season
	mlbRoster: 26,
	mlbMinPitchers: 12,
	mlbMaxPitchers: 14,
	farmMax: 14, // org cap = 40
	rotationSize: 5,
	tradeDeadlineFraction: 2 / 3, // fraction of the regular season played
	playoffTeams: 4,
	semiBestOf: 5,
	finalBestOf: 7,
	draftRounds: 5,
	draftClassSize: 110,
	startYear: 2027,

	// Contracts / control
	minSalary: 750, // $K
	maxSalary: 40000,
	preArbYears: 3, // service years 0-2 earn the minimum
	arbYears: 3, // service years 3-5 go to arbitration; 6+ = free agent when the deal ends
	maxContractYears: 8,
	freeAgencyRounds: 6,

	// Money
	dollarsPerWar: 4500, // $K of market salary per projected WAR above replacement; sized so league budgets can pay market (contracts.js priceLevel ~1)
	budgetByMarket: { small: 95000, mid: 135000, large: 185000 },
	startingScoutLevel: 2, // 0..4; each level narrows ranges
	scoutCostPerLevel: 2500, // $K/yr, counts against payroll budget

	ratingMin: 20,
	ratingMax: 80,
};

export const POSITIONS = /** @type {const} */ (["C", "1B", "2B", "3B", "SS", "LF", "CF", "RF", "DH"]);

/** Defensive difficulty: higher = premium position. Used for WAR positional adjustment and lineup fit. */
export const POS_DIFFICULTY = { C: 1.0, SS: 0.9, CF: 0.8, "2B": 0.65, "3B": 0.6, RF: 0.4, LF: 0.3, "1B": 0.15, DH: 0 };
