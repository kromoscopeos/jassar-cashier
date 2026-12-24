/* js/report.js — Z-report, order history, settings modals (Agent C) */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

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
    return m === "card" ? "شبكة" : m === "split" ? "تقسيم" : "نقدًا";
  }

  function orderTypeLabel(o) {
    if (o && o.orderType === "dinein") return o.table ? "جلسة — " + o.table : "جلسة";
    return "سفري";
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function shortDT(iso) {
    try {
      return new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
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
          '<h3 class="jc-modal-title" id="' + id + 'Title">' + esc(title) + '</h3>' +
          '<button type="button" class="jc-modal-x" aria-label="إغلاق">✕</button>' +
        '</div>' +
        '<div class="jc-modal-body" id="' + id + 'Body"></div>' +
        '<div class="jc-modal-foot" id="' + id + 'Foot"></div>' +
      '</div>';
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

  /* ================= Z-report ================= */
  function zAggregates(orders) {
    var agg = {
      count: orders.length,
      net: 0, vat: 0, gross: 0,
      methods: { cash: { n: 0, amt: 0 }, card: { n: 0, amt: 0 }, split: { n: 0, amt: 0 } },
      items: {}
    };
    for (var i = 0; i < orders.length; i++) {
      var o = orders[i] || {};
      var t = o.totals || {};
      var gross = toNum(t.gross);
      if (!isFinite(gross) || (t.net == null && t.vat == null)) {
        /* defensive: derive from lines when totals missing */
        gross = 0;
        if (o.lines && o.lines.length) {
          for (var j = 0; j < o.lines.length; j++) gross += toNum(o.lines[j].gross);
          gross = round2(gross);
        }
      }
      agg.net += toNum(t.net);
      agg.vat += toNum(t.vat);
      agg.gross += gross;

      var pm = (o.payment && o.payment.method) || "cash";
      if (!agg.methods[pm]) pm = "cash";
      agg.methods[pm].n += 1;
      agg.methods[pm].amt += gross;

      var lines = o.lines || [];
      for (var k = 0; k < lines.length; k++) {
        var ln = lines[k] || {};
        var key = String(ln.name || "") + (ln.variant ? " (" + ln.variant + ")" : "");
        if (!key) continue;
        agg.items[key] = (agg.items[key] || 0) + toNum(ln.qty);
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
      if (Object.prototype.hasOwnProperty.call(agg.items, k)) arr.push({ name: k, qty: agg.items[k] });
    }
    arr.sort(function (a, b) { return b.qty - a.qty; });
    return arr.slice(0, n || 5);
  }

  function zReportHTML(startISO, nowISO, agg, settings) {
    var top = topItems(agg, 5);
    var html = '<div class="jc-report" dir="rtl">';
    html += '<div class="jc-p-head"><h2>' + esc(settings.nameAr || "شاي جسار") + '</h2>' +
            '<h3>تقرير الوردية (Z)</h3></div>';
    html += '<div class="jc-p-row"><span>الفترة</span><span class="num">من ' + esc(shortDT(startISO)) +
            ' إلى ' + esc(shortDT(nowISO)) + '</span></div>';
    html += '<div class="jc-p-sep"></div>';
    html += '<div class="jc-p-row"><span>عدد الطلبات</span><span class="num">' + agg.count + '</span></div>';
    html += '<div class="jc-p-row"><span>الإجمالي شامل الضريبة</span><span class="num">' + esc(money(agg.gross)) + '</span></div>';
    html += '<div class="jc-p-row"><span>الإجمالي قبل الضريبة</span><span class="num">' + esc(money(agg.net)) + '</span></div>';
    html += '<div class="jc-p-row"><span>ضريبة القيمة المضافة</span><span class="num">' + esc(money(agg.vat)) + '</span></div>';
    html += '<div class="jc-p-sep"></div>';
    html += '<div class="jc-p-row"><span>نقدًا — ' + agg.methods.cash.n + ' طلب</span><span class="num">' + esc(money(round2(agg.methods.cash.amt))) + '</span></div>';
    html += '<div class="jc-p-row"><span>شبكة — ' + agg.methods.card.n + ' طلب</span><span class="num">' + esc(money(round2(agg.methods.card.amt))) + '</span></div>';
    html += '<div class="jc-p-row"><span>تقسيم — ' + agg.methods.split.n + ' طلب</span><span class="num">' + esc(money(round2(agg.methods.split.amt))) + '</span></div>';
    html += '<div class="jc-p-sep"></div>';
    html += '<div class="jc-p-sec">أكثر الأصناف مبيعًا</div>';
    for (var i = 0; i < top.length; i++) {
      html += '<div class="jc-p-row"><span>' + esc(top[i].name) + '</span><span class="num">×' + top[i].qty + '</span></div>';
    }
    html += '<div class="jc-p-sep"></div>';
    html += '<div class="jc-p-foot">أُنشئ في ' + esc(shortDT(nowISO)) + '</div>';
    html += '</div>';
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
    var ref = makeModal("zModal", "z", "تقرير الوردية");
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
    var html = '';
    html += '<div class="jc-z-period">من ' + esc(shortDT(start)) + ' إلى ' + esc(shortDT(now)) + '</div>';
    html += '<div class="jc-kv"><span>عدد الطلبات</span><span class="num">' + agg.count + '</span></div>';
    html += '<div class="jc-kv"><span>الإجمالي شامل الضريبة</span><span class="num">' + esc(money(agg.gross)) + '</span></div>';
    html += '<div class="jc-kv"><span>الإجمالي قبل الضريبة</span><span class="num">' + esc(money(agg.net)) + '</span></div>';
    html += '<div class="jc-kv"><span>ضريبة القيمة المضافة</span><span class="num">' + esc(money(agg.vat)) + '</span></div>';
    html += '<div class="jc-sep"></div>';
    html += '<div class="jc-kv"><span>نقدًا — ' + agg.methods.cash.n + ' طلب</span><span class="num">' + esc(money(round2(agg.methods.cash.amt))) + '</span></div>';
    html += '<div class="jc-kv"><span>شبكة — ' + agg.methods.card.n + ' طلب</span><span class="num">' + esc(money(round2(agg.methods.card.amt))) + '</span></div>';
    html += '<div class="jc-kv"><span>تقسيم — ' + agg.methods.split.n + ' طلب</span><span class="num">' + esc(money(round2(agg.methods.split.amt))) + '</span></div>';
    html += '<div class="jc-sep"></div>';
    html += '<div class="jc-z-sec">أكثر الأصناف مبيعًا</div>';
    if (top.length) {
      html += '<div class="jc-list">';
      for (var i = 0; i < top.length; i++) {
        html += '<div class="jc-list-item jc-z-item"><span>' + esc(top[i].name) + '</span><span class="num">×' + top[i].qty + '</span></div>';
      }
      html += '</div>';
    } else {
      html += '<div class="jc-z-empty">لا توجد مبيعات في هذه الوردية</div>';
    }
    ref.body.innerHTML = html;

    ref.foot.innerHTML =
      '<button type="button" class="jc-btn-primary jc-z-print">طباعة التقرير</button>' +
      '<button type="button" class="jc-btn jc-z-close-shift">إغلاق الوردية</button>';

    ref.foot.querySelector(".jc-z-print").addEventListener("click", function () {
      printZ(start, new Date().toISOString(), agg);
    });
    ref.foot.querySelector(".jc-z-close-shift").addEventListener("click", function () {
      var ok = true;
      try {
        ok = root.confirm ? root.confirm("سيتم إغلاق الوردية الحالية وبدء عداد جديد للتقرير.") : true;
      } catch (e) { ok = true; }
      if (!ok) return;
      try {
        if (root.JC && root.JC.store && root.JC.store.setZMark) {
          root.JC.store.setZMark(new Date().toISOString());
        }
      } catch (e) {}
      closeFlag("z");
      toast("تم إغلاق الوردية");
    });

    showFlag("z");
  }

  /* ================= order history ================= */
  function openHistory() {
    var ref = makeModal("histModal", "hist", "السجل");
    if (!ref) return;

    var orders = getOrdersSafe({ limit: 50 });
    state.histOrders = orders;

    var html = '';
    if (!orders.length) {
      html = '<div class="jc-hist-empty">لا توجد طلبات محفوظة</div>';
    } else {
      html = '<div class="jc-list jc-hist-list">';
      for (var i = 0; i < orders.length; i++) {
        var o = orders[i] || {};
        var gross = toNum(o.totals && o.totals.gross);
        html +=
          '<button type="button" class="jc-list-item jc-hist-item" data-idx="' + i + '">' +
            '<span class="jc-hist-main">' +
              '<span class="jc-hist-no num">#' + esc(o.noStr || String(o.no || "")) + '</span>' +
              '<span class="jc-hist-meta">' + esc(shortDT(o.createdAt)) + ' · ' + esc(orderTypeLabel(o)) + '</span>' +
            '</span>' +
            '<span class="jc-hist-side">' +
              '<span class="jc-hist-amt num">' + esc(money(gross)) + '</span>' +
              '<span class="jc-hist-method">' + esc(methodLabel(o.payment && o.payment.method)) + '</span>' +
            '</span>' +
          '</button>';
      }
      html += '</div>';
    }
    ref.body.innerHTML = html;

    ref.foot.innerHTML =
      '<button type="button" class="jc-btn jc-hist-close">إغلاق</button>';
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
          toast("لا يمكن عرض الفاتورة");
        }
      });
    }

    showFlag("hist");
  }

  /* ================= settings ================= */
  function openSettings() {
    var ref = makeModal("setModal", "set", "الإعدادات");
    if (!ref) return;

    var s = getSettings();
    var ratePct = toNum(s.vatRate) * 100;

    var html = '';
    html += '<div class="jc-set-group">';
    html += '<div class="jc-set-head">ضريبة القيمة المضافة</div>';
    html += '<label class="jc-set-check"><input type="checkbox" id="setVatInclusive"' + (s.vatInclusive !== false ? ' checked' : '') + '> <span>الأسعار شامل ضريبة القيمة المضافة</span></label>';
    html += '<div class="jc-field"><label for="setVatRate">نسبة الضريبة %</label>' +
            '<input class="jc-input num" id="setVatRate" type="number" step="0.1" min="0" max="100" inputmode="decimal" dir="ltr" value="' + esc(fmt2(ratePct).replace(/\.00$/, "")) + '"></div>';
    html += '<label class="jc-set-check"><input type="checkbox" id="setAutoPrint"' + (s.autoPrint ? ' checked' : '') + '> <span>طباعة تلقائية عند إتمام الدفع</span></label>';
    html += '</div>';

    html += '<div class="jc-set-group">';
    html += '<div class="jc-set-head">بيانات المحل</div>';
    var fields = [
      ["setNameAr", "اسم المحل (عربي)", s.nameAr],
      ["setNameEn", "اسم المحل (إنجليزي)", s.nameEn],
      ["setAddress", "العنوان", s.address],
      ["setPhone", "الهاتف", s.phone],
      ["setCrNumber", "السجل التجاري", s.crNumber],
      ["setVatNumber", "الرقم الضريبي", s.vatNumber],
      ["setReceiptFooter", "تذييل الفاتورة", s.receiptFooter]
    ];
    for (var i = 0; i < fields.length; i++) {
      html += '<div class="jc-field"><label for="' + fields[i][0] + '">' + esc(fields[i][1]) + '</label>' +
              '<input class="jc-input" id="' + fields[i][0] + '" type="text" value="' + esc(fields[i][2] || "") + '"></div>';
    }
    html += '</div>';
    ref.body.innerHTML = html;

    ref.foot.innerHTML =
      '<button type="button" class="jc-btn jc-set-cancel">إلغاء</button>' +
      '<button type="button" class="jc-btn-primary jc-set-save">حفظ</button>';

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

      var texts = ["setNameAr", "setNameEn", "setAddress", "setPhone", "setCrNumber", "setVatNumber", "setReceiptFooter"];
      var keys = ["nameAr", "nameEn", "address", "phone", "crNumber", "vatNumber", "receiptFooter"];
      for (var i = 0; i < texts.length; i++) {
        var node = el(texts[i]);
        if (node) patch[keys[i]] = String(node.value || "").trim();
      }

      try {
        if (root.JC && root.JC.store && root.JC.store.saveSettings) root.JC.store.saveSettings(patch);
      } catch (e) {}

      closeFlag("set");
      toast("تم حفظ الإعدادات");
    });

    showFlag("set");
  }

  root.JC.report = { openZ: openZ, openHistory: openHistory, openSettings: openSettings };
})(typeof window !== "undefined" ? window : globalThis);