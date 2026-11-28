// @ts-check
// Tiny DOM builder and a sortable table renderer.
import { app, rerender, layout } from "./store.js";

/** @typedef {string|number|Node|null|undefined|boolean|any[]} Child */

/**
 * h("div", {class: "x", onclick: fn}, child, [children], "text")
 * Attributes: on* -> listener; class; style (string); value/checked/disabled/selected
 * set as properties; everything else via setAttribute (false/null skipped).
 * @param {string} tag
 * @param {Record<string, any>|null} [attrs]
 * @param {...Child} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs, ...children) {
	const el = document.createElement(tag);
	if (attrs) {
		for (const k in attrs) {
			const v = attrs[k];
			if (v === null || v === undefined || v === false) continue;
			if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
			else if (k === "class") el.className = v;
			else if (k === "value" || k === "checked" || k === "disabled" || k === "selected") /** @type {any} */ (el)[k] = v;
			else el.setAttribute(k, v === true ? "" : String(v));
		}
	}
	append(el, children);
	return el;
}

/** @param {Node} el @param {Child} c */
function append(el, c) {
	if (c === null || c === undefined || c === false || c === true) return;
	if (Array.isArray(c)) for (const x of c) append(el, x);
	else if (c instanceof Node) el.appendChild(c);
	else el.appendChild(document.createTextNode(String(c)));
}

/** Fragment from children. @param {...Child} children */
export function frag(...children) {
	const f = document.createDocumentFragment();
	append(f, children);
	return f;
}

/**
 * @template T
 * @typedef {object} Col
 * @property {string} key
 * @property {string} label
 * @property {string} [title]       header tooltip (what the abbreviation means)
 * @property {boolean} [num]        right-aligned monospace
 * @property {boolean} [asc]        first click sorts ascending (ERA, age...)
 * @property {boolean} [nosort]
 * @property {boolean} [rule]       ledger margin rule after this column
 * @property {string} [cls]
 * @property {(r:T) => any} [sort]  sort value (defaults to cell text)
 * @property {(r:T) => Child} cell
 */

/**
 * @template T
 * @typedef {object} TableOpts
 * @property {{key:string, dir:1|-1}} [defaultSort]
 * @property {(r:T) => string|undefined} [rowClass]
 * @property {string} [empty]       shown when there are no rows
 * @property {string} [caption]
 * @property {number} [limit]       render at most this many rows (after sorting)
 * @property {(r:T) => void} [onRow] row click (ignored when the click lands on a control)
 * @property {(r:T) => Child} [card] on phones, render each row as this card instead of a table row
 * @property {boolean} [key]        add a tap-to-open column key (header tooltips) for touch screens
 */

/**
 * A sortable data table. Sort order is kept per `id` in app.sorts.
 * @template T
 * @param {string} id
 * @param {Col<T>[]} cols
 * @param {T[]} rows
 * @param {TableOpts<T>} [opts]
 */
export function table(id, cols, rows, opts = {}) {
	const s = app.sorts[id] || opts.defaultSort;
	let list = sorted(cols, rows, s);
	const total = list.length;
	if (opts.limit && list.length > opts.limit) list = list.slice(0, opts.limit);
	if (opts.card && layout.phone) return cardList(id, cols, list, total, s, opts);
	const head = h(
		"tr",
		null,
		cols.map((c) => {
			const active = s && s.key === c.key;
			const cls = [c.num ? "num" : "", c.rule ? "rule" : "", c.cls || "", active ? "sorted" : "", c.nosort ? "" : "sortable"].filter(Boolean).join(" ");
			return h(
				"th",
				{
					class: cls,
					title: c.title,
					scope: "col",
					"aria-sort": active ? (s.dir === 1 ? "ascending" : "descending") : null,
					onclick: c.nosort
						? null
						: () => {
								const cur = app.sorts[id] || opts.defaultSort;
								const dir = cur && cur.key === c.key ? /** @type {1|-1} */ (-cur.dir) : c.asc || !c.num ? 1 : -1;
								app.sorts[id] = { key: c.key, dir };
								rerender();
							},
				},
				c.label,
				active ? h("span", { class: "arrow" }, s.dir === 1 ? "▲" : "▼") : null,
			);
		}),
	);
	const body = h(
		"tbody",
		null,
		list.length
			? list.map((r) =>
					h(
						"tr",
						{
							class: [opts.rowClass ? opts.rowClass(r) : "", opts.onRow ? "clickable" : ""].filter(Boolean).join(" ") || null,
							onclick: opts.onRow ? (/** @type {MouseEvent} */ e) => { if (!/** @type {HTMLElement} */ (e.target).closest("button, input, select, a, label")) opts.onRow(r); } : null,
						},
						cols.map((c) => h("td", { class: [c.num ? "num" : "", c.rule ? "rule" : "", c.cls || ""].filter(Boolean).join(" ") || null }, c.cell(r))),
					),
				)
			: h("tr", { class: "empty" }, h("td", { colspan: cols.length }, opts.empty || "Nothing here.")),
	);
	const wrap = h(
		"div",
		{ class: "tablewrap", "data-table": id },
		h("table", { class: "grid" }, opts.caption ? h("caption", null, opts.caption) : null, h("thead", null, head), body),
		opts.limit && total > opts.limit ? h("div", { class: "more" }, `Showing ${opts.limit} of ${total}.`) : null,
	);
	const key = opts.key ? colKey(cols) : null;
	return key ? h("div", { class: "tablebox" }, wrap, key) : wrap;
}

/** Sorted copy of rows (stable). @template T @param {Col<T>[]} cols @param {T[]} rows @param {{key:string, dir:1|-1}|undefined} s */
function sorted(cols, rows, s) {
	if (!s) return rows;
	const col = cols.find((c) => c.key === s.key);
	if (!col) return rows;
	const get = col.sort || ((/** @type {T} */ r) => textOf(col.cell(r)));
	const keyed = rows.map((r, i) => ({ r, v: get(r), i }));
	keyed.sort((a, b) => cmp(a.v, b.v) * s.dir || a.i - b.i);
	return keyed.map((k) => k.r);
}

/** What the abbreviated headers mean, for screens without hover tooltips. @template T @param {Col<T>[]} cols */
function colKey(cols) {
	const titled = cols.filter((c) => c.title && c.label);
	if (!titled.length) return null;
	return h("details", { class: "colkey" }, h("summary", null, "Column key"), h("dl", null, titled.map((c) => [h("dt", null, c.label), h("dd", null, c.title)])));
}

/**
 * The phone form of a table: a sort picker and one card per row. Shares the
 * table's sort state (app.sorts[id]) and row click.
 * @template T
 * @param {string} id @param {Col<T>[]} cols @param {T[]} list @param {number} total
 * @param {{key:string, dir:1|-1}|undefined} s @param {TableOpts<T>} opts
 */
function cardList(id, cols, list, total, s, opts) {
	const sortable = cols.filter((c) => !c.nosort && c.label);
	const cur = s && sortable.find((c) => c.key === s.key);
	const bar = sortable.length > 1
		? h("div", { class: "sortbar" },
				h("label", null, "Sort by ",
					h("select", { "data-sort": id, onchange: (/** @type {Event} */ e) => {
						const key = /** @type {HTMLSelectElement} */ (e.target).value;
						const c = sortable.find((x) => x.key === key);
						app.sorts[id] = { key, dir: c && (c.asc || !c.num) ? 1 : -1 };
						rerender();
					} }, sortable.map((c) => h("option", { value: c.key, selected: cur === c }, c.title && c.label.length <= 4 ? `${c.label} (${c.title.split(/[.,(]/)[0].trim()})` : c.label))),
				),
				s ? h("button", { type: "button", class: "sortdir", "aria-label": s.dir === 1 ? "Ascending; tap to reverse" : "Descending; tap to reverse", onclick: () => { app.sorts[id] = { key: s.key, dir: /** @type {1|-1} */ (-s.dir) }; rerender(); } }, s.dir === 1 ? "▲ Low first" : "▼ High first") : null,
			)
		: null;
	return h(
		"div",
		{ class: "cards", "data-table": id },
		bar,
		list.length
			? h("ol", { class: "cardlist" },
					list.map((r) =>
						h("li", {
							class: ["card", opts.rowClass ? opts.rowClass(r) : "", opts.onRow ? "clickable" : ""].filter(Boolean).join(" "),
							onclick: opts.onRow ? (/** @type {MouseEvent} */ e) => { if (!/** @type {HTMLElement} */ (e.target).closest("button, input, select, a, label")) opts.onRow(r); } : null,
						}, opts.card(r)),
					),
				)
			: h("p", { class: "empty-cards" }, opts.empty || "Nothing here."),
		opts.limit && total > opts.limit ? h("div", { class: "more" }, `Showing ${opts.limit} of ${total}.`) : null,
	);
}

/** @param {any} a @param {any} b */
function cmp(a, b) {
	const an = a === null || a === undefined || a === "" || (typeof a === "number" && isNaN(a));
	const bn = b === null || b === undefined || b === "" || (typeof b === "number" && isNaN(b));
	if (an || bn) return an && bn ? 0 : an ? 1 : -1;
	if (typeof a === "number" && typeof b === "number") return a - b;
	return String(a).localeCompare(String(b));
}

/** @param {Child} c @returns {string} */
function textOf(c) {
	if (c === null || c === undefined || c === false || c === true) return "";
	if (Array.isArray(c)) return c.map(textOf).join("");
	if (c instanceof Node) return c.textContent || "";
	return String(c);
}

/** Section with a heading. @param {string} title @param {Child} [aside] @param {...Child} body */
export function section(title, aside, ...body) {
	return h("section", { class: "block" }, h("header", { class: "block-head" }, h("h2", null, title), aside ? h("div", { class: "block-aside" }, aside) : null), ...body);
}

/** Small segmented control. @param {{label:string, value:string, title?:string}[]} options @param {string} value @param {(v:string)=>void} onpick @param {string} [cls] */
export function seg(options, value, onpick, cls) {
	return h(
		"div",
		{ class: "seg " + (cls || ""), role: "group", "data-hscroll": cls || options.map((o) => o.value).join("|") },
		options.map((o) => h("button", { type: "button", class: o.value === value ? "on" : null, "aria-pressed": o.value === value ? "true" : "false", title: o.title, onclick: () => onpick(o.value) }, o.label)),
	);
}
