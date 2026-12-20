/* tests/store.test.js — zero-dependency node tests for js/store.js (+ js/data.js).
 * Run: node tests/store.test.js   (exit non-zero on any failure)
 * Under plain node there is no window.localStorage, so the module falls back to
 * its in-memory Map shim (exposed as JC.store._shim for pre-seeding garbage). */
"use strict";

var fs = require("fs");
var path = require("path");
var vm = require("vm");

var passed = 0;
var failed = 0;

function record(okFlag, name, detail) {
  if (okFlag) { passed++; console.log("PASS  " + name); }
  else { failed++; console.log("FAIL  " + name + (detail ? "  (" + detail + ")" : "")); }
}

function eq(actual, expected, name) {
  var okFlag = (actual === expected);
  record(okFlag, name, okFlag ? "" :
    "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}

function deepEq(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  var ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (var i = 0; i < ka.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(b, ka[i])) return false;
    if (!deepEq(a[ka[i]], b[ka[i]])) return false;
  }
  return true;
}

function eqDeep(actual, expected, name) {
  var okFlag = deepEq(actual, expected);
  record(okFlag, name, okFlag ? "" :
    "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}

function loadModule(relPath) {
  var p = path.join(__dirname, "..", relPath);
  var code = fs.readFileSync(p, "utf8");
  vm.runInThisContext(code, { filename: p });
}

function ids(orders) {
  return orders.map(function (o) { return o.id; });
}

function mkOrder(id, no, createdAt) {
  var noStr = ("000" + no).slice(-4);
  return {
    id: id, no: no, noStr: noStr, createdAt: createdAt,
    orderType: "dinein", table: "T3",
    lines: [
      { itemId: "tea-jassar", name: "شاي جسار", variant: "قزاز كبير", qty: 2, unit: 7, gross: 14 },
      { itemId: "ad-mint", name: "نعناع", variant: "", qty: 1, unit: 0, gross: 0 }
    ],
    totals: { net: 12.17, vat: 1.83, gross: 14 },
    payment: { method: "cash", tendered: 20, change: 6, cashAmount: null, cardAmount: null }
  };
}

function capTs(i) {
  var d = new Date(Date.UTC(2026, 11, 21, 0, 0, 0));
  d.setUTCMinutes(d.getUTCMinutes() + i);
  return d.toISOString();
}

function main() {
  loadModule("js/data.js");
  loadModule("js/store.js");

  var store = globalThis.JC && globalThis.JC.store;
  record(!!store, "JC.store exists after load");
  if (!store) { finish(); return; }

  /* ---------- API surface + init/ready ---------- */
  var api = ["init", "getSettings", "saveSettings", "getCart", "saveCart", "clearCart",
    "addOrder", "getOrders", "getOrder", "peekOrderNo", "nextOrderNo", "getZMark", "setZMark"];
  for (var i = 0; i < api.length; i++) {
    eq(typeof store[api[i]], "function", "JC.store." + api[i] + " is a function");
  }
  eq(store.ready, false, "ready is false before init");
  store.init();
  eq(store.ready, true, "ready is true after init");
  store.init(); /* idempotent */
  record(true, "init is idempotent (second call does not throw)");
  record(!!store._shim && typeof store._shim.getItem === "function",
    "in-memory shim available under node (getItem/setItem/removeItem)");

  /* shim basic API */
  store._shim.setItem("__t", "v");
  eq(store._shim.getItem("__t"), "v", "shim setItem/getItem roundtrip");
  store._shim.removeItem("__t");
  eq(store._shim.getItem("__t"), null, "shim removeItem -> null");
  store._shim.clear();

  /* ---------- settings merge precedence ---------- */
  var s0 = store.getSettings();
  var keys = ["nameAr", "nameEn", "address", "phone", "crNumber", "vatNumber",
    "receiptFooter", "vatRate", "vatInclusive", "autoPrint"];
  var missing = keys.filter(function (k) { return !(k in s0); });
  record(missing.length === 0, "getSettings has all 10 contract keys",
    missing.length ? "missing: " + missing.join(",") : "");
  eq(s0.nameAr, "شاي جسار", "CAFE.nameAr surfaces when nothing stored");
  eq(s0.nameEn, "SHAY JASSAR", "CAFE.nameEn surfaces when nothing stored");
  eq(s0.vatRate, 0.15, "DEFAULT_SETTINGS.vatRate 0.15");
  eq(s0.vatInclusive, true, "DEFAULT_SETTINGS.vatInclusive true");
  eq(s0.autoPrint, false, "DEFAULT_SETTINGS.autoPrint false");
  eq(s0.receiptFooter, "شكرًا لزيارتكم 🌸", "DEFAULT_SETTINGS.receiptFooter");

  /* three-layer precedence: stored > DEFAULT_SETTINGS > CAFE (probe key in all three) */
  globalThis.JC.DATA.CAFE.__probe = "from-cafe";
  globalThis.JC.DATA.DEFAULT_SETTINGS.__probe = "from-defaults";
  eq(store.getSettings().__probe, "from-defaults", "DEFAULT_SETTINGS beats CAFE");
  store.saveSettings({ __probe: "from-stored" });
  eq(store.getSettings().__probe, "from-stored", "stored beats DEFAULT_SETTINGS");
  delete globalThis.JC.DATA.CAFE.__probe;
  delete globalThis.JC.DATA.DEFAULT_SETTINGS.__probe;
  store.saveSettings({ __probe: undefined });
  record(!("__probe" in store.getSettings()), "undefined patch value drops the stored key");

  /* stored overrides + shallow merge persistence */
  store.saveSettings({ vatRate: 0.05, nameAr: "مقهى مخصص" });
  var s1 = store.getSettings();
  eq(s1.vatRate, 0.05, "stored vatRate wins");
  eq(s1.nameAr, "مقهى مخصص", "stored nameAr wins over CAFE");
  eq(s1.vatInclusive, true, "untouched field keeps default");
  store.saveSettings({ autoPrint: true });
  var s2 = store.getSettings();
  eq(s2.vatRate, 0.05, "shallow merge keeps earlier stored vatRate");
  eq(s2.nameAr, "مقهى مخصص", "shallow merge keeps earlier stored nameAr");
  eq(s2.autoPrint, true, "new patch applied");
  store.saveSettings(null);
  eq(store.getSettings().autoPrint, true, "saveSettings(null) is tolerated (no change)");
  store._shim.removeItem("jc_settings");

  /* ---------- cart roundtrip ---------- */
  var cart = [
    { id: "tea-jassar", vidx: 0, qty: 2 },
    { id: "ad-mint", vidx: null, qty: 1 }
  ];
  store.saveCart(cart);
  eqDeep(store.getCart(), cart, "cart roundtrip save/get");
  eqDeep(store.getCart(), cart, "cart roundtrip repeat (fresh parse each call)");
  var rawCart = store._shim.getItem("jc_cart");
  record(typeof rawCart === "string" && JSON.parse(rawCart).length === 2,
    "writes are synchronous (value visible in storage immediately)");
  store.clearCart();
  eqDeep(store.getCart(), [], "clearCart -> empty cart");
  store.saveCart("not-an-array");
  eqDeep(store.getCart(), [], "saveCart(non-array) persists []");
  store._shim.setItem("jc_cart", "{{{ not json");
  eqDeep(store.getCart(), [], "corrupt cart JSON -> [] (never throws)");
  store._shim.removeItem("jc_cart");

  /* ---------- orders: add / filter / limit / getOrder ---------- */
  var o1 = mkOrder("jc-1-0001", 1, "2026-12-20T08:00:00.000Z");
  var o2 = mkOrder("jc-2-0002", 2, "2026-12-20T09:30:00.000Z");
  var o3 = mkOrder("jc-3-0003", 3, "2026-12-20T11:45:00.000Z");
  store.addOrder(o1);
  store.addOrder(o2);
  store.addOrder(o3);
  var all = store.getOrders();
  eq(all.length, 3, "three orders stored");
  eq(all[0].id, "jc-3-0003", "desc (default): newest first");
  eq(all[2].id, "jc-1-0001", "desc (default): oldest last");
  eqDeep(ids(store.getOrders({ desc: false })), ["jc-1-0001", "jc-2-0002", "jc-3-0003"],
    "desc:false -> oldest first");
  eqDeep(ids(store.getOrders({ since: "2026-12-20T09:00:00.000Z" })),
    ["jc-3-0003", "jc-2-0002"], "since filter inclusive, desc");
  eqDeep(ids(store.getOrders({ until: "2026-12-20T09:30:00.000Z" })),
    ["jc-2-0002", "jc-1-0001"], "until filter inclusive, desc");
  eqDeep(ids(store.getOrders({ since: "2026-12-20T08:30:00.000Z", until: "2026-12-20T10:00:00.000Z" })),
    ["jc-2-0002"], "since+until window");
  eqDeep(ids(store.getOrders({ limit: 2 })), ["jc-3-0003", "jc-2-0002"], "limit 2 -> newest two");
  eqDeep(ids(store.getOrders({ since: "2027-01-01T00:00:00.000Z" })), [],
    "since beyond all orders -> empty");
  eq(store.getOrder("jc-2-0002").id, "jc-2-0002", "getOrder finds by id");
  eq(store.getOrder("nope"), null, "getOrder missing -> null");
  eqDeep(store.getOrder("jc-1-0001"), o1, "full order object survives roundtrip intact");

  /* ---------- order cap 500 ---------- */
  store._shim.clear();
  for (var c = 0; c < 505; c++) store.addOrder(mkOrder("jc-cap-" + c, c + 1, capTs(c)));
  var capped = store.getOrders();
  eq(capped.length, 500, "order list capped at 500");
  eq(capped[0].id, "jc-cap-504", "newest order kept after cap");
  eq(capped[499].id, "jc-cap-5", "500th newest kept after cap");
  eq(store.getOrder("jc-cap-5").id, "jc-cap-5", "boundary order retrievable");
  eq(store.getOrder("jc-cap-4"), null, "oldest orders dropped by cap");
  eq(store.getOrder("jc-cap-0"), null, "oldest order dropped by cap");

  /* corrupt / malformed orders store */
  store._shim.setItem("jc_orders", "][garbage");
  eqDeep(store.getOrders(), [], "corrupt orders JSON -> [] (never throws)");
  eq(store.getOrder("x"), null, "getOrder on corrupt store -> null");
  store.addOrder(mkOrder("jc-after-corrupt", 1, "2026-12-22T00:00:00.000Z"));
  eq(store.getOrders().length, 1, "addOrder recovers from corrupt store");
  store._shim.setItem("jc_orders", '{"not":"an array"}');
  eqDeep(store.getOrders(), [], "non-array orders value -> []");

  /* ---------- daily sequence: peek vs consume (jc_seq_YYYYMMDD) ---------- */
  store._shim.clear();
  var now = new Date();
  var todayKey = store._dayKey(now);
  record(/^jc_seq_\d{8}$/.test(todayKey), "day key format jc_seq_YYYYMMDD", todayKey);
  eq(store.peekOrderNo(), 1, "fresh day: peek = 1");
  eq(store.peekOrderNo(), 1, "peek does not consume");
  eq(store.peekOrderNo(), 1, "peek is repeatable");
  eq(store.nextOrderNo(), 1, "first consume = 1 (1-based per day)");
  eq(store.peekOrderNo(), 2, "peek after consume = 2");
  eq(store.nextOrderNo(), 2, "second consume = 2");
  eq(store.peekOrderNo(), 3, "peek = 3 after two consumes");
  var rawSeq = store._shim.getItem(todayKey);
  record(rawSeq !== null, "sequence persisted under jc_seq_YYYYMMDD", String(rawSeq));
  eq(JSON.parse(rawSeq), 2, "persisted sequence value = 2");

  /* simulate date keys: other days do not leak into today */
  var yesterday = new Date(now.getTime());
  yesterday.setDate(yesterday.getDate() - 1);
  store._shim.setItem(store._dayKey(yesterday), 99);
  eq(store.peekOrderNo(), 3, "yesterday's sequence does not affect today");
  var tomorrow = new Date(now.getTime());
  tomorrow.setDate(tomorrow.getDate() + 1);
  store._shim.setItem(store._dayKey(tomorrow), 7);
  eq(store.peekOrderNo(), 3, "tomorrow's key does not affect today");

  /* seeded values + corrupt seq */
  store._shim.setItem(todayKey, 41);
  eq(store.peekOrderNo(), 42, "seeded seq 41 -> peek 42");
  eq(store.nextOrderNo(), 42, "seeded seq 41 -> next 42");
  store._shim.setItem(todayKey, "not-a-number");
  eq(store.peekOrderNo(), 1, "corrupt seq JSON -> default 0 -> peek 1");
  store._shim.setItem(todayKey, '{"x":1}');
  eq(store.peekOrderNo(), 1, "non-numeric seq value -> peek 1");
  store._shim.removeItem(todayKey);

  /* ---------- Z-mark ---------- */
  eq(store.getZMark(), null, "fresh store: zmark is null");
  var iso = "2026-12-20T22:00:00.000Z";
  store.setZMark(iso);
  eq(store.getZMark(), iso, "zmark roundtrip");
  eq(JSON.parse(store._shim.getItem("jc_zmark")), iso, "zmark persisted under jc_zmark");
  store.setZMark("2026-12-21T22:00:00.000Z");
  eq(store.getZMark(), "2026-12-21T22:00:00.000Z", "zmark overwrite");
  store.setZMark(null);
  eq(store.getZMark(), null, "setZMark(null) clears the mark");
  store._shim.setItem("jc_zmark", "{{{garbage");
  eq(store.getZMark(), null, "corrupt zmark JSON -> null (never throws)");
  store._shim.removeItem("jc_zmark");

  /* ---------- corrupt JSON recovery: every key pre-seeded with garbage ---------- */
  store._shim.clear();
  store._shim.setItem("jc_settings", "!!!corrupt");
  store._shim.setItem("jc_cart", "###");
  store._shim.setItem("jc_orders", "@@@");
  store._shim.setItem(store._dayKey(new Date()), "%%%");
  store._shim.setItem("jc_zmark", "^^^");
  var rec = store.getSettings();
  eq(rec.vatRate, 0.15, "corrupt settings -> default vatRate");
  eq(rec.nameAr, "شاي جسار", "corrupt settings -> CAFE nameAr");
  eqDeep(store.getCart(), [], "corrupt cart -> []");
  eqDeep(store.getOrders(), [], "corrupt orders -> []");
  eq(store.peekOrderNo(), 1, "corrupt seq -> peek 1");
  eq(store.getZMark(), null, "corrupt zmark -> null");
  store.saveCart([{ id: "x", vidx: null, qty: 1 }]);
  eqDeep(store.getCart(), [{ id: "x", vidx: null, qty: 1 }],
    "store fully usable after corrupt recovery");

  /* ---------- window.localStorage path (browser simulation) ---------- */
  var fakeMap = new Map();
  var fakeLS = {
    getItem: function (k) { return fakeMap.has(k) ? fakeMap.get(k) : null; },
    setItem: function (k, v) { fakeMap.set(k, String(v)); },
    removeItem: function (k) { fakeMap.delete(k); }
  };
  /* fake window whose JC IS the real JC namespace, so the re-loaded module
   * attaches to the same global and still sees JC.DATA */
  globalThis.window = { localStorage: fakeLS, JC: globalThis.JC };
  loadModule("js/store.js");
  var bstore = globalThis.JC.store;
  record(!!bstore && bstore !== store, "store re-loads against window.localStorage");
  bstore.init();
  eq(bstore.ready, true, "browser-path init sets ready");
  bstore.saveCart([{ id: "browser", vidx: null, qty: 1 }]);
  record(fakeMap.has("jc_cart"), "writes go to window.localStorage when available");
  fakeMap.set("jc_cart", "{{{corrupt");
  eqDeep(bstore.getCart(), [], "corrupt value in window.localStorage -> default");
  fakeMap.set("jc_settings", '{"vatRate":0.05}');
  eq(bstore.getSettings().vatRate, 0.05, "stored settings read from window.localStorage");
  eq(bstore.getSettings().nameAr, "شاي جسار", "window path still merges JC.DATA.CAFE");
  delete globalThis.window;

  /* restore node/shim path */
  loadModule("js/store.js");
  eq(typeof globalThis.JC.store.getCart, "function",
    "store re-loadable under node (shim path) after browser simulation");

  finish();
}

function finish() {
  console.log("");
  console.log(passed + " passed, " + failed + " failed, " + (passed + failed) + " total");
  process.exit(failed > 0 ? 1 : 0);
}

try {
  main();
} catch (e) {
  console.log("FAIL  unexpected error: " + ((e && e.stack) || e));
  process.exit(1);
}