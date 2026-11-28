# Hot Stove: v1 design

You're the general manager of one club in a 16-team fictional league. You draft, develop, sign, trade and pay players, then watch the seasons play out. There's no play-by-play: the fun is the front office. The game only pays off over several seasons, when draft picks grow up or bust and contracts start to hurt. v1 is the full multi-season loop with thin features, not a deep single season.

Desktop browser, single player, dense spreadsheet-style tables.

## The yearly loop

```
preseason -> regular season (trade deadline at 2/3) -> playoffs -> draft -> offseason -> free agency -> preseason (next year)
```

| Phase | What happens | User actions |
|---|---|---|
| preseason | AI clubs fill legal rosters; budgets set | trades, sign leftover FAs, set MLB/farm, release |
| regular | sim 1 day / 1 week / 1 month / to the deadline / to the end | trades (until deadline), promote/demote, release, sign FAs |
| playoffs | top 4 by record: semis best of 5 (1v4, 2v3), final best of 7 | watch |
| draft | 5 rounds, reverse order of the standings; the class was visible all season | pick when on the clock, or auto-pick |
| offseason | aging + development + retirement; service time +1; contracts tick down; arbitration salaries set; extensions and non-tenders | extend, non-tender, trade, release |
| freeagency | 6 bidding rounds; AI clubs bid against you | offer years + $ |

## Rules

- **Rosters:** 26 on the MLB roster (12–14 pitchers), up to 14 on the farm (40-man org). Moving between MLB and farm is free (no options in v1). Lineup, batting order and rotation are set automatically from the MLB roster.
- **Ratings:** 20–80 scouting scale. Hitters: contact, power, eye, speed, defense, plus a primary position. Pitchers: stuff, control, stamina, plus SP/RP role. Each player has hidden true current ratings, a hidden true potential, a peak age and a volatility.
- **Scouting fog:** the user sees ratings as ranges, not numbers, for draft prospects and for the potential of anyone not in their org. Current ratings of MLB players are visible: they have stat lines anyway. A scouting budget (levels 0–4, paid out of the payroll budget) narrows the ranges. The ranges are deterministic per player and level, so they don't jitter on reload. AI clubs value players from true ratings plus noise.
- **Contracts:** money is integer $K. Service years 0–2 earn the minimum ($750K). Years 3–5 go to arbitration: a 1-year salary from a formula keyed to projected value (about 25/40/60% of market). Year 6 and later means free agent when the deal ends. Extensions are available any time on a player with team control. Released players stay on the books as dead money.
- **Budget:** each club has a payroll budget set by market size (small/mid/large), nudged by last season's wins and playoff run. Dead money and scouting count against it. You can't sign or trade into a payroll over budget. Arbitration raises can push you over; then you have to shed salary before signing anyone.
- **Free agency:** each round, every free agent takes the best offer in front of them by their own utility (present value of money, with a small bump for a winning club), or waits if no offer clears their asking price. Asking prices fall each round. AI clubs bid by need, budget room and value.
- **Trades:** any mix of players, in-season up to the deadline and all offseason. The AI accepts when the surplus value it receives beats what it gives up by a margin, adjusted for need and contention status (a contender values current WAR, a rebuilder values youth and cheap control). On a no, it counters with what it would want, usually asking for one more piece from you, or names what it would take.
- **Season sim:** each plate appearance is simulated with log5 odds from batter and pitcher ratings (K, BB, HBP-as-BB, 1B, 2B, 3B, HR, out in play), with simple baserunning and steals from speed. A starter goes until stamina or the damage runs out, then the bullpen. 150 games (10 against each opponent).
- **Development:** players move toward their potential until their peak age, then decline. Yearly change = trend + noise scaled by volatility, so prospects can bust or break out. Retirement comes from age plus a bad overall.
- **Awards:** MVP, Cy Young and Rookie of the Year by WAR each season. History keeps standings, champions and awards.
- **Save:** autosave to localStorage, plus JSON export/import. The whole GameState is plain JSON.

## Acceptance gates (`npm run check`)

1. **Stats look real** (`npm run balance`): over 5 seeds × 3 simulated seasons the league lands in range: batting average .240–.265, OBP .305–.335, runs per team per game 4.1–4.9, ERA 3.8–4.6, HR leader 32–55, K% 19–25%, BB% 7.5–9.5%. A 60-overall regular clearly out-produces a 45. Team wins spread from about 60 to 100.
2. **The trade AI can't be fleeced** (`npm run exploit`): bots run the classic exploits for 10 simulated seasons (2-for-1 quantity for quality, dumping bad contracts, flipping prospects at peak hype, salary dumps on rebuilders, repeated small overpays). An exploiting user must not end with clearly more total surplus value or WAR than a do-nothing user.
3. **The economy holds** over 10 simulated seasons: no club over budget at season start except by arbitration; the FA pool clears; roster sizes are always legal; no player on two teams; the age distribution stays stable (no league full of 40-year-olds or 22-year-olds).
4. **Unit tests** (`npm test`) and **typecheck** (`npm run typecheck`, JSDoc + checkJs).
5. **Browser smoke** (`npm run smoke`, Playwright): start a new game, sim to the deadline, make a trade, sim to the end, run the draft, go through the offseason and FA into year 2, reload and keep the save, export/import, at 1920×1080 and 1366×768.

## Module map (`public/js/`)

All engine modules are pure ES modules with no DOM, imported by both the UI and the node scripts. RNG is counter-based (`rng.js` `stream(seed, ...tags)`): key every draw by seed, year, day and purpose, and never draw a variable number of times based on user actions.

| File | Owns |
|---|---|
| `types.js` | the data model (JSDoc typedefs). Change shapes here first. |
| `config.js` | league constants |
| `rng.js` | seeded RNG |
| `players.js` | player creation, overall rating, names |
| `league.js` | new-league generation, starting contracts |
| `sim.js` | schedule, auto lineup and rotation, game sim, standings, playoffs |
| `stats.js` | rate stats (AVG/OBP/SLG/OPS/ERA/WHIP/FIP), WAR, awards |
| `develop.js` | aging, development, retirement |
| `contracts.js` | payroll, budgets, arbitration, extensions, release and dead money, free agency, AI roster fill |
| `draft.js` | draft class, scouting view (fog), draft order, AI picks |
| `value.js` | projected WAR, market salary, surplus value |
| `trade.js` | trade evaluation, counters, AI contention status |
| `game.js` | the phase state machine that ties everything together; save/load |
| `ui/*.js`, `index.html`, `style.css` | the interface |

## Out of scope for v1

See `docs/ROADMAP.md`.
