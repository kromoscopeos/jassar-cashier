/* js/vat.js — VAT engine (pure functions, no DOM, no globals beyond JC.vat).
 * Amounts are SAR numbers rounded to 2 decimals. VAT rounding is PER LINE
 * (never on the summed gross) to avoid penny drift:
 *   inclusive : net_i = round2(g_i / (1 + rate)); vat_i = round2(g_i) - net_i
 *   exclusive : vat_i = round2(g_i * rate)
 * round2() is also applied to per-line vat and to the final sums purely to
 * strip binary float noise (e.g. 7 - 6.09 === 0.9100000000000001); the
 * decimal values are identical to the contract formulas. */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

  var RIYAL = "\u20C1"; /* U+20C1 ARAB RIYAL SIGN — caller handles bidi direction */

  function toNum(n) {
    n = Number(n);
    return isFinite(n) ? n : 0;
  }

  function round2(n) {
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  function dataDefaults() {
    var d = (root.JC && root.JC.DATA && root.JC.DATA.DEFAULT_SETTINGS) || null;
    return d || {};
  }

  function defaultRate() {
    var r = Number(dataDefaults().vatRate);
    return (isFinite(r) && r >= 0) ? r : 0.15;
  }

  function defaultInclusive() {
    var v = dataDefaults().vatInclusive;
    return (v === undefined || v === null) ? true : !!v;
  }

  function resolveSettings(settings) {
    var s = (settings && typeof settings === "object") ? settings : {};
    var raw = s.vatRate;
    var rate = (raw === null || raw === undefined || raw === "") ? NaN : Number(raw);
    if (!isFinite(rate) || rate < 0) rate = defaultRate();
    var inclusive = (s.vatInclusive === undefined || s.vatInclusive === null)
      ? defaultInclusive()
      : !!s.vatInclusive;
    return { rate: rate, inclusive: inclusive };
  }

  root.JC.vat = {
    round2: round2,

    /* lines: [{gross}] — gross = unit price × qty (menu price per line).
     * settings: {vatRate: fraction (0.15), vatInclusive: bool}.
     * -> {net, vat, gross}, each a clean 2-decimal SAR number. */
    totals: function (lines, settings) {
      var cfg = resolveSettings(settings);
      var rate = cfg.rate;
      var arr = Array.isArray(lines) ? lines : [];
      var net = 0, vat = 0, gross = 0;
      for (var i = 0; i < arr.length; i++) {
        var g = Math.max(0, toNum(arr[i] && arr[i].gross));
        if (cfg.inclusive) {
          /* menu price already contains VAT — split it back out per line */
          var netI = round2(g / (1 + rate));
          var vatI = round2(round2(g) - netI);
          net += netI;
          vat += vatI;
          gross += round2(g);
        } else {
          /* menu price is net of VAT — add tax per line */
          net += round2(g);
          vat += round2(g * rate);
        }
      }
      net = round2(net);
      vat = round2(vat);
      gross = cfg.inclusive ? round2(gross) : round2(net + vat);
      return { net: net, vat: vat, gross: gross };
    },

    /* -> {net, vat} for a single inclusive amount. */
    splitInclusive: function (gross, rate) {
      var g = Math.max(0, toNum(gross));
      var r = (rate === null || rate === undefined) ? NaN : Number(rate);
      if (!isFinite(r) || r < 0) r = defaultRate();
      var net = round2(g / (1 + r));
      return { net: net, vat: round2(round2(g) - net) };
    },

    /* '7' | '7.5' | '7.25' — no trailing zeros, no symbol. */
    fmt: function (n) {
      var s = round2(toNum(n)).toFixed(2);
      if (s.indexOf(".") >= 0) {
        s = s.replace(/0+$/, "");
        if (s.charAt(s.length - 1) === ".") s = s.slice(0, -1);
      }
      return s;
    },

    /* always two decimals: '7.00' (receipts / reports). */
    fmt2: function (n) {
      return round2(toNum(n)).toFixed(2);
    },

    /* '⃁ 7.00' — U+20C1 RIYAL SIGN + space + fmt2. Caller handles dir. */
    money: function (n) {
      return RIYAL + " " + round2(toNum(n)).toFixed(2);
    }
  };
})(typeof window !== "undefined" ? window : globalThis);