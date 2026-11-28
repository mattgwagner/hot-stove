// @ts-check
// Shared data model. This file is the contract between modules: change a shape
// here first, then every consumer. The whole GameState is plain JSON (no class
// instances, no Maps) so it saves to localStorage / exports as-is.

/**
 * 20-80 scouting scale. 50 = MLB average regular, 80 = best in the league, 20 = can't play.
 * @typedef {object} HitterRatings
 * @property {number} contact  avoids strikeouts, raises BABIP/singles
 * @property {number} power    extra bases, home runs
 * @property {number} eye      walks, fewer chases
 * @property {number} speed    steals, infield hits, extra bases on hits
 * @property {number} defense  fielding at their primary position
 */

/**
 * @typedef {object} PitcherRatings
 * @property {number} stuff    strikeouts, weak contact
 * @property {number} control  fewer walks
 * @property {number} stamina  innings per start; 20-40 = reliever only
 */

/** @typedef {"C"|"1B"|"2B"|"3B"|"SS"|"LF"|"CF"|"RF"|"DH"} Position */
/** @typedef {"SP"|"RP"} PitcherRole */

/**
 * @typedef {object} Contract
 * @property {number} salary     $K per year
 * @property {number} years      years remaining INCLUDING the current season
 * @property {"min"|"arb"|"fa"|"ext"} kind   min = pre-arb, arb = 1-yr arb deal, fa = signed in FA, ext = extension
 * @property {number} signedYear   the season the deal starts (offseason signings carry next year's number)
 * @property {number} [prevSalary]  arb deals only: salary of the prior contract (arb raise = salary - prevSalary)
 */

/**
 * Batting line for one season (counting stats only; rates are derived in stats.js).
 * @typedef {object} BatLine
 * @property {number} g
 * @property {number} pa
 * @property {number} ab
 * @property {number} h
 * @property {number} d   doubles
 * @property {number} t   triples
 * @property {number} hr
 * @property {number} bb
 * @property {number} so
 * @property {number} r
 * @property {number} rbi
 * @property {number} sb
 * @property {number} cs
 */

/**
 * @typedef {object} PitLine
 * @property {number} g
 * @property {number} gs
 * @property {number} outs   innings pitched x 3
 * @property {number} h
 * @property {number} er
 * @property {number} r
 * @property {number} bb
 * @property {number} so
 * @property {number} hr
 * @property {number} w
 * @property {number} l
 * @property {number} sv
 * @property {number} bf    batters faced
 */

/**
 * @typedef {object} SeasonStats
 * @property {string} teamId  team they played for (one SeasonStats entry per team per year)
 * @property {BatLine} [bat]
 * @property {PitLine} [pit]
 * @property {number} [war]   computed at season end
 */

/**
 * @typedef {object} Player
 * @property {string} id
 * @property {string} first
 * @property {string} last
 * @property {number} age             age during the current season
 * @property {"H"|"P"} type
 * @property {Position} [pos]         hitters only: primary position
 * @property {PitcherRole} [role]     pitchers only
 * @property {HitterRatings|PitcherRatings} ratings    TRUE current ratings (hidden from UI except via scouting view)
 * @property {HitterRatings|PitcherRatings} potential  TRUE ceiling ratings at peak
 * @property {number} peakAge         typically 26-30
 * @property {number} volatility      0.5-2.0; how wildly development swings year to year (busts/breakouts)
 * @property {string|null} teamId
 * @property {"MLB"|"FARM"|null} level   null = free agent / draft prospect / retired
 * @property {Contract|null} contract
 * @property {number} service         MLB service years accrued (integer)
 * @property {{year:number, round:number, pick:number, teamId:string}|null} drafted
 * @property {Object<string, SeasonStats[]>} stats   year -> one entry per team played for that year
 * @property {boolean} retired
 * @property {boolean} [prospect]     true while in an undrafted draft class
 */

/**
 * @typedef {object} Team
 * @property {string} id         3-letter code
 * @property {string} city
 * @property {string} name
 * @property {"small"|"mid"|"large"} market
 * @property {number} budget     payroll budget $K for the current season
 * @property {number} scoutLevel 0..4 (only meaningful for the user's team; AI teams see true ratings with noise in value.js)
 * @property {{wins:number, losses:number, rs:number, ra:number}} record   current season
 * @property {string[]} lineup   auto-managed; player ids, batting order 1-9
 * @property {string[]} rotation auto-managed; SP ids
 * @property {number} rotationIndex
 * @property {Position[]} [lineupPos]  auto-managed; defensive position for each lineup slot (parallel to `lineup`)
 * @property {Object<string, {day:number, pitches:number, streak:number}>} [pitcherLog]  sim.js bullpen fatigue: last day pitched, pitches that day, consecutive days
 * @property {{playerId:string, salary:number, years:number}[]} deadMoney  released players still being paid
 */

/**
 * @typedef {object} Game
 * @property {number} day
 * @property {string} home
 * @property {string} away
 * @property {{home:number, away:number}|null} score
 */

/**
 * @typedef {object} Transaction
 * @property {number} year
 * @property {string} phase
 * @property {"trade"|"sign"|"release"|"draft"|"extend"|"arb"|"nontender"|"retire"|"promote"|"demote"} kind
 * @property {string} text
 * @property {string[]} teams
 * @property {string[]} players
 */

/**
 * @typedef {object} SeasonHistory
 * @property {number} year
 * @property {{teamId:string, wins:number, losses:number}[]} standings
 * @property {string} champion
 * @property {string} runnerUp
 * @property {{mvp:string|null, cy:string|null, roy:string|null}} awards   player ids (null when nobody qualifies)
 */

/**
 * Phase order for one year:
 *   "preseason" -> "regular" -> "playoffs" -> "draft" -> "offseason" (aging, arb, re-sign) -> "freeagency" -> "preseason" (next year)
 * @typedef {"preseason"|"regular"|"playoffs"|"draft"|"offseason"|"freeagency"} Phase
 */

/**
 * @typedef {object} GameState
 * @property {number} version
 * @property {string} seed
 * @property {number} year
 * @property {Phase} phase
 * @property {number} day                 regular-season day index (0-based)
 * @property {string} userTeamId
 * @property {Team[]} teams
 * @property {Object<string, Player>} players   includes free agents, prospects, retired
 * @property {Game[]} schedule            current season
 * @property {any} playoffs               owned by sim.js
 * @property {any} draft                  owned by draft.js (order, picks made, current pick)
 * @property {any} freeAgency             owned by contracts.js (round, offers)
 * @property {Transaction[]} transactions
 * @property {SeasonHistory[]} history
 * @property {string[]} news              newest first, short lines
 * @property {number} nextPlayerId
 * @property {any} [lastSim]     game.js: what happened in the last sim chunk (user record delta, streak, games, news, transactions, offers = ids of new trade offers)
 * @property {any} [devReport]   game.js: last offseason's development report for the user's org
 * @property {{window:string, counts:Object<string, number>}} [tradeTalks]  owned by trade.js: trade-probe fatigue for the current day (window = "year|phase|day")
 * @property {string[]} [tradeBlock]     user's players on the trade block (AI clubs make offers for them); missing in old saves = []
 * @property {TradeOffer[]} [tradeOffers]  owned by trade.js: open offers from AI clubs to the user
 */

/**
 * An AI club's standing offer to the user (trade.js generateOffers).
 * @typedef {object} TradeOffer
 * @property {string} id
 * @property {string} fromTeam   the AI club making the offer
 * @property {string[]} give     the user's players it wants
 * @property {string[]} get      its players the user would receive
 * @property {string[]} [userReleases]  suggested cuts when the user would end over 40
 * @property {{year:number, phase:Phase, day:number}} made
 * @property {number|null} expiresDay   last regular-season day it stands (in season), else null
 * @property {Phase|null} expiresPhase  in the offseason: it stands only while the phase is this one
 * @property {string} note       "Bayport called about Quinn Rhodes"
 * @property {boolean} unsolicited  for a player who wasn't on the block
 */

export {};
