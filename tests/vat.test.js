/* tests/vat.test.js — zero-dependency node tests for js/vat.js (+ js/data.js load).
 * Run: node tests/vat.test.js   (exit non-zero on any failure) */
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

function main() {
  /* Realistic load order: data.js then vat.js (classic scripts, globalThis root). */
  loadModule("js/data.js");
  loadModule("js/vat.js");

  var vat = globalThis.JC && globalThis.JC.vat;
  record(!!vat, "JC.vat exists after load");
  if (!vat) { finish(); return; }

  var api = ["round2", "totals", "splitInclusive", "fmt", "fmt2", "money"];
  for (var i = 0; i < api.length; i++) {
    eq(typeof vat[api[i]], "function", "JC.vat." + api[i] + " is a function");
  }

  /* ---------- round2 ---------- */
  eq(vat.round2(2.675), 2.68, "round2(2.675) === 2.68");
  eq(vat.round2(1.005), 1.01, "round2(1.005) === 1.01");
  eq(vat.round2(7.005), 7.01, "round2(7.005) === 7.01");
  eq(vat.round2(0.1 + 0.2), 0.3, "round2(0.1+0.2) === 0.3");
  eq(vat.round2(7), 7, "round2(7) === 7");
  eq(vat.round2(1234.5678), 1234.57, "round2(1234.5678) === 1234.57");
  eq(vat.round2(1.0049), 1, "round2(1.0049) === 1");
  eq(vat.round2(-0.001), 0, "round2(-0.001) === 0");
  eq(vat.round2(0.4995), 0.5, "round2(0.4995) === 0.5");
  eq(vat.round2(3.33 * 0.15), 0.5, "round2(3.33*0.15) === 0.5");

  /* ---------- penny-drift case (contract) ---------- */
  var drift = vat.totals([{ gross: 7 }, { gross: 12 }, { gross: 16 }],
    { vatRate: 0.15, vatInclusive: true });
  eq(drift.net, 30.43, "drift net === 30.43");
  eq(drift.vat, 4.57, "drift vat === 4.57");
  eq(drift.gross, 35, "drift gross === 35");
  eqDeep(drift, { net: 30.43, vat: 4.57, gross: 35 }, "drift totals deep-equal");

  /* ---------- inclusive basics ---------- */
  eqDeep(vat.totals([{ gross: 11.5 }], { vatRate: 0.15, vatInclusive: true }),
    { net: 10, vat: 1.5, gross: 11.5 }, "single 11.5 inclusive -> 10 / 1.5 / 11.5");
  eqDeep(vat.totals([{ gross: 7 }], { vatRate: 0, vatInclusive: true }),
    { net: 7, vat: 0, gross: 7 }, "rate 0 inclusive -> net=gross, vat=0");
  eqDeep(vat.totals([], { vatRate: 0.15, vatInclusive: true }),
    { net: 0, vat: 0, gross: 0 }, "empty lines -> zeros");
  eqDeep(vat.totals(null, { vatRate: 0.15, vatInclusive: true }),
    { net: 0, vat: 0, gross: 0 }, "null lines -> zeros");
  eqDeep(vat.totals([{ gross: 11.5 }], { vatRate: 0.15 }),
    { net: 10, vat: 1.5, gross: 11.5 }, "missing vatInclusive falls back to inclusive default");
  eqDeep(vat.totals([{ gross: 11.5 }]),
    { net: 10, vat: 1.5, gross: 11.5 }, "missing settings fall back to JC.DATA defaults");

  /* ---------- exclusive basics ---------- */
  eqDeep(vat.totals([{ gross: 10 }, { gross: 7 }], { vatRate: 0.15, vatInclusive: false }),
    { net: 17, vat: 2.55, gross: 19.55 }, "10+7 exclusive @15% -> 17 / 2.55 / 19.55");
  eqDeep(vat.totals([{ gross: 3.33 }], { vatRate: 0.15, vatInclusive: false }),
    { net: 3.33, vat: 0.5, gross: 3.83 }, "3.33 exclusive @15% -> vat 0.50 (penny)");
  eqDeep(vat.totals([{ gross: 7 }], { vatRate: 0, vatInclusive: false }),
    { net: 7, vat: 0, gross: 7 }, "rate 0 exclusive -> zeros vat");

  /* ---------- splitInclusive ---------- */
  eqDeep(vat.splitInclusive(7, 0.15), { net: 6.09, vat: 0.91 }, "splitInclusive(7, .15) -> 6.09 / 0.91");
  eqDeep(vat.splitInclusive(11.5, 0.15), { net: 10, vat: 1.5 }, "splitInclusive(11.5, .15) -> 10 / 1.5");
  eqDeep(vat.splitInclusive(0, 0.15), { net: 0, vat: 0 }, "splitInclusive(0, .15) -> zeros");
  eqDeep(vat.splitInclusive(11.5), { net: 10, vat: 1.5 }, "splitInclusive default rate (.15)");
  eqDeep(vat.splitInclusive(7, 0), { net: 7, vat: 0 }, "splitInclusive rate 0 -> net=gross");
  eq(vat.splitInclusive(7, 0.15).net + vat.splitInclusive(7, 0.15).vat, 7,
    "splitInclusive parts re-sum to gross");

  /* ---------- fmt (no trailing zeros, no symbol) ---------- */
  eq(vat.fmt(7), "7", "fmt(7) === '7'");
  eq(vat.fmt(7.5), "7.5", "fmt(7.5) === '7.5'");
  eq(vat.fmt(7.25), "7.25", "fmt(7.25) === '7.25'");
  eq(vat.fmt(0), "0", "fmt(0) === '0'");
  eq(vat.fmt(100), "100", "fmt(100) === '100'");
  eq(vat.fmt(30.43), "30.43", "fmt(30.43) === '30.43'");
  eq(vat.fmt(1234.5), "1234.5", "fmt(1234.5) === '1234.5'");
  eq(vat.fmt(-0.001), "0", "fmt(-0.001) === '0' (no -0.00)");
  record(vat.fmt(7).indexOf("\u20C1") === -1, "fmt carries no currency symbol");

  /* ---------- fmt2 (always two decimals) ---------- */
  eq(vat.fmt2(7), "7.00", "fmt2(7) === '7.00'");
  eq(vat.fmt2(7.5), "7.50", "fmt2(7.5) === '7.50'");
  eq(vat.fmt2(7.25), "7.25", "fmt2(7.25) === '7.25'");
  eq(vat.fmt2(0), "0.00", "fmt2(0) === '0.00'");
  eq(vat.fmt2(4.57), "4.57", "fmt2(4.57) === '4.57'");
  eq(vat.fmt2(-0.001), "0.00", "fmt2(-0.001) === '0.00' (no -0.00)");
  eq(vat.fmt2(1.005), "1.01", "fmt2(1.005) === '1.01' (consistent with round2)");

  /* ---------- money (U+20C1 RIYAL SIGN) ---------- */
  eq(vat.money(7), "\u20C1 7.00", "money(7) === '⃁ 7.00'");
  eq(vat.money(0), "\u20C1 0.00", "money(0) === '⃁ 0.00'");
  eq(vat.money(1234.5), "\u20C1 1234.50", "money(1234.5) === '⃁ 1234.50'");
  eq(vat.money(-0.001), "\u20C1 0.00", "money(-0.001) === '⃁ 0.00'");
  eq(vat.money(7).charCodeAt(0), 0x20C1, "money uses U+20C1 RIYAL SIGN codepoint");
  eq(vat.money(7).charCodeAt(1), 0x20, "money has space after sign");

  /* ---------- defensive guards ---------- */
  eqDeep(vat.totals([{ gross: "abc" }], { vatRate: 0.15, vatInclusive: true }),
    { net: 0, vat: 0, gross: 0 }, "non-numeric gross -> 0");
  eqDeep(vat.totals([{ gross: -5 }], { vatRate: 0.15, vatInclusive: true }),
    { net: 0, vat: 0, gross: 0 }, "negative gross clamped to 0");
  eqDeep(vat.totals([null, {}], { vatRate: 0.15, vatInclusive: true }),
    { net: 0, vat: 0, gross: 0 }, "null/empty line objects tolerated");
  eqDeep(vat.totals([{ gross: 11.5 }], { vatRate: "oops" }),
    { net: 10, vat: 1.5, gross: 11.5 }, "corrupt vatRate falls back to default");
  eqDeep(vat.totals([{ gross: 11.5 }], { vatRate: -1 }),
    { net: 10, vat: 1.5, gross: 11.5 }, "negative vatRate falls back to default");
  eq(vat.fmt(undefined), "0", "fmt(undefined) === '0'");
  eq(vat.fmt2(null), "0.00", "fmt2(null) === '0.00'");
  eq(vat.money(NaN), "\u20C1 0.00", "money(NaN) === '⃁ 0.00'");

  /* ---------- JC.DATA-absent fallback ---------- */
  var savedDATA = globalThis.JC.DATA;
  try {
    delete globalThis.JC.DATA;
    eqDeep(vat.totals([{ gross: 11.5 }]),
      { net: 10, vat: 1.5, gross: 11.5 }, "fallback rate .15 inclusive without JC.DATA");
    eqDeep(vat.splitInclusive(11.5), { net: 10, vat: 1.5 }, "splitInclusive fallback without JC.DATA");
  } finally {
    globalThis.JC.DATA = savedDATA;
  }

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