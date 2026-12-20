/* js/store.js — synchronous localStorage persistence (offline-first), node-safe.
 * Falls back to an in-memory Map-based shim (same getItem/setItem/removeItem API)
 * when window.localStorage is unavailable (plain node, blocked storage, file:// quirks).
 * All JSON parsing is wrapped in try/catch: a corrupt value never throws — it falls
 * back to the documented default. Keys: jc_settings, jc_cart, jc_orders,
 * jc_seq_YYYYMMDD, jc_zmark. */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

  var K_SETTINGS = "jc_settings";
  var K_CART = "jc_cart";
  var K_ORDERS = "jc_orders";
  var K_ZMARK = "jc_zmark";
  var K_SEQ = "jc_seq_";
  var MAX_ORDERS = 500;
  var PROBE = "__jc_probe__";

  function isPlain(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  /* ---- in-memory shim (Map-backed, same API as localStorage) ---- */
  function makeShim() {
    var map = new Map();
    return {
      getItem: function (k) { k = String(k); return map.has(k) ? map.get(k) : null; },
      setItem: function (k, v) { map.set(String(k), String(v)); },
      removeItem: function (k) { map.delete(String(k)); },
      clear: function () { map.clear(); } /* convenience for tests */
    };
  }

  var shim = makeShim();
  var storage = null; /* resolved in init() */

  function resolveStorage() {
    try {
      if (typeof window !== "undefined" && window && window.localStorage) {
        var ls = window.localStorage;
        ls.setItem(PROBE, "1"); /* probe: some privacy modes throw on write */
        ls.removeItem(PROBE);
        return ls;
      }
    } catch (e) { /* storage blocked — fall through to shim */ }
    return shim;
  }

  /* ---- JSON helpers: corrupt value -> fallback, never throw ---- */
  function readJSON(key, fallback) {
    var raw = null;
    try { raw = storage.getItem(key); } catch (e) { raw = null; }
    if (raw === null || raw === undefined || raw === "") return fallback;
    try {
      var v = JSON.parse(raw);
      return (v === undefined) ? fallback : v;
    } catch (e) { return fallback; }
  }

  function writeJSON(key, value) {
    try { storage.setItem(key, JSON.stringify(value)); } catch (e) { /* quota/etc — ignore */ }
  }

  /* Built-in last-resort defaults if JC.DATA is somehow absent. */
  function fallbackDefaults() {
    return {
      cafe: { nameAr: "", nameEn: "", address: "", phone: "", crNumber: "", vatNumber: "" },
      defs: { vatRate: 0.15, vatInclusive: true, autoPrint: false, receiptFooter: "" }
    };
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  /* Local-date day key: jc_seq_YYYYMMDD (till is local-time). */
  function dayKey(d) {
    var dt = (d instanceof Date) ? d : new Date();
    return K_SEQ + dt.getFullYear() + pad2(dt.getMonth() + 1) + pad2(dt.getDate());
  }

  var store = { ready: false };

  store.init = function () {
    if (store.ready) return store; /* idempotent */
    storage = resolveStorage();
    store.ready = true;
    return store;
  };

  function ensure() { if (!store.ready) store.init(); }

  /* Merged view: {...JC.DATA.CAFE, ...JC.DATA.DEFAULT_SETTINGS, ...stored}.
   * Precedence: stored > DEFAULT_SETTINGS > CAFE. */
  store.getSettings = function () {
    ensure();
    var fb = fallbackDefaults();
    var D = (root.JC && root.JC.DATA) || null;
    var cafe = (D && isPlain(D.CAFE)) ? D.CAFE : fb.cafe;
    var defs = (D && isPlain(D.DEFAULT_SETTINGS)) ? D.DEFAULT_SETTINGS : fb.defs;
    var stored = readJSON(K_SETTINGS, {});
    if (!isPlain(stored)) stored = {};
    return Object.assign({}, cafe, defs, stored);
  };

  /* Shallow-merge patch into stored settings and persist. Returns merged view. */
  store.saveSettings = function (patch) {
    ensure();
    var stored = readJSON(K_SETTINGS, {});
    if (!isPlain(stored)) stored = {};
    var p = isPlain(patch) ? patch : {};
    writeJSON(K_SETTINGS, Object.assign({}, stored, p));
    return store.getSettings();
  };

  store.getCart = function () {
    ensure();
    var c = readJSON(K_CART, []);
    return Array.isArray(c) ? c : [];
  };

  store.saveCart = function (cart) {
    ensure();
    var c = Array.isArray(cart) ? cart : [];
    writeJSON(K_CART, c);
    return c;
  };

  store.clearCart = function () {
    ensure();
    try { storage.removeItem(K_CART); } catch (e) { /* ignore */ }
  };

  function readOrders() {
    var o = readJSON(K_ORDERS, []);
    return Array.isArray(o) ? o : [];
  }

  /* Newest-first (unshift), capped at 500, persisted. */
  store.addOrder = function (order) {
    ensure();
    if (!isPlain(order)) return;
    var arr = readOrders();
    arr.unshift(order);
    if (arr.length > MAX_ORDERS) arr = arr.slice(0, MAX_ORDERS);
    writeJSON(K_ORDERS, arr);
  };

  /* {since, until, limit, desc=true} — filter on createdAt (ISO strings compare
   * lexicographically). since/until inclusive. desc default true (newest first).
   * limit > 0 caps the result. Returns fresh copies (storage never mutated). */
  store.getOrders = function (opts) {
    ensure();
    opts = isPlain(opts) ? opts : {};
    var since = (typeof opts.since === "string" && opts.since !== "") ? opts.since : null;
    var until = (typeof opts.until === "string" && opts.until !== "") ? opts.until : null;
    var desc = opts.desc !== false;
    var limit = (typeof opts.limit === "number" && isFinite(opts.limit) && opts.limit > 0)
      ? Math.floor(opts.limit) : 0;
    var arr = readOrders();
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var o = arr[i];
      if (!isPlain(o)) continue;
      var c = (typeof o.createdAt === "string") ? o.createdAt : "";
      if (since !== null && c < since) continue;
      if (until !== null && c > until) continue;
      out.push(o);
    }
    out.sort(function (a, b) {
      var ca = (typeof a.createdAt === "string") ? a.createdAt : "";
      var cb = (typeof b.createdAt === "string") ? b.createdAt : "";
      if (ca === cb) return 0;
      if (desc) return (ca < cb) ? 1 : -1;
      return (ca < cb) ? -1 : 1;
    });
    if (limit > 0) out = out.slice(0, limit);
    return out;
  };

  store.getOrder = function (id) {
    ensure();
    var arr = readOrders();
    for (var i = 0; i < arr.length; i++) {
      if (isPlain(arr[i]) && arr[i].id === id) return arr[i];
    }
    return null;
  };

  function readSeq() {
    var v = readJSON(dayKey(), 0);
    var n = Number(v);
    if (!isFinite(n)) n = 0;
    n = Math.floor(n);
    return (n < 0) ? 0 : n;
  }

  /* Today's next order number WITHOUT consuming (1-based per local day). */
  store.peekOrderNo = function () {
    ensure();
    return readSeq() + 1;
  };

  /* Consume + persist; returns the int used. */
  store.nextOrderNo = function () {
    ensure();
    var n = readSeq() + 1;
    writeJSON(dayKey(), n);
    return n;
  };

  /* Last Z-report closure as ISO string, or null. */
  store.getZMark = function () {
    ensure();
    var v = readJSON(K_ZMARK, null);
    return (typeof v === "string" && v !== "") ? v : null;
  };

  store.setZMark = function (iso) {
    ensure();
    if (iso === null || iso === undefined || iso === "") {
      try { storage.removeItem(K_ZMARK); } catch (e) { /* ignore */ }
      return null;
    }
    var s = (typeof iso === "string") ? iso : String(iso);
    writeJSON(K_ZMARK, s);
    return s;
  };

  /* Internal hooks (underscore = not part of the public contract; used by
   * tests/vat.test.js & tests/store.test.js under plain node). */
  store._shim = shim;      /* the in-memory fallback storage (active under node) */
  store._dayKey = dayKey;  /* jc_seq_YYYYMMDD key for a Date (default: now) */

  root.JC.store = store;
})(typeof window !== "undefined" ? window : globalThis);