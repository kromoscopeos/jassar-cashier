/* tests/menu.test.js — Menu feature tests: admin-added custom items with free-form price tiers.
 * Additive only — the frozen suites (totp/phase1/phase2/phase3/vat/store) must stay green.
 * Covers: server/menu.js pure validators, the /api/admin/menu + /api/admin/menu/delete routes
 * (RBAC, validation, id prefixes, caps, pruning, audit), /api/state.menu delivery to cashiers,
 * the kv shape guard, and the admin console page contract for the new section.
 * Run: node --test (repo root). Zero deps: node:test + assert + node built-ins.
 *
 * SECRETS HYGIENE: every credential-like value is generated per run (never a literal), and
 * secret-sensitive assertions use assert.ok with boolean messages (never echo runtime values). */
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
const MN = require("../server/menu"); // module guard: pure helpers only — no server side effects under node

const SERVER = path.join(__dirname, "..", "server", "server.js");
const ROOT = path.join(__dirname, "..");
const TMPBASE = process.env.TMPDIR || os.tmpdir();
const SEED = Buffer.from("12345678901234567890"); // RFC 6238 test secret (same as Phase 0/1/2/3)
const A32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32encode(buf) {
  let bits = 0, val = 0, out = "";
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += A32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += A32[(val << (5 - bits)) & 31];
  return out;
}
const SEED_B32 = b32encode(SEED);
/* generated per run — never literals (secrets hygiene; write-time sanitizers corrupt
 * credential-looking literals, per the Phase 1/2/3 notes) */
const PEPPER = crypto.randomBytes(32).toString("hex");
const tstAdm = "tst-m-adm-" + process.pid + "-" + Date.now();
const tstCash = "tst-m-csh-" + process.pid + "-" + Date.now();

/* ---------------- integration helpers (same pattern as tests/phase3.test.js) ---------------- */
function tmpDir(prefix) { return fs.mkdtempSync(path.join(TMPBASE, prefix)); }
function rmSafe(dir) { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (_) { /* OS temp leftovers are acceptable */ } }
async function startServer(over) {
  over = over || {};
  const dir = over.dataDir || tmpDir("jassar-mn-");
  const env = {
    PATH: process.env.PATH || "", SYSTEMROOT: process.env.SYSTEMROOT || "",
    DATA_DIR: dir, PORT: "0", HOST: "127.0.0.1",
    ADMIN_PASSWORD: tstAdm, ADMIN_TOTP_SECRET: SEED_B32,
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
const adminLogin = (base, password) => call(base, "/api/login", { method: "POST", body: { name: "admin", password: password || tstAdm, totp: T.totpAt(SEED, Math.floor(Date.now() / 30000)) } });
/* The Phase 0 replay guard rejects a TOTP step <= the last ACCEPTED step. Tests that log in
 * again on the SAME dataDir within the same 30s window must clear it first (harness artifact). */
const resetTotpReplay = dir => dbEdit(dir, db => db.prepare("DELETE FROM kv WHERE k='last_totp_step'").run());
function dbOpen(dir) { const db = new DatabaseSync(path.join(dir, "jassar.db")); db.exec("PRAGMA busy_timeout=5000"); return db; }
function dbEdit(dir, fn) { const db = dbOpen(dir); try { return fn(db); } finally { db.close(); } }
/* seed the menu kv directly (cap tests, corruption tests) — WAL allows a second writer connection */
function seedMenu(dir, obj) {
  dbEdit(dir, db => db.prepare("INSERT OR REPLACE INTO kv(k,v) VALUES('menu',?)").run(typeof obj === "string" ? obj : JSON.stringify(obj)));
}
/* cashier session via the invite flow (same as phase3) */
async function cashierCookie(s, name) {
  resetTotpReplay(s.dir); // harness artifact: a second admin login inside the same 30s TOTP step window
  const adm = await adminLogin(s.base);
  assert.strictEqual(adm.status, 200);
  const inv = await call(s.base, "/api/admin/invites", { method: "POST", cookie: adm.cookie, body: { name: name || tstCash } });
  assert.strictEqual(inv.status, 200);
  const red = await call(s.base, "/api/redeem", { method: "POST", body: { code: inv.json.code } });
  assert.strictEqual(red.status, 200);
  return red.cookie;
}
const addItem = (base, cookie, body) => call(base, "/api/admin/menu", { method: "POST", cookie, body });
const delItem = (base, cookie, body) => call(base, "/api/admin/menu/delete", { method: "POST", cookie, body });
const menuOf = async (base, cookie) => (await call(base, "/api/state", { cookie })).json.menu;
const CX_RE = /^cx-[0-9a-f]{8}$/, CAT_RE = /^cat-[0-9a-f]{8}$/;

/* ==================== unit: server/menu.js pure helpers ==================== */
test("menu units: validateMenuItem normalizes single price, keeps labeled tiers, supports free", () => {
  const cur = { items: [], cats: [] };
  /* single unlabeled tier -> plain price (js/data.js convention) */
  let v = MN.validateMenuItem({ name: "شاي ساخن", cat: "teas", tiers: [{ price: 7 }] }, cur);
  assert.ok(v.ok && v.item.price === 7 && v.item.variants === undefined, "single unlabeled tier normalizes to price");
  /* multiple labeled tiers -> variants */
  v = MN.validateMenuItem({ name: "قزاز", cat: "teas", tiers: [{ label: "كبير", price: 7 }, { label: "صغير", price: 6 }, { label: "ورق كبير", price: 5 }] }, cur);
  assert.ok(v.ok && v.item.variants && v.item.variants.length === 3 && v.item.variants[0].label === "كبير", "labeled tiers become variants");
  /* single LABELED tier -> variants with one entry */
  v = MN.validateMenuItem({ name: "عنصر", cat: "teas", tiers: [{ label: "كبير", price: 7 }] }, cur);
  assert.ok(v.ok && v.item.variants && v.item.variants.length === 1, "single labeled tier stays a variant");
  /* free item: prices ignored */
  v = MN.validateMenuItem({ name: "نعناع", cat: "addons", free: true, tiers: [{ label: "x", price: 5 }] }, cur);
  assert.ok(v.ok && v.item.free === true && v.item.price === undefined && v.item.variants === undefined, "free item drops tiers");
  /* sub kept when valid, dropped when absent */
  v = MN.validateMenuItem({ name: "دلة", cat: "pots", sub: "مع التمر", tiers: [{ price: 10 }] }, cur);
  assert.ok(v.ok && v.item.sub === "مع التمر", "sub is kept");
  v = MN.validateMenuItem({ name: "دلة", cat: "pots", tiers: [{ price: 10 }] }, cur);
  assert.ok(v.ok && v.item.sub === undefined, "absent sub is not stored");
});

test("menu units: nameEn mandatory at creation, optional at update, apostrophe allowed", () => {
  const cur = { items: [], cats: [] };
  let v = MN.validateMenuItem({ name: "شاي", cat: "teas", tiers: [{ price: 1 }] }, cur, { requireEn: true });
  assert.ok(!v.ok && v.err === "nameEn", "creation without nameEn rejected");
  v = MN.validateMenuItem({ name: "شاي", nameEn: "   ", cat: "teas", tiers: [{ price: 1 }] }, cur, { requireEn: true });
  assert.ok(!v.ok && v.err === "nameEn", "whitespace-only nameEn rejected");
  v = MN.validateMenuItem({ name: "شاي", nameEn: "<b>Za'atar</b>", cat: "teas", tiers: [{ price: 1 }] }, cur, { requireEn: true });
  assert.ok(!v.ok && v.err === "nameEn", "nameEn rejects HTML-ish");
  v = MN.validateMenuItem({ name: "شاي", nameEn: "E".repeat(61), cat: "teas", tiers: [{ price: 1 }] }, cur, { requireEn: true });
  assert.ok(!v.ok && v.err === "nameEn", "over-long nameEn rejected");
  v = MN.validateMenuItem({ name: "بف", nameEn: " Za'atar & White Cheese ", cat: "puff", tiers: [{ price: 3 }] }, cur, { requireEn: true });
  assert.ok(v.ok && v.item.nameEn === "Za'atar & White Cheese", "apostrophe allowed, trimmed, kept");
  v = MN.validateMenuItem({ name: "شاي", cat: "teas", tiers: [{ price: 1 }] }, cur); /* update mode */
  assert.ok(v.ok && v.item.nameEn === undefined, "update mode: nameEn optional");
});

test("menu units: validateMenuItem rejects bad names, prices, tiers, categories", () => {
  const cur = { items: [], cats: [] };
  const bad = [
    [{ name: "", cat: "teas", tiers: [{ price: 1 }] }, "name"],
    [{ name: "ا".repeat(61), cat: "teas", tiers: [{ price: 1 }] }, "name"],
    [{ name: "<img onerror=alert(1)>شاي", cat: "teas", tiers: [{ price: 1 }] }, "name"], /* innerHTML sink guard */
    [{ name: "شاي\u0000", cat: "teas", tiers: [{ price: 1 }] }, "name"], /* control char */
    [{ name: "زع'تر", cat: "teas", tiers: [{ price: 1 }] }, "name"], /* Arabic name keeps the strict apostrophe ban */
    [{ name: "شاي", cat: "nope", tiers: [{ price: 1 }] }, "cat"],
    [{ name: "شاي", tiers: [{ price: 1 }] }, "cat"],
    [{ name: "شاي", cat: "teas" }, "tiers"],
    [{ name: "شاي", cat: "teas", tiers: [] }, "tiers"],
    [{ name: "شاي", cat: "teas", tiers: Array.from({ length: 9 }, (_, i) => ({ label: "س" + i, price: i })) }, "tiers"],
    [{ name: "شاي", cat: "teas", tiers: [{ label: "كبير", price: -1 }] }, "price"],
    [{ name: "شاي", cat: "teas", tiers: [{ label: "كبير", price: 100001 }] }, "price"],
    [{ name: "شاي", cat: "teas", tiers: [{ label: "كبير", price: "7" }] }, "price"], /* strings rejected */
    [{ name: "شاي", cat: "teas", tiers: [{ label: "أ", price: 1 }, { price: 2 }] }, "label"], /* >1 tier needs labels */
    [{ name: "شاي", cat: "teas", tiers: [{ label: "س".repeat(41), price: 1 }] }, "label"],
    [{ name: "شاي", cat: "teas", sub: "و".repeat(61), tiers: [{ price: 1 }] }, "sub"],
    [null, "item"],
    [[], "item"],
  ];
  for (const [body, err] of bad) {
    const v = MN.validateMenuItem(body, cur);
    assert.ok(!v.ok && v.err === err, "rejects with label " + err);
  }
  /* category resolution: built-in id, custom id, built-in NAME, custom-name reuse, brand-new */
  const cur2 = { items: [], cats: [{ id: "cat-aaaaaaaa", name: "مشروبات باردة" }] };
  assert.ok(MN.validateMenuItem({ name: "x", cat: "teas", tiers: [{ price: 1 }] }, cur2).item.cat === "teas", "built-in id passes");
  assert.ok(MN.validateMenuItem({ name: "x", cat: "cat-aaaaaaaa", tiers: [{ price: 1 }] }, cur2).item.cat === "cat-aaaaaaaa", "custom id passes");
  assert.ok(MN.validateMenuItem({ name: "x", newCat: "أنواع الشاي", tiers: [{ price: 1 }] }, cur2).item.cat === "teas", "built-in name maps to id");
  assert.ok(MN.validateMenuItem({ name: "x", newCat: "مشروبات باردة", tiers: [{ price: 1 }] }, cur2).item.cat === "cat-aaaaaaaa", "same custom name reuses id");
  const nw = MN.validateMenuItem({ name: "x", newCat: "فئة جديدة", tiers: [{ price: 1 }] }, cur2);
  assert.ok(nw.ok && nw.item.cat === null && nw.newCatName === "فئة جديدة", "brand-new name returned for id generation");
  assert.ok(!MN.validateMenuItem({ name: "x", newCat: "ا".repeat(41), tiers: [{ price: 1 }] }, cur2).ok, "long new-cat name rejected");
});

test("menu units: menuState guard, pruneCats, genId", () => {
  assert.deepStrictEqual(MN.menuState(null), { items: [], cats: [] }, "null degrades to empty");
  assert.deepStrictEqual(MN.menuState("garbage"), { items: [], cats: [] }, "non-object degrades");
  assert.deepStrictEqual(MN.menuState({ items: "x", cats: [] }), { items: [], cats: [] }, "non-array items degrades");
  const ok = { items: [{ cat: "cat-a" }], cats: [{ id: "cat-a" }, { id: "cat-b" }] };
  assert.deepStrictEqual(MN.pruneCats(ok.cats, ok.items).map(c => c.id), ["cat-a"], "empty cats are pruned");
  const id1 = MN.genId("cx", new Set(["cx-aaaaaaaa"]));
  assert.ok(CX_RE.test(id1) && id1 !== "cx-aaaaaaaa", "genId respects the taken set and prefix");
  assert.ok(CAT_RE.test(MN.genId("cat", new Set())), "cat id format");
});

/* ==================== integration: routes ==================== */
test("menu: admin adds multi-tier item; it reaches cashiers via /api/state.menu", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    assert.strictEqual(adm.status, 200);
    const r = await addItem(s.base, adm.cookie, {
      name: "قزاز", nameEn: "Glass Tea", sub: "شاي بالنعناع", cat: "teas",
      tiers: [{ label: "كبير", price: 7 }, { label: "صغير", price: 6 }, { label: "ورق كبير", price: 5 }, { label: "ورق صغير", price: 4 }],
    });
    assert.strictEqual(r.status, 200);
    assert.ok(CX_RE.test(r.json.id), "server-generated cx- id");
    const menu = await menuOf(s.base, adm.cookie);
    assert.strictEqual(menu.items.length, 1);
    const it = menu.items[0];
    assert.ok(it.id === r.json.id && it.name === "قزاز" && it.nameEn === "Glass Tea" && it.sub === "شاي بالنعناع" && it.cat === "teas", "item stored as sent");
    assert.ok(it.variants && it.variants.length === 4 && it.variants[3].price === 4, "tiers stored as variants");
    /* a cashier session sees the same menu (delivery leg) */
    const cash = await cashierCookie(s);
    const menu2 = await menuOf(s.base, cash);
    assert.ok(menu2.items.length === 1 && menu2.items[0].id === r.json.id, "cashier receives the custom item");
  } finally { await s.stop(); }
});

test("menu: single-price and free items; new categories (create, reuse, built-in name mapping)", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const r1 = await addItem(s.base, adm.cookie, { name: "شاي كرك", nameEn: "Karak Tea", cat: "specialists", tiers: [{ price: 9 }] });
    assert.strictEqual(r1.status, 200);
    let menu = await menuOf(s.base, adm.cookie);
    assert.ok(menu.items[0].price === 9 && menu.items[0].variants === undefined, "single unlabeled tier stored as price");
    const r2 = await addItem(s.base, adm.cookie, { name: "نعناع", nameEn: "Mint", cat: "addons", free: true });
    assert.strictEqual(r2.status, 200);
    menu = await menuOf(s.base, adm.cookie);
    assert.ok(menu.items[1].free === true && menu.items[1].price === undefined, "free item stored");
    /* brand-new category */
    const r3 = await addItem(s.base, adm.cookie, { name: "ليموناضة", nameEn: "Lemonade", newCat: "مشروبات باردة", tiers: [{ label: "كبير", price: 8 }, { label: "صغير", price: 6 }] });
    assert.strictEqual(r3.status, 200);
    menu = await menuOf(s.base, adm.cookie);
    const cat = menu.cats.find(c => c.name === "مشروبات باردة");
    assert.ok(cat && CAT_RE.test(cat.id), "custom category created with cat- id");
    assert.ok(menu.items[2].cat === cat.id, "item points at the new category");
    /* same name again -> reuse, no duplicate */
    const r4 = await addItem(s.base, adm.cookie, { name: "برتقال", nameEn: "Orange", newCat: "مشروبات باردة", tiers: [{ price: 7 }] });
    assert.strictEqual(r4.status, 200);
    menu = await menuOf(s.base, adm.cookie);
    assert.strictEqual(menu.cats.filter(c => c.name === "مشروبات باردة").length, 1, "category name is reused, not duplicated");
    assert.ok(menu.items[3].cat === cat.id, "reused category id");
    /* built-in category name maps onto the built-in id */
    const r5 = await addItem(s.base, adm.cookie, { name: "شاي أخضر", nameEn: "Green Tea", newCat: "أنواع الشاي", tiers: [{ price: 5 }] });
    assert.strictEqual(r5.status, 200);
    menu = await menuOf(s.base, adm.cookie);
    assert.ok(menu.items[4].cat === "teas", "built-in name maps to teas id");
    assert.strictEqual(menu.cats.length, 1, "no extra category was created");
  } finally { await s.stop(); }
});

test("menu: RBAC — cashier 403, anonymous 401; built-in ids unreachable", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const r = await addItem(s.base, adm.cookie, { name: "عنصر", nameEn: "Test Item", cat: "teas", tiers: [{ price: 1 }] });
    const id = r.json.id;
    const cash = await cashierCookie(s);
    assert.strictEqual((await addItem(s.base, cash, { name: "x", cat: "teas", tiers: [{ price: 1 }] })).status, 403, "cashier cannot add");
    assert.strictEqual((await delItem(s.base, cash, { id })).status, 403, "cashier cannot delete");
    assert.strictEqual((await call(s.base, "/api/admin/menu", { method: "POST", body: { name: "x", cat: "teas", tiers: [{ price: 1 }] } })).status, 401, "anonymous cannot add");
    const noEn = await addItem(s.base, adm.cookie, { name: "بلا إنجليزي", cat: "teas", tiers: [{ price: 1 }] });
    assert.strictEqual(noEn.status, 400);
    assert.strictEqual(noEn.json.error, "nameEn", "nameEn mandatory at creation");
    /* built-in item ids can never be updated or deleted through the menu routes */
    assert.strictEqual((await addItem(s.base, adm.cookie, { id: "tea-jassar", name: "اختراق", cat: "teas", tiers: [{ price: 1 }] })).status, 400, "update of built-in id rejected");
    assert.strictEqual((await delItem(s.base, adm.cookie, { id: "tea-jassar" })).status, 400, "delete of built-in id rejected");
    assert.strictEqual((await delItem(s.base, adm.cookie, { id: "cx-zzz" })).status, 400, "malformed id rejected");
    assert.strictEqual((await delItem(s.base, adm.cookie, { id: "cx-aaaaaaaa" })).status, 404, "unknown custom id -> 404");
    /* the custom item survives all attempts */
    const menu = await menuOf(s.base, adm.cookie);
    assert.ok(menu.items.length === 1 && menu.items[0].id === id, "custom item intact");
  } finally { await s.stop(); }
});

test("menu: update lifecycle — edit fields, move category, prune empty custom cat", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const r = await addItem(s.base, adm.cookie, { name: "قزاز", nameEn: "Glass Tea", newCat: "مشروبات باردة", tiers: [{ label: "كبير", price: 7 }, { label: "صغير", price: 6 }] });
    const id = r.json.id;
    let menu = await menuOf(s.base, adm.cookie);
    const catId = menu.cats[0].id;
    /* update: rename, re-price, move to a built-in category */
    const u = await addItem(s.base, adm.cookie, { id, name: "قزاز كبير", cat: "teas", tiers: [{ label: "كبير", price: 8 }] });
    assert.strictEqual(u.status, 200);
    assert.ok(u.json.id === id, "update returns the same id");
    menu = await menuOf(s.base, adm.cookie);
    assert.ok(menu.items.length === 1 && menu.items[0].name === "قزاز كبير" && menu.items[0].cat === "teas", "fields updated");
    assert.ok(menu.items[0].nameEn === "Glass Tea", "omitted nameEn is kept (the API cannot strip it)");
    assert.ok(menu.items[0].variants && menu.items[0].variants.length === 1 && menu.items[0].variants[0].price === 8, "tiers replaced");
    assert.strictEqual(menu.cats.length, 0, "custom cat pruned once it holds no items");
    const u2 = await addItem(s.base, adm.cookie, { id, nameEn: "Glass (Large)", name: "قزاز كبير", cat: "teas", tiers: [{ label: "كبير", price: 8 }] });
    assert.strictEqual(u2.status, 200);
    menu = await menuOf(s.base, adm.cookie);
    assert.ok(menu.items[0].nameEn === "Glass (Large)", "provided nameEn replaces the stored one");
    /* unknown id -> 404 */
    assert.strictEqual((await addItem(s.base, adm.cookie, { id: "cx-bbbbbbbb", name: "x", cat: "teas", tiers: [{ price: 1 }] })).status, 404, "update of unknown id -> 404");
  } finally { await s.stop(); }
});

test("menu: delete lifecycle + audit rows for add/update/delete", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const r = await addItem(s.base, adm.cookie, { name: "عنصر للتجربة", nameEn: "Test Item", cat: "puff", tiers: [{ price: 3 }] });
    const id = r.json.id;
    await addItem(s.base, adm.cookie, { id, name: "عنصر معدّل", cat: "puff", tiers: [{ price: 4 }] });
    const d = await delItem(s.base, adm.cookie, { id });
    assert.strictEqual(d.status, 200);
    assert.strictEqual((await delItem(s.base, adm.cookie, { id })).status, 404, "second delete -> 404");
    assert.strictEqual((await menuOf(s.base, adm.cookie)).items.length, 0, "menu empty after delete");
    /* audit trail */
    const au = await call(s.base, "/api/admin/audit?limit=50", { cookie: adm.cookie });
    assert.strictEqual(au.status, 200);
    const acts = au.json.map(x => x.action);
    assert.ok(acts.includes("menu_add") && acts.includes("menu_update") && acts.includes("menu_delete"), "all three audit actions recorded");
    const addRow = au.json.find(x => x.action === "menu_add");
    assert.ok(addRow && addRow.detail && addRow.detail.id === id && addRow.detail.name === "عنصر للتجربة", "audit detail carries id+name");
  } finally { await s.stop(); }
});

test("menu: caps — 200 items / 20 custom categories rejected with fixed labels", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    /* seed the item cap directly (200 HTTP adds would be silly) */
    seedMenu(s.dir, { items: Array.from({ length: 200 }, (_, i) => ({ id: "cx-" + i.toString(16).padStart(8, "0"), cat: "teas", name: "ن" + i, price: 1 })), cats: [] });
    resetTotpReplay(s.dir);
    const a2 = await adminLogin(s.base);
    assert.strictEqual(a2.status, 200);
    const over = await addItem(s.base, a2.cookie, { name: "عنصر 201", nameEn: "Over Cap", cat: "teas", tiers: [{ price: 1 }] });
    assert.strictEqual(over.status, 400);
    assert.strictEqual(over.json.error, "cap", "item cap label");
    /* seed the category cap */
    seedMenu(s.dir, { items: [], cats: Array.from({ length: 20 }, (_, i) => ({ id: "cat-" + i.toString(16).padStart(8, "0"), name: "ف" + i })) });
    const overCat = await addItem(s.base, a2.cookie, { name: "عنصر", nameEn: "Cat Item", newCat: "فئة 21", tiers: [{ price: 1 }] });
    assert.strictEqual(overCat.status, 400);
    assert.strictEqual(overCat.json.error, "catCap", "category cap label");
  } finally { await s.stop(); }
});

test("menu: corrupted kv degrades gracefully; XSS-ish names never stored", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    /* hand-corrupted kv (as if edited by hand): /api/state must not crash or leak */
    seedMenu(s.dir, "{not json");
    let st = await call(s.base, "/api/state", { cookie: adm.cookie });
    assert.strictEqual(st.status, 200);
    assert.deepStrictEqual(st.json.menu, { items: [], cats: [] }, "corrupt kv degrades to empty menu");
    seedMenu(s.dir, { items: "x", cats: [] });
    st = await call(s.base, "/api/state", { cookie: adm.cookie });
    assert.deepStrictEqual(st.json.menu, { items: [], cats: [] }, "wrong shape degrades to empty menu");
    /* injection attempts are rejected at the door and never reach the stored menu */
    const evil = "<img onerror=alert(1)>شاي";
    assert.strictEqual((await addItem(s.base, adm.cookie, { name: evil, cat: "teas", tiers: [{ price: 1 }] })).status, 400, "HTML-ish name rejected");
    assert.strictEqual((await addItem(s.base, adm.cookie, { name: "شاي\u0000", cat: "teas", tiers: [{ price: 1 }] })).status, 400, "control-char name rejected");
    const menu = await menuOf(s.base, adm.cookie);
    assert.strictEqual(menu.items.length, 0, "nothing stored from rejected attempts");
    const page = await text(s.base, "/admin", adm.cookie);
    assert.ok(!page.body.includes("onerror=alert"), "no injected markup anywhere in the served page");
  } finally { await s.stop(); }
});

test("menu: console contract — tab, section, endpoints referenced; CSP discipline kept", async t => {
  const s = await startServer(); t.after(() => rmSafe(s.dir));
  try {
    const adm = await adminLogin(s.base);
    const page = await text(s.base, "/admin", adm.cookie);
    assert.strictEqual(page.status, 200);
    assert.ok(page.body.includes('data-sec="menu"'), "menu tab exists");
    assert.ok(page.body.includes('id="sec-menu"'), "menu section exists");
    assert.ok(page.body.includes('id="mn-f"') && page.body.includes('id="mn-t"'), "menu form + table exist");
    assert.ok(page.body.includes('id="mn-name-en"'), "English name field exists");
    assert.ok(!/\son(click|change|submit|load|error|input|focus|blur)\s*=/i.test(page.body), "no inline event handlers (CSP)");
    assert.ok(!/\son\w+\s*=/i.test(page.body.replace(/<script[^>]*><\/script>/g, "")), "no inline handlers of any kind");
    const js = await text(s.base, "/admin/admin.js", adm.cookie);
    assert.ok(js.body.includes("/api/admin/menu"), "admin.js references the create/update endpoint");
    assert.ok(js.body.includes("/api/admin/menu/delete"), "admin.js references the delete endpoint");
    assert.ok(js.body.includes("nameEn"), "admin.js submits and renders nameEn");
    const css = await text(s.base, "/admin/admin.css", adm.cookie);
    assert.ok(css.body.includes(".tier-row"), "tier-row styling shipped");
  } finally { await s.stop(); }
});