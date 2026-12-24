/* tests/totp.test.js — Phase 0 security tests. Zero deps: node:test + assert + node built-ins.
 *
 * Run locally:      node --test tests/totp.test.js
 * Run on the VM:    /usr/local/bin/node --test tests/totp.test.js
 *
 * Coverage:
 *  - unit: base32 validation (RFC 4648 vectors, fail-fast), RFC 6238 SHA-1 vectors,
 *    ±1 window, replay semantics, lockout ladder, bounded-map cap/sweep, clientIp trust rule.
 *  - integration (real server.js against temp DATA_DIRs): first-run guard, bad-secret
 *    crash-fast, login 401/200 paths + cookie attrs, TOTP replay rejection,
 *    password-gated lockout, per-IP rate limit, RBAC, path traversal, logout,
 *    daily backup, fail-closed TOTP + ALLOW_NO_TOTP escape, restart persistence
 *    (seed-if-absent / deliberate rotation / DB-wins), cookie-renewal throttle.
 */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const net = require("node:net");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const T = require("../server/totp");

const SERVER = path.join(__dirname, "..", "server", "server.js");
const TMPBASE = process.env.TMPDIR || os.tmpdir();
const SEED = Buffer.from("12345678901234567890"); // RFC 6238 test secret (20 bytes)
const SEED_B32 = (() => { // base32-encode SEED (runtime, so server env and tests agree)
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0, out = "";
  for (const b of SEED) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += A[(val << (5 - bits)) & 31];
  return out;
})();
const VECTORS = [[59, "94287082"], [1111111109, "07081804"], [1111111111, "14050471"], [1234567890, "89005924"], [2000000000, "69279037"], [20000000000, "65353130"]];
const PW_ADMIN = "p0-admin-pw", PW_CASHIER = "p0-cashier-pw";

/* ---------------- unit: base32 ---------------- */
test("base32: RFC 4648 decode vectors", () => {
  assert.strictEqual(T.b32decode("MZXQ====").toString(), "fo");
  assert.strictEqual(T.b32decode("MZXW6===").toString(), "foo");
  assert.strictEqual(T.b32decode("MZXW6YQ=").toString(), "foob");
  assert.strictEqual(T.b32decode("MZXW6YTB").toString(), "fooba");
  assert.strictEqual(T.b32decode("MZXW6YTBOI").toString(), "foobar");
  assert.deepStrictEqual(T.b32decode(SEED_B32), SEED); // round-trip with the test seed
});
test("base32: strips whitespace and trailing padding", () => {
  assert.deepStrictEqual(T.b32decode("MFRG GZDF\nMZTWQ2LK==="), T.b32decode("MFRGGZDFMZTWQ2LK"));
});
test("base32: rejects characters outside [A-Z2-7] (fail-fast, secret never echoed)", () => {
  assert.throws(() => T.b32key("not-valid!!!"), /base32/);
  assert.throws(() => T.b32key("lowercase-seed-example"), /base32/);
  try { T.b32key("SECRET-LEAK-CHECK!!!"); assert.fail("should throw"); } catch (e) { assert.ok(!/SECRET-LEAK-CHECK/.test(e.message)); }
});
test("base32: requires >= 16 decoded bytes", () => {
  assert.throws(() => T.b32key("A".repeat(25)), />= 16 bytes/); // 25 chars -> 15 bytes
  assert.ok(T.b32key("A".repeat(26)).length >= 16);               // 26 chars -> 16 bytes
});

/* ---------------- unit: RFC 6238 ---------------- */
test("RFC 6238 SHA-1 test vectors (8 digits)", () => {
  for (const [t, expected] of VECTORS)
    assert.strictEqual(T.totpAt(SEED, Math.floor(t / 30), 8), expected, "T=" + t);
});
test("RFC 6238 6-digit codes equal vectors mod 10^6", () => {
  for (const [t, e8] of VECTORS)
    assert.strictEqual(T.totpAt(SEED, Math.floor(t / 30), 6), String(Number(e8) % 1000000).padStart(6, "0"), "T=" + t);
});
test("verifyTotp: ±1 window accepted, ±2 rejected", () => {
  const now = 59 * 1000 + 500; // step 1
  const code = s => T.totpAt(SEED, s);
  assert.strictEqual(T.verifyTotp(SEED, code(0), now), 0);
  assert.strictEqual(T.verifyTotp(SEED, code(1), now), 1);
  assert.strictEqual(T.verifyTotp(SEED, code(2), now), 2);
  assert.strictEqual(T.verifyTotp(SEED, code(3), now), null);
});
test("verifyTotp: rejects malformed input", () => {
  assert.strictEqual(T.verifyTotp(SEED, "12345", 59000), null);
  assert.strictEqual(T.verifyTotp(SEED, "abcdef", 59000), null);
  assert.strictEqual(T.verifyTotp(SEED, "", 59000), null);
  assert.strictEqual(T.verifyTotp(SEED, "1234567", 59000), null);
  assert.strictEqual(T.verifyTotp(SEED, null, 59000), null);
});
test("replay semantics: same code later still matches step <= last (server rejects)", () => {
  const now = 1111111109 * 1000, s = Math.floor(now / 30000), code = T.totpAt(SEED, s);
  const first = T.verifyTotp(SEED, code, now);
  assert.strictEqual(first, s);
  const second = T.verifyTotp(SEED, code, now + 29000); // 29s later, same code (still inside ±1 window)
  assert.strictEqual(second, s);
  assert.ok(second <= first, "server-side guard (step <= last_totp_step) must reject");
});

/* ---------------- unit: lockout ladder, bounded map, clientIp ---------------- */
test("totpLockMs: 5->5min, 10->30min, 15->2h", () => {
  assert.strictEqual(T.totpLockMs(4), 0);
  assert.strictEqual(T.totpLockMs(5), 300e3);
  assert.strictEqual(T.totpLockMs(9), 300e3);
  assert.strictEqual(T.totpLockMs(10), 1800e3);
  assert.strictEqual(T.totpLockMs(14), 1800e3);
  assert.strictEqual(T.totpLockMs(15), 7200e3);
  assert.strictEqual(T.totpLockMs(99), 7200e3);
});
test("boundedMap: hard cap evicts least-recently-used", () => {
  const m = T.boundedMap(100);
  for (let i = 0; i < 150; i++) m.set("k" + i, { n: 1, last: i });
  assert.strictEqual(m.size, 100);
  assert.ok(m.has("k149") && m.has("k100"), "recent keys kept");
  assert.ok(!m.has("k0") && !m.has("k49"), "oldest keys evicted");
});
test("sweepBounded: removes idle entries only", () => {
  const m = T.boundedMap(10);
  m.set("old", { n: 1, last: Date.now() - 10 * 60e3 });
  m.set("fresh", { n: 1, last: Date.now() });
  T.sweepBounded(m, 5 * 60e3);
  assert.ok(!m.has("old") && m.has("fresh"));
});
test("clientIp: trusts X-Real-IP only from 127.0.0.1", () => {
  assert.strictEqual(T.clientIp({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-real-ip": "203.0.113.9" } }), "203.0.113.9");
  assert.strictEqual(T.clientIp({ socket: { remoteAddress: "::ffff:127.0.0.1" }, headers: { "x-real-ip": "203.0.113.9" } }), "203.0.113.9");
  assert.strictEqual(T.clientIp({ socket: { remoteAddress: "8.8.8.8" }, headers: { "x-real-ip": "203.0.113.9" } }), "8.8.8.8"); // spoof ignored
  assert.strictEqual(T.clientIp({ socket: { remoteAddress: "127.0.0.1" }, headers: {} }), "127.0.0.1");
  assert.strictEqual(T.clientIp({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-real-ip": "rm -rf / x" } }), "127.0.0.1"); // junk rejected
});

/* ---------------- integration helpers ---------------- */
function tmpDir(prefix) { return fs.mkdtempSync(path.join(TMPBASE, prefix)); }
function rmSafe(dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) { /* OS temp leftovers are acceptable */ } }
async function startServer(over) {
  over = over || {};
  const dir = over.dataDir || tmpDir("jassar-p0-");
  const env = {
    PATH: process.env.PATH || "", SYSTEMROOT: process.env.SYSTEMROOT || "",
    DATA_DIR: dir, PORT: "0", HOST: "127.0.0.1",
    ADMIN_PASSWORD: PW_ADMIN, CASHIER_PASSWORD: PW_CASHIER, ADMIN_TOTP_SECRET: SEED_B32,
  };
  for (const [k, v] of Object.entries(over.env || {})) { if (v === null) delete env[k]; else env[k] = v; }
  const child = spawn(process.execPath, [SERVER], { env, cwd: path.join(__dirname, ".."), stdio: ["ignore", "pipe", "pipe"] });
  const port = await new Promise((ok, no) => {
    let out = "", err = "";
    const timer = setTimeout(() => no(new Error("server start timeout: " + err.slice(0, 400))), 15000);
    child.stdout.on("data", c => { out += c; const mt = /running on port (\d+)/.exec(out); if (mt) { clearTimeout(timer); ok(Number(mt[1])); } });
    child.stderr.on("data", c => { err += c; });
    child.on("exit", code => { clearTimeout(timer); no(new Error("server exited early (" + code + "): " + err.slice(0, 1200))); });
  });
  return { child, dir, port, base: "http://127.0.0.1:" + port,
    stop() { // resolves once the child has actually exited (Windows holds DB handles briefly after kill)
      const c = this.child;
      return new Promise(res => {
        if (c.exitCode !== null || c.signalCode) return res();
        const t = setTimeout(res, 2000);
        c.once("exit", () => { clearTimeout(t); res(); });
        try { c.kill(); } catch (_) { clearTimeout(t); res(); }
      });
    } };
}
async function call(base, p, opts) {
  opts = opts || {};
  const h = {};
  if (opts.cookie) h.cookie = opts.cookie;
  let body;
  if (opts.body !== undefined) { h["content-type"] = "application/json"; body = JSON.stringify(opts.body); }
  const r = await fetch(base + p, { method: opts.method || "GET", headers: h, body });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  const sid = (sc.find(x => x.startsWith("sid=")) || "").split(";")[0];
  let json = null; try { json = await r.json(); } catch (_) { }
  return { status: r.status, headers: r.headers, setCookie: sc, cookie: sid, json };
}
const login = (base, name, password, totp) => call(base, "/api/login", { method: "POST", body: totp === undefined ? { name, password } : { name, password, totp } });
const stepOf = (ms) => Math.floor((ms === undefined ? Date.now() : ms) / 30000);
const codeAt = s => T.totpAt(SEED, s);
function wrongCodeExcluding(step) { // deterministic 6-digit code outside the ±1 window
  const win = new Set([-1, 0, 1].map(w => codeAt(step + w)));
  for (let i = 0; i < 1e6; i++) { const c = String(i).padStart(6, "0"); if (!win.has(c)) return c; }
  throw new Error("no wrong code found");
}

test("integration: first-run guard refuses to start without an admin", async () => {
  const e = await startServer({ env: { ADMIN_PASSWORD: null, CASHIER_PASSWORD: null } }).then(() => null, x => x);
  assert.ok(e instanceof Error, "server must exit non-zero");
  assert.match(String(e.message), /First run/);
});
test("integration: invalid ADMIN_TOTP_SECRET crashes fast, secret never echoed", async () => {
  for (const bad of ["not-valid!!!", "A".repeat(25)]) {
    const e = await startServer({ env: { ADMIN_TOTP_SECRET: bad } }).then(() => null, x => x);
    assert.ok(e instanceof Error, "must exit for bad secret");
    assert.match(String(e.message), /ADMIN_TOTP_SECRET invalid/);
    assert.ok(!String(e.message).includes(bad), "error must not echo the secret");
  }
});
test("integration: login 401/200 paths + cookie attributes", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  assert.strictEqual((await login(s.base, "nobody", PW_ADMIN)).status, 401);
  assert.strictEqual((await login(s.base, "admin", "wrong-pw")).status, 401);
  assert.strictEqual((await login(s.base, "admin", "x".repeat(200))).status, 401); // >128 bytes, pre-scrypt
  assert.strictEqual((await login(s.base, "admin", PW_ADMIN)).status, 401);       // no TOTP code
  assert.strictEqual((await login(s.base, "admin", PW_ADMIN, wrongCodeExcluding(stepOf()))).status, 401);
  const ok = await login(s.base, "admin", PW_ADMIN, codeAt(stepOf()));
  assert.strictEqual(ok.status, 200);
  assert.ok(ok.cookie, "session cookie issued");
  const cs = ok.setCookie.join(" ");
  assert.match(cs, /HttpOnly/); assert.match(cs, /SameSite=Strict/);
  assert.match(cs, /Max-Age=604800/); assert.match(cs, /Path=\//);
  const me = await call(s.base, "/api/me", { cookie: ok.cookie });
  assert.strictEqual(me.status, 200);
  assert.deepStrictEqual(Object.keys(me.json).sort(), ["id", "name", "role"]); // surrogate id only, never tokens
  const c = await login(s.base, "cashier", PW_CASHIER);
  assert.strictEqual(c.status, 200);
  assert.match(c.setCookie.join(" "), /Max-Age=34560000/);
  const r415 = await fetch(s.base + "/api/login", { method: "POST", body: "{}" }); // no content-type
  assert.strictEqual(r415.status, 415);
});
test("integration: TOTP replay rejected, next-step code accepted", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  const st = stepOf(), good = codeAt(st);
  assert.strictEqual((await login(s.base, "admin", PW_ADMIN, good)).status, 200);
  assert.strictEqual((await login(s.base, "admin", PW_ADMIN, good)).status, 401, "same code must not work twice");
  assert.strictEqual((await login(s.base, "admin", PW_ADMIN, codeAt(st + 1))).status, 200, "next step is fresh");
});
test("integration: wrong passwords never lock the TOTP factor (password-gated)", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  for (let i = 0; i < 6; i++) assert.strictEqual((await login(s.base, "admin", "wrong" + i)).status, 401);
  assert.strictEqual((await login(s.base, "admin", PW_ADMIN, codeAt(stepOf()))).status, 200);
});
test("integration: 5 wrong TOTP codes (valid password) lock the admin factor", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  const st = stepOf(), good = codeAt(st), wrong = wrongCodeExcluding(st);
  for (let i = 0; i < 5; i++) assert.strictEqual((await login(s.base, "admin", PW_ADMIN, wrong)).status, 401);
  assert.strictEqual((await login(s.base, "admin", PW_ADMIN, good)).status, 429, "locked even with the correct code");
  const r = await fetch(s.base + "/api/login", { // lockout is per-account, not per-IP
    method: "POST", headers: { "content-type": "application/json", "x-real-ip": "198.51.100.7" },
    body: JSON.stringify({ name: "admin", password: PW_ADMIN, totp: good }) });
  assert.strictEqual(r.status, 429);
  assert.strictEqual((await login(s.base, "admin", "nope")).status, 401, "password gate still runs first while locked");
});
test("integration: per-IP login rate limit (10/min) returns 429", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  let last;
  for (let i = 0; i < 11; i++) last = (await login(s.base, "admin", "x")).status;
  assert.strictEqual(last, 429);
  const r = await fetch(s.base + "/api/login", { // different trusted source IP has its own budget
    method: "POST", headers: { "content-type": "application/json", "x-real-ip": "203.0.113.55" },
    body: JSON.stringify({ name: "admin", password: "x" }) });
  assert.strictEqual(r.status, 401);
});
test("integration: RBAC + public routes", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  const c = await login(s.base, "cashier", PW_CASHIER);
  assert.strictEqual((await call(s.base, "/api/settings", { method: "POST", cookie: c.cookie, body: { probe: 1 } })).status, 403);
  const a = await login(s.base, "admin", PW_ADMIN, codeAt(stepOf()));
  assert.strictEqual((await call(s.base, "/api/settings", { method: "POST", cookie: a.cookie, body: { probe: 1 } })).status, 200);
  assert.strictEqual((await call(s.base, "/api/me")).status, 401);
  const red = await fetch(s.base + "/", { redirect: "manual" });
  assert.strictEqual(red.status, 302); assert.strictEqual(red.headers.get("location"), "/login");
  assert.strictEqual((await fetch(s.base + "/login")).status, 200); // login page is public
});
test("integration: path traversal + server internals are not served", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  const c = await login(s.base, "cashier", PW_CASHIER);
  for (const p of ["/server/server.js", "/server/totp.js", "/js/..%2Fserver%2Fserver.js", "/server/..%2Fserver.js", "/data/jassar.db"])
    assert.strictEqual((await call(s.base, p, { cookie: c.cookie })).status, 404, p);
  for (const p of ["/server/sync.js", "/server/login.js", "/server/manage.js", "/server/pages.css"])
    assert.strictEqual((await call(s.base, p, { cookie: c.cookie })).status, 200, p);
});
test("integration: logout kills the session and clears the cookie", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  const a = await login(s.base, "admin", PW_ADMIN, codeAt(stepOf()));
  assert.strictEqual(a.status, 200);
  const out = await call(s.base, "/api/logout", { method: "POST", cookie: a.cookie, body: {} });
  assert.strictEqual(out.status, 200);
  assert.ok(out.setCookie.join(" ").includes("Max-Age=0"), "logout must clear the cookie");
  assert.strictEqual((await call(s.base, "/api/me", { cookie: a.cookie })).status, 401);
});
test("integration: daily backup file created at boot", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Riyadh" });
  assert.ok(fs.existsSync(path.join(s.dir, "backups", day + ".db")));
});
test("integration: fail-closed admin without secret; ALLOW_NO_TOTP=1 is the documented escape", async t => {
  const dir = tmpDir("jassar-p0-fc-");
  const s = await startServer({ dataDir: dir, env: { ADMIN_TOTP_SECRET: null } });
  assert.strictEqual((await login(s.base, "admin", PW_ADMIN)).status, 403);
  await s.stop();
  const s2 = await startServer({ dataDir: dir, env: { ADMIN_TOTP_SECRET: null, ALLOW_NO_TOTP: "1" } });
  t.after(async () => { await s2.stop(); rmSafe(dir); });
  assert.strictEqual((await login(s2.base, "admin", PW_ADMIN)).status, 200, "rollback mode: password-only admin");
  assert.strictEqual((await login(s2.base, "cashier", PW_CASHIER)).status, 200);
});
test("integration: restart persistence — sessions survive, env rotation applies, DB-changed creds win", async t => {
  const dir = tmpDir("jassar-p0-boot-");
  // A: fresh DB seeded from env
  const A = await startServer({ dataDir: dir });
  const cA = await login(A.base, "cashier", PW_CASHIER);
  assert.strictEqual(cA.status, 200);
  await A.stop();
  // B: operator edits CASHIER_PASSWORD in env between restarts -> deliberate rotation applies; sessions kept
  const B = await startServer({ dataDir: dir, env: { CASHIER_PASSWORD: "rotated-cashier-pw" } });
  assert.strictEqual((await call(B.base, "/api/me", { cookie: cA.cookie })).status, 200, "sessions must survive restart");
  assert.strictEqual((await login(B.base, "cashier", "rotated-cashier-pw")).status, 200, "edited env password takes effect");
  assert.strictEqual((await login(B.base, "cashier", PW_CASHIER)).status, 401, "old password gone after rotation");
  await B.stop();
  // C: DB changed behind the server's back (env untouched since B) -> DB must win on next boot
  const { DatabaseSync } = require("node:sqlite");
  const d = new DatabaseSync(path.join(dir, "jassar.db"));
  const salt = d.prepare("SELECT salt FROM users WHERE name='admin'").get().salt;
  d.prepare("UPDATE users SET hash=? WHERE name='admin'").run(crypto.scryptSync("changed-in-db-pw", salt, 32).toString("hex"));
  d.close();
  const C = await startServer({ dataDir: dir, env: { CASHIER_PASSWORD: "rotated-cashier-pw" } });
  const stC = stepOf();
  assert.strictEqual((await login(C.base, "admin", PW_ADMIN, codeAt(stC))).status, 401, "env password must NOT clobber the DB");
  assert.strictEqual((await login(C.base, "admin", "changed-in-db-pw", codeAt(stC))).status, 200, "DB-changed password works");
  await C.stop();
  // D: deliberate admin env rotation applies; old sessions still valid
  const D = await startServer({ dataDir: dir, env: { ADMIN_PASSWORD: "rotated-admin-pw" } });
  t.after(async () => { await D.stop(); rmSafe(dir); });
  assert.strictEqual((await call(D.base, "/api/me", { cookie: cA.cookie })).status, 200, "rotation must not wipe sessions");
  const stD = stepOf();
  assert.strictEqual((await login(D.base, "admin", "rotated-admin-pw", codeAt(Math.max(stD, stC + 1)))).status, 200, "deliberate env rotation applies");
});
test("integration: cookie renewal — first auth'd request renews, then throttled", async t => {
  const s = await startServer(); t.after(async () => { await s.stop(); rmSafe(s.dir); });
  const a = await login(s.base, "admin", PW_ADMIN, codeAt(stepOf()));
  const r1 = await call(s.base, "/api/me", { cookie: a.cookie });
  assert.ok(r1.setCookie.join(" ").includes("Max-Age=604800"), "admin cookie renewed (hourly throttle)");
  const r2 = await call(s.base, "/api/me", { cookie: a.cookie });
  assert.strictEqual(r2.setCookie.length, 0, "renewal throttled to ~1/hour");
  const c = await login(s.base, "cashier", PW_CASHIER);
  const r3 = await call(s.base, "/api/me", { cookie: c.cookie });
  assert.ok(r3.setCookie.join(" ").includes("Max-Age=34560000"), "cashier cookie renewed (daily throttle)");
});