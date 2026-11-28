# Hot Stove: roadmap after v1

Roughly in priority order. Each needs v1 tuned and played first.

1. **Injuries.** Day-to-day and IL stints, an injury-proneness trait. This is what makes depth and deadline trades urgent.
2. **AI trade offers.** AI clubs come to you with proposals, especially at the deadline and in the offseason.
3. **AI-to-AI trades.** The league moves without you, and the transaction log shows the rumor mill.
4. **Farm system depth.** AAA/AA/A/rookie levels, options and service-time manipulation, minor-league stat lines, a development boost from playing time.
5. **Deeper drafting.** More rounds, high-school vs college picks with different signing bonuses and timelines, a bonus pool, scouting assignments by region, a mock-draft board.
6. **Owner and job security.** Owner goals by season; get fired, take a new job.
7. **Business side.** Ticket and concession prices, attendance by winning, market and price, stadium upgrades, revenue feeding the budget, TV deals.
8. **Manager decisions.** Manual lineups, depth charts, platoons, closer choice.
9. **Rule 5, waivers, international signings, 40-man protection.**
10. **Generated flavor via Cloudflare Workers AI** (open-weight models): scouting reports written from the fogged ranges, news headlines and trade rumors, player press quotes, end-of-season recaps. Needs a Worker route in front of the assets. Text only, never game logic, and the game must play fine when the route is down.
11. **Expansion to 30 teams** (config, once the AI is tuned).
