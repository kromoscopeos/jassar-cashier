/* js/i18n.js — bilingual UI strings (ar default / en), language state + helpers.
 * Loads after js/data.js (helpers read JC.DATA lazily at call time).
 * Classic-script IIFE on the JC global, node-safe (same pattern as store.js):
 * no window.localStorage -> in-memory language only, no DOM -> apply() no-ops.
 * Persistence key: jc_lang ("ar" | "en"), default "ar". */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

  var K_LANG = "jc_lang";
  var lang = "ar";

  /* ------------------------------------------------------------------ *
   * String table — key: [ar, en]. Placeholders: {name} style, replaced
   * by t(key, vars). Arabic is the fallback when an en entry is missing.
   * ------------------------------------------------------------------ */
  var STR = {
    /* --- shell (index.html static text) --- */
    appTitle:      ["شاي جسار — نظام الكاشير", "SHAY JASSAR — Cashier"],
    navMain:       ["التنقل الرئيسي", "Main navigation"],
    home:          ["الرئيسية", "Home"],
    orders:        ["الطلبات", "Orders"],
    reports:       ["التقارير", "Reports"],
    settings:      ["الإعدادات", "Settings"],
    account:       ["الحساب", "Account"],
    logout:        ["تسجيل الخروج", "Log out"],
    searchPh:      ["ابحث باسم المنتج…", "Search by product name…"],
    orderNoLabel:  ["طلب رقم", "Order No."],
    quickAccess:   ["وصول سريع", "Quick access"],
    back:          ["رجوع", "Back"],
    menu:          ["القائمة", "Menu"],
    orderTypeAria: ["نوع الطلب", "Order type"],
    typeDinein:    ["جلسة في المحل", "Dine-in"],
    typeTakeaway:  ["سفري", "Takeaway"],
    tableAria:     ["اختر الطاولة", "Choose a table"],
    tableNo:       ["طاولة {n}", "Table {n}"],
    cartAria:      ["سلة الطلب", "Order cart"],
    orderWord:     ["الطلب", "Order"],
    subtotal:      ["الإجمالي قبل الضريبة", "Subtotal (excl. VAT)"],
    vatLabel:      ["ضريبة القيمة المضافة {pct}%", "VAT {pct}%"],
    totalIncl:     ["الإجمالي شامل الضريبة", "Total (incl. VAT)"],
    checkout:      ["إتمام الطلب · الدفع", "Checkout · Pay"],
    viewCart:      ["عرض السلة", "View cart"],
    sheetSub:      ["اختر الخيار ثم أضف إلى الطلب", "Choose an option, then add to the order"],
    cancel:        ["إلغاء", "Cancel"],
    langSwitch:    ["English", "العربية"],

    /* --- menu / cart (app.js) --- */
    quickItems:    ["{n} عنصرًا", "{n} items"],
    catItems:      ["{n} عناصر", "{n} items"],
    from:          ["من", "From"],
    addonWord:     ["إضافة", "Add-on"],
    freeWord:      ["مجانًا", "Free"],
    searchResults: ["نتائج البحث", "Search results"],
    noResults:     ["لا توجد نتائج مطابقة", "No matching results"],
    addedToOrder:  ["أُضيف إلى الطلب: {name}", "Added to order: {name}"],
    cartEmpty:     ["السلة فارغة", "Cart is empty"],
    cartEmptyHint: ["أضف عناصر من القائمة للبدء", "Add items from the menu to start"],
    decrease:      ["إنقاص", "Decrease"],
    increase:      ["زيادة", "Increase"],
    removeWord:    ["حذف", "Remove"],
    orderSaved:    ["تم حفظ الطلب #{no}", "Order #{no} saved"],
    notAvailable:  ["غير متاح في هذا الإصدار", "Not available in this version"],
    takeawayWord:  ["سفري", "Takeaway"],
    dineinWord:    ["جلسة", "Dine-in"],
    dineinTable:   ["جلسة — {t}", "Dine-in — {t}"],

    /* --- receipt (receipt.js) --- */
    phonePrefix:   ["هاتف: ", "Phone: "],
    crPrefix:      ["س.ت: ", "CR: "],
    vatNoPrefix:   ["الرقم الضريبي: ", "VAT No: "],
    orderNoK:      ["رقم الطلب", "Order No."],
    dateTimeK:     ["التاريخ والوقت", "Date & time"],
    orderTypeK:    ["نوع الطلب", "Order type"],
    freeK:         ["مجاني", "Free"],
    paymentK:      ["الدفع", "Payment"],
    cashWord:      ["نقدًا", "Cash"],
    cardWord:      ["شبكة", "Card"],
    splitWord:     ["تقسيم", "Split"],
    splitFull:     ["تقسيم (نقد + شبكة)", "Split (Cash + Card)"],
    tenderedK:     ["المدفوع", "Tendered"],
    changeK:       ["الباقي", "Change"],
    cardPaidK:     ["مدفوع شبكة", "Paid by card"],
    receiptTitle:  ["الفاتورة", "Receipt"],
    printWord:     ["طباعة", "Print"],
    closeWord:     ["إغلاق", "Close"],

    /* --- payment modal (payment.js) --- */
    methodAria:    ["طريقة الدفع", "Payment method"],
    confirmCash:   ["تأكيد استلام النقدًا", "Confirm cash received"],
    cardNote:      ["وجّه العميل إلى جهاز نقطة البيع (مدى)", "Ask the customer to pay on the POS terminal (mada)"],
    confirmCard:   ["تأكيد الدفع الشبكة", "Confirm card payment"],
    cashPaidK2:    ["المدفوع نقدًا", "Paid in cash"],
    cardRestK:     ["الباقي شبكة", "By card"],
    confirmPay:    ["تأكيد الدفع", "Confirm payment"],
    exactChip:     ["المبلغ بالضبط", "Exact amount"],
    shortWord:     ["نقص", "Short by"],
    vatNoteIncl:   ["شامل ضريبة القيمة المضافة {pct}% ({amt})", "Includes {pct}% VAT ({amt})"],
    vatNoteExcl:   ["تتضمن ضريبة {pct}% ({amt})", "Plus {pct}% VAT ({amt})"],

    /* --- Z-report / history / settings (report.js) --- */
    zTitle:        ["تقرير الوردية", "Shift report"],
    zTitleZ:       ["تقرير الوردية (Z)", "Shift report (Z)"],
    histTitle:     ["السجل", "History"],
    setGroupVat:   ["ضريبة القيمة المضافة", "Value added tax"],
    pricesIncl:    ["الأسعار شامل ضريبة القيمة المضافة", "Prices include VAT"],
    vatRateL:      ["نسبة الضريبة %", "VAT rate %"],
    autoPrintL:    ["طباعة تلقائية عند إتمام الدفع", "Auto-print when payment completes"],
    shopInfo:      ["بيانات المحل", "Shop info"],
    nameArL:       ["اسم المحل (عربي)", "Shop name (Arabic)"],
    nameEnL:       ["اسم المحل (إنجليزي)", "Shop name (English)"],
    addressL:      ["العنوان", "Address"],
    phoneL:        ["الهاتف", "Phone"],
    crL:           ["السجل التجاري", "Commercial register (CR)"],
    vatNoL:        ["الرقم الضريبي", "VAT number"],
    footerL:       ["تذييل الفاتورة", "Receipt footer"],
    footerEnL:     ["تذييل الفاتورة (إنجليزي)", "Receipt footer (English)"],
    saveWord:      ["حفظ", "Save"],
    settingsSaved: ["تم حفظ الإعدادات", "Settings saved"],
    setGroupApp:   ["التطبيق", "App"],
    addShortcut:   ["إضافة اختصار", "Add shortcut"],
    appInstalled:  ["التطبيق مثبّت على هذا الجهاز", "The app is installed on this device"],
    shortcutIos:   ["من Safari: اضغط زر المشاركة، ثم اختر «إضافة إلى الشاشة الرئيسية».", "In Safari: tap the Share button, then «Add to Home Screen»."],
    shortcutOther: ["من قائمة المتصفح (⋮) اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».", "From the browser menu (⋮), choose «Install app» or «Add to Home screen»."],
    shortcutAdded: ["تم إضافة الاختصار", "Shortcut added"],
    periodK:       ["الفترة", "Period"],
    fromTo:        ["من {a} إلى {b}", "From {a} to {b}"],
    ordersCount:   ["عدد الطلبات", "Orders"],
    orderWordS:    ["طلب", "orders"],
    vatNoPct:      ["ضريبة القيمة المضافة", "VAT"],
    bestSellers:   ["أكثر الأصناف مبيعًا", "Best sellers"],
    generatedAt:   ["أُنشئ في {dt}", "Generated at {dt}"],
    noSalesShift:  ["لا توجد مبيعات في هذه الوردية", "No sales in this shift"],
    printReport:   ["طباعة التقرير", "Print report"],
    closeShift:    ["إغلاق الوردية", "Close shift"],
    closeShiftQ:   ["سيتم إغلاق الوردية الحالية وبدء عداد جديد للتقرير.", "This will close the current shift and start a new report counter."],
    shiftClosed:   ["تم إغلاق الوردية", "Shift closed"],
    noOrdersSaved: ["لا توجد طلبات محفوظة", "No saved orders"],
    cantShowReceipt: ["لا يمكن عرض الفاتورة", "Can't display the receipt"]
  };

  /* ------------------------------------------------------------------ *
   * Language state + persistence (node-safe)
   * ------------------------------------------------------------------ */
  var memLang = null; /* used when window.localStorage is unavailable */

  function readLang() {
    try {
      if (typeof window !== "undefined" && window && window.localStorage) {
        var v = window.localStorage.getItem(K_LANG);
        if (v === "ar" || v === "en") return v;
      }
    } catch (e) { /* storage blocked */ }
    return memLang;
  }

  function writeLang(l) {
    memLang = l;
    try {
      if (typeof window !== "undefined" && window && window.localStorage) {
        window.localStorage.setItem(K_LANG, l);
      }
    } catch (e) { /* quota/blocked — in-memory value still applies */ }
  }

  function getLang() { return lang; }
  function isEn() { return lang === "en"; }

  function setLang(l) {
    if (l !== "ar" && l !== "en") return lang;
    if (l === lang) return lang;
    lang = l;
    writeLang(l);
    apply();
    emit();
    return lang;
  }

  /* ------------------------------------------------------------------ *
   * t(key, vars) — translate + {placeholder} substitution.
   * Missing key -> the key itself (visible bug, never a crash).
   * ------------------------------------------------------------------ */
  function t(key, vars) {
    var pair = STR[key];
    if (!pair) return key;
    var s = (lang === "en" && pair[1]) ? pair[1] : pair[0];
    if (vars) {
      for (var k in vars) {
        if (Object.prototype.hasOwnProperty.call(vars, k)) {
          s = s.split("{" + k + "}").join(String(vars[k]));
        }
      }
    }
    return s;
  }

  /* ------------------------------------------------------------------ *
   * DOM application + change notifications
   * ------------------------------------------------------------------ */
  var listeners = [];
  function onChange(fn) { if (typeof fn === "function") listeners.push(fn); }
  function emit() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](); } catch (e) { /* a broken listener never blocks the rest */ }
    }
  }

  function applyAttr(sel, attr, keyAttr) {
    var nodes = root.document.querySelectorAll(sel);
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].setAttribute(attr, t(nodes[i].getAttribute(keyAttr)));
    }
  }

  function apply() {
    try {
      if (typeof root.document === "undefined" || !root.document) return;
      var html = root.document.documentElement;
      if (html) {
        html.setAttribute("lang", lang);
        html.setAttribute("dir", lang === "en" ? "ltr" : "rtl");
      }
      var nodes = root.document.querySelectorAll("[data-i18n]");
      for (var i = 0; i < nodes.length; i++) {
        nodes[i].textContent = t(nodes[i].getAttribute("data-i18n"));
      }
      applyAttr("[data-i18n-ph]", "placeholder", "data-i18n-ph");
      applyAttr("[data-i18n-title]", "title", "data-i18n-title");
      applyAttr("[data-i18n-aria]", "aria-label", "data-i18n-aria");
    } catch (e) { /* no DOM (node) — nothing to apply */ }
  }

  /* ------------------------------------------------------------------ *
   * Data helpers — JC.DATA is loaded before this module; all lookups are
   * lazy so load order never matters. Arabic is always the fallback.
   * ------------------------------------------------------------------ */
  function itemName(it) {
    if (!it) return "";
    return (lang === "en" && it.nameEn) ? it.nameEn : it.name;
  }
  function itemSub(it) {
    if (!it) return "";
    return (lang === "en" && it.subEn) ? it.subEn : (it.sub || "");
  }
  function vLabel(v) {
    if (!v) return "";
    return (lang === "en" && v.labelEn) ? v.labelEn : v.label;
  }
  function catName(c) {
    if (!c) return "";
    return (lang === "en" && c.nameEn) ? c.nameEn : c.name;
  }

  /* Intl locale for dates/times: Arabic gregorian w/ Latin digits (as before)
     or en-GB (day-first, 24h) for English. */
  function intlLocale() {
    return lang === "en" ? "en-GB" : "ar-SA-u-ca-gregory-nu-latn";
  }

  /* restore persisted language, then apply to the live DOM (scripts are at
     the end of <body>, so the shell is already parsed when this loads) */
  lang = readLang() || "ar";
  apply();

  root.JC.i18n = {
    t: t,
    getLang: getLang,
    setLang: setLang,
    isEn: isEn,
    apply: apply,
    onChange: onChange,
    itemName: itemName,
    itemSub: itemSub,
    vLabel: vLabel,
    catName: catName,
    intlLocale: intlLocale,
    _STR: STR /* test hook: string-table completeness checks */
  };
})(typeof window !== "undefined" ? window : globalThis);