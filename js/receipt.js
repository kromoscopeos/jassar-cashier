/* js/receipt.js — 80mm thermal receipt: markup builder, preview modal, print (Agent B).
   Bilingual: labels via JC.i18n.t(); direction follows the active language
   (dir attr on the receipt root + print.css [dir] scoping). The footer follows
   the language too: receiptFooterEn when set (en), receiptFooter otherwise. */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

  /* ------------------------------------------------------------------ *
   * Module-local helpers — everything lives inside this IIFE; classic
   * scripts share global scope, so zero top-level declarations.
   * ------------------------------------------------------------------ */

  function i18n() { return root.JC && root.JC.i18n; }
  function t(key, vars) {
    var m = i18n();
    return (m && typeof m.t === "function") ? m.t(key, vars) : key;
  }
  function isEn() {
    var m = i18n();
    return !!(m && typeof m.isEn === "function" && m.isEn());
  }
  function intlLocale() {
    var m = i18n();
    return (m && typeof m.intlLocale === "function") ? m.intlLocale() : "ar-SA-u-ca-gregory-nu-latn";
  }

  function esc(v) {
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function trimStr(v) {
    return v == null ? "" : String(v).trim();
  }

  function isNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  function num(v) {
    var n = Number(v);
    return isFinite(n) ? n : 0;
  }

  function pad2(n) {
    var s = String(n);
    return s.length < 2 ? "0" + s : s;
  }

  function vatApi() {
    var v = root.JC && root.JC.vat;
    return v && typeof v === "object" ? v : null;
  }

  /* Money formatting always delegates to JC.vat (js/vat.js, Agent A).
     If it has not loaded yet we degrade to plain toFixed(2) — the
     rounding/VAT engine is never re-implemented here. */
  function fmt2(n) {
    var api = vatApi();
    if (api && typeof api.fmt2 === "function") {
      try { return String(api.fmt2(num(n))); } catch (e) { /* fall through */ }
    }
    return num(n).toFixed(2);
  }

  function money(n) {
    var api = vatApi();
    if (api && typeof api.money === "function") {
      try { return String(api.money(num(n))); } catch (e) { /* fall through */ }
    }
    return "\u20C1 " + fmt2(n); /* U+20C1 RIYAL SIGN */
  }

  function numSpan(txt) {
    return '<span class="num" dir="ltr">' + esc(txt) + "</span>";
  }

  /* Key/value row — shared .jc-kv class (chrome owned by css/modals.css). */
  function kv(label, valueHtml, rowClass) {
    return '<div class="jc-kv' + (rowClass ? " " + rowClass : "") + '">'
      + '<span class="jc-r-k">' + label + "</span>"
      + '<span class="jc-r-v">' + valueHtml + "</span></div>";
  }

  function sep() {
    return '<div class="jc-r-sep"></div>';
  }

  /* ------------------------------------------------------------------ *
   * Settings + data
   * ------------------------------------------------------------------ */

  var SETTING_KEYS = [
    "nameAr", "nameEn", "address", "phone", "crNumber", "vatNumber",
    "receiptFooter", "receiptFooterEn", "vatRate", "vatInclusive", "autoPrint",
  ];

  /* Merge the passed settings over JC.DATA.DEFAULT_SETTINGS / JC.DATA.CAFE
     so a partial or missing settings object still yields a full receipt. */
  function resolveSettings(settings) {
    var s = settings && typeof settings === "object" ? settings : {};
    var data = (root.JC && root.JC.DATA) || {};
    var cafe = data.CAFE || {};
    var defs = data.DEFAULT_SETTINGS || {};
    var out = {};
    for (var i = 0; i < SETTING_KEYS.length; i++) {
      var k = SETTING_KEYS[i];
      var v = s[k];
      if (v == null) v = defs[k];
      if (v == null) v = cafe[k];
      out[k] = v;
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Date/time — locale follows the language (ar gregorian w/ Latin digits
   * or en-GB); manual Latin fallback when Intl is unavailable.
   * ------------------------------------------------------------------ */

  var dtFormatter = null;
  var dtFormatterLang = null;

  /* -> { txt, latin }. latin:true = pure ASCII, so the caller can wrap it
     in a .num (direction:ltr) isolate span. */
  function formatDateTime(iso) {
    var d = iso ? new Date(iso) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    try {
      var loc = intlLocale();
      if (!dtFormatter || dtFormatterLang !== loc) {
        dtFormatter = new Intl.DateTimeFormat(loc, { dateStyle: "full", timeStyle: "short" });
        dtFormatterLang = loc;
      }
      return { txt: dtFormatter.format(d), latin: loc.indexOf("ar") !== 0 };
    } catch (e) {
      /* Intl unavailable/failed — manual Latin dd/mm/yyyy h:mm aa */
    }
    var h = d.getHours();
    var aa = h >= 12 ? "PM" : "AM";
    h = h % 12;
    if (h === 0) h = 12;
    return {
      txt: pad2(d.getDate()) + "/" + pad2(d.getMonth() + 1) + "/" + d.getFullYear()
        + " " + h + ":" + pad2(d.getMinutes()) + " " + aa,
      latin: true,
    };
  }

  /* ------------------------------------------------------------------ *
   * Receipt sections
   * ------------------------------------------------------------------ */

  function headerHtml(s) {
    var h = '<div class="jc-r-head">';
    var nameAr = trimStr(s.nameAr);
    var nameEn = trimStr(s.nameEn);
    if (isEn()) {
      /* English receipt: Latin name primary, Arabic name as a sub-line */
      if (nameEn) h += '<div class="jc-r-name jc-r-name-latin" dir="ltr">' + esc(nameEn) + "</div>";
      if (nameAr) h += '<div class="jc-r-name-sub" dir="rtl">' + esc(nameAr) + "</div>";
    } else {
      if (nameAr) h += '<div class="jc-r-name">' + esc(nameAr) + "</div>";
      if (nameEn) h += '<div class="jc-r-name-en" dir="ltr">' + esc(nameEn) + "</div>";
    }
    var address = trimStr(s.address);
    var phone = trimStr(s.phone);
    var cr = trimStr(s.crNumber);
    var vatNo = trimStr(s.vatNumber);
    if (address) h += '<div class="jc-r-info">' + esc(address) + "</div>";
    if (phone) h += '<div class="jc-r-info">' + esc(t("phonePrefix") + phone) + "</div>";
    if (cr) h += '<div class="jc-r-info">' + esc(t("crPrefix") + cr) + "</div>";
    if (vatNo) h += '<div class="jc-r-info">' + esc(t("vatNoPrefix") + vatNo) + "</div>";
    return h + "</div>";
  }

  function orderTypeText(order) {
    if (order.orderType === "takeaway") return t("takeawayWord");
    var table = trimStr(order.table);
    return table ? t("dineinTable", { t: esc(table) }) : t("dineinWord");
  }

  function metaRows(order) {
    var noStr = trimStr(order.noStr);
    if (!noStr && order.no != null) noStr = String(order.no);
    var dt = formatDateTime(order.createdAt);
    var dtHtml = dt.latin ? numSpan(dt.txt) : "<span>" + esc(dt.txt) + "</span>";
    return kv(t("orderNoK"), numSpan("#" + noStr))
      + kv(t("dateTimeK"), dtHtml)
      + kv(t("orderTypeK"), "<span>" + orderTypeText(order) + "</span>");
  }

  function linesRows(order) {
    var lines = Array.isArray(order.lines) ? order.lines : [];
    var out = "";
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i] && typeof lines[i] === "object" ? lines[i] : {};
      var qty = Math.round(num(l.qty));
      var gross = num(l.gross);
      /* Free addons carry unit=0 / gross=0 per the order contract. */
      var isFree = gross <= 0;
      var nameHtml = esc(l.name)
        + (trimStr(l.variant)
            ? '<span class="jc-r-var"> (' + esc(l.variant) + ")</span>"
            : "");
      var amtHtml = isFree
        ? '<span class="jc-r-free">' + t("freeK") + "</span>"
        : numSpan(money(gross));
      out += '<div class="jc-r-line">'
        + '<span class="jc-r-line-main">'
        + '<span class="jc-r-line-name">' + nameHtml + "</span>"
        + '<span class="jc-r-qty num" dir="ltr">×' + qty + "</span>"
        + "</span>"
        + '<span class="jc-r-line-amt">' + amtHtml + "</span>"
        + "</div>";
    }
    return out;
  }

  /* Totals come from the order (app.js precomputes them via JC.vat.totals).
     If missing, recompute through JC.vat.totals when available. Last resort
     (no totals AND no VAT engine): plain sum — the display formatter then
     degrades to toFixed(2). The engine is never re-implemented here. */
  function resolveTotals(order, settings) {
    var t2 = order && order.totals;
    if (t2 && isNum(t2.net) && isNum(t2.vat) && isNum(t2.gross)) {
      return { net: t2.net, vat: t2.vat, gross: t2.gross };
    }
    var lines = Array.isArray(order.lines) ? order.lines : [];
    var api = vatApi();
    if (api && typeof api.totals === "function" && lines.length > 0) {
      try {
        var mapped = [];
        for (var i = 0; i < lines.length; i++) {
          mapped.push({ gross: num(lines[i] && lines[i].gross) });
        }
        var calc = api.totals(mapped, settings || {});
        if (calc && isNum(calc.net) && isNum(calc.vat) && isNum(calc.gross)) {
          return calc;
        }
      } catch (e) { /* fall through to plain sum */ }
    }
    var sum = 0;
    for (var j = 0; j < lines.length; j++) sum += num(lines[j] && lines[j].gross);
    return { net: sum, vat: 0, gross: sum };
  }

  function vatPctText(settings) {
    var r = num(settings && settings.vatRate);
    var api = vatApi();
    if (api && typeof api.fmt === "function") {
      try { return String(api.fmt(r * 100)); } catch (e) { /* fall through */ }
    }
    /* Trim float noise (0.07 * 100 === 7.000000000000001) — label only. */
    return String(Math.round(r * 10000) / 100);
  }

  function totalsRows(order, settings) {
    var totals = resolveTotals(order, settings);
    var pct = vatPctText(settings);
    return kv(t("subtotal"), numSpan(money(totals.net)))
      + kv(t("vatLabel", { pct: pct }), numSpan(money(totals.vat)))
      + kv(t("totalIncl"), numSpan(money(totals.gross)), "jc-r-total");
  }

  function paymentRows(order) {
    var p = order && order.payment;
    if (!p || typeof p !== "object") return "";
    var method = p.method ? String(p.method) : "";
    var label;
    if (method === "cash") label = t("cashWord");
    else if (method === "card") label = t("cardWord");
    else if (method === "split") label = t("splitFull");
    else return "";
    var rows = kv(t("paymentK"), "<span>" + esc(label) + "</span>");
    var gross = order.totals && isNum(order.totals.gross) ? order.totals.gross : 0;
    if (method === "cash") {
      if (isNum(p.tendered)) rows += kv(t("tenderedK"), numSpan(money(p.tendered)));
      if (isNum(p.change)) rows += kv(t("changeK"), numSpan(money(p.change)));
    } else if (method === "card") {
      var cardAmt = isNum(p.cardAmount) ? p.cardAmount : gross;
      rows += kv(t("cardPaidK"), numSpan(money(cardAmt)));
    } else { /* split */
      if (isNum(p.cashAmount)) rows += kv(t("cashWord"), numSpan(money(p.cashAmount)));
      if (isNum(p.cardAmount)) rows += kv(t("cardWord"), numSpan(money(p.cardAmount)));
    }
    return rows;
  }

  function footerHtml(s) {
    /* English receipts use the EN footer when set; otherwise fall back to the
       (Arabic) footer rather than printing nothing. */
    var f = isEn() ? (trimStr(s.receiptFooterEn) || trimStr(s.receiptFooter)) : trimStr(s.receiptFooter);
    return f ? '<div class="jc-r-foot">' + esc(f) + "</div>" : "";
  }

  /* ------------------------------------------------------------------ *
   * Public: buildHTML
   * ------------------------------------------------------------------ */

  function buildHTML(order, settings) {
    var s = resolveSettings(settings);
    var o = order && typeof order === "object" ? order : {};
    var dir = isEn() ? "ltr" : "rtl";
    var html = '<div class="jc-receipt" dir="' + dir + '">'
      + headerHtml(s)
      + sep()
      + '<div class="jc-r-meta">' + metaRows(o) + "</div>"
      + sep()
      + '<div class="jc-r-lines">' + linesRows(o) + "</div>"
      + sep()
      + '<div class="jc-r-totals">' + totalsRows(o, s) + "</div>";
    var pay = paymentRows(o);
    if (pay) html += sep() + '<div class="jc-r-pay">' + pay + "</div>";
    html += footerHtml(s);
    html += "</div>";
    return html;
  }

  /* ------------------------------------------------------------------ *
   * Public: preview (lazy modal) + print — browser only
   * ------------------------------------------------------------------ */

  var lastOrder = null;
  var lastSettings = null;
  var escKeyHandler = null;

  /* Shared chrome classes only (.jc-modal / .jc-modal-* / .jc-btn*): they
     are styled by css/modals.css (Agent C) and never styled by print.css.
     Visibility lifecycle = DOM presence: created on first preview(),
     removed on close — that works regardless of the modals.css show/hide
     convention; the extra "open" class supports .open-keyed transitions. */
  function modalHtml() {
    return '<div class="jc-modal open" id="receiptModal" role="dialog" aria-modal="true" aria-labelledby="receiptModalTitle">'
      + '<div class="jc-modal-card">'
      + '<div class="jc-modal-head">'
      + '<h3 id="receiptModalTitle">' + esc(t("receiptTitle")) + "</h3>"
      + '<button type="button" class="jc-btn-ghost" data-jc-r="close" aria-label="' + esc(t("closeWord")) + '">✕</button>'
      + "</div>"
      + '<div class="jc-modal-body" data-jc-r="body"></div>'
      + '<div class="jc-modal-foot">'
      + '<button type="button" class="jc-btn jc-btn-primary" data-jc-r="print">' + esc(t("printWord")) + "</button>"
      + '<button type="button" class="jc-btn" data-jc-r="close">' + esc(t("closeWord")) + "</button>"
      + "</div></div></div>";
  }

  /* The modal chrome is built once and cached — re-label it whenever a
     preview opens so a language switch never leaves stale buttons. */
  function retextModal(modal) {
    var title = modal.querySelector("#receiptModalTitle");
    if (title) title.textContent = t("receiptTitle");
    var x = modal.querySelector(".jc-btn-ghost[data-jc-r='close']");
    if (x) x.setAttribute("aria-label", t("closeWord"));
    var print = modal.querySelector("[data-jc-r='print']");
    if (print) print.textContent = t("printWord");
    var close = modal.querySelector(".jc-modal-foot [data-jc-r='close']");
    if (close) close.textContent = t("closeWord");
  }

  function closeModal() {
    if (!root.document) return;
    if (escKeyHandler) {
      root.document.removeEventListener("keydown", escKeyHandler);
      escKeyHandler = null;
    }
    var modal = root.document.getElementById("receiptModal");
    if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
  }

  function wireModal(modal) {
    modal.addEventListener("click", function (e) {
      var tgt = e.target;
      if (tgt === modal) { closeModal(); return; } /* backdrop click */
      var btn = tgt && tgt.closest ? tgt.closest("[data-jc-r]") : null;
      if (!btn) return;
      var act = btn.getAttribute("data-jc-r");
      if (act === "print") doPrint(lastOrder, lastSettings);
      else if (act === "close") closeModal();
    });
  }

  function doPrint(order, settings) {
    if (!root.document) return;
    var host = root.document.getElementById("printRoot");
    if (!host) return;
    host.innerHTML = buildHTML(order, settings);
    try {
      if (typeof root.print === "function") root.print();
    } catch (e) {
      /* Printing unavailable (headless/blocked) — receipt stays in #printRoot. */
    }
    /* #printRoot content is deliberately left in place: it is off-screen on
       screen and the only thing @media print shows, so a browser-menu
       reprint still yields the last receipt. */
  }

  function preview(order, settings) {
    if (!root.document) return;
    var o = order && typeof order === "object" ? order : {};
    var s = resolveSettings(settings);
    lastOrder = o;
    lastSettings = s;

    var host = root.document.getElementById("jc-modals") || root.document.body;
    if (!host) return;

    var modal = root.document.getElementById("receiptModal");
    if (!modal) {
      host.insertAdjacentHTML("beforeend", modalHtml());
      modal = root.document.getElementById("receiptModal");
      if (!modal) return;
      wireModal(modal);
      escKeyHandler = function (e) {
        if (e.key === "Escape") closeModal();
      };
      root.document.addEventListener("keydown", escKeyHandler);
    } else {
      retextModal(modal);
    }

    var body = modal.querySelector('[data-jc-r="body"]');
    if (body) body.innerHTML = buildHTML(o, s);

    if (s.autoPrint) doPrint(o, s);
  }

  /* Language switch while the receipt modal is open: re-label + re-render. */
  try {
    if (i18n() && typeof i18n().onChange === "function") {
      i18n().onChange(function () {
        var modal = root.document && root.document.getElementById("receiptModal");
        if (!modal) return;
        retextModal(modal);
        var body = modal.querySelector('[data-jc-r="body"]');
        if (body && lastOrder) body.innerHTML = buildHTML(lastOrder, lastSettings);
      });
    }
  } catch (e) { /* no i18n — stay Arabic */ }

  /* ------------------------------------------------------------------ *
   * Public: kickDrawer — intentional no-op
   * ------------------------------------------------------------------ */

  /*
   * kickDrawer() — cash-drawer kick hook. Intentionally empty.
   *
   * A physical cash drawer is opened by an ESC/POS pulse sent to the
   * printer:
   *
   *     ESC p 0 25 250          bytes: 0x1B 0x70 0x00 0x19 0xFA
   *
   * Browsers cannot emit raw ESC/POS: window.print() only renders pages to
   * the default printer. The pulse must be routed through the printer
   * driver or a local print server (a small helper that receives the
   * completed-order event and writes the raw bytes to the receipt printer /
   * drawer-kick port).
   *
   * This hook is where that integration plugs in: once a real drawer and a
   * print server are attached, implement kickDrawer() to hand the pulse to
   * the server, and call it from app.js right after a completed payment.
   * Do not fake it client-side.
   */
  function kickDrawer() { /* no-op by design — see comment above */ }

  root.JC.receipt = {
    buildHTML: buildHTML,
    preview: preview,
    print: doPrint,
    kickDrawer: kickDrawer,
  };
})(typeof window !== "undefined" ? window : globalThis);