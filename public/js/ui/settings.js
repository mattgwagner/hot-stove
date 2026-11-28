// @ts-check
// Settings panel: export (copyable JSON), import (paste), new game with an inline confirm.
import * as G from "../game.js";
import { h } from "./dom.js";
import { app, ui, scratch, flash } from "./store.js";
import { forgetSaved } from "./newgame.js";

export function settingsPanel() {
	const sc = scratch("settings");
	const state = app.state;
	const close = () => ui(() => { app.panel = null; sc.exported = false; sc.confirmNew = false; sc.msg = null; });
	return h(
		"aside",
		{ class: "panel narrow", role: "dialog", "aria-label": "Settings", id: "settings" },
		h("header", { class: "panel-head" }, h("h2", null, "Settings"), h("button", { type: "button", class: "x", "aria-label": "Close", onclick: close }, "×")),
		h(
			"div",
			{ class: "panel-body" },
			state ? h("p", { class: "dim small" }, `Autosaves to this browser after every move. Seed: ${state.seed}.`) : null,
			state
				? h("section", { class: "set" },
						h("h3", null, "Export save"),
						sc.exported
							? h("div", null,
									h("textarea", { id: "export-text", rows: 6, readonly: true, spellcheck: "false" }, G.exportSave(state)),
									h("div", { class: "row" },
										h("button", { type: "button", id: "export-copy", onclick: () => copy() }, "Copy"),
										sc.copied ? h("span", { class: "ok small" }, "Copied.") : h("span", { class: "dim small" }, "Keep it somewhere safe; paste it into Import to restore."),
									),
								)
							: h("button", { type: "button", id: "export-show", onclick: () => ui(() => { sc.exported = true; sc.copied = false; }) }, "Show save as text"),
					)
				: null,
			h("section", { class: "set" },
				h("h3", null, "Import save"),
				h("textarea", { id: "import-text", rows: 4, placeholder: "Paste an exported save", spellcheck: "false" }),
				h("div", { class: "row" },
					h("button", { type: "button", id: "import-load", onclick: () => {
						const ta = /** @type {HTMLTextAreaElement} */ (document.getElementById("import-text"));
						try {
							const st = G.importSave(ta.value.trim());
							G.save(st);
							forgetSaved();
							ui(() => { app.state = st; app.view = "dash"; app.panel = null; app.scratch = {}; app.tradeBlock = []; flash("ok", `Save imported: ${st.year}, ${st.phase}.`); });
						} catch (e) {
							ui(() => (sc.msg = e instanceof Error ? `Import failed: ${e.message}` : "Import failed."));
						}
					} }, "Load save"),
					h("span", { class: "dim small" }, "Replaces the current game."),
				),
				sc.msg ? h("p", { class: "neg small", role: "alert" }, sc.msg) : null,
			),
			state
				? h("section", { class: "set" },
						h("h3", null, "New game"),
						sc.confirmNew
							? h("div", { class: "row" },
									h("span", { class: "small" }, "This replaces your saved game. Export it first if you want to keep it."),
									h("button", { type: "button", class: "danger", id: "newgame-confirm", onclick: () => ui(() => { app.view = "newgame"; app.panel = null; sc.confirmNew = false; }) }, "Start over"),
									h("button", { type: "button", onclick: () => ui(() => (sc.confirmNew = false)) }, "Keep playing"),
								)
							: h("button", { type: "button", id: "newgame-open", onclick: () => ui(() => (sc.confirmNew = true)) }, "New game…"),
					)
				: null,
		),
	);

	function copy() {
		const ta = /** @type {HTMLTextAreaElement} */ (document.getElementById("export-text"));
		const done = () => ui(() => (sc.copied = true));
		const fallback = () => {
			ta.select();
			try { document.execCommand("copy"); } catch {}
			done();
		};
		if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(done, fallback);
		else fallback();
	}
}
