/* server/totp.js — Phase 0 security helpers. Zero deps (node:crypto only).
 *
 * - RFC 6238 TOTP (HMAC-SHA1, 30s step, 6 digits, ±1 window) with constant-time compare.
 * - base32 secret validation: strips whitespace/padding, rejects anything outside
 *   [A-Z2-7], requires >=16 decoded bytes. Error messages never echo the secret.
 * - boundedMap: Map wrapper with a hard cap that evicts the least-recently-used
 *   entry (entry.last) — used for the login fails maps (swept every 5 min, cap 10k).
 * - clientIp: trusts X-Real-IP ONLY when the request came from the local reverse
 *   proxy (remoteAddress === '127.0.0.1'); otherwise the socket address wins.
 */
"use strict";
const crypto = require("node:crypto");
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function b32clean(s) { return String(s).replace(/\s+/g, "").replace(/=+$/, ""); }

function b32decode(s) {
  const c = b32clean(s);
  if (!/^[A-Z2-7]+$/.test(c)) throw new Error("expected base32 [A-Z2-7] after stripping whitespace/padding");
  let bits = 0, val = 0; const out = [];
  for (const ch of c) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; } }
  return Buffer.from(out);
}

function b32key(s) {
  const k = b32decode(s);
  if (k.length < 16) throw new Error("decoded secret must be >= 16 bytes (got " + k.length + ")");
  return k;
}

function totpAt(key, step, digits) {
  digits = digits || 6;
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(Math.floor(step)));
  const h = crypto.createHmac("sha1", key).update(buf).digest();
  const off = h[h.length - 1] & 0x0f;
  return ((h.readUInt32BE(off) & 0x7fffffff) % 10 ** digits).toString().padStart(digits, "0");
}

/* Returns the matched step, or null. Checks the ±window without early exit;
 * every candidate compare is constant-time. `now` in ms (default Date.now()). */
function verifyTotp(key, code, now, window) {
  now = now === undefined ? Date.now() : now;
  window = window === undefined ? 1 : window;
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return null;
  const step = Math.floor(now / 30000); let hit = null;
  for (let w = -window; w <= window; w++) {
    const c = totpAt(key, step + w);
    if (c.length === code.length && crypto.timingSafeEqual(Buffer.from(c), Buffer.from(code))) hit = step + w;
  }
  return hit;
}

/* Password-gated TOTP lockout ladder: 5 fails -> 5min, 10 -> 30min, 15 -> 2h. */
function totpLockMs(n) { return n >= 15 ? 7200e3 : n >= 10 ? 1800e3 : n >= 5 ? 300e3 : 0; }

function boundedMap(cap) {
  const m = new Map();
  const evict = () => {
    let k = null, mn = Infinity;
    for (const [key, e] of m) { const t = e && typeof e.last === "number" ? e.last : 0; if (t < mn) { mn = t; k = key; } }
    if (k !== null) m.delete(k);
  };
  return {
    get: k => m.get(k), has: k => m.has(k), delete: k => m.delete(k),
    set(k, v) { m.set(k, v); while (m.size > cap) evict(); return v; },
    entries: () => Array.from(m.entries()),
    get size() { return m.size; },
  };
}

function sweepBounded(map, idleMs) {
  const now = Date.now();
  for (const [k, e] of map.entries()) if (now - (e && e.last || 0) > idleMs) map.delete(k);
}

function clientIp(req) {
  const ra = (req.socket && req.socket.remoteAddress) || "";
  if (ra === "127.0.0.1" || ra === "::ffff:127.0.0.1") {
    const h = String((req.headers && req.headers["x-real-ip"]) || "");
    if (/^[\da-fA-F:.]{1,45}$/.test(h)) return h;
  }
  return ra;
}

module.exports = { b32clean, b32decode, b32key, totpAt, verifyTotp, totpLockMs, boundedMap, sweepBounded, clientIp };