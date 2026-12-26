/* js/payment.js — payment modal: cash / card / split (Agent C).
   Bilingual: labels via JC.i18n.t(); the cached modal DOM is torn down on a
   language switch so the next open() rebuilds it in the new language. */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

  function i18n() { return root.JC && root.JC.i18n; }
  function t(key, vars) {
    var m = i18n();
    return (m && typeof m.t === "function") ? m.t(key, vars) : key;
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

  function fmt(n) {
    var v = root.JC && root.JC.vat && root.JC.vat.fmt;
    if (typeof v === "function") { try { return v(toNum(n)); } catch (e) {} }
    return String(round2(n));
  }

  function money(n) {
    var v = root.JC && root.JC.vat && root.JC.vat.money;
    if (typeof v === "function") { try { return v(toNum(n)); } catch (e) {} }
    return "\u20C1 " + fmt2(n);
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

  /* ---------- state ---------- */
  var state = { open: false, busy: false, opts: null, method: "cash", gross: 0 };
  var ui = null; /* element refs, built lazily */

  /* ---------- lazy build ---------- */
  function build() {
    if (ui) return ui;
    var doc = root.document;
    if (!doc || !doc.createElement) return null;
    var host = doc.getElementById("jc-modals") || doc.body;
    if (!host) return null;

    var modal = doc.createElement("div");
    modal.className = "jc-modal";
    modal.id = "payModal";
    modal.innerHTML =
      '<div class="jc-modal-card" role="dialog" aria-modal="true" aria-labelledby="payModalTitle">' +
        '<div class="jc-modal-head">' +
          '<h3 class="jc-modal-title" id="payModalTitle">' + t("paymentK") + "</h3>" +
          '<button type="button" class="jc-modal-x" aria-label="' + t("closeWord") + '">✕</button>' +
        "</div>" +
        '<div class="jc-modal-body">' +
          '<div class="jc-pay-total"><span class="num" id="payTotal"></span></div>' +
          '<div class="jc-pay-note" id="payNote"></div>' +
          '<div class="jc-pay-methods" role="group" aria-label="' + t("methodAria") + '">' +
            '<button type="button" class="jc-chip jc-pay-method" data-m="cash" aria-pressed="true">' + t("cashWord") + "</button>" +
            '<button type="button" class="jc-chip jc-pay-method" data-m="card" aria-pressed="false">' + t("cardWord") + "</button>" +
            '<button type="button" class="jc-chip jc-pay-method" data-m="split" aria-pressed="false">' + t("splitWord") + "</button>" +
          "</div>" +
          '<div class="jc-pay-panel" id="payPanelCash">' +
            '<div class="jc-pay-chips" id="payChips"></div>' +
            '<div class="jc-field">' +
              '<label for="payTendered">' + t("tenderedK") + "</label>" +
              '<input class="jc-input num" id="payTendered" type="text" inputmode="decimal" dir="ltr" autocomplete="off" placeholder="0">' +
            "</div>" +
            '<div class="jc-kv jc-pay-live" id="payCashLive">' +
              '<span id="payCashLiveLabel">' + t("changeK") + "</span>" +
              '<span class="num" id="payCashLiveVal">—</span>' +
            "</div>" +
            '<button type="button" class="jc-btn-primary jc-pay-confirm" id="payConfirmCash" disabled>' + t("confirmCash") + "</button>" +
          "</div>" +
          '<div class="jc-pay-panel" id="payPanelCard" hidden>' +
            '<div class="jc-pay-cardnote">' + t("cardNote") + "</div>" +
            '<button type="button" class="jc-btn-primary jc-pay-confirm" id="payConfirmCard">' + t("confirmCard") + "</button>" +
          "</div>" +
          '<div class="jc-pay-panel" id="payPanelSplit" hidden>' +
            '<div class="jc-pay-split-input">' +
              '<input class="jc-input num" id="paySplitCash" type="text" inputmode="decimal" dir="ltr" autocomplete="off" placeholder="0" aria-label="' + t("cashPaidK2") + '">' +
            "</div>" +
            '<div class="jc-kv"><span>' + t("cashPaidK2") + '</span><span class="num" id="paySplitCashAmt">—</span></div>' +
            '<div class="jc-kv"><span>' + t("cardRestK") + '</span><span class="num" id="paySplitCardAmt">—</span></div>' +
            '<button type="button" class="jc-btn-primary jc-pay-confirm" id="payConfirmSplit" disabled>' + t("confirmPay") + "</button>" +
          "</div>" +
        "</div>" +
        '<div class="jc-modal-foot">' +
          '<button type="button" class="jc-btn-ghost" id="payCancel">' + t("cancel") + "</button>" +
        "</div>" +
      "</div>";
    host.appendChild(modal);

    ui = {
      modal: modal,
      total: modal.querySelector("#payTotal"),
      note: modal.querySelector("#payNote"),
      methods: modal.querySelector(".jc-pay-methods"),
      chips: modal.querySelector("#payChips"),
      tendered: modal.querySelector("#payTendered"),
      live: modal.querySelector("#payCashLive"),
      liveLabel: modal.querySelector("#payCashLiveLabel"),
      liveVal: modal.querySelector("#payCashLiveVal"),
      panelCash: modal.querySelector("#payPanelCash"),
      panelCard: modal.querySelector("#payPanelCard"),
      panelSplit: modal.querySelector("#payPanelSplit"),
      splitCash: modal.querySelector("#paySplitCash"),
      splitCashAmt: modal.querySelector("#paySplitCashAmt"),
      splitCardAmt: modal.querySelector("#paySplitCardAmt"),
      confirmCash: modal.querySelector("#payConfirmCash"),
      confirmCard: modal.querySelector("#payConfirmCard"),
      confirmSplit: modal.querySelector("#payConfirmSplit"),
      cancel: modal.querySelector("#payCancel"),
      x: modal.querySelector(".jc-modal-x")
    };

    /* close paths: ✕ / backdrop / Esc -> close() + onCancel */
    ui.x.addEventListener("click", cancel);
    ui.cancel.addEventListener("click", cancel);
    modal.addEventListener("click", function (e) { if (e.target === modal) cancel(); });
    doc.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.open) cancel();
    });

    /* method switching (aria-pressed) */
    ui.methods.addEventListener("click", function (e) {
      var b = e.target && e.target.closest ? e.target.closest(".jc-pay-method") : null;
      if (b) setMethod(b.getAttribute("data-m"));
    });

    /* quick-amount chips */
    ui.chips.addEventListener("click", function (e) {
      var b = e.target && e.target.closest ? e.target.closest("[data-chip]") : null;
      if (!b) return;
      var v = b.getAttribute("data-chip");
      ui.tendered.value = v === "exact" ? fmt(state.gross) : String(v);
      updateCash();
    });

    ui.tendered.addEventListener("input", updateCash);
    ui.splitCash.addEventListener("input", updateSplit);

    /* confirm buttons — build paymentInfo, call onComplete once */
    ui.confirmCash.addEventListener("click", function () {
      if (!state.open || state.busy) return;
      var raw = String(ui.tendered.value || "").trim();
      var tt = parseFloat(raw);
      if (raw === "" || !isFinite(tt)) return;
      tt = round2(tt);
      if (tt < state.gross) return;
      finish({ method: "cash", tendered: tt, change: round2(tt - state.gross), cashAmount: null, cardAmount: null });
    });
    ui.confirmCard.addEventListener("click", function () {
      if (!state.open || state.busy) return;
      finish({ method: "card", tendered: state.gross, change: 0, cashAmount: null, cardAmount: state.gross });
    });
    ui.confirmSplit.addEventListener("click", function () {
      if (!state.open || state.busy) return;
      var raw = String(ui.splitCash.value || "").trim();
      var c = parseFloat(raw);
      if (!isFinite(c)) c = 0;
      if (c < 0 || c > state.gross + 1e-9) return;
      var cash = round2(c);
      finish({ method: "split", tendered: state.gross, change: 0, cashAmount: cash, cardAmount: round2(state.gross - cash) });
    });

    return ui;
  }

  /* ---------- payment UI logic ---------- */
  function setMethod(m) {
    if (m !== "cash" && m !== "card" && m !== "split") m = "cash";
    state.method = m;
    var ms = ui.methods.querySelectorAll("[data-m]");
    for (var i = 0; i < ms.length; i++) {
      ms[i].setAttribute("aria-pressed", ms[i].getAttribute("data-m") === m ? "true" : "false");
    }
    ui.panelCash.hidden = m !== "cash";
    ui.panelCard.hidden = m !== "card";
    ui.panelSplit.hidden = m !== "split";
  }

  function buildChips() {
    var extra = [25, 50, 100, 200];
    var html = '<button type="button" class="jc-chip" data-chip="exact">' + t("exactChip") + "</button>";
    for (var i = 0; i < extra.length; i++) {
      if (extra[i] >= state.gross) {
        html += '<button type="button" class="jc-chip" data-chip="' + extra[i] + '">' + extra[i] + "</button>";
      }
    }
    ui.chips.innerHTML = html;
  }

  function updateCash() {
    var raw = String(ui.tendered.value || "").trim();
    var tt = parseFloat(raw);
    if (raw === "" || !isFinite(tt)) {
      ui.liveLabel.textContent = t("changeK");
      ui.liveVal.textContent = "—";
      ui.live.classList.remove("short");
      ui.confirmCash.disabled = true;
      return;
    }
    tt = round2(tt);
    if (tt >= state.gross) {
      ui.liveLabel.textContent = t("changeK");
      ui.liveVal.textContent = money(tt - state.gross);
      ui.live.classList.remove("short");
      ui.confirmCash.disabled = false;
    } else {
      ui.liveLabel.textContent = t("shortWord");
      ui.liveVal.textContent = money(state.gross - tt);
      ui.live.classList.add("short");
      ui.confirmCash.disabled = true;
    }
  }

  function updateSplit() {
    var raw = String(ui.splitCash.value || "").trim();
    var c = parseFloat(raw);
    if (!isFinite(c)) c = 0;
    var inRange = c >= 0 && c <= state.gross + 1e-9;
    var cash = round2(Math.min(Math.max(c, 0), state.gross));
    ui.splitCashAmt.textContent = money(cash);
    ui.splitCardAmt.textContent = money(round2(state.gross - cash));
    ui.confirmSplit.disabled = !inRange;
  }

  function finish(info) {
    var cb = state.opts && state.opts.onComplete;
    state.busy = true;
    state.open = false;
    hide();
    state.busy = false;
    if (typeof cb === "function") cb(info);
  }

  function cancel() {
    if (!state.open) return;
    var cb = state.opts && state.opts.onCancel;
    state.open = false;
    hide();
    if (typeof cb === "function") cb();
  }

  function hide() {
    if (ui) ui.modal.classList.remove("open");
  }

  /* ---------- public API ---------- */
  function open(opts) {
    opts = opts || {};
    if (!build()) return;
    var tt = (opts && opts.totals) || {};
    state.opts = opts;
    state.gross = round2(tt.gross);
    state.busy = false;
    state.open = true;

    /* big total + VAT note (rate from settings, contract wording) */
    ui.total.textContent = money(state.gross);
    var s = getSettings();
    var rate = Number(s.vatRate);
    if (!isFinite(rate) || rate < 0) rate = 0.15;
    var pct = fmt(rate * 100);
    var inclusive = s.vatInclusive !== false;
    ui.note.textContent = inclusive
      ? t("vatNoteIncl", { pct: pct, amt: money(round2(tt.vat)) })
      : t("vatNoteExcl", { pct: pct, amt: money(round2(tt.vat)) });

    /* reset per-order state */
    ui.tendered.value = "";
    ui.splitCash.value = "";
    buildChips();
    setMethod("cash");
    updateCash();
    updateSplit();

    /* show (fade + slide via .open) */
    ui.modal.classList.remove("open");
    void ui.modal.offsetWidth;
    ui.modal.classList.add("open");
    try { ui.tendered.focus(); } catch (e) {}
  }

  function close() {
    state.open = false;
    hide();
  }

  /* Language switch: drop the cached modal (and cancel an open one) so the
     next open() rebuilds every label in the new language. */
  try {
    if (i18n() && typeof i18n().onChange === "function") {
      i18n().onChange(function () {
        if (state.open) cancel();
        if (ui && ui.modal && ui.modal.parentNode) ui.modal.parentNode.removeChild(ui.modal);
        ui = null;
      });
    }
  } catch (e) { /* no i18n — stay Arabic */ }

  root.JC.payment = { open: open, close: close };
})(typeof window !== "undefined" ? window : globalThis);