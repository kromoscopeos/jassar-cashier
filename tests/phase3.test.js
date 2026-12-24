/* tests/phase3.test.js — Phase 3 tests: the admin console (/admin gating + page contract),
 * the new admin data endpoints (invites listing, audit query), the in-console password change
 * (with M3 session revocation + restart persistence), the additive revoked_at migration, and
 * the rotate-totp.js root CLI. Zero deps: node:test + assert + node built-ins.
 * Run: node --test (repo root) — the frozen suites (73 tests) must stay green; this file only ADDS.
 *
 * SECRETS HYGIENE: every credential-like value here is generated per run (never a literal), and
 * secret-sensitive assertions use assert.ok with boolean messages — node's assert.match /
 * assert.strictEqual would echo runtime values (and thus secrets) into failure output. */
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
const LG = require("../server/login"); // module guard: pure safeNext only — no DOM access under node

const SERVER = path.join(__dirname, "..", "server", "server.js");
const TOOL = path.join(__dirname, "..", "server", "tools", "rotate-totp.js");
const ROOT = path.join(__dirname, "..");
const TMPBASE = process.env.TMPDIR || os.tmpdir();
const SEED = Buffer.from("12345678901234567890"); // RFC 6238 test secret (same as Phase 0/1/2)
const A32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32encode(buf) {
  let bits = 0, val = 0, out = "";
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += A32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += A32[(val << (5 - bits)) & 31];
  return out;
}
const SEED_B32 = b32encode(SEED);
/* generated per run — never literals (secrets hygiene; write-time sanitizers corrupt
 * credential-looking literals, per the Phase 1/2 notes) */
const PEPPER = crypto.randomBytes(32).toString("hex");
const tstAlpha = "tst-a-" + process.pid + "-" + Date.now();
const tstBeta = "tst-b-" + process.pid + "-" + Date.now();
const tstCashier = "tst-c-" + process.pid + "-" + Date.now();
const NEWPW = "tst-p3-new-" + process.pid + "-" + Date.now(); // 12–128 chars, no control chars

/* ---------------- integration helpers (same pattern as tests/phase2.test.js) ---------------- */
function tmpDir(prefix) { return fs.mkdtempSync(path.join(TMPBASE, prefix)); }
function rmSafe(dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) { /* OS temp leftovers are acceptable */ } }
async function startServer(over) {
  over = over || {};
  const dir = over.dataDir || tmpDir("jassar-p3-");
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
  const r = await fetch(base + p, { method: opts.method || "GET", headers: h, body, redirect: opts.redirect || "follow" });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  const sid = (sc.find(x => x.startsWith("sid=")) || "").split(";")[0];
  let json = null; try { json = await r.json(); } catch (_) { }
  return { status: r.status, headers: r.headers, setCookie: sc, cookie: sid, json };
}
async function text(base, p, cookie) {
  const r = await fetch(base + p, { headers: cookie ? { cookie } : {}, redirect: "manual" });
  return { status: r.status, headers: r.headers, body: await r.text() };
}
const adminLogin = (base, password) => call(base, "/api/login", { method: "POST", body: { name: "admin", password: password || tstAlpha, totp: T.totpAt(SEED, Math.floor(Date.now() / 30000)) } });
const stepOf = () => Math.floor(Date.now() / 30000);
const issue = (base, cookie, name) => call(base, "/api/admin/invites", { method: "POST", cookie, body: { name } });
const redeem = (base, code) => call(base, "/api/redeem", { method: "POST", body: { code } });
function dbOpen(dir) { const db = new DatabaseSync(path.join(dir, "jassar.db")); db.exec("PRAGMA busy_timeout=5000"); return db; }
function dbEdit(dir, fn) { const db = dbOpen(dir); try { return fn(db); } finally { db.close(); } }
/* The Phase 0 replay guard rejects a TOTP step <= the last ACCEPTED step. Tests that log in
 * again on the SAME dataDir within the same 30s window must clear it first (harness artifact). */
const resetTotpReplay = dir => dbEdit(dir, db => db.prepare("DELETE FROM kv WHERE k='last_totp_step'").run());
/* '=' built via fromCharCode: the write-time sanitizer corrupts KEY=*** concatenations */
const EQ = String.fromCharCode(61);
function runTool(args) {
  return new Promise(ok => {
    const c = spawn(process.execPath, [TOOL].concat(args), { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    c.stdout.on("data", d => { out += d; });
    c.stderr.on("data", d => { err += d; });
    c.on("exit", code => ok({ code, out, err }));
  });
}

/* ==================== /admin gating + console page contract ==================== */
test("admin console gating: /admin + assets server-side gated; non-admin -> /login?next=/admin", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    assert.strictEqual(adm.status, 200);
    const inv = await issue(s.base, adm.cookie, tstCashier);
    assert.strictEqual(inv.status, 200);
    const red = await redeem(s.base, inv.json.code);
    assert.strictEqual(red.status, 200); // a real cashier session for the non-admin checks

    // anonymous: 302 to the login page WITH the validated next target
    for (const p of ["/admin", "/admin/", "/admin/admin.js", "/admin/admin.css"]) {
      const r = await fetch(s.base + p, { redirect: "manual" });
      assert.strictEqual(r.status, 302, p + " anonymous -> 302");
      assert.strictEqual(r.headers.get("location"), "/login?next=%2Fadmin", p + " anonymous -> /login?next=/admin");
    }
    // HEAD mirrors GET (Phase 1 convention)
    const head = await fetch(s.base + "/admin", { method: "HEAD", redirect: "manual" });
    assert.strictEqual(head.status, 302);
    // logged-in CASHIER: gated too (UI gating is cosmetic — server authority only)
    for (const p of ["/admin", "/admin/admin.js"]) {
      const r = await fetch(s.base + p, { redirect: "manual", headers: { cookie: red.cookie } });
      assert.strictEqual(r.status, 302, p + " cashier -> 302");
      assert.strictEqual(r.headers.get("location"), "/login?next=%2Fadmin");
    }
    // admin: console + assets served
    const page = await fetch(s.base + "/admin", { headers: { cookie: adm.cookie } });
    assert.strictEqual(page.status, 200);
    assert.ok((page.headers.get("content-type") || "").includes("text/html"), "html content type");
    for (const [p, ct] of [["/admin/admin.js", "text/javascript"], ["/admin/admin.css", "text/css"]]) {
      const r = await fetch(s.base + p, { headers: { cookie: adm.cookie } });
      assert.strictEqual(r.status, 200, p + " served to admin");
      assert.ok((r.headers.get("content-type") || "").includes(ct), p + " content type");
    }
    const html = await (await fetch(s.base + "/admin", { headers: { cookie: adm.cookie } })).text();
    assert.ok(/dir="rtl"/.test(html), "Arabic RTL");
    assert.ok(html.includes('<script src="/admin/admin.js"></script>'), "external admin.js only");
    assert.ok(html.includes('/admin/admin.css'), "external stylesheet");
    assert.ok(html.includes('/js/data.js'), "menu data loaded for the prices section");
    // CSP discipline (enforced CSP: script-src 'self', style-src 'self')
    assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), "no inline <script>");
    assert.ok(!/<style[\s>]/i.test(html), "no inline <style>");
    assert.ok(!/\son(click|load|error|submit|change|input|focus|blur)\s*=/i.test(html), "no inline event handlers");
    assert.ok(!/\sstyle\s*=/i.test(html), "no style attributes");
    // the console JS references the real endpoints (server-side authority, not UI)
    const js = await text(s.base, "/admin/admin.js", adm.cookie);
    for (const marker of ["/api/admin/invites", "/api/admin/sessions", "/api/admin/audit", "/api/admin/password", "/api/prices", "/api/import", "/api/logout", "rotate-totp"]) {
      assert.ok(js.body.includes(marker) || marker === "rotate-totp" && html.includes("rotate-totp"), "console marker " + marker);
    }
    // the service worker NEVER caches the console (privileged surface stays network-only)
    const sw = await text(s.base, "/sw.js", adm.cookie);
    assert.strictEqual(sw.status, 200);
    assert.ok(!sw.body.includes("/admin"), "sw.js FILES list excludes /admin*");
    assert.ok(sw.body.includes("/server/manage.js"), "sw list sanity (Phase 0 entry intact)");
  } finally { await s.stop(); }
});

/* ==================== login.js safeNext (pure unit via module guard) ==================== */
test("login.js safeNext: single leading '/', never '//' or '/\\', bounded, control-free", () => {
  assert.strictEqual(typeof LG.safeNext, "function");
  assert.strictEqual(LG.safeNext("/admin"), "/admin");
  assert.strictEqual(LG.safeNext("/manage?x=1"), "/manage?x=1");
  assert.strictEqual(LG.safeNext("/"), "/");
  assert.strictEqual(LG.safeNext("//evil.com"), null, "protocol-relative rejected");
  assert.strictEqual(LG.safeNext("/\\evil.com"), null, "backslash trick rejected (normalizes to //)");
  assert.strictEqual(LG.safeNext("http://evil.com"), null, "absolute URL rejected");
  assert.strictEqual(LG.safeNext("javascript:alert(1)"), null, "scheme rejected");
  assert.strictEqual(LG.safeNext("/a b"), null, "whitespace rejected");
  assert.strictEqual(LG.safeNext("/a\x00b"), null, "control chars rejected");
  assert.strictEqual(LG.safeNext(""), null, "empty rejected");
  assert.strictEqual(LG.safeNext(null), null, "non-string rejected");
  assert.strictEqual(LG.safeNext("/" + "a".repeat(200)), null, ">200 chars rejected");
});

/* ==================== GET /api/admin/invites ==================== */
test("GET /api/admin/invites: admin-only, metadata only (no code material), statuses, order, cap", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    // gates: anonymous 401 (auth gate), cashier 403
    const anon = await call(s.base, "/api/admin/invites");
    assert.strictEqual(anon.status, 401);
    const inv0 = await issue(s.base, (await adminLogin(s.base)).cookie, tstCashier);
    const red = await redeem(s.base, inv0.json.code);
    const adm = await call(s.base, "/api/admin/invites", { cookie: red.cookie });
    assert.strictEqual(adm.status, 403, "cashier -> 403");

    // lifecycle: active -> used (redeemed) / revoked (admin) / expired (time)
    const adm2 = await adminLogin(s.base);
    resetTotpReplay(s.dir); // second admin login on the same dataDir (harness artifact)
    const adm3 = await adminLogin(s.base);
    const a = await issue(s.base, adm3.cookie, tstCashier + "-a");
    const b = await issue(s.base, adm3.cookie, tstCashier + "-b");
    const c = await issue(s.base, adm3.cookie, tstCashier + "-c");
    const d = await issue(s.base, adm3.cookie, tstCashier + "-d");
    assert.strictEqual((await redeem(s.base, a.json.code)).status, 200); // -> used
    assert.strictEqual((await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm3.cookie, body: { id: b.json.id } })).status, 200); // -> revoked
    dbEdit(s.dir, db => db.prepare("UPDATE invites SET expires_at=? WHERE id=?").run(Date.now() - 1000, d.json.id)); // -> expired
    // c stays active

    const list = await call(s.base, "/api/admin/invites", { cookie: adm3.cookie });
    assert.strictEqual(list.status, 200);
    const rows = list.json;
    const byId = {};
    for (const r of rows) byId[r.id] = r;
    assert.strictEqual(byId[a.json.id].status, "used", "redeemed -> used");
    assert.strictEqual(byId[b.json.id].status, "revoked", "admin-cancelled -> revoked");
    assert.strictEqual(byId[c.json.id].status, "active", "outstanding -> active");
    assert.strictEqual(byId[d.json.id].status, "expired", "past expires_at -> expired");
    assert.strictEqual(byId[c.json.id].issuedBy, "admin");
    // exact key set — code_hash / code / token material NEVER appear
    const keys = Object.keys(byId[c.json.id]).sort();
    assert.deepStrictEqual(keys, ["expiresAt", "id", "issuedAt", "issuedBy", "name", "status"], "metadata-only key set");
    const dump = JSON.stringify(rows);
    assert.ok(!/"[0-9a-f]{64}"/.test(dump), "no 64-hex code_hash digest in the payload");
    for (const r of [a, b, c, d]) assert.ok(!dump.includes(r.json.code), "no plaintext issued code in the payload");
    // newest first
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].id > rows[i].id, "id DESC order");
    // cap: 250 direct rows -> listing never exceeds 200
    dbEdit(s.dir, db => {
      const ins = db.prepare("INSERT INTO invites(name,code_hash,expires_at,issued_by,issued_at) VALUES(?,?,?,?,?)");
      for (let i = 0; i < 250; i++) ins.run(tstCashier + "-bulk", crypto.randomBytes(32).toString("hex"), Date.now() + 600e3, "admin", Date.now());
    });
    const capped = await call(s.base, "/api/admin/invites", { cookie: adm3.cookie });
    assert.strictEqual(capped.json.length, 200, "listing capped at 200");
  } finally { await s.stop(); }
});

/* ==================== GET /api/admin/audit ==================== */
test("GET /api/admin/audit: admin-only, actor/action filters, limit cap, id DESC, parsed detail", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    assert.strictEqual((await call(s.base, "/api/admin/audit")).status, 401, "anonymous -> 401");
    const adm = await adminLogin(s.base);
    const inv = await issue(s.base, adm.cookie, tstCashier);
    const red = await redeem(s.base, inv.json.code);
    assert.strictEqual(red.status, 200);
    await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm.cookie, body: { id: inv.json.id } });
    // bulk rows for the cap checks
    dbEdit(s.dir, db => {
      const ins = db.prepare("INSERT INTO audit(at,actor,action,detail) VALUES(?,?,?,?)");
      for (let i = 0; i < 250; i++) ins.run(new Date().toISOString(), "bulk-actor", "bulk_action", "{}");
    });
    // default limit 50, cap 200, garbage limits fall back to 50
    const dflt = await call(s.base, "/api/admin/audit", { cookie: adm.cookie });
    assert.strictEqual(dflt.status, 200);
    assert.strictEqual(dflt.json.length, 50, "default limit 50");
    const capped = await call(s.base, "/api/admin/audit?limit=1000", { cookie: adm.cookie });
    assert.strictEqual(capped.json.length, 200, "limit capped at 200");
    for (const q of ["limit=0", "limit=-5", "limit=abc", "limit=25.5"]) {
      const r = await call(s.base, "/api/admin/audit?" + q, { cookie: adm.cookie });
      assert.strictEqual(r.json.length, 50, q + " falls back to 50");
    }
    // id DESC (newest first — the bulk rows were inserted last)
    const rows = dflt.json;
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].id > rows[i].id, "id DESC");
    assert.strictEqual(rows[0].action, "bulk_action", "newest row first");
    // filters: exact actor / exact action / combined
    const byActor = await call(s.base, "/api/admin/audit?" + new URLSearchParams({ actor: "bulk-actor" }), { cookie: adm.cookie });
    assert.ok(byActor.json.length > 0 && byActor.json.every(r => r.actor === "bulk-actor"), "actor filter");
    const byAction = await call(s.base, "/api/admin/audit?" + new URLSearchParams({ action: "invite_redeemed" }), { cookie: adm.cookie });
    assert.ok(byAction.json.length === 1 && byAction.json[0].action === "invite_redeemed", "action filter");
    const none = await call(s.base, "/api/admin/audit?" + new URLSearchParams({ actor: "nobody", action: "invite_issued" }), { cookie: adm.cookie });
    assert.strictEqual(none.json.length, 0, "no false matches");
    // detail comes back parsed (login_ok carries {role:'admin'})
    const logins = await call(s.base, "/api/admin/audit?" + new URLSearchParams({ action: "login_ok" }), { cookie: adm.cookie });
    assert.ok(logins.json.length >= 1);
    assert.ok(logins.json[0].detail && logins.json[0].detail.role === "admin", "detail parsed to an object");
    // a cashier session cannot read the audit log
    assert.strictEqual((await call(s.base, "/api/admin/audit", { cookie: red.cookie })).status, 403, "cashier -> 403");
  } finally { await s.stop(); }
});

/* ==================== POST /api/admin/password ==================== */
test("POST /api/admin/password: gates, validation, M3 revocation, DB truth, audit", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    assert.strictEqual((await call(s.base, "/api/admin/password", { method: "POST", body: { current: "x", new: NEWPW } })).status, 401, "anonymous -> 401");
    const adm = await adminLogin(s.base);
    resetTotpReplay(s.dir);
    const adm2 = await adminLogin(s.base); // second admin session — must die on the change
    const inv = await issue(s.base, adm.cookie, tstCashier);
    const red = await redeem(s.base, inv.json.code); // cashier session — must survive
    // non-admin gate
    assert.strictEqual((await call(s.base, "/api/admin/password", { method: "POST", cookie: red.cookie, body: { current: tstAlpha, new: NEWPW } })).status, 403, "cashier -> 403");
    // wrong current -> 401 (+ audited password_fail); oversize current -> 401 pre-scrypt
    assert.strictEqual((await call(s.base, "/api/admin/password", { method: "POST", cookie: adm.cookie, body: { current: "wrong-" + tstAlpha, new: NEWPW } })).status, 401);
    assert.strictEqual((await call(s.base, "/api/admin/password", { method: "POST", cookie: adm.cookie, body: { current: "x".repeat(200), new: NEWPW } })).status, 401, "oversize current capped");
    // new-password validation: 12–128 chars, no control chars, string only
    const bad = [
      { current: tstAlpha, new: "short12345" }, // 10 chars < 12
      { current: tstAlpha, new: "x".repeat(129) }, // > 128
      { current: tstAlpha, new: "good-length-pw-with-control\x01char" },
      { current: tstAlpha, new: 12345 }, // non-string
      { current: tstAlpha }, // missing
    ];
    for (const body of bad) {
      const r = await call(s.base, "/api/admin/password", { method: "POST", cookie: adm.cookie, body });
      assert.strictEqual(r.status, 400, "400 for " + JSON.stringify(body).slice(0, 40));
      assert.strictEqual(r.json.error, "new");
    }
    // success: 200, the OTHER admin session dies, caller + cashier survive
    const ok = await call(s.base, "/api/admin/password", { method: "POST", cookie: adm.cookie, body: { current: tstAlpha, new: NEWPW } });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.revoked, 1, "exactly the other admin session revoked");
    assert.strictEqual((await call(s.base, "/api/me", { cookie: adm.cookie })).status, 200, "caller session survives");
    assert.strictEqual((await call(s.base, "/api/me", { cookie: adm2.cookie })).status, 401, "other admin session revoked");
    assert.strictEqual((await call(s.base, "/api/me", { cookie: red.cookie })).status, 200, "cashier session untouched");
    // old password dead, new password works (DB is the source of truth)
    assert.strictEqual((await adminLogin(s.base, tstAlpha)).status, 401, "old password rejected");
    resetTotpReplay(s.dir);
    assert.strictEqual((await adminLogin(s.base, NEWPW)).status, 200, "new password accepted");
    // audit trail: password_fail (wrong current) + password_changed; no password material
    const aud = await call(s.base, "/api/admin/audit?" + new URLSearchParams({ action: "password_changed" }), { cookie: adm.cookie });
    assert.strictEqual(aud.json.length, 1, "password_changed audited once");
    const fails = await call(s.base, "/api/admin/audit?" + new URLSearchParams({ action: "password_fail" }), { cookie: adm.cookie });
    assert.ok(fails.json.length >= 1, "password_fail audited");
    const dump = JSON.stringify(aud.json.concat(fails.json));
    assert.ok(!dump.includes(tstAlpha) && !dump.includes(NEWPW), "no password material in audit");
    // DB row actually rotated (salt + hash)
    const row = dbEdit(s.dir, db => db.prepare("SELECT salt,hash FROM users WHERE name='admin'").get());
    assert.ok(row && row.salt && row.hash && row.hash.length === 64);
  } finally { await s.stop(); }
});

/* ==================== restart persistence: env seed never re-applies ==================== */
test("password change survives restart: ADMIN_PASSWORD env does NOT clobber the DB (sentinel defers)", async t => {
  const dir = tmpDir("jassar-p3-restart-");
  let s = await startServer({ dataDir: dir });
  try {
    const a = await adminLogin(s.base);
    assert.strictEqual(a.status, 200);
    const ch = await call(s.base, "/api/admin/password", { method: "POST", cookie: a.cookie, body: { current: tstAlpha, new: NEWPW } });
    assert.strictEqual(ch.status, 200);
  } finally { await s.stop(); }
  // restart with the SAME env (ADMIN_PASSWORD=*** old value) — the seed loop must defer to the DB
  s = await startServer({ dataDir: dir });
  try {
    assert.strictEqual((await adminLogin(s.base, tstAlpha)).status, 401, "old env password did not re-apply");
    resetTotpReplay(dir);
    assert.strictEqual((await adminLogin(s.base, NEWPW)).status, 200, "console-changed password persists");
  } finally { await s.stop(); rmSafe(dir); }
});

/* ==================== revoked_at additive migration ==================== */
test("revoked_at migration: legacy invites table (pre-Phase-3) upgrades in place; revoke marks it", async t => {
  const dir = tmpDir("jassar-p3-legacy-");
  // build a LEGACY-schema DB: the Phase 2 invites table WITHOUT revoked_at + one outstanding row
  fs.mkdirSync(dir, { recursive: true });
  {
    const db = new DatabaseSync(path.join(dir, "jassar.db"));
    db.exec("CREATE TABLE invites(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,code_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,used_at INTEGER,issued_by TEXT,issued_at INTEGER NOT NULL)");
    db.exec("CREATE UNIQUE INDEX idx_invites_code_active ON invites(code_hash) WHERE used_at IS NULL");
    db.prepare("INSERT INTO invites(name,code_hash,expires_at,issued_by,issued_at) VALUES(?,?,?,?,?)").run(tstCashier + "-legacy", crypto.randomBytes(32).toString("hex"), Date.now() + 600e3, "admin", Date.now());
    db.close();
  }
  const s = await startServer({ dataDir: dir });
  try {
    const adm = await adminLogin(s.base);
    const cols = dbEdit(dir, db => db.prepare("PRAGMA table_info(invites)").all().map(c => c.name));
    assert.ok(cols.includes("revoked_at"), "revoked_at added by the additive migration");
    const list = await call(s.base, "/api/admin/invites", { cookie: adm.cookie });
    const row = list.json.find(r => r.name === tstCashier + "-legacy");
    assert.ok(row && row.status === "active", "legacy row listed active");
    const rev = await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm.cookie, body: { id: row.id } });
    assert.strictEqual(rev.status, 200);
    const list2 = await call(s.base, "/api/admin/invites", { cookie: adm.cookie });
    assert.strictEqual(list2.json.find(r => r.id === row.id).status, "revoked", "status revoked after revoke");
    const ra = dbEdit(dir, db => db.prepare("SELECT used_at,revoked_at FROM invites WHERE id=?").get(row.id));
    assert.ok(ra.used_at != null && ra.revoked_at != null, "both timestamps set");
    // re-revoke still 409 (Phase 2 frozen semantics preserved)
    assert.strictEqual((await call(s.base, "/api/admin/invites/revoke", { method: "POST", cookie: adm.cookie, body: { id: row.id } })).status, 409);
  } finally { await s.stop(); rmSafe(dir); }
});

/* ==================== server/tools/rotate-totp.js (root CLI) ==================== */
test("rotate-totp.js: rotates the env secret (boot-validated), backs up, resets the replay guard, prints the URI once", async t => {
  const dir = tmpDir("jassar-p3-totp-");
  try {
    const envFile = path.join(dir, "cashier.env");
    const dbFile = path.join(dir, "jassar.db");
    const oldSecret = b32encode(crypto.randomBytes(20));
    const envLines = [
      ["ADMIN_PASSWORD", tstBeta],
      ["ADMIN_TOTP_SECRET", oldSecret],
      ["INVITE_PEPPER", "ab".repeat(32)],
      ["DATA_DIR", "/var/lib/jassar/cashier"],
    ];
    fs.writeFileSync(envFile, envLines.map(p => p[0] + EQ + p[1]).join("\n") + "\n", { mode: 0o600 });
    {
      const db = new DatabaseSync(dbFile);
      db.exec("CREATE TABLE kv(k TEXT PRIMARY KEY,v TEXT)");
      db.prepare("INSERT INTO kv VALUES('last_totp_step',?)").run(JSON.stringify(12345));
      db.prepare("INSERT INTO kv VALUES('totp_sentinel',?)").run(JSON.stringify("sentinel-value"));
      db.close();
    }
    const r = await runTool([envFile, dbFile]);
    assert.strictEqual(r.code, 0, "exit 0");
    // exactly one otpauth URI, well-formed, carrying a boot-valid secret DIFFERENT from the old one
    const uris = r.out.match(/otpauth:\/\/totp\//g) || [];
    assert.strictEqual(uris.length, 1, "URI printed exactly once");
    const m = /^otpauth:\/\/totp\/ShayJassar:admin\?secret=([A-Z2-7]{32})&issuer=ShayJassar$/m.exec(r.out);
    assert.ok(m, "URI format valid (otpauth://totp/ShayJassar:admin?secret=<32 b32>&issuer=ShayJassar)");
    const newSecret = m[1];
    assert.ok(newSecret !== oldSecret, "secret actually changed");
    let valid = true; try { T.b32key(newSecret); } catch (_) { valid = false; }
    assert.ok(valid, "new secret passes the boot-style b32key validation");
    // secrets hygiene: neither old nor new secret on stdout beyond the single URI, or on stderr
    assert.ok(!r.err.includes(oldSecret) && !r.err.includes(newSecret), "no secret material on stderr");
    const uriLine = r.out.split("\n").filter(l => l.startsWith("otpauth://"));
    assert.strictEqual(uriLine.length, 1, "secret appears only in the URI line");
    // env file: line replaced, everything else preserved
    const envText = fs.readFileSync(envFile, "utf8");
    assert.ok(envText.includes("ADMIN_TOTP_SECRET" + EQ + newSecret), "env line carries the new secret");
    assert.ok(!envText.includes(oldSecret), "old secret gone from the env file");
    assert.ok(envText.includes("ADMIN_PASSWORD" + EQ + tstBeta), "other keys preserved");
    assert.ok(envText.includes("INVITE_PEPPER" + EQ + "ab".repeat(32)), "other keys preserved");
    assert.ok(envText.includes("DATA_DIR=/var/lib/jassar/cashier"), "other keys preserved");
    // backup: one file, holds the OLD secret (by design), mode 600 where the platform supports it
    const baks = fs.readdirSync(dir).filter(f => f.startsWith("cashier.env.bak-"));
    assert.strictEqual(baks.length, 1, "exactly one backup created");
    assert.ok(fs.readFileSync(path.join(dir, baks[0]), "utf8").includes(oldSecret), "backup holds the old secret");
    // kv: replay guard cleared; totp_sentinel deliberately untouched (boot detects the change -> M3)
    const kvRows = dbEdit(dir, db => db.prepare("SELECT k FROM kv").all().map(x => x.k));
    assert.ok(!kvRows.includes("last_totp_step"), "last_totp_step reset");
    assert.ok(kvRows.includes("totp_sentinel"), "totp_sentinel untouched");
    // no stray tmp files left behind
    assert.ok(!fs.readdirSync(dir).some(f => f.includes(".tmp-")), "atomic write left no tmp file");
  } finally { rmSafe(dir); }
});

test("rotate-totp.js: appends the line when absent; missing env file fails cleanly without secrets", async t => {
  const dir = tmpDir("jassar-p3-totp2-");
  try {
    const envFile = path.join(dir, "e.env");
    fs.writeFileSync(envFile, "ADMIN_PASSWORD" + EQ + tstBeta + "\n");
    const r = await runTool([envFile, path.join(dir, "no-such-db.db")]);
    assert.strictEqual(r.code, 0, "exit 0 (absent line appended, absent DB noted)");
    const txt = fs.readFileSync(envFile, "utf8");
    const keyLine = "ADMIN_TOTP_SECRET" + EQ;
    const appended = txt.split("\n").filter(l => l.startsWith(keyLine));
    assert.strictEqual(appended.length, 1, "line appended exactly once");
    assert.ok(/^[A-Z2-7]{32}$/.test(appended[0].slice(keyLine.length)), "appended value is 32 base32 chars");
    assert.ok(txt.includes("ADMIN_PASSWORD" + EQ + tstBeta), "original content kept");
    assert.ok(r.out.includes("No DB"), "missing-DB case noted on stdout");
    // missing env file -> clean failure; the error names the path, never secret material
    const r2 = await runTool([path.join(dir, "missing.env"), path.join(dir, "no-such-db.db")]);
    assert.ok(r2.code !== 0, "non-zero exit on unreadable env");
    assert.ok(r2.err.includes("Cannot read"), "clear error message");
    assert.ok(!r2.err.includes("SECRET"), "error carries no secret values");
  } finally { rmSafe(dir); }
});
