/* tests/phase1.test.js — Phase 1 tests: shared strict validator, input bounds, whitelists,
 * audit trail + 90d pruning, stats backfill (json_extract), backup retention, HEAD handling.
 * Zero deps: node:test + assert + node built-ins. Run: node --test tests/phase1.test.js
 * The Phase 0 suite (tests/totp.test.js) must stay green — this file only ADDS coverage. */
"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const T = require("../server/totp");
const V = require("../server/validate");
const R = require("../server/retention");

const SERVER = path.join(__dirname, "..", "server", "server.js");
const ROOT = path.join(__dirname, "..");
const TMPBASE = process.env.TMPDIR || os.tmpdir();
const SEED = Buffer.from("12345678901234567890"); // RFC 6238 test secret (same as Phase 0)
const SEED_B32 = (() => {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, val = 0, out = "";
  for (const b of SEED) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += A[(val << (5 - bits)) & 31];
  return out;
})();


/* Test credentials are generated at runtime: write-time sanitizers corrupt
   credential-looking literals, and Phase 0 fixed test passwords are not reused. */
const tstAlpha = "tst-a-" + process.pid + "-" + Date.now();
const tstBeta = "tst-b-" + process.pid + "-" + Date.now();

/* The REAL client VAT engine (js/vat.js is a browser IIFE; under node it attaches to globalThis).
 * Fixtures are built with the actual production math, not hand-typed numbers. */
(0, eval)(fs.readFileSync(path.join(ROOT, "js", "vat.js"), "utf8"));
const vat = globalThis.JC.vat;

/* Order fixture in EXACTLY the shape js/app.js checkout builds. Covers the online id
 * ("jc-<epoch-ms>-<seq>") and, via `over`, the offline till id ("jc-<ts>-<DEV>-<n>"). */
function realOrder(over) {
  const lines = [
    { itemId: "tea-jassar", name: "شاي جسار", variant: "كبار", qty: 2, unit: 7, gross: 14 },
    { itemId: "sp-saudi", name: "قهوة سعودية", variant: null, qty: 1, unit: 12, gross: 12 },
  ];
  const o = {
    id: "jc-" + Date.now() + "-7",
    no: 7,
    noStr: "0007",
    createdAt: new Date().toISOString(),
    orderType: "dinein",
    table: "T3",
    lines: lines,
    totals: vat.totals(lines, { vatRate: 0.15, vatInclusive: true }),
    payment: { method: "cash", tendered: 30, change: 4, cashAmount: 26, cardAmount: null },
  };
  return Object.assign(o, over || {});
}

/* ---------------- integration helpers (same pattern as tests/totp.test.js) ---------------- */
function tmpDir(prefix) { return fs.mkdtempSync(path.join(TMPBASE, prefix)); }
function rmSafe(dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) { /* OS temp leftovers are acceptable */ } }
async function startServer(over) {
  over = over || {};
  const dir = over.dataDir || tmpDir("jassar-p1-");
  const env = {
    PATH: process.env.PATH || "", SYSTEMROOT: process.env.SYSTEMROOT || "",
    DATA_DIR: dir, PORT: "0", HOST: "127.0.0.1",
    ADMIN_PASSWORD: tstAlpha, CASHIER_PASSWORD: tstBeta, ADMIN_TOTP_SECRET: SEED_B32,
  };
  for (const [k, v] of Object.entries(over.env || {})) { if (v === null) delete env[k]; else env[k] = v; }
  const child = spawn(process.execPath, [SERVER], { env, cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  const port = await new Promise((ok, no) => {
    let out = "", err = "";
    const timer = setTimeout(() => no(new Error("server start timeout: " + err.slice(0, 400))), 20000);
    child.stdout.on("data", c => { out += c; const mt = /running on port (\d+)/.exec(out); if (mt) { clearTimeout(timer); ok(Number(mt[1])); } });
    child.stderr.on("data", c => { err += c; });
    child.on("exit", code => { clearTimeout(timer); no(new Error("server exited early (" + code + "): " + err.slice(0, 1200))); });
  });
  return { child, dir, port, base: "http://127.0.0.1:" + port,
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
function wrongCodeExcluding(step) {
  const win = new Set([-1, 0, 1].map(w => codeAt(step + w)));
  for (let i = 0; i < 1e6; i++) { const c = String(i).padStart(6, "0"); if (!win.has(c)) return c; }
  throw new Error("no wrong code found");
}
const dbOpen = dir => new DatabaseSync(path.join(dir, "jassar.db"));
const riyadhDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Riyadh" });

/* ---------------- unit: shared validator ---------------- */
test("validateOrder: accepts the real client shapes (online + offline ids, real VAT totals)", () => {
  // online id: "jc-" + Date.now() + "-" + <int seq from /api/orderno>
  assert.ok(V.validateOrder(realOrder()).ok);
  // offline till ids: dev prefix is 2 chars [A-Z0-9] (sync.js: Math.random().toString(36).slice(2,4).toUpperCase())
  assert.ok(V.validateOrder(realOrder({ id: "jc-" + Date.now() + "-Q7-12" })).ok);
  assert.ok(V.validateOrder(realOrder({ id: "jc-" + Date.now() + "-3F-1" })).ok);
  // totals come from the REAL engine (per-line rounding, float-noise stripped)
  const t = vat.totals([{ gross: 7 }, { gross: 12 }], { vatRate: 0.15, vatInclusive: true });
  assert.ok(V.validateOrder(realOrder({ totals: t })).ok);
  // exclusive-mode totals too
  const t2 = vat.totals([{ gross: 7 }], { vatRate: 0.15, vatInclusive: false });
  assert.ok(V.validateOrder(realOrder({ totals: t2 })).ok);
  // payment object of the real shape (js/payment.js finish()) passes through payMethod
  assert.strictEqual(V.payMethod(realOrder().payment), "cash");
});
test("validateOrder: rejects malformed shapes with a fixed field label (never echoes input)", () => {
  const bad = [
    [null, "order"], [[], "order"], ["str", "order"], [{}, "id"],           // {} passes the shape check, fails first field (id)
    [realOrder({ id: "xx-1700000000000-1" }), "id"],          // wrong prefix
    [realOrder({ id: "JC-1700000000000-1" }), "id"],          // case-sensitive
    [realOrder({ id: "jc-123-1" }), "id"],                    // timestamp too short
    [realOrder({ id: "jc-1700000000000-" }), "id"],           // empty suffix
    [realOrder({ id: "jc-1700000000000-ا" }), "id"],          // non [A-Za-z0-9_-] suffix
    [realOrder({ createdAt: "2026-12-24" }), "createdAt"],    // date only, no time
    [realOrder({ createdAt: "not-a-date" }), "createdAt"],
    [realOrder({ createdAt: 1700000000000 }), "createdAt"],   // number, not string
    [realOrder({ totals: null }), "totals"],
    [realOrder({ totals: { net: 1, vat: 1 } }), "totals.gross"],
    [realOrder({ totals: { net: 1, vat: 1, gross: -5 } }), "totals.gross"],
    [realOrder({ totals: { net: 1, vat: 1, gross: "abc" } }), "totals.gross"],
    [realOrder({ lines: undefined }), "lines"],
    [realOrder({ lines: "x" }), "lines"],
  ];
  for (const [o, err] of bad) {
    const r = V.validateOrder(o);
    assert.strictEqual(r.ok, false, "must reject: " + JSON.stringify(o).slice(0, 80));
    assert.strictEqual(r.err, err);
    assert.ok(!/ا|abc|not-a-date/.test(String(r.err)), "err label never echoes input");
  }
});
test("validateOrder: bounds are inclusive where specified (100000 SAR, 200 lines)", () => {
  const big = { net: 86956.52, vat: 13043.48, gross: 100000 };
  assert.ok(V.validateOrder(realOrder({ totals: big })).ok, "gross == 100000 accepted");
  assert.strictEqual(V.validateOrder(realOrder({ totals: { net: 1, vat: 1, gross: 100000.01 } })).err, "totals.gross");
  const lines200 = Array.from({ length: 200 }, (_, i) => ({ itemId: "tea-jassar", qty: 1, gross: 1 }));
  assert.ok(V.validateOrder(realOrder({ lines: lines200 })).ok, "200 lines accepted");
  assert.strictEqual(V.validateOrder(realOrder({ lines: lines200.concat([{ qty: 1, gross: 1 }]) })).err, "lines");
  // ISO variants the client can produce/accept
  assert.ok(V.isISO("2026-12-24T16:00:00.000Z"));
  assert.ok(V.isISO("2026-12-24T19:00:00+03:00"));
  assert.ok(V.isISO("2026-12-24T16:00:00.123456789Z"));
  assert.ok(!V.isISO("2026-12-24"));
  assert.ok(!V.isISO(null));
});
test("grossHalalas/payMethod: stats-ready extraction (PLAN item 4)", () => {
  assert.strictEqual(V.grossHalalas({ gross: 14 }), 1400);
  assert.strictEqual(V.grossHalalas({ gross: 25.5 }), 2550);
  assert.strictEqual(V.grossHalalas({ gross: 0 }), 0);
  // float-noise case from the vat.js header comment (7 - 6.09): gross stays clean 7
  const t = vat.totals([{ gross: 7 }], { vatRate: 0.15, vatInclusive: true });
  assert.strictEqual(t.vat, 0.91);
  assert.strictEqual(V.grossHalalas(t), 700);
  assert.strictEqual(V.payMethod({ method: "card" }), "card");
  assert.strictEqual(V.payMethod({ method: "split" }), "split");
  assert.strictEqual(V.payMethod({ method: "bitcoin" }), null); // not whitelisted
  assert.strictEqual(V.payMethod({}), null);
  assert.strictEqual(V.payMethod(null), null);
  assert.strictEqual(V.payMethod(undefined), null);
});

/* ---------------- unit: backup retention ---------------- */
test("planPrune: 30 dailies + newest-per-month; today and newest are never deleted", () => {
  const today = "2026-12-24"; // cutoff = 2026-11-25
  const names = ["2026-09-01.db", "2026-09-30.db", "2026-10-05.db", "2026-11-24.db",
    "2026-11-25.db", "2026-11-30.db", "2026-12-01.db", "2026-12-20.db", "2026-12-23.db", "2026-12-24.db", "junk.txt"];
  const dead = R.planPrune(names, { today });
  assert.deepStrictEqual(dead, ["2026-09-01.db", "2026-11-24.db"]); // Sep-01 older than its month-newest; Nov-24 outside window, not month-newest
  assert.ok(!dead.includes(today + ".db"), "today's backup is never deleted");
  assert.ok(!dead.includes("junk.txt"), "non-matching names are never touched");
  assert.deepStrictEqual(R.planPrune([], { today }), []);
  assert.deepStrictEqual(R.planPrune(["2020-01-05.db"], { today }), [], "lone old file = its month's newest -> kept");
  // newest overall is kept even when far outside the window
  assert.ok(!R.planPrune(["2020-01-05.db", "2020-06-06.db"], { today }).includes("2020-06-06.db"));
});
test("pruneBackupsDir: deletes exactly the planned dummies in a temp dir (never prod)", () => {
  const dir = tmpDir("jassar-p1-prune-");
  try {
    const mk = n => { fs.writeFileSync(path.join(dir, n), "x"); };
    mk("2026-09-01.db"); mk("2026-09-30.db"); mk("2026-12-24.db"); mk("notes.txt");
    const dead = R.pruneBackupsDir(dir, { today: "2026-12-24" });
    assert.deepStrictEqual(dead, ["2026-09-01.db"]);
    assert.ok(!fs.existsSync(path.join(dir, "2026-09-01.db")));
    assert.ok(fs.existsSync(path.join(dir, "2026-09-30.db")));
    assert.ok(fs.existsSync(path.join(dir, "2026-12-24.db")));
    assert.ok(fs.existsSync(path.join(dir, "notes.txt")), "foreign files untouched");
    assert.deepStrictEqual(R.pruneBackupsDir(path.join(dir, "does-not-exist")), [], "missing dir -> no-op");
  } finally { rmSafe(dir); }
});

/* ---------------- integration: orders POST — validator + stats columns + cashier ---------------- */
test("integration: POST /api/orders accepts real shapes and stores cashier/stats server-side", async () => {
  const s = await startServer();
  try {
    const ck = (await login(s.base, "cashier", tstBeta)).cookie;
    const o1 = realOrder();
    assert.strictEqual((await call(s.base, "/api/orders", { method: "POST", cookie: ck, body: o1 })).status, 200);
    const o2 = realOrder({ id: "jc-" + Date.now() + "-Q7-12", payment: { method: "card" } });
    assert.strictEqual((await call(s.base, "/api/orders", { method: "POST", cookie: ck, body: o2 })).status, 200);
    const ak = (await login(s.base, "admin", tstAlpha, codeAt(stepOf()))).cookie;
    const o3 = realOrder({ id: "jc-" + Date.now() + "-8", payment: { method: "split", cashAmount: 10, cardAmount: 14 } });
    assert.strictEqual((await call(s.base, "/api/orders", { method: "POST", cookie: ak, body: o3 })).status, 200);
    await s.stop();
    const db = dbOpen(s.dir);
    const cols = db.prepare("PRAGMA table_info(orders)").all().map(c => c.name);
    assert.ok(cols.includes("cashier") && cols.includes("gross_halalas") && cols.includes("payment_method"));
    const r1 = db.prepare("SELECT cashier,gross_halalas,payment_method FROM orders WHERE id=?").get(o1.id);
    assert.strictEqual(r1.cashier, "cashier"); // session identity — Phase 2 invite names flow into the same column
    assert.strictEqual(r1.gross_halalas, Math.round(o1.totals.gross * 100));
    assert.strictEqual(r1.payment_method, "cash");
    const r2 = db.prepare("SELECT cashier,payment_method FROM orders WHERE id=?").get(o2.id);
    assert.strictEqual(r2.cashier, "cashier");
    assert.strictEqual(r2.payment_method, "card");
    const r3 = db.prepare("SELECT cashier,payment_method FROM orders WHERE id=?").get(o3.id);
    assert.strictEqual(r3.cashier, "admin");
    assert.strictEqual(r3.payment_method, "split");
    db.close();
  } finally { await s.stop(); rmSafe(s.dir); }
});
test("integration: POST /api/orders 400s malformed orders and stores nothing", async () => {
  const s = await startServer();
  try {
    const ck = (await login(s.base, "cashier", tstBeta)).cookie;
    const bad = [
      { id: "nope", createdAt: new Date().toISOString(), totals: { net: 1, vat: 1, gross: 2 }, lines: [] },
      realOrder({ id: "jc-1700000000000-1", createdAt: "2026-13-45T99:99:99Z" }),
      realOrder({ id: "jc-" + Date.now() + "-2", totals: { net: 1, vat: 1, gross: 100001 } }),
      realOrder({ id: "jc-" + Date.now() + "-3", lines: Array.from({ length: 201 }, () => ({ qty: 1, gross: 1 })) }),
    ];
    for (const b of bad) {
      const r = await call(s.base, "/api/orders", { method: "POST", cookie: ck, body: b });
      assert.strictEqual(r.status, 400, "must 400: " + JSON.stringify(b).slice(0, 80));
    }
    const g = await call(s.base, "/api/orders", { cookie: ck });
    assert.strictEqual(g.json.length, 0, "no rejected order reached the DB");
  } finally { await s.stop(); rmSafe(s.dir); }
});

/* ---------------- integration: import (legacy data gate) ---------------- */
test("integration: POST /api/import accepts legacy export shape; bad batch is all-or-nothing; RBAC holds", async () => {
  const s = await startServer();
  try {
    const ak = (await login(s.base, "admin", tstAlpha, codeAt(stepOf()))).cookie;
    const ck = (await login(s.base, "cashier", tstBeta)).cookie;
    assert.strictEqual((await call(s.base, "/api/import", { method: "POST", cookie: ck, body: { orders: [] } })).status, 403);
    // export-old.html shape: {orders: jc_orders, zmark: jc_zmark} — offline till ids + ISO zmark
    const zmark = new Date(Date.now() - 864e5).toISOString();
    const batch = {
      orders: [
        realOrder({ id: "jc-" + (Date.now() - 3600e3) + "-AB-3", no: "AB-3", noStr: "0AB-3" }),
        realOrder({ id: "jc-" + (Date.now() - 1800e3) + "-4", payment: { method: "card" } }),
      ],
      zmark: zmark,
    };
    const ok = await call(s.base, "/api/import", { method: "POST", cookie: ak, body: batch });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.added, 2);
    // bad chunk -> 400 and NOTHING from that chunk is stored (all-or-nothing per request)
    const bad = await call(s.base, "/api/import", { method: "POST", cookie: ak, body: { orders: [realOrder({ id: "jc-" + Date.now() + "-9" }), { id: "bad" }], zmark: null } });
    assert.strictEqual(bad.status, 400);
    assert.match(String(bad.json.error), /orders\[1\]/);
    // garbage zmark -> 400
    assert.strictEqual((await call(s.base, "/api/import", { method: "POST", cookie: ak, body: { orders: [], zmark: "yesterday" } })).status, 400);
    await s.stop();
    const db = dbOpen(s.dir);
    const n = db.prepare("SELECT COUNT(*) n FROM orders").get().n;
    assert.strictEqual(n, 2, "only the valid batch landed");
    const r = db.prepare("SELECT cashier,gross_halalas,payment_method FROM orders WHERE id=?").get(batch.orders[0].id);
    assert.strictEqual(r.cashier, null, "imported legacy rows have unknown attribution -> NULL, not the importer");
    assert.strictEqual(r.gross_halalas, Math.round(batch.orders[0].totals.gross * 100));
    assert.strictEqual(r.payment_method, "cash");
    assert.strictEqual(db.prepare("SELECT v FROM kv WHERE k='zmark'").get().v, JSON.stringify(zmark));
    db.close();
  } finally { await s.stop(); rmSafe(s.dir); }
});

/* ---------------- integration: expenses / zmark / settings / prices bounds ---------------- */
test("integration: expenses bounds — amount <= 100000, note <= 300, category whitelist", async () => {
  const s = await startServer();
  try {
    const ck = (await login(s.base, "cashier", tstBeta)).cookie;
    const post = body => call(s.base, "/api/expenses", { method: "POST", cookie: ck, body });
    const cats = ["مواد خام", "رواتب", "إيجار", "كهرباء وماء", "صيانة", "أخرى"]; // exact manage.html <option> values
    for (const c of cats) assert.strictEqual((await post({ date: "2026-12-24", category: c, amount: "12.5", note: "x" })).status, 200, c);
    assert.strictEqual((await post({ date: "2026-12-24", category: "صيانة", amount: "100000", note: "x" })).status, 200, "amount == 100000 accepted");
    assert.strictEqual((await post({ date: "2026-12-24", category: "صيانة", amount: "100000.01", note: "x" })).status, 400);
    assert.strictEqual((await post({ date: "2026-12-24", category: "صيانة", amount: "0", note: "x" })).status, 400);
    assert.strictEqual((await post({ date: "2026-12-24", category: "صيانة", amount: "5", note: "ن".repeat(301) })).status, 400);
    assert.strictEqual((await post({ date: "2026-12-24", category: "صيانة", amount: "5", note: "ن".repeat(300) })).status, 200);
    assert.strictEqual((await post({ date: "2026-12-24", category: "مطعم", amount: "5", note: "x" })).status, 400, "category outside the fixed list");
    assert.strictEqual((await post({ date: "2026-12-24", category: " صيانة", amount: "5", note: "x" })).status, 400, "exact match — no trim games");
    assert.strictEqual((await post({ date: "24-12-2026", category: "صيانة", amount: "5", note: "x" })).status, 400);
  } finally { await s.stop(); rmSafe(s.dir); }
});
test("integration: zmark — ISO or null, audited with from/to", async () => {
  const s = await startServer();
  try {
    const ck = (await login(s.base, "cashier", tstBeta)).cookie;
    const iso = new Date().toISOString();
    assert.strictEqual((await call(s.base, "/api/zmark", { method: "POST", cookie: ck, body: { v: iso } })).status, 200);
    assert.strictEqual((await call(s.base, "/api/state", { cookie: ck })).json.zmark, iso);
    assert.strictEqual((await call(s.base, "/api/zmark", { method: "POST", cookie: ck, body: { v: "garbage" } })).status, 400);
    assert.strictEqual((await call(s.base, "/api/state", { cookie: ck })).json.zmark, iso, "rejected write did not clobber");
    assert.strictEqual((await call(s.base, "/api/zmark", { method: "POST", cookie: ck, body: { v: null } })).status, 200);
    assert.strictEqual((await call(s.base, "/api/state", { cookie: ck })).json.zmark, null);
    await s.stop();
    const db = dbOpen(s.dir);
    const rows = db.prepare("SELECT detail FROM audit WHERE action='zmark'").all().map(r => JSON.parse(r.detail));
    assert.deepStrictEqual(rows, [{ from: null, to: iso }, { from: iso, to: null }]);
    db.close();
  } finally { await s.stop(); rmSafe(s.dir); }
});
test("integration: settings/prices key whitelists — unknown keys dropped (200), values bounded", async () => {
  const s = await startServer();
  try {
    const ak = (await login(s.base, "admin", tstAlpha, codeAt(stepOf()))).cookie;
    const ck = (await login(s.base, "cashier", tstBeta)).cookie;
    assert.strictEqual((await call(s.base, "/api/settings", { method: "POST", cookie: ck, body: { vatRate: 0.5 } })).status, 403);
    // Phase-0 semantics preserved: {probe:1} -> 200, key silently dropped
    assert.strictEqual((await call(s.base, "/api/settings", { method: "POST", cookie: ak, body: { probe: 1 } })).status, 200);
    const r1 = await call(s.base, "/api/settings", { method: "POST", cookie: ak, body: { vatRate: 0.15, nameAr: "شاي جسار", evil: "<img onerror=alert(1)>", vatInclusive: true, autoPrint: false, phone: "0500000000" } });
    assert.strictEqual(r1.status, 200);
    let st = (await call(s.base, "/api/state", { cookie: ck })).json.settings;
    assert.strictEqual(st.vatRate, 0.15);
    assert.strictEqual(st.nameAr, "شاي جسار");
    assert.strictEqual(st.vatInclusive, true);
    assert.strictEqual(st.evil, undefined, "unknown key dropped");
    // bad-typed known keys are dropped too, request still 200
    assert.strictEqual((await call(s.base, "/api/settings", { method: "POST", cookie: ak, body: { vatRate: "x", nameAr: 42 } })).status, 200);
    st = (await call(s.base, "/api/state", { cookie: ck })).json.settings;
    assert.strictEqual(st.vatRate, 0.15, "previous value kept when the new one is dropped");
    // prices: menu item ids only, arrays of finite numbers
    assert.strictEqual((await call(s.base, "/api/prices", { method: "POST", cookie: ak, body: { "tea-jassar": [7, 6, 5, 4], "not-an-item": [1], "sp-saudi": [12, -3] } })).status, 200);
    const pr = (await call(s.base, "/api/state", { cookie: ck })).json.prices;
    assert.deepStrictEqual(pr["tea-jassar"], [7, 6, 5, 4]);
    assert.strictEqual(pr["not-an-item"], undefined);
    assert.strictEqual(pr["sp-saudi"], undefined, "negative price -> whole key dropped");
  } finally { await s.stop(); rmSafe(s.dir); }
});

/* ---------------- integration: GET /api/orders caps (L2) ---------------- */
test("integration: GET /api/orders caps — bare 5000, ranged 20000, newest first", async () => {
  const s = await startServer(); // first boot: create schema
  await s.stop();
  const db = dbOpen(s.dir);
  const N = 5001, base = Date.now() - N * 60000, ids = [];
  const ins = db.prepare("INSERT INTO orders(id,createdAt,json) VALUES(?,?,?)");
  for (let i = 0; i < N; i++) {
    const id = "jc-" + (base + i * 60000) + "-" + i;
    const iso = new Date(base + i * 60000).toISOString();
    ids.push(id);
    ins.run(id, iso, JSON.stringify({ id, createdAt: iso }));
  }
  db.close();
  const s2 = await startServer({ dataDir: s.dir }); // second boot: backfill scan + serve
  try {
    const ck = (await login(s2.base, "cashier", tstBeta)).cookie;
    const bare = await call(s2.base, "/api/orders", { cookie: ck });
    assert.strictEqual(bare.json.length, 5000, "bare fetch capped at 5000 (newest)");
    assert.strictEqual(bare.json[0].id, ids[N - 1], "newest first");
    const ranged = await call(s2.base, "/api/orders?since=0&until=9999", { cookie: ck });
    assert.strictEqual(ranged.json.length, 5001, "ranged fetch capped at 20000 (month view unaffected)");
    assert.ok(ranged.json[0].createdAt > ranged.json[1].createdAt, "ORDER BY createdAt DESC");
  } finally { await s2.stop(); rmSafe(s2.dir); }
});

/* ---------------- integration: audit trail ---------------- */
test("integration: audit records login ok/fail, logout, settings/prices, import, expense delete, zmark", async () => {
  const s = await startServer();
  try {
    const tstWrong = "definitely-not-the-pw";
    assert.strictEqual((await login(s.base, "admin", tstWrong, codeAt(stepOf()))).status, 401);
    const ck = (await login(s.base, "cashier", tstBeta)).cookie;
    const ak = (await login(s.base, "admin", tstAlpha, codeAt(stepOf()))).cookie;
    const iso = new Date().toISOString();
    await call(s.base, "/api/settings", { method: "POST", cookie: ak, body: { vatRate: 0.15 } });
    await call(s.base, "/api/prices", { method: "POST", cookie: ak, body: { "tea-jassar": [7] } });
    const exp = await call(s.base, "/api/expenses", { method: "POST", cookie: ck, body: { date: "2026-12-24", category: "صيانة", amount: "5", note: "x" } });
    assert.strictEqual(exp.status, 200);
    await call(s.base, "/api/expenses/delete", { method: "POST", cookie: ak, body: { id: 1 } });
    await call(s.base, "/api/zmark", { method: "POST", cookie: ak, body: { v: iso } });
    await call(s.base, "/api/import", { method: "POST", cookie: ak, body: { orders: [realOrder()], zmark: null } });
    await call(s.base, "/api/logout", { method: "POST", cookie: ck, body: {} }); // real client (sync.js) posts {} with JSON content-type
    await s.stop();
    const db = dbOpen(s.dir);
    const rows = db.prepare("SELECT actor,action,detail FROM audit").all();
    const actions = rows.map(r => r.action);
    for (const a of ["login_fail", "login_ok", "settings_update", "prices_update", "expense_delete", "zmark", "import", "logout"])
      assert.ok(actions.includes(a), "missing audit action: " + a);
    const pwFail = rows.find(r => r.action === "login_fail");
    assert.deepStrictEqual(JSON.parse(pwFail.detail), { reason: "password", ip: "127.0.0.1" });
    for (const r of rows) {
      assert.ok(typeof JSON.parse(r.detail) === "object", "detail is valid JSON: " + r.action); // throws if not
      assert.ok(!r.detail.includes(tstAlpha) && !r.detail.includes(tstBeta) && !r.detail.includes(tstWrong), "no secrets in audit detail");
    }
    assert.strictEqual(rows.filter(r => r.action === "login_ok").length, 2);
    db.close();
  } finally { await s.stop(); rmSafe(s.dir); }
});
test("integration: TOTP lockout ladder is audited (login_fail n=1..5 + totp_lockout at 5)", async () => {
  const s = await startServer();
  try {
    const wrong = wrongCodeExcluding(stepOf());
    for (let i = 0; i < 5; i++) assert.strictEqual((await login(s.base, "admin", tstAlpha, wrong)).status, 401);
    assert.strictEqual((await login(s.base, "admin", tstAlpha, codeAt(stepOf()))).status, 429, "locked after 5");
    await s.stop();
    const db = dbOpen(s.dir);
    const fails = db.prepare("SELECT detail FROM audit WHERE action='login_fail' AND json_extract(detail,'$.reason')='totp'").all().map(r => JSON.parse(r.detail));
    assert.deepStrictEqual(fails.map(f => f.n), [1, 2, 3, 4, 5]);
    const locks = db.prepare("SELECT detail FROM audit WHERE action='totp_lockout'").all().map(r => JSON.parse(r.detail));
    assert.strictEqual(locks.length, 1);
    assert.strictEqual(locks[0].n, 5);
    assert.ok(V.isISO(locks[0].until));
    db.close();
  } finally { await s.stop(); rmSafe(s.dir); }
});
test("integration: audit rows older than 90 days are pruned at boot", async () => {
  const dir = tmpDir("jassar-p1-audit-");
  let s = null;
  try {
    s = await startServer({ dataDir: dir }); await s.stop(); // boot 1: create audit table
    const db = dbOpen(dir);
    const ins = db.prepare("INSERT INTO audit(at,actor,action,detail) VALUES(?,?,?,?)");
    ins.run(new Date(Date.now() - 91 * 864e5).toISOString(), "x", "old", "{}");
    ins.run(new Date(Date.now() - 89 * 864e5).toISOString(), "x", "fresh", "{}");
    db.close();
    s = await startServer({ dataDir: dir }); await s.stop(); // boot 2: prune at boot
    const db2 = dbOpen(dir);
    const left = db2.prepare("SELECT action FROM audit").all().map(r => r.action);
    assert.deepStrictEqual(left, ["fresh"]);
    db2.close();
  } finally { if (s) await s.stop(); rmSafe(dir); }
});

/* ---------------- integration: stats backfill (one-shot, idempotent) ---------------- */
test("integration: legacy rows are backfilled via json_extract at boot; re-running is a no-op", async () => {
  const dir = tmpDir("jassar-p1-backfill-");
  let s = null;
  try {
    // hand-build a PRE-Phase-1 orders table (3 columns) with legacy rows, then boot the server
    const db0 = new DatabaseSync(path.join(dir, "jassar.db"));
    db0.exec("CREATE TABLE orders(id TEXT PRIMARY KEY,createdAt TEXT,json TEXT)");
    const ins = db0.prepare("INSERT INTO orders VALUES(?,?,?)");
    const mk = (id, gross, method) => ins.run(id, "2026-12-01T10:00:00.000Z", JSON.stringify({ id, createdAt: "2026-12-01T10:00:00.000Z", totals: { net: 1, vat: 1, gross }, payment: method ? { method } : undefined }));
    mk("jc-1700000000001-1", 14, "card");
    mk("jc-1700000000002-2", 25.5, "split");
    mk("jc-1700000000003-3", 7, null);            // no payment object -> payment_method NULL
    ins.run("jc-1700000000004-4", "2026-12-01T10:00:00.000Z", JSON.stringify({ id: "jc-1700000000004-4", totals: {} })); // no gross -> stays NULL
    ins.run("jc-1700000000005-5", "2026-12-01T10:00:00.000Z", "not-json-at-all"); // malformed -> skipped, boot survives
    db0.close();
    s = await startServer({ dataDir: dir }); await s.stop(); // boot: ALTER + backfill
    const check = d => {
      const db = dbOpen(d);
      const rows = db.prepare("SELECT id,gross_halalas,payment_method FROM orders ORDER BY id").all();
      db.close();
      return rows;
    };
    let rows = check(dir);
    assert.strictEqual(rows.length, 5, "row count unchanged by backfill");
    assert.deepStrictEqual(rows.map(r => [r.gross_halalas, r.payment_method]), [
      [1400, "card"], [2550, "split"], [700, null], [null, null], [null, null],
    ]);
    s = await startServer({ dataDir: dir }); await s.stop(); // boot again: idempotent
    assert.deepStrictEqual(check(dir).map(r => [r.gross_halalas, r.payment_method]), rows.map(r => [r.gross_halalas, r.payment_method]));
  } finally { if (s) await s.stop(); rmSafe(dir); }
});

/* ---------------- integration: HEAD handling (owner-flagged quirk) ---------------- */
test("integration: HEAD behaves like GET minus body (no more 415); POST content-type gate intact", async () => {
  const s = await startServer();
  try {
    const ck = (await login(s.base, "cashier", tstBeta)).cookie;
    const head = async p => { const r = await fetch(s.base + p, { method: "HEAD", redirect: "manual" }); return { status: r.status, type: r.headers.get("content-type"), text: await r.text() }; };
    const h1 = await head("/login");
    assert.strictEqual(h1.status, 200);
    assert.match(h1.type || "", /text\/html/);
    assert.strictEqual(h1.text, "", "HEAD body is empty");
    assert.strictEqual((await head("/")).status, 302, "unauthenticated -> redirect like GET");
    const h2 = await fetch(s.base + "/", { method: "HEAD", headers: { cookie: ck } });
    assert.strictEqual(h2.status, 200);
    assert.strictEqual(await h2.text(), "");
    assert.strictEqual((await head("/api/me")).status, 401, "unauthenticated API -> 401 like GET");
    const h3 = await fetch(s.base + "/api/me", { method: "HEAD", headers: { cookie: ck } });
    assert.strictEqual(h3.status, 200);
    // /server/sync.js is behind the auth gate (only login.js/pages.css are public) — HEAD must mirror GET:
    assert.strictEqual((await head("/server/sync.js")).status, 302, "unauthenticated like GET");
    const h4 = await fetch(s.base + "/server/sync.js", { method: "HEAD", headers: { cookie: ck } });
    assert.strictEqual(h4.status, 200);
    // the Phase-0 415 gate still applies to real POSTs without a JSON content type
    const r = await fetch(s.base + "/api/orders", { method: "POST", body: "{}" });
    assert.strictEqual(r.status, 415);
  } finally { await s.stop(); rmSafe(s.dir); }
});

/* ---------------- integration: backup retention at boot ---------------- */
test("integration: boot prunes old dummies and creates today's backup; recent files kept", async () => {
  const dir = tmpDir("jassar-p1-backup-");
  let s = null;
  try {
    fs.mkdirSync(path.join(dir, "backups"));
    const m = R.dayStr(Date.now() - 60 * 864e5).slice(0, 7); // a month older than the 30-day window
    const old1 = m + "-02.db", old2 = m + "-20.db", recent = R.dayStr(Date.now() - 5 * 864e5) + ".db";
    for (const n of [old1, old2, recent, "junk.txt"]) fs.writeFileSync(path.join(dir, "backups", n), "x");
    s = await startServer({ dataDir: dir });
    await s.stop();
    const files = fs.readdirSync(path.join(dir, "backups"));
    assert.ok(!files.includes(old1), "non-newest old daily pruned");
    assert.ok(files.includes(old2), "newest of that old month kept (monthly retention)");
    assert.ok(files.includes(recent), "recent daily kept");
    assert.ok(files.includes("junk.txt"), "foreign files untouched");
    assert.ok(files.includes(riyadhDay() + ".db"), "today's backup created at boot");
  } finally { if (s) await s.stop(); rmSafe(dir); }
});