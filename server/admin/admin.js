/* server/admin/admin.js — Phase 3 admin console logic. External file so the enforced CSP
 * (script-src 'self') keeps working — zero inline scripts/handlers; every binding is an
 * addEventListener below. Vanilla JS, zero deps. The server enforces the admin gate; this
 * file is cosmetic only (a 401 from any endpoint bounces back to /login). */
"use strict";
(function () {
  var $ = function (id) { return document.getElementById(id); };

  /* fetch helper: GET when body===undefined, JSON POST otherwise (server gates content-type).
   * 401 = session gone (or revoked by a password change elsewhere) -> back to login. */
  function api(u, body) {
    var opt = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
    return fetch(u, opt).then(function (r) {
      if (r.status === 401) { location = "/login?next=%2Fadmin"; throw new Error("reauth"); }
      if (!r.ok) throw new Error("http " + r.status);
      return r.status === 204 ? null : r.json();
    });
  }

  /* deterministic LTR-safe timestamp (no locale surprises in an RTL table) */
  function fmt(ms) {
    if (!ms) return "—";
    var d = new Date(ms), p = function (x) { return String(x).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function cell(tr, text, cls) {
    var td = tr.insertCell();
    td.textContent = text;
    if (cls) td.className = cls;
    return td;
  }

  /* ---------------- tabs ---------------- */
  var tabs = Array.prototype.slice.call(document.querySelectorAll(".tab"));
  tabs.forEach(function (t) {
    t.addEventListener("click", function () {
      tabs.forEach(function (x) { x.classList.toggle("on", x === t); });
      document.querySelectorAll(".sec").forEach(function (s) { s.hidden = s.id !== "sec-" + t.dataset.sec; });
      if (t.dataset.sec === "cashiers") loadInvites();
      else if (t.dataset.sec === "devices") loadDevices();
      else if (t.dataset.sec === "audit") loadAudit();
      else if (t.dataset.sec === "data") loadPrices();
      else if (t.dataset.sec === "menu") loadMenu();
    });
  });

  /* ---------------- a. cashiers ---------------- */
  var invTimer = null;
  function loadInvites() {
    api("/api/admin/invites").then(function (rows) {
      var tb = $("inv-t").querySelector("tbody");
      tb.innerHTML = "";
      rows.forEach(function (r) {
        var tr = tb.insertRow();
        cell(tr, String(r.id), "num");
        cell(tr, r.name);
        cell(tr, fmt(r.issuedAt), "num");
        cell(tr, fmt(r.expiresAt), "num");
        var labels = { active: "نشطة", used: "مستخدمة", revoked: "ملغاة", expired: "منتهية" };
        cell(tr, labels[r.status] || r.status).firstChild.className = "badge " + r.status;
        cell(tr, r.issuedBy || "—");
        var act = tr.insertCell();
        if (r.status === "active") {
          var b = document.createElement("button");
          b.type = "button"; b.className = "btn danger sm"; b.textContent = "إلغاء";
          b.addEventListener("click", function () {
            if (!confirm("إلغاء الدعوة «" + r.name + "»؟ لن يمكن استعمال الرمز بعدها.")) return;
            api("/api/admin/invites/revoke", { id: r.id }).then(loadInvites).catch(function () { alert("تعذر الإلغاء"); });
          });
          act.appendChild(b);
        }
      });
    }).catch(function () { /* 401 already redirected */ });
  }
  $("inv-f").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var name = $("inv-name").value.trim();
    api("/api/admin/invites", { name: name }).then(function (r) {
      $("inv-err").hidden = true;
      $("inv-name").value = "";
      showCode(r.code, r.expiresAt);
      loadInvites();
    }).catch(function (e) {
      $("inv-err").textContent = e.message === "http 400" ? "الاسم غير صالح (حرفان على الأقل، ولا يكون admin)"
        : e.message === "http 503" ? "نظام الرموز غير مفعل (INVITE_PEPPER) — راجع إعدادات الخادم"
          : "تعذر إصدار الرمز";
      $("inv-err").hidden = false;
    });
  });
  function showCode(code, exp) {
    $("code-box").hidden = false;
    $("code-num").textContent = code;
    $("code-copy").disabled = false;
    if (invTimer) clearInterval(invTimer);
    var tick = function () {
      var left = exp - Date.now();
      var el = $("code-count");
      if (left <= 0) {
        el.textContent = "انتهت الصلاحية";
        el.className = "count num low";
        $("code-copy").disabled = true;
        if (invTimer) { clearInterval(invTimer); invTimer = null; }
        loadInvites();
        return;
      }
      var s = Math.floor(left / 1000);
      el.textContent = "صالح " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
      el.className = "count num" + (left < 120e3 ? " low" : "");
    };
    tick();
    invTimer = setInterval(tick, 1000);
  }
  $("code-copy").addEventListener("click", function () {
    var t = $("code-num").textContent, btn = $("code-copy");
    var done = function () { btn.textContent = "تم النسخ ✓"; setTimeout(function () { btn.textContent = "نسخ"; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(done, function () { fallbackCopy(t, done); });
    } else fallbackCopy(t, done);
  });
  function fallbackCopy(t, done) { /* CSSOM-only offscreen textarea (no inline style attrs; CSP-safe) */
    var ta = document.createElement("textarea");
    ta.value = t; ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); done(); } catch (_) { }
    document.body.removeChild(ta);
  }
  $("inv-refresh").addEventListener("click", loadInvites);

  /* ---------------- b. devices ---------------- */
  function loadDevices() {
    api("/api/admin/sessions").then(function (rows) {
      var tb = $("dev-t").querySelector("tbody");
      tb.innerHTML = "";
      rows.forEach(function (r) {
        var tr = tb.insertRow();
        cell(tr, r.name);
        cell(tr, r.role === "admin" ? "مدير" : "كاشير");
        cell(tr, fmt(r.lastSeen), "num");
        cell(tr, fmt(r.lastOrderAt), "num");
        cell(tr, r.device || "—");
        var act = tr.insertCell();
        if (r.current) {
          var b = document.createElement("span");
          b.className = "badge current"; b.textContent = "هذا الجهاز";
          act.appendChild(b); /* self-revoke guard in the UI — the server refuses it too */
        } else {
          var btn = document.createElement("button");
          btn.type = "button"; btn.className = "btn danger sm"; btn.textContent = "إزالة";
          btn.addEventListener("click", function () {
            if (!confirm("إزالة جهاز «" + r.name + "»؟ ستُقطع جلسته فوراً.")) return;
            api("/api/admin/sessions/revoke", { id: r.id }).then(loadDevices).catch(function (e) {
              alert(e.message === "http 400" ? "الإلغاء الذاتي غير متاح — استخدم تسجيل الخروج" : "تعذر الإزالة");
            });
          });
          act.appendChild(btn);
        }
      });
    }).catch(function () { });
  }
  $("dev-refresh").addEventListener("click", loadDevices);

  /* ---------------- c. audit ---------------- */
  function loadAudit() {
    var q = "/api/admin/audit?limit=" + encodeURIComponent($("aud-limit").value);
    var a = $("aud-actor").value.trim(), ac = $("aud-action").value.trim();
    if (a) q += "&actor=" + encodeURIComponent(a);
    if (ac) q += "&action=" + encodeURIComponent(ac);
    api(q).then(function (rows) {
      var tb = $("aud-t").querySelector("tbody");
      tb.innerHTML = "";
      rows.forEach(function (r) {
        var tr = tb.insertRow();
        cell(tr, fmt(new Date(r.at).getTime()), "num");
        cell(tr, r.actor || "—");
        cell(tr, r.action);
        var d = "";
        try { d = r.detail ? JSON.stringify(r.detail) : ""; } catch (_) { }
        if (d.length > 120) d = d.slice(0, 120) + "…";
        cell(tr, d);
        tr.title = d; /* full detail on hover */
      });
    }).catch(function () { });
  }
  $("aud-f").addEventListener("submit", function (ev) { ev.preventDefault(); loadAudit(); });

  /* ---------------- d. admin data: prices + import (absorbed from manage.js; expenses STAY on /manage) ---------------- */
  var priceInputs = {};
  function loadPrices() {
    api("/api/state").then(function (st) {
      var saved = st.prices || {};
      var tb = $("pr-t").querySelector("tbody");
      tb.innerHTML = "";
      priceInputs = {};
      JC.DATA.ITEMS.filter(function (i) { return !i.free; }).forEach(function (it) {
        var tr = tb.insertRow();
        cell(tr, it.name);
        var box = tr.insertCell();
        priceInputs[it.id] = (it.variants || [it]).map(function (v, i) {
          var inp = document.createElement("input");
          inp.type = "number"; inp.step = "0.01"; inp.min = "0"; inp.className = "p num";
          inp.value = saved[it.id] && saved[it.id][i] != null ? saved[it.id][i] : v.price;
          if (v.label) box.append(" " + v.label + " ");
          box.append(inp);
          return inp;
        });
      });
    }).catch(function () { });
  }
  $("pr-save").addEventListener("click", function () {
    var o = {};
    for (var k in priceInputs) o[k] = priceInputs[k].map(function (i) { return Number(i.value); });
    api("/api/prices", o).then(function () {
      var m = $("pr-msg");
      m.textContent = "تم الحفظ — حدّث صفحة الكاشير لتطبيق الأسعار على الأجهزة.";
      m.hidden = false;
    }).catch(function () { alert("لم يتم الحفظ"); });
  });
  $("imp").addEventListener("change", async function () {
    var f = this.files[0], m = $("imp-msg");
    m.textContent = "";
    if (!f) return;
    try {
      var x = JSON.parse(await f.text());
      var n = 0;
      for (var i = 0; i < x.orders.length; i += 50) {
        n += (await api("/api/import", { orders: x.orders.slice(i, i + 50), zmark: x.zmark })).added;
      }
      m.textContent = "انضاف " + n + " طلب";
    } catch (_) {
      m.textContent = "ملف غير صالح أو تعذر الاستيراد";
    }
  });

  /* ---------------- e. menu: custom items with free-form price tiers ----------------
   * Server is the only authority (server/menu.js): this section collects input and shows the
   * server's fixed error labels. All rendering is textContent/createElement — item names are
   * admin input and must never be injected as HTML anywhere (CSP + innerHTML sinks). */
  var mnState = { items: [], cats: [] };
  var mnEditId = null;
  function mnErrText(field) {
    var map = {
      name: "اسم العنصر مطلوب (حتى 60 خانة، بدون رموز)",
      nameEn: "الاسم بالإنجليزية مطلوب (حتى 60 خانة، بدون رموز)",
      sub: "الوصف غير صالح (حتى 60 خانة)",
      cat: "الفئة غير صالحة",
      newCat: "اسم الفئة الجديدة غير صالح (حتى 40 خانة)",
      catCap: "وصل الحد الأقصى للفئات المضافة (20)",
      tiers: "أضف سعرًا واحدًا على الأقل (حتى 8 مستويات)",
      tier: "صف السعر غير صالح",
      label: "التسمية غير صالحة — التسميات مطلوبة عند وجود أكثر من سعر (حتى 40 خانة)",
      price: "السعر يجب أن يكون رقمًا بين 0 و100000",
      cap: "وصل الحد الأقصى للعناصر المضافة (200)",
      id: "معرف العنصر غير صالح"
    };
    return map[field] || "تعذر الحفظ — تحقق من الحقول";
  }
  /* api() variant that keeps the server's fixed error label for field-level messages */
  function mnApi(u, body) {
    return fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) {
        if (r.status === 401) { location = "/login?next=%2Fadmin"; throw new Error("reauth"); }
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) { var e = new Error("http " + r.status); e.field = j && j.error; throw e; }
          return j;
        });
      });
  }
  function mnCatName(id) {
    var i;
    for (i = 0; i < JC.DATA.CATEGORIES.length; i++) if (JC.DATA.CATEGORIES[i].id === id) return JC.DATA.CATEGORIES[i].name;
    for (i = 0; i < mnState.cats.length; i++) if (mnState.cats[i].id === id) return mnState.cats[i].name;
    return id;
  }
  function loadMenu() {
    api("/api/state").then(function (st) {
      mnState = st.menu && Array.isArray(st.menu.items) && Array.isArray(st.menu.cats) ? st.menu : { items: [], cats: [] };
      mnRenderCats();
      mnRenderTable();
    }).catch(function () { /* 401 already redirected */ });
  }
  function mnRenderCats() {
    var sel = $("mn-cat"), cur = sel.value;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    JC.DATA.CATEGORIES.forEach(function (c) {
      var o = document.createElement("option");
      o.value = c.id; o.textContent = c.name;
      sel.appendChild(o);
    });
    mnState.cats.forEach(function (c) {
      var o = document.createElement("option");
      o.value = c.id; o.textContent = c.name + " (مضافة)";
      sel.appendChild(o);
    });
    var o2 = document.createElement("option");
    o2.value = "__new"; o2.textContent = "＋ فئة جديدة…";
    sel.appendChild(o2);
    if (cur) sel.value = cur; /* keep selection across refreshes when the option still exists */
    if (sel.selectedIndex < 0) sel.selectedIndex = 0;
    mnSyncNewCat();
  }
  function mnSyncNewCat() { $("mn-newcat-wrap").hidden = $("mn-cat").value !== "__new"; }
  $("mn-cat").addEventListener("change", mnSyncNewCat);
  function mnAddTier(label, price) {
    var box = $("mn-tiers");
    if (box.children.length >= 8) return;
    var row = document.createElement("div");
    row.className = "row tier-row";
    var li = document.createElement("input");
    li.type = "text"; li.className = "mn-label"; li.maxLength = 40;
    li.placeholder = "التسمية (مثل: قزاز كبير)";
    li.value = label || "";
    var pi = document.createElement("input");
    pi.type = "number"; pi.className = "mn-price p num"; pi.step = "0.01"; pi.min = "0"; pi.max = "100000";
    pi.placeholder = "السعر";
    if (price != null) pi.value = price;
    var rm = document.createElement("button");
    rm.type = "button"; rm.className = "btn danger sm"; rm.textContent = "حذف";
    rm.addEventListener("click", function () {
      if (box.children.length > 1) box.removeChild(row);
      mnSyncTierAdd();
    });
    row.appendChild(li); row.appendChild(pi); row.appendChild(rm);
    box.appendChild(row);
    mnSyncTierAdd();
  }
  function mnSyncTierAdd() { $("mn-tier-add").disabled = $("mn-tiers").children.length >= 8; }
  $("mn-tier-add").addEventListener("click", function () { mnAddTier("", null); });
  function mnSyncFree() {
    var free = $("mn-free").checked;
    $("mn-tiers").hidden = free;
    $("mn-tier-tools").hidden = free;
  }
  $("mn-free").addEventListener("change", mnSyncFree);
  function mnCollectTiers() {
    var out = [], rows = $("mn-tiers").children;
    for (var i = 0; i < rows.length; i++) {
      var li = rows[i].children[0], pi = rows[i].children[1];
      out.push({ label: li.value.trim(), price: pi.value === "" ? null : Number(pi.value) });
    }
    return out;
  }
  function mnResetForm() {
    mnEditId = null;
    $("mn-name").value = "";
    $("mn-name-en").value = "";
    $("mn-sub").value = "";
    $("mn-free").checked = false;
    $("mn-cat").selectedIndex = 0;
    $("mn-newcat").value = "";
    $("mn-tiers").innerHTML = "";
    mnAddTier("", null);
    mnSyncFree();
    mnSyncNewCat();
    $("mn-save").textContent = "إضافة العنصر";
    $("mn-cancel").hidden = true;
    $("mn-err").hidden = true;
  }
  $("mn-cancel").addEventListener("click", mnResetForm);
  function mnEdit(it) {
    mnEditId = it.id;
    $("mn-name").value = it.name;
    $("mn-name-en").value = it.nameEn || "";
    $("mn-sub").value = it.sub || "";
    $("mn-free").checked = !!it.free;
    var sel = $("mn-cat");
    sel.value = it.cat;
    if (sel.value !== it.cat) sel.selectedIndex = 0; /* safety: option missing (pruned cat) */
    $("mn-tiers").innerHTML = "";
    if (!it.free) {
      if (it.variants) it.variants.forEach(function (v) { mnAddTier(v.label, v.price); });
      else mnAddTier("", it.price);
    }
    if (!$("mn-tiers").children.length) mnAddTier("", null);
    mnSyncFree();
    mnSyncNewCat();
    $("mn-save").textContent = "حفظ التعديل";
    $("mn-cancel").hidden = false;
    $("mn-err").hidden = true;
    $("mn-name").focus();
  }
  function mnPriceFrag(it) {
    var frag = document.createDocumentFragment();
    if (it.free) { frag.appendChild(document.createTextNode("مجانًا")); return frag; }
    var parts = it.variants || [{ label: "", price: it.price }];
    parts.forEach(function (v, i) {
      if (i) frag.appendChild(document.createTextNode(" · "));
      if (v.label) frag.appendChild(document.createTextNode(v.label + " "));
      var s = document.createElement("span");
      s.className = "num"; s.dir = "ltr";
      s.textContent = "⃁ " + v.price; /* U+20C1 RIYAL SIGN — same convention as js/data.js */
      frag.appendChild(s);
    });
    return frag;
  }
  function mnRenderTable() {
    var tb = $("mn-t").querySelector("tbody");
    tb.innerHTML = "";
    if (!mnState.items.length) {
      var tr0 = tb.insertRow();
      var td0 = tr0.insertCell();
      td0.colSpan = 4; td0.className = "hint";
      td0.textContent = "لا توجد عناصر مضافة بعد";
      return;
    }
    mnState.items.forEach(function (it) {
      var tr = tb.insertRow();
      var tdN = tr.insertCell();
      tdN.textContent = it.name;
      if (it.nameEn) { /* English under the Arabic — muted + LTR like the rest of the cell */
        var eN = document.createElement("span");
        eN.className = "mn-sub"; eN.dir = "ltr";
        eN.textContent = it.nameEn;
        tdN.appendChild(eN);
      }
      if (it.sub) {
        var s = document.createElement("span");
        s.className = "mn-sub";
        s.textContent = it.sub;
        tdN.appendChild(s);
      }
      cell(tr, mnCatName(it.cat));
      var tdP = tr.insertCell();
      tdP.appendChild(mnPriceFrag(it));
      var act = tr.insertCell();
      var be = document.createElement("button");
      be.type = "button"; be.className = "btn sm"; be.textContent = "تعديل";
      be.addEventListener("click", function () { mnEdit(it); });
      var bd = document.createElement("button");
      bd.type = "button"; bd.className = "btn danger sm"; bd.textContent = "حذف";
      bd.addEventListener("click", function () {
        if (!confirm("حذف العنصر «" + it.name + "»؟")) return;
        mnApi("/api/admin/menu/delete", { id: it.id }).then(function () {
          if (mnEditId === it.id) mnResetForm();
          loadMenu();
        }).catch(function (e) {
          if (e.message === "reauth") return;
          alert(e.message === "http 404" ? "العنصر محذوف بالفعل — تم التحديث" : "تعذر الحذف");
        });
      });
      act.appendChild(be);
      act.appendChild(bd);
    });
  }
  $("mn-f").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var errEl = $("mn-err");
    errEl.hidden = true;
    var body = { name: $("mn-name").value.trim(), nameEn: $("mn-name-en").value.trim(), sub: $("mn-sub").value.trim(), free: $("mn-free").checked };
    var catV = $("mn-cat").value;
    if (catV === "__new") body.newCat = $("mn-newcat").value.trim();
    else body.cat = catV;
    if (!body.free) body.tiers = mnCollectTiers();
    if (mnEditId) body.id = mnEditId;
    mnApi("/api/admin/menu", body).then(function () {
      var wasEdit = !!mnEditId;
      mnResetForm();
      loadMenu();
      var m = $("mn-msg");
      m.textContent = wasEdit ? "تم حفظ التعديل — حدّث صفحة الكاشير لتطبيقه على الأجهزة."
        : "تمت إضافة العنصر — حدّث صفحة الكاشير لتظهر على الأجهزة.";
      m.hidden = false;
    }).catch(function (e) {
      if (e.message === "reauth") return;
      errEl.textContent = e.field ? mnErrText(e.field) : (e.message === "http 404" ? "العنصر غير موجود — حدّث الصفحة" : "تعذر الحفظ");
      errEl.hidden = false;
    });
  });

  /* ---------------- f. security: password change ---------------- */
  $("pw-f").addEventListener("submit", async function (ev) {
    ev.preventDefault();
    var msg = $("pw-msg");
    msg.hidden = true;
    var cur = $("pw-cur").value, nw = $("pw-new").value, nw2 = $("pw-new2").value;
    if (nw !== nw2) { msg.textContent = "كلمتا المرور غير متطابقتين"; msg.hidden = false; return; }
    try {
      var r = await api("/api/admin/password", { current: cur, new: nw });
      $("pw-cur").value = $("pw-new").value = $("pw-new2").value = "";
      alert("تم تغيير كلمة المرور" + (r && r.revoked ? " — أُلغيت " + r.revoked + " جلسة مدير أخرى" : ""));
    } catch (e) {
      msg.textContent = e.message === "http 401" ? "كلمة المرور الحالية غير صحيحة"
        : e.message === "http 400" ? "كلمة المرور الجديدة يجب أن تكون 12–128 خانة بدون أحرف تحكم"
          : "تعذر التغيير";
      msg.hidden = false;
    }
  });

  /* ---------------- sign out ---------------- */
  $("out").addEventListener("click", function () {
    api("/api/logout", {}).then(function () { location = "/login"; }).catch(function () { location = "/login"; });
  });

  /* initial setup: the menu form starts with one empty tier row; sections load on tab click */
  mnAddTier("", null);
  mnSyncFree();
  mnSyncNewCat();

  /* initial load: cashiers section is the default tab */
  loadInvites();
})();
