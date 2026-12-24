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

  /* ---------------- e. security: password change ---------------- */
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

  /* initial load: cashiers section is the default tab */
  loadInvites();
})();
