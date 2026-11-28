// Browser smoke test: one full season loop through the real UI. Desktop at 1920x1080,
// 1366x768 and 1024x768 (mouse clicks; 1024 gets the compact layout), then touch-emulated runs (taps) on a phone (390x844) and an
// iPad in portrait (820x1180) and landscape (1180x820).
// Fails (exit 1) on any console error, page error, horizontal page overflow, a step that
// doesn't land where it should, and, in touch runs, any visible control under 44x44 CSS px.
//
// Usage: node scripts/smoke.mjs            (SHOTS=dir to save screenshots, FULL=1 for full-page ones,
//                                           ONLY=390x844 to run one size)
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
	{ width: 1024, height: 768 },
	{ width: 390, height: 844, touch: true },
	{ width: 820, height: 1180, touch: true },
	{ width: 1180, height: 820, touch: true },
].filter((s) => !process.env.ONLY || process.env.ONLY === `${s.width}x${s.height}`);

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

/** @param {{width:number, height:number, touch?:boolean}} size @param {string} label */
async function run(size, label) {
	const touch = !!size.touch;
	const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, ...(touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}) });
	const page = await ctx.newPage();
	const errors = [];
	page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
	page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
	page.on("dialog", (d) => { errors.push(`dialog opened: ${d.type()} ${d.message()}`); d.dismiss(); });
	page.setDefaultTimeout(20000);

	// Touch runs tap; desktop runs click.
	const press = (sel) => (touch ? page.tap(sel) : page.click(sel));
	const pressL = (loc) => (touch ? loc.tap() : loc.click());
	const step = async (name) => {
		if (errors.length) throw new Error(`errors before "${name}":\n${errors.join("\n")}`);
		const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
		if (over > 0) throw new Error(`horizontal page overflow of ${over}px at "${name}"`);
		if (touch) {
			const small = await page.evaluate(smallTargets);
			if (small.length) throw new Error(`touch targets under 44x44 at "${name}":\n  ${small.join("\n  ")}`);
		}
		if (shots) await page.screenshot({ path: `${shots}/${label}-${name}.png`, fullPage: !!process.env.FULL });
	};
	const phase = () => page.locator("#tb-phase").innerText();
	const expectPhase = async (re, name) => {
		await page.waitForFunction((src) => new RegExp(src).test(document.querySelector("#tb-phase")?.textContent || ""), re.source);
		await step(name);
	};
	const tab = async (id) => {
		await press(`.tabs [data-screen="${id}"]`);
		await page.waitForSelector(`#screen-${id}`);
	};
	const fixRoster = async () => {
		if (await page.locator("#adv-autofill").count()) await press("#adv-autofill");
		if (await page.locator("#adv-autofill").count()) throw new Error("roster still has problems after auto-fill: " + (await page.locator("#adv-blockers").innerText()));
	};

	// 1. New game.
	await page.goto(base);
	await page.waitForSelector("#newgame");
	await step("landing");
	await press("#newgame");
	await page.waitForSelector("#start-game");
	await page.fill("#seed", "smoke-1");
	await page.locator("#seed").dispatchEvent("change");
	if (touch) {
		// Tapping anywhere on the club's row picks it.
		await page.locator('[data-table="newgame"] tbody tr', { has: page.locator('input[value="KEY"]') }).locator("td").nth(2).tap();
		if (!(await page.locator('input[name="club"][value="KEY"]').isChecked())) throw new Error("tapping a club row didn't pick it");
	} else await page.click('input[name="club"][value="KEY"]');
	await step("newgame");
	await press("#start-game");
	await expectPhase(/Preseason/, "dashboard");

	// Look around every screen once (overflow + errors).
	for (const id of ["roster", "trade", "draft", "fa", "offseason", "league"]) {
		await tab(id);
		await step(`screen-${id}`);
	}
	for (const t of ["Teams", "Leaders", "Transactions", "History"]) {
		await press(`.league-tabs button:text-is("${t}")`);
		await step(`league-${t.toLowerCase()}`);
	}
	await tab("roster");
	await pressL(page.locator('[data-table="r-mlbh"] button.plink').first());
	await page.waitForSelector("#player-card");
	await step("player-card");
	await press("#player-card button.x");
	await pressL(page.locator('[data-table="r-mlbh"] button.dots').first());
	await page.waitForSelector("#pmenu");
	await step("player-menu");
	if (touch) {
		// A bottom sheet: tapping the scrim above it closes it.
		await page.tap(".scrim", { position: { x: 20, y: 20 } });
		await page.waitForSelector("#pmenu", { state: "detached" });
	} else await page.keyboard.press("Escape");

	// 2. A roster swap: with a full MLB roster, call up a farm player for someone.
	await fixRoster();
	await swapImpl(page, press, pressL);
	await step("roster-swap");

	// 3. Start the season and sim to the deadline.
	await fixRoster();
	await press("#adv-start");
	await expectPhase(/Regular season/, "season-start");
	await press("#adv-week");
	await page.waitForSelector("#sim-report");
	await step("sim-week");
	await tab("dash");
	await step("dashboard-season");
	await press("#adv-deadline");
	await page.waitForSelector("#sim-report");
	await expectPhase(/day 100\//, "deadline");

	// 4. A trade: ask what it would take for one of their mid players; else propose and take a counter.
	// On a phone it's two steps: their players first, then yours.
	await tab("trade");
	const phone = await page.evaluate(() => document.documentElement.classList.contains("phone"));
	/** Pick a player on one side; touch runs tap the row (or card) itself, not the checkbox. */
	const pick = async (side, n) => {
		const boxes = page.locator(`[data-table="${side}"] input[type="checkbox"]`);
		const i = Math.min((await boxes.count()) - 1, n);
		if (touch) {
			const row = page.locator(`[data-table="${side}"] ${phone ? "li.card" : "tbody tr"}`).nth(i);
			await (phone ? row.locator(".card-meta") : row.locator("td").nth(2)).tap();
			if (!(await boxes.nth(i).isChecked())) throw new Error(`tapping a ${side} row didn't pick the player`);
		} else await boxes.nth(i).check();
	};
	let traded = false;
	const partners = await page.locator(".teampick .tm-btn").all();
	for (let i = 0; i < Math.min(5, partners.length) && !traded; i++) {
		await pressL(page.locator(".teampick .tm-btn").nth(i));
		if (phone && (await page.locator('[data-step="get"]:not(.on)').count())) await press('[data-step="get"]');
		await pick("t-theirs", 12 + i);
		if (i === 0) await step("trade-pick");
		await press("#trade-wwit");
		await page.waitForSelector("#trade-result");
		if (await page.locator("#trade-accept-wwit").count()) {
			await press("#trade-accept-wwit");
			await page.waitForSelector("#trade-result.ok");
			traded = true;
			break;
		}
		// Propose a straight swap; take the counter if one comes back.
		if (phone) await press("#trade-next");
		await pick("t-mine", 10);
		if (i === 0) await step("trade-give");
		await press("#trade-propose");
		await page.waitForSelector("#trade-result");
		if (await page.locator("#trade-result.ok").count()) traded = true;
		else if (await page.locator("#trade-accept-counter").count()) {
			await press("#trade-accept-counter");
			await page.waitForSelector("#trade-result");
			traded = (await page.locator("#trade-result.ok").count()) > 0;
		}
		if (!traded && (await page.locator("#trade-clear").isEnabled())) await press("#trade-clear");
	}
	await step("trade");
	if (!traded) console.log(`note ${label}: no trade landed; results rendered`);
	await fixRoster();

	// 5. Sim to the end, play the playoffs.
	await press("#adv-end");
	await expectPhase(/Playoffs/, "season-end");
	await press("#adv-playoffs");
	await expectPhase(/Draft/, "draft-start");

	// 6. Draft: make a pick, then sim the rest.
	await tab("draft");
	await page.waitForSelector("#draft-clock.me");
	await step("draft-board");
	await pressL(page.locator(".draft-btn").first());
	await page.waitForSelector("#flash.ok");
	if (!/You drafted/.test(await page.locator("#flash").innerText())) throw new Error("draft pick didn't land");
	await press("#adv-finishdraft");
	await expectPhase(/Offseason/, "offseason");
	await page.waitForSelector("#dev-report");
	await press('.off-tabs button:text-is("Contracts")');
	await step("offseason-contracts");

	// 7. Free agency: one offer, then run the rounds.
	await press("#adv-openfa");
	await expectPhase(/Free agency/, "fa-open");
	await tab("fa");
	// Cheapest asks first (header click sorts high-to-low, a second click flips it; phones use the sort picker).
	if (await page.locator('[data-sort="fa-pool"]').count()) {
		await page.selectOption('[data-sort="fa-pool"]', "ask");
		await press('[data-table="fa-pool"] .sortdir');
	} else {
		await press('[data-table="fa-pool"] th:text-is("Ask")');
		await press('[data-table="fa-pool"] th:text-is("Ask")');
	}
	const offers = page.locator('[data-table="fa-pool"] [data-act="offer"]');
	let offered = false;
	for (const idx of [0, 1, 2, 5]) {
		if (idx >= (await offers.count())) break;
		await pressL(offers.nth(idx));
		await page.waitForSelector("#offer-box");
		if (idx === 0) await step("fa-offerbox");
		await press("#offer-submit");
		await page.waitForTimeout(50);
		if (await page.locator("#flash.ok").count()) { offered = true; break; }
	}
	if (!offered) throw new Error("couldn't make a free-agent offer: " + (await page.locator(".offer-msg").innerText().catch(() => "?")));
	await step("fa-offer");
	for (let r = 0; r < 10 && (await page.locator("#adv-faround").count()); r++) await press("#adv-faround");
	await step("fa-done");
	await press("#adv-nextseason");
	await expectPhase(/Preseason/, "next-season");
	const year = await page.locator("#tb-year").innerText();
	if (year.trim() !== "2028") throw new Error(`expected 2028, got ${year}`);

	// 8. Reload: the save continues in the same year and phase.
	const before = { year, phase: await phase() };
	await page.reload();
	await page.waitForSelector("#continue");
	await press("#continue");
	await page.waitForSelector("#tb-phase");
	const after = { year: await page.locator("#tb-year").innerText(), phase: await phase() };
	if (before.year !== after.year || before.phase !== after.phase) throw new Error(`save didn't continue: ${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
	await step("reloaded");

	// 9. Export / import round trip.
	await press("#topbar .board-gear");
	await press("#export-show");
	const json = await page.locator("#export-text").inputValue();
	if (!json.startsWith("{")) throw new Error("export is not JSON");
	await step("export");
	await page.fill("#import-text", json);
	await press("#import-load");
	await page.waitForSelector("#flash.ok");
	if (!/Save imported: 2028, preseason/.test(await page.locator("#flash").innerText())) throw new Error("import flash missing");
	await step("imported");
	await ctx.close();
}

/** Roster: open ⋯ on a farm player and use "Call up for…" (or "Promote to MLB" if there's room). */
async function swapImpl(page, press, pressL) {
	for (const id of ["r-farmh", "r-farmp"]) {
		const dots = page.locator(`[data-table="${id}"] button.dots`);
		if (!(await dots.count())) continue;
		await pressL(dots.first());
		await page.waitForSelector("#pmenu");
		const callup = page.locator('#pmenu [role="menuitem"]:text-is("Call up for…")');
		if (await callup.count()) {
			await pressL(callup);
			await page.waitForSelector("#pmenu .swaplist");
			await pressL(page.locator("#pmenu .swaplist button").first());
		} else await pressL(page.locator('#pmenu [role="menuitem"]:text-is("Promote to MLB")'));
		await page.waitForSelector("#flash.ok");
		if (!/called up/.test(await page.locator("#flash").innerText())) throw new Error("call-up didn't land");
		return;
	}
	throw new Error("no farm players to call up");
}

/**
 * Visible controls smaller than 44x44 CSS px (runs in the page). A checkbox or radio
 * counts by its label's box; inline links inside sentences are exempt (WCAG 2.5.5).
 */
function smallTargets() {
	const out = [];
	const sel = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="menuitem"], th.sortable';
	for (const el of document.querySelectorAll(sel)) {
		let t = el;
		if (el.matches('input[type="checkbox"], input[type="radio"]')) t = el.closest("label") || el;
		const cs = getComputedStyle(t);
		if (cs.visibility === "hidden") continue;
		// Player names inside a sentence stay inline text links (see style.css).
		if (t.matches("button.plink") && t.closest("p, .news li, .counter li, .problems li, .callout li")) continue;
		const r = t.getBoundingClientRect();
		if (!r.width && !r.height) continue;
		if (r.width < 43.5 || r.height < 43.5) {
			const name = (t.getAttribute("aria-label") || t.textContent || t.id || "").trim().slice(0, 40);
			out.push(`${t.parentElement?.tagName.toLowerCase()}.${t.parentElement?.className} > ${t.tagName.toLowerCase()}${t.id ? "#" + t.id : ""}.${[...t.classList].join(".")} "${name}" ${Math.round(r.width)}x${Math.round(r.height)}`);
		}
	}
	return out.slice(0, 12);
}
