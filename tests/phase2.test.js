/* tests/phase2.test.js — Phase 2 tests: named cashiers via one-time 8-digit invite codes,
 * permanent sessions, admin session management, audit extensions, and the retired shared
 * CASHIER_PASSWORD login. Zero deps: node:test + assert + node built-ins.
 * Run: node --test tests/phase2.test.js
 * The frozen suites (tests/totp.test.js, tests/phase1.test.js) must stay green — this file
 * only ADDS coverage. Client-side H2 logic is covered two ways (per the task brief):
 * pure policy helpers in server/sync.js are unit-tested directly (module guard), and the
 * page-level contract (external JS, 8-digit field, no inline script/style) is asserted
 * against the served HTML/JS. */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const T = require("../server/totp");
const I = require("../server/invites");
const SYNC = require("../server/sync"); // pure helpers only — the module guard returns before any DOM access

const SERVER = path.join(__dirname, "..", "server", "server.js");
const ROOT = path.join(__dirname, "..");
const TMPBASE = process.env.TMPDIR || os.tmpdir();
const SEED = Buffer.from("12345678901234567890"); // RFC 6238 test secret (same as Phase 0/1)
const SEED2 = Buffer.from("12345678901234567890123456789012"); // RFC 6238 vector 2 — for the TOTP-rotation test
const A32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32encode(buf) {
  let bits = 0, val = 0, out = "";
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += A32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += A32[(val << (5 - bits)) & 31];
  return out;
}
const SEED_B32 = b32encode(SEED), SEED2_B32 = b32encode(SEED2);

/* Test pepper: generated per run, never a literal (secrets hygiene — and write-time
 * sanitizers corrupt credential-looking literals, per the Phase 1 note). */
const PEPPER = crypto.randomBytes(32).toString("hex");
const PEPPER2 = crypto.randomBytes(32).toString("hex");
const tstAlpha = "tst-a-" + process.pid + "-" + Date.now();
const tstBeta = "tst-b-" + process.pid + "-" + Date.now();
const tstPw2 = "tst-p2-" + process.pid + "-" + Date.now();

/* The REAL client VAT engine (js/vat.js is a browser IIFE; under node it attaches to globalThis). */
(0, eval)(fs.readFileSync(path.join(ROOT, "js", "vat.js"), "utf8"));
const vat = globalThis.JC.vat;
function realOrder(over) {
  const lines = [
    { itemId: "tea-jassar", name: "شاي جسار", variant: "كبار", qty: 2, unit: 7, gross: 14 },
    { itemId: "sp-saudi", name: "قهوة سعودية", variant: null, qty: 1, unit: 12, gross: 12 },
  ];
  const o = {
    id: "jc-" + Date.now() + "-" + (process.pid % 1000),
    no: 7, noStr: "0007",
    createdAt: new Date().toISOString(),
    orderType: "dinein", table: "T3",
    lines: lines,
    totals: vat.totals(lines, { vatRate: 0.15, vatInclusive: true }),
    payment: { method: "cash", tendered: 30, change: 4, cashAmount: 26, cardAmount: null },
  };
  return Object.assign(o, over || {});
}

/* ---------------- integration helpers (same pattern as tests/phase1.test.js) ---------------- */
function tmpDir(prefix) { return fs.mkdtempSync(path.join(TMPBASE, prefix)); }
function rmSafe(dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) { /* OS temp leftovers are acceptable */ } }
async function startServer(over) {
  over = over || {};
  const dir = over.dataDir || tmpDir("jassar-p2-");
  const env = {
    PATH: process.env.PATH || "", SYSTEMROOT: process.env.SYSTEMROOT || "",
    DATA_DIR: dir, PORT: "0", HOST: "127.0.0.1",
    ADMIN_PASSWORD: tstAlpha, CASHIER_PASSWORD: tstBeta, ADMIN_TOTP_SECRET: SEED_B32,
    INVITE_PEPPER: PEPPER,
  };
  for (const [k, v] of Object.entries(over.env || {})) { if (v === null) delete env[k]; else env[k] = v; }
  const child = spawn(process.execPath, [SERVER], { env, cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let errBuf = "", outBuf = "";
  child.stderr.on("data", c => { errBuf += c; });
  const port = await new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error("server start timeout: " + errBuf.slice(0, 400))), 20000);
    child.stdout.on("data", c => { outBuf += c; const mt = /running on port (\d+)/.exec(outBuf); if (mt) { clearTimeout(timer); ok(Number(mt[1])); } });
    child.on("exit", code => { clearTimeout(timer); no(new Error("server exited early (" + code + "): " + errBuf.slice(0, 1200))); });
  });
  return { child, dir, port, base: "http://127.0.0.1:" + port, stderr: () => errBuf, stdoutText: () => outBuf,
    stop() {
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
  const h = Object.assign({}, opts.headers || {});
  if (opts.cookie) h.cookie = opts.cookie;
  let body;
  if (opts.body !== undefined) { h["content-type"] = "application/json"; body = JSON.stringify(opts.body); }
  const r = await fetch(base + p, { method: opts.method || "GET", headers: h, body });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  const sid = (sc.find(x => x.startsWith("sid=")) || "").split(";")[0];
  let json = null; try { json = await r.json(); } catch (_) { }
  return { status: r.status, headers: r.headers, setCookie: sc, cookie: sid, json };
}
const adminLogin = (base, password, b32, extra) => call(base, "/api/login", Object.assign({ method: "POST", body: { name: "admin", password: password || tstAlpha, totp: T.totpAt(b32 === SEED2_B32 ? SEED2 : SEED, stepOf()) } }, extra || {}));
const stepOf = (ms) => Math.floor((ms === undefined ? Date.now() : ms) / 30000);
const issue = (base, cookie, name, headers) => call(base, "/api/admin/invites", { method: "POST", cookie, body: { name }, headers });
const redeem = (base, code, extra) => call(base, "/api/redeem", Object.assign({ method: "POST", body: { code } }, extra || {}));
/* an 8-digit code guaranteed different from `issued` (or a fixed wrong code) */
function otherCode(issued) { return issued ? String((Number(issued) + 1) % 1e8).padStart(8, "0") : "11111111"; }
const dbOpen = dir => { const db = new DatabaseSync(path.join(dir, "jassar.db")); db.exec("PRAGMA busy_timeout=5000"); return db; };
const cookieToken = c => String(c || "").replace(/^sid=/, "");
/* WAL-safe external DB edit (server may be running; busy_timeout covers transient locks) */
function dbEdit(dir, fn) {
  const db = dbOpen(dir);
  try { return fn(db); } finally { db.close(); }
}
/* The Phase 0 replay guard rejects a TOTP step <= the last ACCEPTED step (pinned by the frozen suite).
 * Tests that log in again on the SAME dataDir within the same 30s window must clear it first — a
 * test-harness artifact, not a production concern (real codes rotate every 30s). */
const resetTotpReplay = dir => dbEdit(dir, db => db.prepare("DELETE FROM kv WHERE k='last_totp_step'").run());

/* ============================ UNIT: invites.js pure helpers ============================ */
test("codeHash: HMAC-SHA256(pepper, code) — deterministic, 64-hex, pepper-sensitive", () => {
  const pep = Buffer.from(PEPPER, "hex");
  const h = I.codeHash(pep, "12345678");
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.strictEqual(h, I.codeHash(pep, "12345678")); // deterministic
  assert.notStrictEqual(h, I.codeHash(pep, "12345679")); // code-sensitive
  assert.notStrictEqual(h, I.codeHash(Buffer.from(PEPPER2, "hex"), "12345678")); // pepper-sensitive
  const direct = crypto.createHmac("sha256", pep).update("12345678").digest("hex");
  assert.strictEqual(h, direct); // exactly HMAC-SHA256, key = pepper (argument order)
  assert.notStrictEqual(h, crypto.createHash("sha256").update(PEPPER + "12345678").digest("hex")); // not a plain concat hash
});

test("genCode: 8 digits zero-padded, regenerates on collision, null after 100", () => {
  const seen = [];
  const rand = m => { assert.strictEqual(m, I.CODE_SPACE); seen.push(seen.length); return seen.length <= 1 ? 5 : 12345678; };
  assert.strictEqual(I.genCode(() => false, rand), "00000005"); // padStart, not raw digits
  const seq = [7, 42]; let i = 0;
  assert.strictEqual(I.genCode(c => c === "00000007", m => seq[i++]), "00000042"); // first taken -> regen
  let calls = 0;
  assert.strictEqual(I.genCode(() => true, () => { calls++; return 12345678; }), null); // forever taken
  assert.strictEqual(calls, 100); // bounded attempts
});

test("validateName: trim, 2..40 chars, control chars, admin case-insensitive, type guard", () => {
  assert.deepStrictEqual(I.validateName("نورة"), { ok: true, name: "نورة" });
  assert.deepStrictEqual(I.validateName("  Omar 12  "), { ok: true, name: "Omar 12" });
  assert.strictEqual(I.validateName("ab").ok, true); // min length boundary
  assert.strictEqual(I.validateName("a".repeat(40)).ok, true); // max length boundary
  assert.strictEqual(I.validateName("a").err, "name.length");
  assert.strictEqual(I.validateName("a".repeat(41)).err, "name.length");
  for (const bad of ["x\x00y", "x\ny", "x\x1f y", "x\x7fy", "x\u0085y", "x\u009fy"]) assert.strictEqual(I.validateName(bad).err, "name.control", JSON.stringify(bad));
  for (const bad of ["admin", "ADMIN", "AdMiN", " admin "]) assert.strictEqual(I.validateName(bad).err, "name.admin", bad);
  assert.strictEqual(I.validateName("admin\n").err, "name.control", "control chars are checked on the RAW input (admin\\x0a cannot slip past via trimming)");
  assert.strictEqual(I.validateName("admin").err, "name.admin");
  assert.strictEqual(I.validateName("administrator").ok, true); // only the exact name is rejected
  assert.strictEqual(I.validateName("cashier-x").ok, true); // 'cashier' itself is NOT reserved by the plan
  assert.strictEqual(I.validateName(123).err, "name");
  assert.strictEqual(I.validateName(null).err, "name");
  assert.strictEqual(I.validateName({}).err, "name");
});

test("makeIpRedeemLimiter: per-minute AND per-hour windows, per-IP isolation (injected clock)", () => {
  const limited = I.makeIpRedeemLimiter(10, 50);
  const store = new Map(); const t0 = 1e12;
  for (let i = 0; i < 10; i++) assert.strictEqual(limited(store, "1.1.1.1", t0), false, "call " + (i + 1));
  assert.strictEqual(limited(store, "1.1.1.1", t0), true, "11th in the same minute is limited");
  assert.strictEqual(limited(store, "2.2.2.2", t0), false, "a different IP has its own counters");
  // hour window: 10 attempts per 61s-spaced minute batch; batch 6 (attempt 51) trips the hour cap
  const s2 = new Map(); let n = 0, hourTrip = -1;
  for (let batch = 0; batch < 6; batch++) {
    for (let i = 0; i < 10; i++) {
      n++;
      if (limited(s2, "3.3.3.3", t0 + batch * 61e3)) { hourTrip = n; break; }
    }
    if (hourTrip > 0) break;
  }
  assert.strictEqual(hourTrip, 51, "51st attempt within the hour trips even though no minute cap was hit");
});

test("makeGlobalCap: locks at limit within the window, unlocks after, fresh window on next fail", () => {
  const cap = I.makeGlobalCap(3, 1000); const t0 = 1e12;
  assert.strictEqual(cap.locked(t0), false);
  assert.strictEqual(cap.noteFail(t0), false); // 1
  assert.strictEqual(cap.noteFail(t0), false); // 2
  assert.strictEqual(cap.noteFail(t0), true); // 3 -> tripped
  assert.strictEqual(cap.locked(t0), true);
  assert.strictEqual(cap.locked(t0 + 999), true);
  assert.strictEqual(cap.locked(t0 + 1000), false); // window elapsed
  assert.strictEqual(cap.noteFail(t0 + 1000), false); // fresh window starts at 1
  assert.strictEqual(cap.locked(t0 + 1000), false);
  cap.noteFail(t0 + 1000); cap.noteFail(t0 + 1000);
  assert.strictEqual(cap.noteFail(t0 + 1000), true);
  assert.strictEqual(cap.locked(t0 + 1000), true);
});

test("sync.js pure helpers: decideUpload maps 401/400/2xx/else; quarantine bounded; 401 clears server caches only", () => {
  assert.strictEqual(SYNC.decideUpload(401), "reauth");
  assert.strictEqual(SYNC.decideUpload(400), "quarantine");
  for (const s of [200, 201, 204, 299]) assert.strictEqual(SYNC.decideUpload(s), "ok", "status " + s);
  for (const s of [300, 302, 403, 404, 429, 500, 503, 0]) assert.strictEqual(SYNC.decideUpload(s), "retry", "status " + s);
  assert.deepStrictEqual(SYNC.SRV_CACHE_KEYS, ["jc_srv_orders", "jc_srv_state"]);
  assert.ok(!SYNC.SRV_CACHE_KEYS.includes("jc_queue"), "the offline queue must NEVER be cleared on 401");
  assert.strictEqual(SYNC.QUEUE_ERR_CAP, 100);
  let list = [];
  for (let i = 0; i < 150; i++) list = SYNC.quarantinePush(list, { id: i }, SYNC.QUEUE_ERR_CAP);
  assert.strictEqual(list.length, SYNC.QUEUE_ERR_CAP);
  assert.strictEqual(list[0].id, 50, "newest kept, oldest dropped");
  assert.strictEqual(list[99].id, 149);
  assert.deepStrictEqual(SYNC.quarantinePush([], { id: 1 }, 100), [{ id: 1 }]);
});

/* ============================ INTEGRATION: invite lifecycle ============================ */
test("lifecycle: issue -> redeem binds name+role, order attribution, device, one-time reuse fails, audit written", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    assert.strictEqual(adm.status, 200);
    const inv = await issue(s.base, adm.cookie, "تst lifecycle");
    assert.strictEqual(inv.status, 200);
    assert.ok(Number.isInteger(inv.json.id) && inv.json.id > 0);
    assert.strictEqual(inv.json.name, "تst lifecycle");
    assert.match(inv.json.code, /^[0-9]{8}$/); // 8 digits, OWNER-CONFIRMED
    assert.ok(Math.abs(inv.json.expiresAt - (Date.now() + I.INVITE_TTL_MS)) < 5000, "10-minute expiry");
    // redeem PUBLIC (no cookie) — session binds the invite name, role hardcoded cashier
    const r = await redeem(s.base, inv.json.code, { headers: { "user-agent": "P2-TestTablet/1.0 (test)" } });
    assert.strictEqual(r.status, 200);
    const sc = r.setCookie.join(" ");
    assert.match(sc, /sid=[0-9a-f]{64}/);
    assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/); assert.match(sc, /Path=\//);
    assert.match(sc, /Max-Age=34560000/, "cashier cookie Max-Age per Phase 0");
    const me = await call(s.base, "/api/me", { cookie: r.cookie });
    assert.deepStrictEqual(Object.keys(me.json).sort(), ["id", "name", "role"], "/api/me key set frozen");
    assert.strictEqual(me.json.name, "تst lifecycle");
    assert.strictEqual(me.json.role, "cashier");
    assert.ok(me.setCookie.join(" ").includes("Max-Age=34560000"), "first authenticated request renews the cashier cookie (daily throttle, Phase 0 pattern)");
    // DB: users row seeded with hardcoded role; permanent session (exp NULL); device captured
    const dbv = dbEdit(s.dir, db => ({
      user: db.prepare("SELECT role FROM users WHERE name=?").get("تst lifecycle"),
      sess: db.prepare("SELECT exp,abs_exp,name,role,device FROM sessions WHERE name=?").get("تst lifecycle"),
    }));
    assert.strictEqual(dbv.user.role, "cashier");
    assert.strictEqual(dbv.sess.exp, null, "cashier sessions are permanent (exp NULL — M1)");
    assert.strictEqual(dbv.sess.abs_exp, null);
    assert.strictEqual(dbv.sess.role, "cashier");
    assert.strictEqual(dbv.sess.device, "P2-TestTablet/1.0 (test)");
    // order upload attributes to the invite name + real-activity timestamp
    const o = realOrder({ id: "jc-" + Date.now() + "-901" });
    const up = await call(s.base, "/api/orders", { method: "POST", cookie: r.cookie, body: o });
    assert.strictEqual(up.status, 200);
    const dv = dbEdit(s.dir, db => ({
      cashier: (db.prepare("SELECT cashier x FROM orders WHERE id=?").get(o.id) || {}).x,
      act: (db.prepare("SELECT last_order_at x FROM sessions WHERE id=?").get(me.json.id) || {}).x,
    }));
    assert.strictEqual(dv.cashier, "تst lifecycle", "orders.cashier flows from the invite name");
    assert.ok(Number.isFinite(dv.act) && dv.act > 0, "last_order_at updated on order insert");
    // one-time: reuse fails
    const again = await redeem(s.base, inv.json.code);
    assert.strictEqual(again.status, 401);
    // audit trail written (codes never appear — checked in the dedicated audit test)
    const acts = dbEdit(s.dir, db => db.prepare("SELECT action FROM audit").all().map(r => r.action));
    for (const a of ["invite_issued", "invite_redeemed"]) assert.ok(acts.includes(a), "audit action " + a);
  } finally { await s.stop(); }
});

test("expiry: an invite past expires_at cannot redeem (401 + audit reason 'expired')", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const inv = await issue(s.base, adm.cookie, "tst-expiry");
    assert.strictEqual(inv.status, 200);
    dbEdit(s.dir, db => db.prepare("UPDATE invites SET expires_at=? WHERE id=?").run(Date.now() - 1000, inv.json.id));
    const r = await redeem(s.base, inv.json.code);
    assert.strictEqual(r.status, 401);
    const det = dbEdit(s.dir, db => db.prepare("SELECT detail FROM audit WHERE action='redeem_fail' ORDER BY id DESC LIMIT 1").get());
    assert.strictEqual(JSON.parse(det.detail).reason, "expired");
  } finally { await s.stop(); }
});

test("invite revoke: 200 kills the code; re-revoke 409; missing 404; bad id 400; non-admin 403/401", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const inv = await issue(s.base, adm.cookie, "tst-revoke");
    const rv = await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm.cookie, body: { id: inv.json.id } });
    assert.strictEqual(rv.status, 200);
    assert.strictEqual((await redeem(s.base, inv.json.code)).status, 401, "revoked code is dead");
    const det = dbEdit(s.dir, db => db.prepare("SELECT detail FROM audit WHERE action='redeem_fail' ORDER BY id DESC LIMIT 1").get());
    assert.strictEqual(JSON.parse(det.detail).reason, "used", "revocation marks used_at (forensic split lives in audit actions)");
    const again = await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm.cookie, body: { id: inv.json.id } });
    assert.strictEqual(again.status, 409);
    const missing = await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm.cookie, body: { id: 999999 } });
    assert.strictEqual(missing.status, 404);
    for (const badId of ["abc", 0, -1, null, 1.5]) {
      const r = await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm.cookie, body: { id: badId } });
      assert.strictEqual(r.status, 400, "bad id " + String(badId));
    }
    const cash = await (async () => { const i2 = await issue(s.base, adm.cookie, "tst-cash2"); return redeem(s.base, i2.json.code); })();
    const byCashier = await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: cash.cookie, body: { id: inv.json.id } });
    assert.strictEqual(byCashier.status, 403);
    const anon = await call(s.base, "/api/admin/invites/revoke", { method: "POST", body: { id: inv.json.id } });
    assert.strictEqual(anon.status, 401);
    const acts = dbEdit(s.dir, db => db.prepare("SELECT action FROM audit").all().map(r => r.action));
    assert.ok(acts.includes("invite_revoked"));
  } finally { await s.stop(); }
});

test("partial unique index scope: active hashes unique; used rows free the slot; expired-unused still occupies it", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const H = I.codeHash(Buffer.from(PEPPER, "hex"), "12345678");
    const res = dbEdit(s.dir, db => {
      const out = {};
      const ins = (used, exp) => db.prepare("INSERT INTO invites(name,code_hash,expires_at,issued_by,issued_at) VALUES('tst-idx',?,?, 'tst',?)").run(H, exp, Date.now());
      ins(null, Date.now() + 600e3); // active row occupies the slot
      out.duplicateActiveThrows = (() => { try { ins(null, Date.now() + 600e3); return false; } catch (e) { return /CONSTRAINT/i.test(e.message); } })();
      db.prepare("UPDATE invites SET used_at=? WHERE code_hash=?").run(Date.now(), H); // redeem/revoke frees it
      out.usedFreesSlot = (() => { try { ins(null, Date.now() + 600e3); return true; } catch (e) { return false; } })();
      db.prepare("UPDATE invites SET expires_at=? WHERE code_hash=?").run(Date.now() - 1, H); // expire the new row
      out.expiredUnusedStillBlocks = (() => { try { ins(null, Date.now() + 600e3); return false; } catch (e) { return /CONSTRAINT/i.test(e.message); } })();
      return out;
    });
    assert.deepStrictEqual(res, { duplicateActiveThrows: true, usedFreesSlot: true, expiredUnusedStillBlocks: true },
      "issuance collision scope (used_at IS NULL) must match the index exactly");
  } finally { await s.stop(); }
});

test("concurrent redeems of one code: exactly one succeeds (atomic UPDATE..RETURNING, no TOCTOU)", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const inv = await issue(s.base, adm.cookie, "tst-race");
    const rs = await Promise.all(Array.from({ length: 8 }, () => redeem(s.base, inv.json.code)));
    const ok = rs.filter(r => r.status === 200).length;
    const bad = rs.filter(r => r.status === 401).length;
    assert.strictEqual(ok, 1, "exactly one winner");
    assert.strictEqual(bad, 7, "all losers get a fixed 401");
    assert.ok(rs.every(r => r.status === 200 || r.status === 401), "no 5xx under race");
  } finally { await s.stop(); }
});

test("role hardcode (C2): even a hand-inserted invite named 'admin' mints only a cashier session", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    // snapshot the seeded admin users row — the redeem path must leave it untouched (INSERT OR IGNORE)
    const before = dbEdit(s.dir, db => db.prepare("SELECT role,salt,hash FROM users WHERE name='admin'").get());
    assert.strictEqual(before.role, "admin");
    // hand-insert an invite named 'admin' (bypasses validateName — simulates a compromised/legacy DB row)
    dbEdit(s.dir, db => db.prepare("INSERT INTO invites(name,code_hash,expires_at,issued_by,issued_at) VALUES('admin',?,?, 'tst',?)")
      .run(I.codeHash(Buffer.from(PEPPER, "hex"), "87654321"), Date.now() + 600e3, Date.now()));
    const r = await redeem(s.base, "87654321");
    assert.strictEqual(r.status, 200);
    const me = await call(s.base, "/api/me", { cookie: r.cookie });
    assert.strictEqual(me.json.name, "admin"); // session NAME follows the invite row...
    assert.strictEqual(me.json.role, "cashier", "...but the ROLE is hardcoded cashier — never derived");
    const admTry = await call(s.base, "/api/admin/sessions", { cookie: r.cookie });
    assert.strictEqual(admTry.status, 403, "an 'admin'-named cashier session has no admin powers");
    const after = dbEdit(s.dir, db => db.prepare("SELECT role,salt,hash FROM users WHERE name='admin'").get());
    assert.deepStrictEqual(after, before, "INSERT OR IGNORE left the pre-existing admin users row untouched");
  } finally { await s.stop(); }
});

test("name validation over the API: fixed labels, no input echo, valid Arabic names accepted", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const bad = [
      [{ name: "admin" }, "name.admin"], [{ name: "ADMIN" }, "name.admin"], [{ name: " Admin " }, "name.admin"],
      [{ name: "a" }, "name.length"], [{ name: "x".repeat(41) }, "name.length"],
      [{ name: "DistinctFail\x00" }, "name.control"], [{ name: "x\u0085y" }, "name.control"],
      [{ name: 123 }, "name"], [{}, "name"],
    ];
    for (const [body, err] of bad) {
      const rr = await call(s.base, "/api/admin/invites", { method: "POST", cookie: adm.cookie, body });
      assert.strictEqual(rr.status, 400, JSON.stringify(body));
      assert.strictEqual(rr.json.error, err, JSON.stringify(body));
      assert.ok(!JSON.stringify(rr.json).includes("DistinctFail"), "never echoes input");
    }
    const ok = await issue(s.base, adm.cookie, "  نورة  ");
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.name, "نورة", "trimmed");
    const anon = await call(s.base, "/api/admin/invites", { method: "POST", body: { name: "x" } });
    assert.strictEqual(anon.status, 401);
  } finally { await s.stop(); }
});

/* ============================ INTEGRATION: flood control ============================ */
test("per-IP redeem limit: 10/min enforced (11th = 429), other IPs unaffected", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const ip = { headers: { "x-real-ip": "203.0.113.11" } }; // trusted: tests connect from 127.0.0.1
    for (let i = 0; i < 10; i++) {
      const r = await redeem(s.base, "11111111", ip);
      assert.strictEqual(r.status, 401, "attempt " + (i + 1) + " processed (wrong code)");
    }
    const r11 = await redeem(s.base, "11111111", ip);
    assert.strictEqual(r11.status, 429, "11th within the minute is rate-limited");
    const other = await redeem(s.base, "11111111", { headers: { "x-real-ip": "203.0.113.12" } });
    assert.strictEqual(other.status, 401, "a different IP keeps its own budget");
  } finally { await s.stop(); }
});

test("global failure cap: 15 fails / 10 min across all IPs -> 429 window (even valid codes)", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const inv = await issue(s.base, adm.cookie, "tst-globalcap");
    for (let i = 0; i < 15; i++) { // 15 distinct IPs, one wrong code each — per-IP limits never trip
      const r = await redeem(s.base, otherCode(inv.json.code), { headers: { "x-real-ip": "203.0.113." + (21 + i) } });
      assert.strictEqual(r.status, 401, "fail " + (i + 1));
    }
    const r16 = await redeem(s.base, otherCode(inv.json.code), { headers: { "x-real-ip": "203.0.113.36" } });
    assert.strictEqual(r16.status, 429, "cap tripped globally — a fresh IP is locked out too");
    const valid = await redeem(s.base, inv.json.code, { headers: { "x-real-ip": "203.0.113.37" } });
    assert.strictEqual(valid.status, 429, "the window 429s everything, valid code included");
    const stillOutstanding = dbEdit(s.dir, db => db.prepare("SELECT used_at FROM invites WHERE id=?").get(inv.json.id));
    assert.strictEqual(stillOutstanding.used_at, null, "no invite was consumed by the flood");
    const fails = dbEdit(s.dir, db => db.prepare("SELECT COUNT(*) n FROM audit WHERE action='redeem_fail'").get().n);
    assert.ok(fails >= 15, "failures audited (bounded detail)");
  } finally { await s.stop(); }
});

test("garbage redeem bodies degrade to 401 — never 500", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    for (const body of [{ code: "123" }, { code: "abcdefgh" }, {}, { code: 12345678 }, { code: null }, { code: "123456789" }]) {
      const r = await redeem(s.base, undefined, { body });
      assert.strictEqual(r.status, 401, JSON.stringify(body));
    }
    const raw = await fetch(s.base + "/api/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: "{{{not json" });
    assert.strictEqual(raw.status, 401, "malformed JSON body -> 401, not 500");
    const noCt = await fetch(s.base + "/api/redeem", { method: "POST", body: '{"code":"12345678"}' });
    assert.strictEqual(noCt.status, 415, "content-type gate still applies (Phase 0 behavior)");
  } finally { await s.stop(); }
});

/* ============================ INTEGRATION: pepper posture ============================ */
test("INVITE_PEPPER absent: code login fails closed (503), admin unaffected, loud log line", async t => {
  const s = await startServer({ env: { INVITE_PEPPER: null } }); t.after(() => rmSafe(s.dir));
  try {
    assert.match(s.stderr(), /INVITE_PEPPER/, "boot explains the disabled state");
    const adm = await adminLogin(s.base);
    assert.strictEqual(adm.status, 200, "admin login unaffected");
    const inv = await issue(s.base, adm.cookie, "tst-nopepper");
    assert.strictEqual(inv.status, 503);
    const r = await redeem(s.base, "12345678");
    assert.strictEqual(r.status, 503);
    assert.match(s.stderr(), /redeem rejected/, "each denied redeem is logged");
  } finally { await s.stop(); }
});

test("INVITE_PEPPER invalid or too short: crash-fast, value never echoed", async () => {
  for (const bad of ["not hex @ value", "ab".repeat(16), "0123456789abcdef"]) { // 32 chars = 16 bytes < 32 required
    await assert.rejects(startServer({ env: { INVITE_PEPPER: bad } }), e => {
      assert.match(e.message, /INVITE_PEPPER invalid/);
      assert.ok(!e.message.includes(bad), "the invalid value is never echoed");
      return true;
    }, "bad pepper: " + bad.slice(0, 6) + "...");
  }
});

test("pepper rotation invalidates outstanding codes (no silent ephemeral pepper)", async t => {
  const dir = tmpDir("jassar-p2-rot-"); t.after(() => rmSafe(dir));
  const s1 = await startServer({ dataDir: dir });
  let code;
  try {
    const adm = await adminLogin(s1.base);
    code = (await issue(s1.base, adm.cookie, "tst-rotation")).json.code;
  } finally { await s1.stop(); }
  resetTotpReplay(dir); // s1's admin login accepted a TOTP step; s3 must not collide with the replay guard
  const s2 = await startServer({ dataDir: dir, env: { INVITE_PEPPER: PEPPER2 } });
  try {
    assert.strictEqual((await redeem(s2.base, code)).status, 401, "old code cannot redeem under a new pepper");
  } finally { await s2.stop(); }
  // and the same pepper across a restart keeps everything working (env pepper is durable)
  const s3 = await startServer({ dataDir: dir, env: { INVITE_PEPPER: PEPPER2 } });
  try {
    const adm = await adminLogin(s3.base);
    const c2 = (await issue(s3.base, adm.cookie, "tst-rotation2")).json.code;
    assert.strictEqual((await redeem(s3.base, c2)).status, 200);
  } finally { await s3.stop(); }
});

/* ============================ INTEGRATION: session management ============================ */
test("admin sessions list: surrogate ids only, no token material, current flag, revoke semantics", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base, undefined, undefined, { headers: { "user-agent": "P2-AdminDesk/2.0" } });
    const i1 = await issue(s.base, adm.cookie, "tst-sess1");
    const c1 = await redeem(s.base, i1.json.code);
    const i2 = await issue(s.base, adm.cookie, "tst-sess2");
    const c2 = await redeem(s.base, i2.json.code);
    const raw = await fetch(s.base + "/api/admin/sessions", { headers: { cookie: adm.cookie } });
    const list = await raw.json();
    const text = JSON.stringify(list);
    // key hygiene: exact field set, no token material anywhere
    const wantKeys = ["createdAt", "current", "device", "id", "lastOrderAt", "lastSeen", "name", "role"];
    for (const row of list) assert.deepStrictEqual(Object.keys(row).sort(), wantKeys);
    assert.ok(!text.includes("token"), "no token field of any kind");
    assert.ok(!text.includes(cookieToken(adm.cookie)) && !text.includes(cookieToken(c1.cookie)) && !text.includes(cookieToken(c2.cookie)), "no token VALUES leak");
    assert.ok(!/[0-9a-f]{64}/.test(text.replace(/"id":\d+/g, "")), "no 64-hex digests (token hashes) leak");
    // content: 3 sessions, current flag on the caller, device recorded for all
    assert.strictEqual(list.length, 3);
    const admRow = list.find(r => r.current);
    assert.ok(admRow && admRow.role === "admin" && admRow.name === "admin");
    assert.strictEqual(list.filter(r => r.current).length, 1);
    assert.ok(list.every(r => r.device), "device captured for login and redeem sessions");
    assert.ok(admRow.device.includes("P2-AdminDesk"));
    // revoke by surrogate id: the cashier cookie dies, the other survives
    const tgt = list.find(r => r.name === "tst-sess1");
    const rv = await call(s.base, "/api/admin/sessions/revoke", { method: "POST", cookie: adm.cookie, body: { id: tgt.id } });
    assert.strictEqual(rv.status, 200);
    assert.strictEqual((await call(s.base, "/api/me", { cookie: c1.cookie })).status, 401, "revoked session is dead immediately");
    assert.strictEqual((await call(s.base, "/api/me", { cookie: c2.cookie })).status, 200);
    // self-revoke refused; logout is the way
    const admSessId = list.find(r => r.current).id;
    const self = await call(s.base, "/api/admin/sessions/revoke", { method: "POST", cookie: adm.cookie, body: { id: admSessId } });
    assert.strictEqual(self.status, 400);
    assert.strictEqual((await call(s.base, "/api/me", { cookie: adm.cookie })).status, 200, "admin session still valid after refused self-revoke");
    // non-admin + anon
    assert.strictEqual((await call(s.base, "/api/admin/sessions/revoke", { method: "POST", cookie: c2.cookie, body: { id: tgt.id } })).status, 403);
    assert.strictEqual((await call(s.base, "/api/admin/sessions")).status, 401);
    const acts = dbEdit(s.dir, db => db.prepare("SELECT detail FROM audit WHERE action='session_revoked' ORDER BY id DESC LIMIT 1").get());
    assert.ok(acts && JSON.parse(acts.detail).id === tgt.id);
  } finally { await s.stop(); }
});

test("admin credential change at boot revokes admin sessions; cashier sessions survive; plain restart revokes nothing", async t => {
  const dir = tmpDir("jassar-p2-boot-"); t.after(() => rmSafe(dir));
  // A: admin + one cashier session
  const a = await startServer({ dataDir: dir });
  let cAdm, cCash;
  try {
    cAdm = await adminLogin(a.base);
    const inv = await issue(a.base, cAdm.cookie, "tst-boot-cash");
    cCash = await redeem(a.base, inv.json.code);
  } finally { await a.stop(); }
  // B: admin password rotated via env -> admin sessions revoked, cashier untouched
  resetTotpReplay(dir); // A's admin login accepted a TOTP step; B logs in again on the same dataDir
  const b = await startServer({ dataDir: dir, env: { ADMIN_PASSWORD: tstPw2 } });
  let cAdm2;
  try {
    assert.strictEqual((await call(b.base, "/api/me", { cookie: cAdm.cookie })).status, 401, "admin session revoked after password rotation");
    assert.strictEqual((await call(b.base, "/api/me", { cookie: cCash.cookie })).status, 200, "cashier session survives");
    assert.match(b.stdoutText(), /admin session\(s\) after credential change/);
    cAdm2 = await adminLogin(b.base, tstPw2);
    assert.strictEqual(cAdm2.status, 200, "login works with the rotated password");
  } finally { await b.stop(); }
  // C: TOTP secret rotated via env -> admin sessions revoked again, cashier untouched.
  // (last_totp_step is cleared first: the Phase 0 replay guard rejects a step <= the last ACCEPTED step, and a
  // secret rotation inside the same 30s window would otherwise collide with the old secret's accepted step.)
  resetTotpReplay(dir);
  const c = await startServer({ dataDir: dir, env: { ADMIN_PASSWORD: tstPw2, ADMIN_TOTP_SECRET: SEED2_B32 } });
  let cAdm3;
  try {
    assert.strictEqual((await call(c.base, "/api/me", { cookie: cAdm2.cookie })).status, 401, "admin session revoked after TOTP rotation");
    cAdm3 = await adminLogin(c.base, tstPw2, SEED2_B32);
    assert.strictEqual(cAdm3.status, 200, "login works with the rotated secret");
    assert.strictEqual((await call(c.base, "/api/me", { cookie: cCash.cookie })).status, 200, "cashier session survives TOTP rotation");
  } finally { await c.stop(); }
  // D: plain restart, same credentials -> nothing revoked
  const d = await startServer({ dataDir: dir, env: { ADMIN_PASSWORD: tstPw2, ADMIN_TOTP_SECRET: SEED2_B32 } });
  try {
    assert.strictEqual((await call(d.base, "/api/me", { cookie: cAdm3.cookie })).status, 200, "admin session survives a plain restart");
    assert.strictEqual((await call(d.base, "/api/me", { cookie: cCash.cookie })).status, 200, "cashier session survives a plain restart");
    assert.ok(!d.stdoutText().includes("after credential change"), "no revocation on an unchanged boot");
  } finally { await d.stop(); }
});

/* ============================ INTEGRATION: retired shared password ============================ */
test("CASHIER_PASSWORD retired: login path answers 410 + audited; no users row seeded; admin/code paths fine", async t => {
  const s = await startServer({ env: { CASHIER_PASSWORD: null } }); t.after(() => rmSafe(s.dir));
  try {
    const r = await call(s.base, "/api/login", { method: "POST", body: { name: "cashier", password: "anything-at-all" } });
    assert.strictEqual(r.status, 410, "410 Gone — documented removal behavior");
    assert.ok(!JSON.stringify(r.json).includes("anything"), "no echo");
    const det = dbEdit(s.dir, db => db.prepare("SELECT detail FROM audit WHERE action='login_fail' ORDER BY id DESC LIMIT 1").get());
    assert.strictEqual(JSON.parse(det.detail).reason, "cashier_password_retired");
    const row = dbEdit(s.dir, db => db.prepare("SELECT 1 x FROM users WHERE name='cashier'").get());
    assert.strictEqual(row, undefined, "no shared 'cashier' user row is seeded when the env key is absent");
    const adm = await adminLogin(s.base);
    assert.strictEqual(adm.status, 200, "admin login unaffected");
    const inv = await issue(s.base, adm.cookie, "tst-retired");
    assert.strictEqual((await redeem(s.base, inv.json.code)).status, 200, "code login is the working path");
    // a stale 'cashier' row in the DB does NOT resurrect the password path (gate is env-based, pre-scrypt)
    dbEdit(s.dir, db => db.prepare("INSERT OR IGNORE INTO users VALUES('cashier','cashier',?,?)").run("00".repeat(16), "11".repeat(32)));
    const stale = await call(s.base, "/api/login", { method: "POST", body: { name: "cashier", password: "11111111" } });
    assert.strictEqual(stale.status, 410);
  } finally { await s.stop(); }
});

test("CASHIER_PASSWORD still set: Phase 0/1 behavior preserved (frozen suites pin this)", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const r = await call(s.base, "/api/login", { method: "POST", body: { name: "cashier", password: tstBeta } });
    assert.strictEqual(r.status, 200);
    assert.ok(r.setCookie.join(" ").includes("Max-Age=34560000"));
    const bad = await call(s.base, "/api/login", { method: "POST", body: { name: "cashier", password: "wrong-password-x" } });
    assert.strictEqual(bad.status, 401);
  } finally { await s.stop(); }
});

/* ============================ INTEGRATION: audit hygiene ============================ */
test("audit hygiene: invite codes NEVER appear in any audit row; redeem_fail detail stays bounded", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const codes = [];
    let i2;
    for (const n of ["tst-aud1", "tst-aud2"]) { const iv = await issue(s.base, adm.cookie, n); codes.push(iv.json.code); if (n === "tst-aud2") i2 = iv; }
    await redeem(s.base, codes[0]);
    await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm.cookie, body: { id: i2.json.id } });
    await redeem(s.base, otherCode(codes[1])); // one failure
    const rows = dbEdit(s.dir, db => db.prepare("SELECT at,actor,action,detail FROM audit").all());
    const dump = JSON.stringify(rows);
    for (const c of codes) assert.ok(!dump.includes(c), "a plaintext code leaked into the audit table");
    const actions = new Set(rows.map(r => r.action));
    for (const a of ["invite_issued", "invite_redeemed", "invite_revoked", "redeem_fail"]) assert.ok(actions.has(a), "audit action " + a);
    const fail = rows.filter(r => r.action === "redeem_fail").pop();
    const d = JSON.parse(fail.detail);
    assert.deepStrictEqual(Object.keys(d).sort(), ["ip", "reason"], "redeem_fail detail is bounded (no body dumps)");
    assert.strictEqual(d.reason, "nomatch");
  } finally { await s.stop(); }
});

/* ============================ PAGE-LEVEL client contract ============================ */
test("client contract: /login serves the 8-digit code field; external JS only; sync.js markers served", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const page = await fetch(s.base + "/login");
    assert.strictEqual(page.status, 200);
    const html = await page.text();
    assert.match(html, /id="c"[^>]*pattern="\[0-9\]\{8\}"/, "single 8-digit code field present");
    assert.match(html, /maxlength="8"/);
    assert.match(html, /inputmode="numeric"/);
    assert.match(html, /id="otp"/, "admin TOTP field still present");
    // CSP discipline: no inline script/style/handlers anywhere in the login page
    assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), "no inline <script>");
    assert.ok(!/\sstyle\s*=/i.test(html), "no style attributes");
    assert.ok(!/\son(click|load|error|submit|change|input|focus|blur)\s*=/i.test(html), "no inline event handlers");
    const lj = await fetch(s.base + "/server/login.js");
    assert.strictEqual(lj.status, 200, "login.js is served publicly (pre-login asset)");
    const ljText = await lj.text();
    assert.ok(ljText.includes("/api/redeem"), "cashier mode posts the code to /api/redeem");
    assert.ok(ljText.includes("/api/login"), "admin mode still posts to /api/login");
    const adm = await adminLogin(s.base);
    const sj = await fetch(s.base + "/server/sync.js", { headers: { cookie: adm.cookie } });
    assert.strictEqual(sj.status, 200);
    const sjText = await sj.text();
    for (const marker of ["decideUpload", "jc_queue_err", "jc_queue_owner", "on401", "SRV_CACHE_KEYS"])
      assert.ok(sjText.includes(marker), "sync.js served with Phase 2 marker " + marker);
    const root = await fetch(s.base + "/", { headers: { cookie: adm.cookie } });
    assert.strictEqual(root.status, 200);
    const rootText = await root.text();
    assert.ok(rootText.includes('<script src="server/sync.js"></script>'), "sync.js still injected after store.js");
  } finally { await s.stop(); }
});