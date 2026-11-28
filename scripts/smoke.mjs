// Browser smoke test: one full season loop through the real UI, at 1920x1080 and 1366x768.
// Fails (exit 1) on any console error, page error, horizontal page overflow, or a step
// that doesn't land where it should.
//
// Usage: node scripts/smoke.mjs            (SHOTS=dir to save screenshots)
// Needs Playwright: a local/global `playwright` package, PLAYWRIGHT_PATH, or the mise install.
import { homedir } from "node:os";
import { mkdirSync, readdirSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { serve } from "./serve.mjs";

async function loadPlaywright() {
	const tries = [
		"playwright",
		process.env.PLAYWRIGHT_PATH,
		`${homedir()}/.local/share/mise/installs/playwright/latest/node_modules/playwright/index.mjs`,
	].filter(Boolean);
	for (const t of tries) {
		try {
			const mod = await import(t.startsWith("/") ? pathToFileURL(t).href : t);
			return mod.chromium ? mod : mod.default;
		} catch {}
	}
	throw new Error("Playwright not found. Install it (npm i -g playwright) or set PLAYWRIGHT_PATH to its index.mjs.");
}

const { chromium } = await loadPlaywright();

/** Launch Chromium; if Playwright's pinned build isn't downloaded, use the newest cached one. */
async function launch() {
	try {
		return await chromium.launch();
	} catch (e) {
		const dir = process.env.PLAYWRIGHT_BROWSERS_PATH || `${homedir()}/.cache/ms-playwright`;
		const candidates = (existsSync(dir) ? readdirSync(dir) : [])
			.map((d) => {
				const m = /^(chromium_headless_shell|chromium)-(\d+)$/.exec(d);
				if (!m) return null;
				const exe = m[1] === "chromium" ? `${dir}/${d}/chrome-linux64/chrome` : `${dir}/${d}/chrome-headless-shell-linux64/chrome-headless-shell`;
				return existsSync(exe) ? { exe, build: Number(m[2]) } : null;
			})
			.filter(Boolean)
			.sort((a, b) => b.build - a.build);
		if (!candidates.length) throw e;
		return chromium.launch({ executablePath: candidates[0].exe });
	}
}
const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const SIZES = [
	{ width: 1920, height: 1080 },
	{ width: 1366, height: 768 },
];

let failures = 0;
const browser = await launch();
try {
	for (const size of SIZES) {
		const label = `${size.width}x${size.height}`;
		try {
			await run(size, label);
			console.log(`ok   ${label}`);
		} catch (e) {
			failures++;
			console.error(`FAIL ${label}: ${e instanceof Error ? e.stack : e}`);
		}
	}
} finally {
	await browser.close();
	server.close();
}
process.exit(failures ? 1 : 0);

/** @param {{width:number, height:number}} size @param {string} label */
async function run(size, label) {
	const ctx = await browser.newContext({ viewport: size });
	const page = await ctx.newPage();
	const errors = [];
	page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
	page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
	page.on("dialog", (d) => { errors.push(`dialog opened: ${d.type()} ${d.message()}`); d.dismiss(); });
	page.setDefaultTimeout(20000);

	const step = async (name) => {
		if (errors.length) throw new Error(`errors before "${name}":\n${errors.join("\n")}`);
		const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
		if (over > 0) throw new Error(`horizontal page overflow of ${over}px at "${name}"`);
		if (shots) await page.screenshot({ path: `${shots}/${label}-${name}.png` });
	};
	const phase = () => page.locator("#tb-phase").innerText();
	const expectPhase = async (re, name) => {
		await page.waitForFunction((src) => new RegExp(src).test(document.querySelector("#tb-phase")?.textContent || ""), re.source);
		await step(name);
	};
	const tab = async (id) => {
		await page.click(`.tabs [data-screen="${id}"]`);
		await page.waitForSelector(`#screen-${id}`);
	};
	const fixRoster = async () => {
		if (await page.locator("#adv-autofill").count()) await page.click("#adv-autofill");
		if (await page.locator("#adv-autofill").count()) throw new Error("roster still has problems after auto-fill: " + (await page.locator("#adv-blockers").innerText()));
	};

	// 1. New game.
	await page.goto(base);
	await page.waitForSelector("#newgame");
	await step("landing");
	await page.click("#newgame");
	await page.waitForSelector("#start-game");
	await page.fill("#seed", "smoke-1");
	await page.locator("#seed").dispatchEvent("change");
	await page.click('input[name="club"][value="KEY"]');
	await step("newgame");
	await page.click("#start-game");
	await expectPhase(/Preseason/, "dashboard");

	// Look around every screen once (overflow + errors).
	for (const id of ["roster", "trade", "draft", "fa", "offseason", "league"]) {
		await tab(id);
		await step(`screen-${id}`);
	}
	for (const t of ["Teams", "Leaders", "Transactions", "History"]) {
		await page.click(`.league-tabs button:text-is("${t}")`);
		await step(`league-${t.toLowerCase()}`);
	}
	await tab("roster");
	await page.locator('[data-table="r-mlbh"] button.plink').first().click();
	await page.waitForSelector("#player-card");
	await step("player-card");
	await page.click("#player-card button.x");
	await page.locator('[data-table="r-mlbh"] button.dots').first().click();
	await page.waitForSelector("#pmenu");
	await step("player-menu");
	await page.keyboard.press("Escape");

	// 2. Start the season (auto-fill if needed) and sim to the deadline.
	await fixRoster();
	await page.click("#adv-start");
	await expectPhase(/Regular season/, "season-start");
	await page.click("#adv-week");
	await page.waitForSelector("#sim-report");
	await step("sim-week");
	await page.click("#adv-deadline");
	await page.waitForSelector("#sim-report");
	await expectPhase(/day 100\//, "deadline");

	// 3. A trade: ask what it would take for one of their mid players; else propose and take a counter.
	await tab("trade");
	let traded = false;
	const partners = await page.locator(".teampick .tm-btn").all();
	for (let i = 0; i < Math.min(5, partners.length) && !traded; i++) {
		await page.locator(".teampick .tm-btn").nth(i).click();
		const theirs = page.locator('[data-table="t-theirs"] input[type="checkbox"]');
		const n = await theirs.count();
		await theirs.nth(Math.min(n - 1, 12 + i)).check();
		await page.click("#trade-wwit");
		await page.waitForSelector("#trade-result");
		if (await page.locator("#trade-accept-wwit").count()) {
			await page.click("#trade-accept-wwit");
			await page.waitForSelector("#trade-result.ok");
			traded = true;
			break;
		}
		// Propose a straight swap; take the counter if one comes back.
		await page.locator('[data-table="t-mine"] input[type="checkbox"]').nth(10).check();
		await page.click("#trade-propose");
		await page.waitForSelector("#trade-result");
		if (await page.locator("#trade-result.ok").count()) traded = true;
		else if (await page.locator("#trade-accept-counter").count()) {
			await page.click("#trade-accept-counter");
			await page.waitForSelector("#trade-result");
			traded = (await page.locator("#trade-result.ok").count()) > 0;
		}
		if (!traded && (await page.locator(".trade-actions button:text-is('Clear')").isEnabled())) await page.click(".trade-actions button:text-is('Clear')");
	}
	await step("trade");
	if (!traded) console.log(`note ${label}: no trade landed; results rendered`);
	await fixRoster();

	// 4. Sim to the end, play the playoffs.
	await page.click("#adv-end");
	await expectPhase(/Playoffs/, "season-end");
	await page.click("#adv-playoffs");
	await expectPhase(/Draft/, "draft-start");

	// 5. Draft: make a pick by clicking, then sim the rest.
	await tab("draft");
	await page.waitForSelector("#draft-clock.me");
	await step("draft-board");
	await page.locator(".draft-btn").first().click();
	await page.waitForSelector("#flash.ok");
	if (!/You drafted/.test(await page.locator("#flash").innerText())) throw new Error("draft pick didn't land");
	await page.click("#adv-finishdraft");
	await expectPhase(/Offseason/, "offseason");
	await page.waitForSelector("#dev-report");
	await page.click('.off-tabs button:text-is("Contracts")');
	await step("offseason-contracts");

	// 6. Free agency: one offer, then run the rounds.
	await page.click("#adv-openfa");
	await expectPhase(/Free agency/, "fa-open");
	await tab("fa");
	// Cheapest asks first (header click sorts high-to-low, a second click flips it).
	await page.click('[data-table="fa-pool"] th:text-is("Ask")');
	await page.click('[data-table="fa-pool"] th:text-is("Ask")');
	const offers = page.locator('[data-table="fa-pool"] td.act button');
	let offered = false;
	for (const idx of [0, 1, 2, 5]) {
		if (idx >= (await offers.count())) break;
		await offers.nth(idx).click();
		await page.waitForSelector("#offer-box");
		await page.click("#offer-submit");
		await page.waitForTimeout(50);
		if (await page.locator("#flash.ok").count()) { offered = true; break; }
	}
	if (!offered) throw new Error("couldn't make a free-agent offer: " + (await page.locator(".offer-msg").innerText().catch(() => "?")));
	await step("fa-offer");
	for (let r = 0; r < 10 && (await page.locator("#adv-faround").count()); r++) await page.click("#adv-faround");
	await step("fa-done");
	await page.click("#adv-nextseason");
	await expectPhase(/Preseason/, "next-season");
	const year = await page.locator("#tb-year").innerText();
	if (year.trim() !== "2028") throw new Error(`expected 2028, got ${year}`);

	// 7. Reload: the save continues in the same year and phase.
	const before = { year, phase: await phase() };
	await page.reload();
	await page.waitForSelector("#continue");
	await page.click("#continue");
	await page.waitForSelector("#tb-phase");
	const after = { year: await page.locator("#tb-year").innerText(), phase: await phase() };
	if (before.year !== after.year || before.phase !== after.phase) throw new Error(`save didn't continue: ${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
	await step("reloaded");

	// 8. Export / import round trip.
	await page.click("#topbar .board-gear");
	await page.click("#export-show");
	const json = await page.locator("#export-text").inputValue();
	if (!json.startsWith("{")) throw new Error("export is not JSON");
	await step("export");
	await page.fill("#import-text", json);
	await page.click("#import-load");
	await page.waitForSelector("#flash.ok");
	if (!/Save imported: 2028, preseason/.test(await page.locator("#flash").innerText())) throw new Error("import flash missing");
	await step("imported");
	await ctx.close();
}
