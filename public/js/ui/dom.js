// @ts-check
// Tiny DOM builder and a sortable table renderer.
import { app, rerender } from "./store.js";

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
	let list = rows;
	if (s) {
		const col = cols.find((c) => c.key === s.key);
		if (col) {
			const get = col.sort || ((/** @type {T} */ r) => textOf(col.cell(r)));
			const keyed = rows.map((r, i) => ({ r, v: get(r), i }));
			keyed.sort((a, b) => cmp(a.v, b.v) * s.dir || a.i - b.i);
			list = keyed.map((k) => k.r);
		}
	}
	const total = list.length;
	if (opts.limit && list.length > opts.limit) list = list.slice(0, opts.limit);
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
	return h(
		"div",
		{ class: "tablewrap", "data-table": id },
		h("table", { class: "grid" }, opts.caption ? h("caption", null, opts.caption) : null, h("thead", null, head), body),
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
		{ class: "seg " + (cls || ""), role: "group" },
		options.map((o) => h("button", { type: "button", class: o.value === value ? "on" : null, "aria-pressed": o.value === value ? "true" : "false", title: o.title, onclick: () => onpick(o.value) }, o.label)),
	);
}
