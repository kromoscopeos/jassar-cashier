/* server/invites.js — Phase 2 pure helpers for one-time invite codes (zero deps, node built-ins only).
 *
 * Extracted from server.js so the issuance logic is unit-testable without booting a server.
 * Security model (audit C1/C2, owner decisions D3 + 2026-12-24):
 *  - code: 8 digits (10^8 space, single field on the till — {name,code} alternative rejected)
 *  - storage: ONLY HMAC-SHA256(INVITE_PEPPER, code); the plaintext code is returned once at
 *    issuance and appears in no later response, log, or audit row.
 *  - expiry: 10 minutes; global failure cap 15 failed redeems / 10 min across all IPs
 *    (enforcement lives in server.js; per-invite attempt counting is unenforceable —
 *    a wrong code matches zero rows — hence the `attempts` column is schema-fidelity only).
 */
"use strict";
const crypto = require("node:crypto");

const INVITE_TTL_MS = 600e3;            // 10 minutes (OWNER-CONFIRMED)
const CODE_DIGITS = 8;                  // OWNER-CONFIRMED: 8 digits, single field
const CODE_SPACE = 1e8;                 // 10^8
const NAME_MIN = 2, NAME_MAX = 40;
const CTRL_RE = /[\x00-\x1f\x7f-\x9f]/; // C0 + DEL + C1 control characters

/* HMAC-SHA256(pepper, code) hex digest. `pepper` is a Buffer (from INVITE_PEPPER env). */
function codeHash(pepper, code) {
  return crypto.createHmac("sha256", pepper).update(String(code)).digest("hex");
}

/* 8-digit code, regenerated while isTaken(code) reports a collision with an OUTSTANDING
 * invite (same scope as the partial unique index: used_at IS NULL — redeemed/expired rows
 * can never make INSERT throw). `rand` is injectable for deterministic tests: a function
 * returning an integer in [0, CODE_SPACE). Returns null only after 100 consecutive
 * collisions — astronomically unlikely in a 10^8 space with a handful of outstanding rows. */
function genCode(isTaken, rand) {
  const r = rand || ((max) => crypto.randomInt(max));
  for (let i = 0; i < 100; i++) {
    const code = String(r(CODE_SPACE)).padStart(CODE_DIGITS, "0");
    if (!isTaken(code)) return code;
  }
  return null;
}

/* Name guard (C2): trim + 2..40 chars + no control chars + reject 'admin' case-insensitively.
 * Control chars are checked on the RAW input (so e.g. "admin\x00" cannot slip past the
 * admin-name check via trimming). Fixed error labels only — never echoes input (Phase 1 style). */
function validateName(raw) {
  if (typeof raw !== "string") return { ok: false, err: "name" };
  if (CTRL_RE.test(raw)) return { ok: false, err: "name.control" };
  const name = raw.trim();
  if (name.length < NAME_MIN || name.length > NAME_MAX) return { ok: false, err: "name.length" };
  if (name.toLowerCase() === "admin") return { ok: false, err: "name.admin" };
  return { ok: true, name };
}

/* Pure per-IP redeem limiter factory (C1): two fixed windows per IP — perMin attempts/minute
 * AND perHour attempts/hour. State lives in an injected store so server.js can use its
 * bounded+swept map (entries carry `last` for A.sweepBounded; the sweep threshold must exceed
 * the hourly window or idle IPs would reset their hour counter) while tests inject a plain
 * Map and clock. Returns limited(store, ip, now) -> true when the caller should answer 429. */
function makeIpRedeemLimiter(perMin, perHour) {
  return function limited(store, ip, now) {
    let e = store.get(ip);
    if (!e) { e = { m: 0, mR: 0, h: 0, hR: 0, last: 0 }; store.set(ip, e); }
    if (now > e.mR) { e.m = 0; e.mR = now + 60e3; }
    if (now > e.hR) { e.h = 0; e.hR = now + 3600e3; }
    e.m++; e.h++; e.last = now;
    return e.m > perMin || e.h > perHour;
  };
}

/* Pure GLOBAL failure cap (C1 fix #2): `limit` failed redeems within `windowMs` across ALL
 * IPs opens a 429 window — the only counter that survives distributed brute force, because a
 * wrong code matches zero rows and per-invite counting is unenforceable (audit C1).
 * locked(now) gates requests; noteFail(now) records one failure and returns whether the cap
 * is now tripped. Clock injectable for tests. */
function makeGlobalCap(limit, windowMs) {
  const st = { n: 0, reset: 0 };
  return {
    locked: now => st.n >= limit && now < st.reset,
    noteFail: now => { if (now >= st.reset) { st.n = 1; st.reset = now + windowMs; } else st.n++; return st.n >= limit; },
    _state: st,
  };
}

module.exports = { codeHash, genCode, validateName, makeIpRedeemLimiter, makeGlobalCap, INVITE_TTL_MS, CODE_DIGITS, CODE_SPACE, NAME_MIN, NAME_MAX };