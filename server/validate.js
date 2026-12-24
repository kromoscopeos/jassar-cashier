/* server/validate.js — Phase 1 shared strict validators (zero deps, node built-ins only).
 *
 * validateOrder(o) — one validator shared by POST /api/orders AND POST /api/import (audit M2):
 *   - id:    "jc-<epoch-ms>-<no>" where <no> is the daily sequence (online) or "<DEV>-<n>" (offline till)
 *   - createdAt: ISO-8601 (Date.toISOString shape; Z or ±HH:MM offset, optional fractional seconds)
 *   - totals: object with finite net/vat/gross, each in [0, 100000] SAR
 *   - lines:  array, at most 200 entries
 * Returns {ok:true} or {ok:false, err:'<field>'} — err is a fixed field label, never echoes input.
 *
 * isISO(s) — same createdAt/zmark check, standalone.
 * grossHalalas(totals) / payMethod(payment) — stats-ready extraction (PLAN item 4):
 *   gross_halalas INTEGER = round(gross*100); payment_method TEXT in {cash,card,split} or null.
 */
"use strict";

const ID_RE = /^jc-\d{10,16}-[A-Za-z0-9_-]{1,32}$/;
// ISO-8601 calendar date + time; Z or numeric offset; optional fractional seconds.
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const MONEY_MAX = 100000; // SAR per order/expense amount bound (audit M2)
const LINES_MAX = 200;
const METHODS = new Set(["cash", "card", "split"]);

function isISO(s) {
  return typeof s === "string" && ISO_RE.test(s) && isFinite(Date.parse(s));
}

function validateOrder(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return { ok: false, err: "order" };
  if (typeof o.id !== "string" || !ID_RE.test(o.id)) return { ok: false, err: "id" };
  if (!isISO(o.createdAt)) return { ok: false, err: "createdAt" };
  const t = o.totals;
  if (!t || typeof t !== "object" || Array.isArray(t)) return { ok: false, err: "totals" };
  for (const k of ["net", "vat", "gross"]) {
    const v = Number(t[k]);
    if (!isFinite(v) || v < 0 || v > MONEY_MAX) return { ok: false, err: "totals." + k };
  }
  if (!Array.isArray(o.lines) || o.lines.length > LINES_MAX) return { ok: false, err: "lines" };
  return { ok: true };
}

/* halalas INTEGER from validated totals.gross (call after validateOrder passed). */
function grossHalalas(totals) {
  return Math.round(Number(totals.gross) * 100);
}

/* payment_method TEXT: whitelisted or null (legacy/import orders may lack payment). */
function payMethod(payment) {
  const m = payment && payment.method;
  return METHODS.has(m) ? m : null;
}

module.exports = { validateOrder, isISO, grossHalalas, payMethod, ID_RE, ISO_RE, MONEY_MAX, LINES_MAX };