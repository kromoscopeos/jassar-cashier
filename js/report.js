/* js/report.js — Z-report, order history, settings modals (Agent C).
   Bilingual: labels via JC.i18n.t(); cached modal DOM is destroyed on a
   language switch so every reopen rebuilds in the new language. */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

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

  /* ---------- defensive helpers (prefer JC.vat when present) ---------- */
  function toNum(n) { n = Number(n); return isFinite(n) ? n : 0; }

  function round2(n) {
    var v = root.JC && root.JC.vat && root.JC.vat.round2;
    if (typeof v === "function") { try { return v(toNum(n)); } catch (e) {} }
    n = toNum(n);
    var r = Number(n.toFixed(2));
    return isFinite(r) ? r : 0;
  }

  function fmt2(n) {
    var v = root.JC && root.JC.vat && root.JC.vat.fmt2;
    if (typeof v === "function") { try { return v(toNum(n)); } catch (e) {} }
    return toNum(n).toFixed(2);
  }

  function money(n) {
    var v = root.JC && root.JC.vat && root.JC.vat.money;
    if (typeof v === "function") { try { return v(toNum(n)); } catch (e) {} }
    return "\u20C1 " + fmt2(n);
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  /* settings with contract merge semantics, tolerant of a missing store */
  function getSettings() {
    var s = null;
    try {
      if (root.JC && root.JC.store && root.JC.store.getSettings) s = root.JC.store.getSettings();
    } catch (e) {}
    var cafe = (root.JC && root.JC.DATA && root.JC.DATA.CAFE) || {};
    var defs = (root.JC && root.JC.DATA && root.JC.DATA.DEFAULT_SETTINGS) || {};
    var out = {};
    var k;
    for (k in cafe) if (Object.prototype.hasOwnProperty.call(cafe, k)) out[k] = cafe[k];
    for (k in defs) if (Object.prototype.hasOwnProperty.call(defs, k)) out[k] = defs[k];
    if (s && typeof s === "object") {
      for (k in s) if (Object.prototype.hasOwnProperty.call(s, k)) out[k] = s[k];
    }
    return out;
  }

  function toast(msg) {
    try {
      if (root.JC && root.JC.app && root.JC.app.toast) root.JC.app.toast(msg);
    } catch (e) {}
  }

  function methodLabel(m) {
    return m === "card" ? t("cardWord") : m === "split" ? t("splitWord") : t("cashWord");
  }

  function orderTypeLabel(o) {
    if (o && o.orderType === "dinein") return o.table ? t("dineinTable", { t: o.table }) : t("dineinWord");
    return t("takeawayWord");
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function shortDT(iso) {
    try {
      return new Intl.DateTimeFormat(intlLocale(), {
        day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"
      }).format(new Date(iso));
    } catch (e) {}
    var d = new Date(iso);
    if (!isFinite(d.getTime())) return String(iso || "");
    return pad2(d.getDate()) + "/" + pad2(d.getMonth() + 1) + "/" + d.getFullYear() +
      " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  function startOfTodayLocal() {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }

  function getOrdersSafe(q) {
    try {
      if (root.JC && root.JC.store && root.JC.store.getOrders) return root.JC.store.getOrders(q) || [];
    } catch (e) {}
    return [];
  }

  /* ---------- modal chrome helpers (lazy build, reused by id) ---------- */
  var state = { z: false, hist: false, set: false, ui: {}, histOrders: [] };

  function host() {
    var doc = root.document;
    if (!doc) return null;
    return doc.getElementById("jc-modals") || doc.body;
  }

  function makeModal(id, flag, title) {
    var doc = root.document;
    if (!doc || !doc.createElement) return null;
    if (state.ui[id]) return state.ui[id];
    var h = host();
    if (!h) return null;

    var modal = doc.createElement("div");
    modal.className = "jc-modal";
    modal.id = id;
    modal.innerHTML =
      '<div class="jc-modal-card" role="dialog" aria-modal="true" aria-labelledby="' + id + 'Title">' +
        '<div class="jc-modal-head">' +
          '<h3 class="jc-modal-title" id="' + id + 'Title">' + esc(title) + "</h3>" +
          '<button type="button" class="jc-modal-x" aria-label="' + t("closeWord") + '">✕</button>' +
        "</div>" +
        '<div class="jc-modal-body" id="' + id + 'Body"></div>' +
        '<div class="jc-modal-foot" id="' + id + 'Foot"></div>' +
      "</div>";
    h.appendChild(modal);

    var ref = {
      modal: modal,
      body: modal.querySelector("#" + id + "Body"),
      foot: modal.querySelector("#" + id + "Foot")
    };
    state.ui[id] = ref;

    function shut() { closeFlag(flag); }
    ref.modal.querySelector(".jc-modal-x").addEventListener("click", shut);
    ref.modal.addEventListener("click", function (e) { if (e.target === ref.modal) shut(); });
    doc.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state[flag]) shut();
    });
    return ref;
  }

  function showFlag(flag) {
    state[flag] = true;
    var id = flag === "z" ? "zModal" : flag === "hist" ? "histModal" : "setModal";
    var ref = state.ui[id];
    if (!ref) return;
    ref.modal.classList.remove("open");
    void ref.modal.offsetWidth; /* restart fade/slide transition */
    ref.modal.classList.add("open");
  }

  function closeFlag(flag) {
    state[flag] = false;
    var id = flag === "z" ? "zModal" : flag === "hist" ? "histModal" : "setModal";
    var ref = state.ui[id];
    if (ref) ref.modal.classList.remove("open");
  }

  /* Language switch: close open modals and destroy the cached DOM so the
     next open rebuilds titles/labels in the new language. */
  try {
    if (i18n() && typeof i18n().onChange === "function") {
      i18n().onChange(function () {
        closeFlag("z"); closeFlag("hist"); closeFlag("set");
        for (var id in state.ui) {
          if (Object.prototype.hasOwnProperty.call(state.ui, id)) {
            var ref = state.ui[id];
            if (ref && ref.modal && ref.modal.parentNode) ref.modal.parentNode.removeChild(ref.modal);
          }
        }
        state.ui = {};
      });
    }
  } catch (e) { /* no i18n — stay Arabic */ }

  /* ================= Z-report ================= */
  /* Resolve a stored order line to (item, variantIndex) so aggregation is
     language-neutral: the same item+variant ordered in Arabic and in English
     merges into one best-seller row, displayed in the CURRENT language.
     Legacy/unknown lines fall back to the stored name+variant string. */
  function findItem(id) {
    var D = (root.JC && root.JC.DATA) || {};
    var items = D.ITEMS || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].id === id) return items[i];
    }
    return null;
  }

  function lineAggKey(ln) {
    var it = ln && ln.itemId ? findItem(ln.itemId) : null;
    if (!it) return null;
    var variant = ln && ln.variant ? String(ln.variant) : "";
    var vidx = -1;
    if (it.variants) {
      for (var i = 0; i < it.variants.length; i++) {
        var v = it.variants[i];
        if (v.label === variant || (v.labelEn && v.labelEn === variant)) { vidx = i; break; }
      }
    }
    return { it: it, vidx: vidx, variant: variant };
  }

  function lineDisplayName(r) {
    var I = i18n();
    var name = (I && typeof I.itemName === "function") ? I.itemName(r.it) : r.it.name;
    if (r.vidx >= 0) {
      var vlabel = (I && typeof I.vLabel === "function") ? I.vLabel(r.it.variants[r.vidx]) : r.it.variants[r.vidx].label;
      return name + " (" + vlabel + ")";
    }
    return r.variant ? name + " (" + r.variant + ")" : name;
  }

  function zAggregates(orders) {
    var agg = {
      count: orders.length,
      net: 0, vat: 0, gross: 0,
      methods: { cash: { n: 0, amt: 0 }, card: { n: 0, amt: 0 }, split: { n: 0, amt: 0 } },
      items: {}
    };
    for (var i = 0; i < orders.length; i++) {
      var o = orders[i] || {};
      var tt = o.totals || {};
      var gross = toNum(tt.gross);
      if (!isFinite(gross) || (tt.net == null && tt.vat == null)) {
        /* defensive: derive from lines when totals missing */
        gross = 0;
        if (o.lines && o.lines.length) {
          for (var j = 0; j < o.lines.length; j++) gross += toNum(o.lines[j].gross);
          gross = round2(gross);
        }
      }
      agg.net += toNum(tt.net);
      agg.vat += toNum(tt.vat);
      agg.gross += gross;

      var pm = (o.payment && o.payment.method) || "cash";
      if (!agg.methods[pm]) pm = "cash";
      agg.methods[pm].n += 1;
      agg.methods[pm].amt += gross;

      var lines = o.lines || [];
      for (var k = 0; k < lines.length; k++) {
        var ln = lines[k] || {};
        var r = lineAggKey(ln);
        var key, disp;
        if (r) {
          key = r.it.id + "#" + (r.vidx >= 0 ? r.vidx : "v:" + r.variant);
          disp = lineDisplayName(r);
        } else {
          key = String(ln.name || "") + (ln.variant ? " (" + ln.variant + ")" : "");
          disp = key;
        }
        if (!key) continue;
        if (!agg.items[key]) agg.items[key] = { name: disp, qty: 0 };
        agg.items[key].qty += toNum(ln.qty);
      }
    }
    agg.net = round2(agg.net);
    agg.vat = round2(agg.vat);
    agg.gross = round2(agg.gross);
    return agg;
  }

  function topItems(agg, n) {
    var arr = [];
    for (var k in agg.items) {
      if (Object.prototype.hasOwnProperty.call(agg.items, k)) {
        var e = agg.items[k];
        arr.push({ name: e.name, qty: e.qty });
      }
    }
    arr.sort(function (a, b) { return b.qty - a.qty; });
    return arr.slice(0, n || 5);
  }

  function methodRow(mKey, n) {
    return '<span>' + t(mKey) + " — " + n + " " + t("orderWordS") + "</span>";
  }

  function zReportHTML(startISO, nowISO, agg, settings) {
    var top = topItems(agg, 5);
    var dir = isEn() ? "ltr" : "rtl";
    var cafeName = isEn()
      ? (String(settings.nameEn || "").trim() || "SHAY JASSAR")
      : (String(settings.nameAr || "").trim() || "شاي جسار");
    var html = '<div class="jc-report" dir="' + dir + '">';
    html += '<div class="jc-p-head"><h2>' + esc(cafeName) + "</h2>" +
            "<h3>" + esc(t("zTitleZ")) + "</h3></div>";
    html += '<div class="jc-p-row"><span>' + t("periodK") + '</span><span class="num">' +
            esc(t("fromTo", { a: shortDT(startISO), b: shortDT(nowISO) })) + "</span></div>";
    html += '<div class="jc-p-sep"></div>';
    html += '<div class="jc-p-row"><span>' + t("ordersCount") + '</span><span class="num">' + agg.count + "</span></div>";
    html += '<div class="jc-p-row"><span>' + t("totalIncl") + '</span><span class="num">' + esc(money(agg.gross)) + "</span></div>";
    html += '<div class="jc-p-row"><span>' + t("subtotal") + '</span><span class="num">' + esc(money(agg.net)) + "</span></div>";
    html += '<div class="jc-p-row"><span>' + t("vatNoPct") + '</span><span class="num">' + esc(money(agg.vat)) + "</span></div>";
    html += '<div class="jc-p-sep"></div>';
    html += '<div class="jc-p-row">' + methodRow("cashWord", agg.methods.cash.n) + '<span class="num">' + esc(money(round2(agg.methods.cash.amt))) + "</span></div>";
    html += '<div class="jc-p-row">' + methodRow("cardWord", agg.methods.card.n) + '<span class="num">' + esc(money(round2(agg.methods.card.amt))) + "</span></div>";
    html += '<div class="jc-p-row">' + methodRow("splitWord", agg.methods.split.n) + '<span class="num">' + esc(money(round2(agg.methods.split.amt))) + "</span></div>";
    html += '<div class="jc-p-sep"></div>';
    html += '<div class="jc-p-sec">' + t("bestSellers") + "</div>";
    for (var i = 0; i < top.length; i++) {
      html += '<div class="jc-p-row"><span>' + esc(top[i].name) + '</span><span class="num">×' + top[i].qty + "</span></div>";
    }
    html += '<div class="jc-p-sep"></div>';
    html += '<div class="jc-p-foot">' + esc(t("generatedAt", { dt: shortDT(nowISO) })) + "</div>";
    html += "</div>";
    return html;
  }

  function printZ(startISO, nowISO, agg) {
    var doc = root.document;
    if (!doc) return;
    var pr = doc.getElementById("printRoot");
    if (!pr) {
      pr = doc.createElement("div");
      pr.id = "printRoot";
      doc.body.appendChild(pr);
    }
    pr.innerHTML = zReportHTML(startISO, nowISO, agg, getSettings());
    try { root.print(); } catch (e) {}
  }

  function openZ() {
    var ref = makeModal("zModal", "z", t("zTitle"));
    if (!ref) return;

    var zMark = null;
    try {
      if (root.JC && root.JC.store && root.JC.store.getZMark) zMark = root.JC.store.getZMark() || null;
    } catch (e) {}
    var start = zMark || startOfTodayLocal();
    var orders = getOrdersSafe({ since: start });
    var agg = zAggregates(orders);
    var now = new Date().toISOString();

    var top = topItems(agg, 5);
    var html = "";
    html += '<div class="jc-z-period">' + esc(t("fromTo", { a: shortDT(start), b: shortDT(now) })) + "</div>";
    html += '<div class="jc-kv"><span>' + t("ordersCount") + '</span><span class="num">' + agg.count + "</span></div>";
    html += '<div class="jc-kv"><span>' + t("totalIncl") + '</span><span class="num">' + esc(money(agg.gross)) + "</span></div>";
    html += '<div class="jc-kv"><span>' + t("subtotal") + '</span><span class="num">' + esc(money(agg.net)) + "</span></div>";
    html += '<div class="jc-kv"><span>' + t("vatNoPct") + '</span><span class="num">' + esc(money(agg.vat)) + "</span></div>";
    html += '<div class="jc-sep"></div>';
    html += '<div class="jc-kv">' + methodRow("cashWord", agg.methods.cash.n) + '<span class="num">' + esc(money(round2(agg.methods.cash.amt))) + "</span></div>";
    html += '<div class="jc-kv">' + methodRow("cardWord", agg.methods.card.n) + '<span class="num">' + esc(money(round2(agg.methods.card.amt))) + "</span></div>";
    html += '<div class="jc-kv">' + methodRow("splitWord", agg.methods.split.n) + '<span class="num">' + esc(money(round2(agg.methods.split.amt))) + "</span></div>";
    html += '<div class="jc-sep"></div>';
    html += '<div class="jc-z-sec">' + t("bestSellers") + "</div>";
    if (top.length) {
      html += '<div class="jc-list">';
      for (var i = 0; i < top.length; i++) {
        html += '<div class="jc-list-item jc-z-item"><span>' + esc(top[i].name) + '</span><span class="num">×' + top[i].qty + "</span></div>";
      }
      html += "</div>";
    } else {
      html += '<div class="jc-z-empty">' + t("noSalesShift") + "</div>";
    }
    ref.body.innerHTML = html;

    ref.foot.innerHTML =
      '<button type="button" class="jc-btn-primary jc-z-print">' + t("printReport") + "</button>" +
      '<button type="button" class="jc-btn jc-z-close-shift">' + t("closeShift") + "</button>";

    ref.foot.querySelector(".jc-z-print").addEventListener("click", function () {
      printZ(start, new Date().toISOString(), agg);
    });
    ref.foot.querySelector(".jc-z-close-shift").addEventListener("click", function () {
      var ok = true;
      try {
        ok = root.confirm ? root.confirm(t("closeShiftQ")) : true;
      } catch (e) { ok = true; }
      if (!ok) return;
      try {
        if (root.JC && root.JC.store && root.JC.store.setZMark) {
          root.JC.store.setZMark(new Date().toISOString());
        }
      } catch (e) {}
      closeFlag("z");
      toast(t("shiftClosed"));
    });

    showFlag("z");
  }

  /* ================= order history ================= */
  function openHistory() {
    var ref = makeModal("histModal", "hist", t("histTitle"));
    if (!ref) return;

    var orders = getOrdersSafe({ limit: 50 });
    state.histOrders = orders;

    var html = "";
    if (!orders.length) {
      html = '<div class="jc-hist-empty">' + t("noOrdersSaved") + "</div>";
    } else {
      html = '<div class="jc-list jc-hist-list">';
      for (var i = 0; i < orders.length; i++) {
        var o = orders[i] || {};
        var gross = toNum(o.totals && o.totals.gross);
        html +=
          '<button type="button" class="jc-list-item jc-hist-item" data-idx="' + i + '">' +
            '<span class="jc-hist-main">' +
              '<span class="jc-hist-no num">#' + esc(o.noStr || String(o.no || "")) + "</span>" +
              '<span class="jc-hist-meta">' + esc(shortDT(o.createdAt)) + " · " + esc(orderTypeLabel(o)) + "</span>" +
            "</span>" +
            '<span class="jc-hist-side">' +
              '<span class="jc-hist-amt num">' + esc(money(gross)) + "</span>" +
              '<span class="jc-hist-method">' + esc(methodLabel(o.payment && o.payment.method)) + "</span>" +
            "</span>" +
          "</button>";
      }
      html += "</div>";
    }
    ref.body.innerHTML = html;

    ref.foot.innerHTML =
      '<button type="button" class="jc-btn jc-hist-close">' + t("closeWord") + "</button>";
    ref.foot.querySelector(".jc-hist-close").addEventListener("click", function () {
      closeFlag("hist");
    });

    /* Phase 1 (L3): bind ONCE — makeModal caches the ref across opens, so re-binding
       on every openHistory() leaked one listener per open (duplicate receipt previews). */
    if (!ref._histBound) {
      ref._histBound = true;
      ref.body.addEventListener("click", function (e) {
        var b = e.target && e.target.closest ? e.target.closest(".jc-hist-item") : null;
        if (!b) return;
        var idx = parseInt(b.getAttribute("data-idx"), 10);
        if (!isFinite(idx) || idx < 0 || idx >= state.histOrders.length) return;
        var order = state.histOrders[idx];
        if (root.JC && root.JC.receipt && root.JC.receipt.preview) {
          root.JC.receipt.preview(order, getSettings());
        } else {
          toast(t("cantShowReceipt"));
        }
      });
    }

    showFlag("hist");
  }

  /* ================= settings ================= */
  function openSettings() {
    var ref = makeModal("setModal", "set", t("settings"));
    if (!ref) return;

    var s = getSettings();
    var ratePct = toNum(s.vatRate) * 100;

    var html = "";
    html += '<div class="jc-set-group">';
    html += '<div class="jc-set-head">' + t("setGroupVat") + "</div>";
    html += '<label class="jc-set-check"><input type="checkbox" id="setVatInclusive"' + (s.vatInclusive !== false ? " checked" : "") + '> <span>' + t("pricesIncl") + "</span></label>";
    html += '<div class="jc-field"><label for="setVatRate">' + t("vatRateL") + "</label>" +
            '<input class="jc-input num" id="setVatRate" type="number" step="0.1" min="0" max="100" inputmode="decimal" dir="ltr" value="' + esc(fmt2(ratePct).replace(/\.00$/, "")) + '"></div>';
    html += '<label class="jc-set-check"><input type="checkbox" id="setAutoPrint"' + (s.autoPrint ? " checked" : "") + '> <span>' + t("autoPrintL") + "</span></label>";
    html += "</div>";

    /* --- app / install shortcut (PWA) --- */
    var pwa = root.JC && root.JC.pwa;
    var standalone = !!(pwa && pwa.isStandalone && pwa.isStandalone());
    html += '<div class="jc-set-group">';
    html += '<div class="jc-set-head">' + t("setGroupApp") + "</div>";
    if (standalone) {
      html += '<div class="jc-set-note">' + t("appInstalled") + "</div>";
    } else {
      var nativeOk = !!(pwa && pwa.canPrompt && pwa.canPrompt());
      html += '<button type="button" class="jc-btn-primary jc-set-install">' + t("addShortcut") + "</button>";
      html += '<div class="jc-set-note" id="setInstallHint"' + (nativeOk ? " hidden" : "") + ">" +
              t(pwa && pwa.isIOS && pwa.isIOS() ? "shortcutIos" : "shortcutOther") + "</div>";
    }
    html += "</div>";

    html += '<div class="jc-set-group">';
    html += '<div class="jc-set-head">' + t("shopInfo") + "</div>";
    var fields = [
      ["setNameAr", t("nameArL"), s.nameAr],
      ["setNameEn", t("nameEnL"), s.nameEn],
      ["setAddress", t("addressL"), s.address],
      ["setPhone", t("phoneL"), s.phone],
      ["setCrNumber", t("crL"), s.crNumber],
      ["setVatNumber", t("vatNoL"), s.vatNumber],
      ["setReceiptFooter", t("footerL"), s.receiptFooter],
      ["setReceiptFooterEn", t("footerEnL"), s.receiptFooterEn]
    ];
    for (var i = 0; i < fields.length; i++) {
      html += '<div class="jc-field"><label for="' + fields[i][0] + '">' + esc(fields[i][1]) + "</label>" +
              '<input class="jc-input" id="' + fields[i][0] + '" type="text" value="' + esc(fields[i][2] || "") + '"></div>';
    }
    html += "</div>";
    ref.body.innerHTML = html;

    var installBtn = ref.body.querySelector(".jc-set-install");
    if (installBtn) {
      installBtn.addEventListener("click", function () {
        var p = root.JC && root.JC.pwa;
        if (!p || typeof p.install !== "function") return;
        p.install().then(function (res) {
          if (res === "accepted") { toast(t("shortcutAdded")); closeFlag("set"); return; }
          if (res === "manual") { /* no native prompt (iOS/Firefox) → reveal the steps */
            var hint = ref.body.querySelector("#setInstallHint");
            if (hint) hint.hidden = false;
          }
        });
      });
    }

    ref.foot.innerHTML =
      '<button type="button" class="jc-btn jc-set-cancel">' + t("cancel") + "</button>" +
      '<button type="button" class="jc-btn-primary jc-set-save">' + t("saveWord") + "</button>";

    ref.foot.querySelector(".jc-set-cancel").addEventListener("click", function () {
      closeFlag("set");
    });
    ref.foot.querySelector(".jc-set-save").addEventListener("click", function () {
      var doc = root.document;
      function el(id) { return doc.getElementById(id); }
      var patch = {};

      var incl = el("setVatInclusive");
      var auto = el("setAutoPrint");
      if (incl) patch.vatInclusive = !!incl.checked;
      if (auto) patch.autoPrint = !!auto.checked;

      var rateEl = el("setVatRate");
      if (rateEl) {
        var pct = parseFloat(String(rateEl.value || "").trim());
        if (isFinite(pct) && pct >= 0) patch.vatRate = pct / 100; /* NaN/bad → keep old */
      }

      var texts = ["setNameAr", "setNameEn", "setAddress", "setPhone", "setCrNumber", "setVatNumber", "setReceiptFooter", "setReceiptFooterEn"];
      var keys = ["nameAr", "nameEn", "address", "phone", "crNumber", "vatNumber", "receiptFooter", "receiptFooterEn"];
      for (var i = 0; i < texts.length; i++) {
        var node = el(texts[i]);
        if (node) patch[keys[i]] = String(node.value || "").trim();
      }

      try {
        if (root.JC && root.JC.store && root.JC.store.saveSettings) root.JC.store.saveSettings(patch);
      } catch (e) {}

      closeFlag("set");
      toast(t("settingsSaved"));
    });

    showFlag("set");
  }

  root.JC.report = { openZ: openZ, openHistory: openHistory, openSettings: openSettings };
})(typeof window !== "undefined" ? window : globalThis);