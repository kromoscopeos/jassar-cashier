/* js/app.js — main UI wiring: menu browsing, persistent cart, VAT footer,
   checkout → payment → receipt flow, rail navigation, live clock/order number.
   Bilingual: all user-facing strings via JC.i18n.t(); item/variant names via
   JC.i18n.itemName()/vLabel(). Re-renders on language change. */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

  var need = ["DATA", "i18n", "vat", "store", "receipt", "payment", "report"];
  for (var ni = 0; ni < need.length; ni++) {
    if (!root.JC[need[ni]]) { console.error("[jc] missing module: js/" + need[ni].toLowerCase() + ".js"); return; }
  }

  var D = root.JC.DATA;
  var CATEGORIES = D.CATEGORIES, ITEMS = D.ITEMS, QUICK_IDS = D.QUICK_IDS, IMG = D.IMG;
  var I = root.JC.i18n;
  var t = function (k, v) { return I.t(k, v); };

  var byId = function (id) { return ITEMS.find(function (i) { return i.id === id; }); };
  var minPrice = function (it) { return it.variants ? Math.min.apply(null, it.variants.map(function (v) { return v.price; })) : it.price; };
  var riy = function (n) { return '<span class="num" dir="ltr">⃁ ' + root.JC.vat.fmt(n) + "</span>"; };

  /* ---------- state ---------- */
  var activeCat = null;      // null = categories view
  var searchQ = "";
  var cart = [];             // [{id, vidx, qty}]
  var sheetItem = null;

  /* ---------- toast ---------- */
  var toastTimer = null;
  function toast(msg) {
    var el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 1600);
  }
  root.JC.app = { toast: toast, ready: false };

  /* ---------- clock + live order number ---------- */
  function updateClock() {
    var el = document.getElementById("clock");
    if (!el) return;
    var now = new Date();
    try {
      var loc = I.intlLocale();
      var df = new Intl.DateTimeFormat(loc, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      var tf = new Intl.DateTimeFormat(loc, { hour: "numeric", minute: "2-digit" });
      el.textContent = df.format(now) + " · " + tf.format(now);
    } catch (e) {
      el.textContent = now.toLocaleDateString() + " · " + now.toLocaleTimeString();
    }
  }
  function updateOrderNo() {
    var el = document.getElementById("ordernumNo");
    if (!el) return;
    var n = root.JC.store.peekOrderNo();
    el.textContent = "#" + String(n).padStart(4, "0");
  }

  /* ---------- render: quick access ---------- */
  function renderQuick() {
    var row = document.getElementById("quickRow");
    row.innerHTML = QUICK_IDS.map(function (id) {
      var it = byId(id);
      var imgs = it.imgs ? it.imgs.slice(0, 2).map(function (s) { return '<img src="' + IMG + s + '" alt="" loading="eager">'; }).join("") : "";
      var price = it.free ? '<span class="qc-price muted">' + t("addonWord") + "</span>"
        : it.variants ? '<span class="qc-price">' + t("from") + " " + riy(minPrice(it)) + "</span>"
        : '<span class="qc-price">' + riy(it.price) + "</span>";
      return '<button class="quick-card" data-item="' + it.id + '" aria-label="' + I.itemName(it) + '">'
        + '<span class="qc-img">' + imgs + "</span>"
        + '<span class="qc-name">' + I.itemName(it) + "</span>"
        + price + "</button>";
    }).join("");
    document.getElementById("quickCount").textContent = t("quickItems", { n: QUICK_IDS.length });
  }

  /* ---------- render: grid (categories / items / search) ---------- */
  function catCard(c) {
    var n = ITEMS.filter(function (i) { return i.cat === c.id; }).length;
    var media = c.img
      ? '<span class="cat-img"><img src="' + IMG + c.img + '" alt="" loading="eager"></span>'
      : '<span class="cat-img text-only"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M5 8c2 0 3 1 3 3s-1 3-3 3M19 8c2 0 3 1 3 3s-1 3-3 3"/></svg></span>';
    return '<button class="cat-card" data-cat="' + c.id + '">' + media
      + '<span class="cat-body"><span class="cat-name">' + I.catName(c) + "</span>"
      + '<span class="cat-count num">' + t("catItems", { n: n }) + "</span></span></button>";
  }

  function itemCard(it) {
    var media = "";
    if (it.imgs) {
      var single = it.imgs.length === 1 ? " single" : "";
      media = '<span class="item-img' + single + '">' + it.imgs.map(function (s) { return '<img src="' + IMG + s + '" alt="" loading="eager">'; }).join("") + "</span>";
    }
    var price = "";
    if (it.free) { price = '<span class="item-price muted">' + t("freeWord") + "</span>"; }
    else if (it.variants) { price = '<span class="item-price"><span class="from">' + t("from") + "</span> " + riy(minPrice(it)) + "</span>"; }
    else { price = '<span class="item-price">' + riy(it.price) + "</span>"; }
    var sub = I.itemSub(it) ? '<span class="item-sub">' + I.itemSub(it) + "</span>" : "";
    return '<button class="item-card add-badge" data-item="' + it.id + '" aria-label="' + I.itemName(it) + '">'
      + media + '<span class="item-name">' + I.itemName(it) + sub + "</span>" + price + "</button>";
  }

  function renderGrid() {
    var grid = document.getElementById("grid");
    var title = document.getElementById("viewTitle");
    var back = document.getElementById("backBtn");

    if (searchQ) {
      var q = searchQ.trim().toLowerCase();
      var res = ITEMS.filter(function (i) {
        var hay = [i.name, i.nameEn, i.sub, i.subEn].filter(Boolean).join(" ").toLowerCase();
        return hay.indexOf(q) >= 0;
      });
      title.textContent = t("searchResults");
      back.classList.remove("show");
      grid.className = "grid";
      grid.innerHTML = res.length ? res.map(itemCard).join("")
        : '<p class="grid-empty">' + t("noResults") + "</p>";
      return;
    }
    if (activeCat) {
      var c = CATEGORIES.find(function (x) { return x.id === activeCat; });
      title.textContent = I.catName(c);
      back.classList.add("show");
      var items = ITEMS.filter(function (i) { return i.cat === activeCat; });
      if (activeCat === "addons") {
        grid.className = "addon-grid";
        grid.innerHTML = items.map(function (it) { return '<button class="addon-chip" data-item="' + it.id + '"><span class="plus">+</span>' + I.itemName(it) + "</button>"; }).join("");
      } else {
        grid.className = "grid";
        grid.innerHTML = items.map(itemCard).join("");
      }
      return;
    }
    title.textContent = t("menu");
    back.classList.remove("show");
    grid.className = "grid cats";
    grid.innerHTML = CATEGORIES.map(catCard).join("");
  }

  /* ---------- cart ---------- */
  function lineKey(l) { return l.id + "|" + l.vidx; }

  function addToCart(id, vidx) {
    var ex = cart.find(function (l) { return l.id === id && l.vidx === vidx; });
    if (ex) ex.qty++; else cart.push({ id: id, vidx: vidx, qty: 1 });
    renderCart();
    var it = byId(id);
    toast(t("addedToOrder", { name: I.itemName(it) }));
  }
  function changeQty(key, delta) {
    var l = cart.find(function (x) { return lineKey(x) === key; });
    if (!l) return;
    l.qty += delta;
    if (l.qty <= 0) cart = cart.filter(function (x) { return lineKey(x) !== key; });
    renderCart();
  }
  function removeLine(key) {
    cart = cart.filter(function (x) { return lineKey(x) !== key; });
    renderCart();
  }

  /* unit price + gross per cart line (menu price; free addons = 0) */
  function lineCalc(l) {
    var it = byId(l.id);
    var v = it.variants ? it.variants[l.vidx] : null;
    var unit = it.free ? 0 : (v ? v.price : it.price);
    return { it: it, v: v, unit: unit, gross: root.JC.vat.round2(unit * l.qty) };
  }

  function renderCart() {
    var box = document.getElementById("cartItems");
    var foot = document.getElementById("cartFoot");
    var fabCount = document.getElementById("fabCount");
    var totalQty = cart.reduce(function (s, l) { return s + l.qty; }, 0);
    fabCount.textContent = totalQty;

    root.JC.store.saveCart(cart); // offline-first persistence

    /* VAT label tracks language + rate even while the cart is empty (the row
       is hidden but stays in the DOM — keep it translated for the next add). */
    var s = root.JC.store.getSettings();
    var pct = Math.round((s.vatRate || 0) * 100);
    document.getElementById("vatLabel").textContent = t("vatLabel", { pct: pct });

    if (cart.length === 0) {
      foot.hidden = true;
      box.innerHTML = '<div class="cart-empty">'
        + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="20" r="1.6"/><circle cx="17" cy="20" r="1.6"/><path d="M3 4h2l2.5 12.5a1.5 1.5 0 0 0 1.5 1.2h7.7a1.5 1.5 0 0 0 1.5-1.2L20 8H6"/></svg>'
        + '<span class="t1">' + t("cartEmpty") + "</span>"
        + '<span class="t2">' + t("cartEmptyHint") + "</span></div>";
      return;
    }
    foot.hidden = false;

    var calc = cart.map(lineCalc);
    var totals = root.JC.vat.totals(calc.map(function (x) { return { gross: x.gross }; }), s);

    box.innerHTML = calc.map(function (x, i) {
      var l = cart[i], it = x.it, v = x.v;
      var variantLabel = v ? I.vLabel(v) : (it.free ? t("addonWord") : "");
      var priceTxt = it.free ? '<span class="cl-price muted">' + t("freeWord") + "</span>" : riy(x.unit);
      return '<div class="cart-line" data-key="' + lineKey(l) + '">'
        + "<div><span class=\"cl-name\">" + I.itemName(it) + "</span>"
        + (variantLabel ? '<span class="cl-variant">' + variantLabel + "</span>" : "") + "</div>"
        + '<div class="cl-right">'
        + '<div class="cl-controls">'
        + '<button class="qty-btn" data-act="dec" data-key="' + lineKey(l) + '" aria-label="' + t("decrease") + '">−</button>'
        + '<span class="cl-qty num">' + l.qty + "</span>"
        + '<button class="qty-btn" data-act="inc" data-key="' + lineKey(l) + '" aria-label="' + t("increase") + '">+</button>'
        + '<button class="cl-remove" data-act="rm" data-key="' + lineKey(l) + '" aria-label="' + t("removeWord") + '">✕</button>'
        + "</div>"
        + '<span class="cl-price num">' + riy(x.unit * l.qty) + "</span>"
        + "</div></div>";
    }).join("");

    document.getElementById("productsAmt").innerHTML = root.JC.vat.money(totals.net);
    document.getElementById("vatAmt").innerHTML = root.JC.vat.money(totals.vat);
    document.getElementById("total").innerHTML = root.JC.vat.money(totals.gross);
  }

  /* ---------- checkout → payment → order → receipt ---------- */
  function checkout() {
    if (!cart.length) { toast(t("cartEmpty")); return; }
    var s = root.JC.store.getSettings();
    var lines = cart.map(function (l) {
      var x = lineCalc(l);
      return {
        itemId: x.it.id, name: I.itemName(x.it),
        variant: x.v ? I.vLabel(x.v) : "",
        qty: l.qty, unit: x.unit, gross: x.gross
      };
    });
    var totals = root.JC.vat.totals(lines.map(function (x) { return { gross: x.gross }; }), s);
    var orderType = document.getElementById("orderType").value;
    var table = orderType === "dinein" ? document.getElementById("tableSel").value : null;

    root.JC.payment.open({
      totals: totals,
      orderType: orderType,
      table: table,
      onComplete: function (payment) {
        var no = root.JC.store.nextOrderNo();
        var order = {
          id: "jc-" + Date.now() + "-" + no,
          no: no,
          noStr: String(no).padStart(4, "0"),
          createdAt: new Date().toISOString(),
          orderType: orderType,
          table: table,
          lines: lines,
          totals: totals,
          payment: payment
        };
        root.JC.store.addOrder(order);
        cart = [];
        root.JC.store.clearCart();
        renderCart();
        updateOrderNo();
        root.JC.receipt.preview(order, root.JC.store.getSettings());
        toast(t("orderSaved", { no: order.noStr }));
      }
    });
  }

  /* ---------- option sheet ---------- */
  function openSheet(id) {
    var it = byId(id);
    if (!it || !it.variants) return;
    sheetItem = it;
    document.getElementById("sheetTitle").textContent = I.itemName(it);
    document.getElementById("sheetOptions").innerHTML = it.variants.map(function (v, i) {
      return '<button class="sheet-opt" data-vidx="' + i + '">'
        + '<span class="opt-label">' + I.vLabel(v) + "</span>"
        + '<span class="opt-price">' + riy(v.price) + "</span></button>";
    }).join("");
    document.getElementById("sheetBackdrop").classList.add("open");
  }
  function closeSheet() {
    document.getElementById("sheetBackdrop").classList.remove("open");
    sheetItem = null;
  }

  /* ---------- item tap ---------- */
  function handleItemTap(id) {
    var it = byId(id);
    if (!it) return;
    if (it.variants) { openSheet(id); }
    else { addToCart(id, null); }
  }

  /* ---------- order type / table ---------- */
  function updateCartCtx() {
    var takeaway = document.getElementById("orderType").value === "takeaway";
    document.getElementById("cartCtx").textContent = takeaway ? t("takeawayWord") : document.getElementById("tableSel").value;
  }

  /* table options carry the localized label as their value (order.table is the
     display string, as before); selection index is preserved across rebuilds. */
  function fillTables() {
    var sel = document.getElementById("tableSel");
    if (!sel) return;
    var cur = sel.selectedIndex;
    if (cur < 0) cur = 2; /* default: table 3 */
    sel.innerHTML = "";
    for (var n = 1; n <= 6; n++) {
      var o = document.createElement("option");
      o.textContent = t("tableNo", { n: n });
      sel.appendChild(o);
    }
    sel.selectedIndex = Math.min(cur, 5);
  }

  /* ---------- language toggle ---------- */
  var langBtn = document.getElementById("langToggle");
  function syncLangBtn() {
    if (!langBtn) return;
    var target = I.isEn() ? "ar" : "en";
    langBtn.textContent = I.isEn() ? "ع" : "EN";
    langBtn.setAttribute("aria-label", t("langSwitch"));
    langBtn.setAttribute("title", t("langSwitch"));
    langBtn.dataset.target = target;
  }
  if (langBtn) {
    langBtn.addEventListener("click", function () {
      I.setLang(I.isEn() ? "ar" : "en");
    });
  }
  I.onChange(function () {
    syncLangBtn();
    fillTables();
    if (sheetItem) { var sid = sheetItem.id; openSheet(sid); } /* re-label an open sheet */
    renderQuick();
    renderGrid();
    renderCart();
    updateCartCtx();
    updateClock();
  });

  /* ---------- events ---------- */
  document.getElementById("quickRow").addEventListener("click", function (e) {
    var b = e.target.closest("[data-item]"); if (b) handleItemTap(b.dataset.item);
  });
  document.getElementById("grid").addEventListener("click", function (e) {
    var cat = e.target.closest("[data-cat]");
    if (cat) { activeCat = cat.dataset.cat; renderGrid(); return; }
    var item = e.target.closest("[data-item]");
    if (item) handleItemTap(item.dataset.item);
  });
  document.getElementById("backBtn").addEventListener("click", function () { activeCat = null; renderGrid(); });
  document.getElementById("cartItems").addEventListener("click", function (e) {
    var b = e.target.closest("[data-act]"); if (!b) return;
    var k = b.dataset.key;
    if (b.dataset.act === "inc") changeQty(k, 1);
    else if (b.dataset.act === "dec") changeQty(k, -1);
    else removeLine(k);
  });
  document.getElementById("sheetOptions").addEventListener("click", function (e) {
    var b = e.target.closest("[data-vidx]"); if (!b || !sheetItem) return;
    addToCart(sheetItem.id, parseInt(b.dataset.vidx, 10));
    closeSheet();
  });
  document.getElementById("sheetClose").addEventListener("click", closeSheet);
  document.getElementById("sheetBackdrop").addEventListener("click", function (e) { if (e.target.id === "sheetBackdrop") closeSheet(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeSheet(); });
  document.getElementById("searchInput").addEventListener("input", function (e) { searchQ = e.target.value; renderGrid(); });
  document.getElementById("orderType").addEventListener("change", function (e) {
    var takeaway = e.target.value === "takeaway";
    document.getElementById("tableWrap").style.display = takeaway ? "none" : "";
    updateCartCtx();
  });
  document.getElementById("tableSel").addEventListener("change", updateCartCtx);
  document.getElementById("checkoutBtn").addEventListener("click", checkout);
  document.getElementById("cartFab").addEventListener("click", function () { document.body.classList.toggle("cart-open"); });

  /* rail navigation */
  function setRailActive(btn) {
    document.querySelectorAll(".rail-btn").forEach(function (b) { b.classList.remove("active"); });
    if (btn) btn.classList.add("active");
  }
  document.getElementById("railHome").addEventListener("click", function () {
    activeCat = null; searchQ = "";
    document.getElementById("searchInput").value = "";
    renderGrid(); setRailActive(this);
  });
  document.getElementById("railOrders").addEventListener("click", function () { root.JC.report.openHistory(); });
  document.getElementById("railReports").addEventListener("click", function () { root.JC.report.openZ(); });
  document.getElementById("railSettings").addEventListener("click", function () { root.JC.report.openSettings(); });
  ["railAccount", "railLogout"].forEach(function (id) {
    var b = document.getElementById(id);
    if (b) b.addEventListener("click", function () { toast(t("notAvailable")); });
  });

  /* ---------- boot ---------- */
  function boot() {
    root.JC.store.init();

    /* re-render cart whenever settings change (VAT rows depend on them) */
    var origSave = root.JC.store.saveSettings;
    root.JC.store.saveSettings = function (patch) {
      var r = origSave.call(root.JC.store, patch);
      try { renderCart(); } catch (e) { /* cart not rendered yet */ }
      return r;
    };

    cart = root.JC.store.getCart();

    // deep-link: ?cat=<id> opens a category directly
    try {
      var cp = new URLSearchParams(location.search).get("cat");
      if (cp && CATEGORIES.some(function (c) { return c.id === cp; })) activeCat = cp;
    } catch (e) { /* ignore */ }

    syncLangBtn();
    fillTables();
    renderQuick();
    renderGrid();
    renderCart();
    updateCartCtx();
    updateClock();
    updateOrderNo();
    setInterval(updateClock, 30000);

    root.JC.app.ready = true;
  }
  boot();
})(typeof window !== "undefined" ? window : globalThis);