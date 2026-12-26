/* tests/i18n.test.js — zero-dependency node tests for js/i18n.js (+ js/data.js load).
 * Run: node tests/i18n.test.js   (exit non-zero on any failure) */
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

function loadModule(relPath) {
  var p = path.join(__dirname, "..", relPath);
  var code = fs.readFileSync(p, "utf8");
  vm.runInThisContext(code, { filename: p });
}

function finish() {
  console.log("\n" + passed + " passed, " + failed + " failed, " + (passed + failed) + " total");
  process.exit(failed ? 1 : 0);
}

function main() {
  /* Load order mirrors index.html: data.js then i18n.js. */
  loadModule("js/data.js");
  loadModule("js/i18n.js");

  var I = globalThis.JC && globalThis.JC.i18n;
  record(!!I, "JC.i18n exists after load");
  if (!I) { finish(); return; }

  var api = ["t", "getLang", "setLang", "isEn", "apply", "onChange",
    "itemName", "itemSub", "vLabel", "catName", "intlLocale"];
  for (var i = 0; i < api.length; i++) {
    eq(typeof I[api[i]], "function", "JC.i18n." + api[i] + " is a function");
  }

  /* ---------- default language ---------- */
  eq(I.getLang(), "ar", "default lang is ar");
  eq(I.isEn(), false, "isEn() false by default");
  eq(I.t("menu"), "القائمة", "t(menu) Arabic by default");

  /* ---------- string-table completeness ---------- */
  var STR = I._STR || {};
  var keys = Object.keys(STR);
  record(keys.length > 50, "string table has > 50 keys (" + keys.length + ")");
  var incomplete = keys.filter(function (k) {
    var p = STR[k];
    return !Array.isArray(p) || p.length !== 2 ||
      typeof p[0] !== "string" || p[0] === "" ||
      typeof p[1] !== "string" || p[1] === "";
  });
  eq(incomplete.length, 0, "every key has non-empty ar + en" +
    (incomplete.length ? " — missing: " + incomplete.join(", ") : ""));

  /* ---------- translation + placeholders ---------- */
  eq(I.t("tableNo", { n: 3 }), "طاولة 3", "placeholder substitution (ar)");
  I.setLang("en");
  eq(I.getLang(), "en", "setLang(en) sticks");
  eq(I.isEn(), true, "isEn() true after switch");
  eq(I.t("tableNo", { n: 3 }), "Table 3", "placeholder substitution (en)");
  eq(I.t("menu"), "Menu", "t(menu) English");
  eq(I.t("vatLabel", { pct: 15 }), "VAT 15%", "vatLabel (en)");
  eq(I.t("orderSaved", { no: "0007" }), "Order #0007 saved", "orderSaved (en)");

  /* ---------- fallbacks ---------- */
  eq(I.t("no_such_key"), "no_such_key", "missing key returns the key itself");
  I.setLang("ar");
  eq(I.t("tableNo", { n: 1 }), "طاولة 1", "back to Arabic");
  /* en entry missing -> Arabic fallback (simulate via a key pair with empty en) */
  STR._test_fallback = ["فقط عربي", ""];
  I.setLang("en");
  eq(I.t("_test_fallback"), "فقط عربي", "empty en falls back to ar");
  delete STR._test_fallback;
  I.setLang("ar");

  /* ---------- invalid lang ---------- */
  eq(I.setLang("fr"), "ar", "setLang(fr) is a no-op, returns current");
  eq(I.getLang(), "ar", "lang unchanged after invalid setLang");

  /* ---------- persistence (node: in-memory shim path) ---------- */
  I.setLang("en");
  eq(I.getLang(), "en", "lang survives within session (node shim)");
  I.setLang("ar");

  /* ---------- data helpers ---------- */
  var D = globalThis.JC.DATA;
  var teaJassar = D.ITEMS.find(function (x) { return x.id === "tea-jassar"; });
  eq(I.itemName(teaJassar), "شاي جسار", "itemName ar");
  I.setLang("en");
  eq(I.itemName(teaJassar), "Shay Jassar Tea", "itemName en");
  I.setLang("ar");

  var v60 = D.ITEMS.find(function (x) { return x.id === "v60"; });
  eq(I.itemSub(v60), "كبير / صغير", "itemSub ar");
  I.setLang("en");
  eq(I.itemSub(v60), "Large / Small", "itemSub en");
  I.setLang("ar");

  var gv = teaJassar.variants[0];
  eq(I.vLabel(gv), "قزاز كبير", "vLabel ar");
  I.setLang("en");
  eq(I.vLabel(gv), "Glass Large", "vLabel en");
  I.setLang("ar");

  eq(I.catName(D.CATEGORIES[0]), "أنواع الشاي", "catName ar");
  I.setLang("en");
  eq(I.catName(D.CATEGORIES[0]), "Teas", "catName en");
  I.setLang("ar");

  /* ---------- intl locale ---------- */
  eq(I.intlLocale(), "ar-SA-u-ca-gregory-nu-latn", "intlLocale ar");
  I.setLang("en");
  eq(I.intlLocale(), "en-GB", "intlLocale en");
  I.setLang("ar");

  /* ---------- data.js bilingual completeness ---------- */
  var missingNameEn = D.ITEMS.filter(function (it) { return !it.nameEn; }).map(function (it) { return it.id; });
  eq(missingNameEn.length, 0, "every item has nameEn" + (missingNameEn.length ? " — " + missingNameEn.join(", ") : ""));
  var missingCatEn = D.CATEGORIES.filter(function (c) { return !c.nameEn; }).map(function (c) { return c.id; });
  eq(missingCatEn.length, 0, "every category has nameEn");
  var missingLabelEn = [];
  D.ITEMS.forEach(function (it) {
    (it.variants || []).forEach(function (v, vi) {
      if (!v.labelEn) missingLabelEn.push(it.id + "[" + vi + "]");
    });
  });
  eq(missingLabelEn.length, 0, "every variant has labelEn" + (missingLabelEn.length ? " — " + missingLabelEn.join(", ") : ""));
  var missingSubEn = D.ITEMS.filter(function (it) { return it.sub && !it.subEn; }).map(function (it) { return it.id; });
  eq(missingSubEn.length, 0, "every sub has subEn");
  record(!!D.DEFAULT_SETTINGS.receiptFooterEn, "DEFAULT_SETTINGS.receiptFooterEn exists");

  /* ---------- prices untouched by the bilingual pass ---------- */
  eq(teaJassar.variants.map(function (v) { return v.price; }).join(","), "7,6,5,4", "tea-jassar prices unchanged");
  var karak = D.ITEMS.find(function (x) { return x.id === "tea-karak"; });
  eq(karak.variants.map(function (v) { return v.price; }).join(","), "8,7,6,5", "tea-karak prices unchanged");
  var barad = D.ITEMS.find(function (x) { return x.id === "pot-barad"; });
  eq(barad.variants.map(function (v) { return v.price; }).join(","), "20,17,14", "pot-barad prices unchanged (with وسط)");

  /* ---------- onChange listeners ---------- */
  var fired = 0;
  I.onChange(function () { fired++; });
  I.setLang("en");
  eq(fired, 1, "onChange fired on switch to en");
  I.setLang("en"); /* same lang — must NOT fire */
  eq(fired, 1, "onChange not fired when lang unchanged");
  I.setLang("ar");
  eq(fired, 2, "onChange fired on switch back");

  /* ---------- no DOM under node: apply() must not throw ---------- */
  var threw = false;
  try { I.apply(); } catch (e) { threw = true; }
  eq(threw, false, "apply() is a no-op without DOM");

  finish();
}

main();