/* server/login.js — login page logic (extracted from inline <script> for the enforced CSP).
 * Phase 2: cashier mode is a single 8-digit one-time code (POST /api/redeem — the shared CASHIER_PASSWORD
 * login is retired server-side). Admin mode is unchanged: password + 6-digit TOTP (POST /api/login).
 * Phase 3: honors a VALIDATED ?next= target (the server bounces non-admin visitors to
 * /login?next=/admin). Exported for tests via the module guard — the browser never sees `module`. */
"use strict";
(function () {
  /* Phase 3: safe `next` validation. The target must be a same-origin relative path: starts with a
   * single '/' — never '//' (protocol-relative) or '/\' (browsers normalize backslashes, turning it
   * into '//evil.com') — no control chars/whitespace, bounded length. Everything else falls back to '/'. */
  function safeNext(v) {
    if (typeof v !== "string" || v.length === 0 || v.length > 200) return null;
    if (/[\x00-\x20\x7f-\x9f]/.test(v)) return null;
    if (v.charAt(0) !== "/") return null;
    if (v.length > 1 && (v.charAt(1) === "/" || v.charAt(1) === "\\")) return null;
    return v;
  }
  if (typeof module !== "undefined" && module.exports) { module.exports = { safeNext: safeNext }; return; }
  /* ---- browser bootstrap ---- */
  var n = document.getElementById("n"), p = document.getElementById("p"),
    c = document.getElementById("c"), otp = document.getElementById("otp"),
    f = document.getElementById("f"), e = document.getElementById("e");
  function sync() {
    var adm = n.value === "admin";
    c.hidden = adm; p.hidden = !adm; otp.hidden = !adm;
    p.required = adm; // hidden inputs are barred from constraint validation; toggle explicitly anyway
    if (otp.hidden) otp.value = "";
    if (p.hidden) p.value = "";
    if (c.hidden) c.value = "";
  }
  n.addEventListener("change", sync); sync();
  f.addEventListener("submit", async function (ev) {
    ev.preventDefault(); e.textContent = "";
    var url, body;
    if (n.value === "admin") {
      url = "/api/login";
      body = { name: "admin", password: p.value };
      if (!/^[0-9]{6}$/.test(otp.value)) { e.textContent = "رمز التحقق يجب أن يكون ٦ أرقام"; return; }
      body.totp = otp.value;
    } else {
      url = "/api/redeem";
      if (!/^[0-9]{8}$/.test(c.value)) { e.textContent = "رمز الدخول يجب أن يكون ٨ أرقام"; return; }
      body = { code: c.value };
    }
    var r;
    try {
      r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch (_) { e.textContent = "تعذر الاتصال بالسيرفر"; return; }
    if (r.ok) { location = safeNext(new URLSearchParams(location.search).get("next")) || "/"; return; }
    e.textContent = r.status === 429 ? "محاولات كثيرة، انتظر قليلاً"
      : r.status === 503 ? "نظام الدخول بالرمز غير مفعل حالياً"
        : n.value === "admin" ? (r.status === 403 ? "دخول المدير غير متاح حاليًا" : "بيانات الدخول غير صحيحة")
          : "الرمز غير صحيح أو منتهي الصلاحية";
  });
})();