/* server/login.js — login page logic (extracted from inline <script> for the enforced CSP).
 * Admin mode reveals the 6-digit TOTP input; the code is sent with the password. */
"use strict";
(function () {
  var n = document.getElementById("n"), p = document.getElementById("p"),
    otp = document.getElementById("otp"), f = document.getElementById("f"),
    e = document.getElementById("e");
  function sync() { otp.hidden = n.value !== "admin"; if (otp.hidden) otp.value = ""; }
  n.addEventListener("change", sync); sync();
  f.addEventListener("submit", async function (ev) {
    ev.preventDefault(); e.textContent = "";
    var body = { name: n.value, password: p.value };
    if (!otp.hidden) {
      if (!/^[0-9]{6}$/.test(otp.value)) { e.textContent = "رمز التحقق يجب أن يكون ٦ أرقام"; return; }
      body.totp = otp.value;
    }
    var r;
    try {
      r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    } catch (_) { e.textContent = "تعذر الاتصال بالسيرفر"; return; }
    if (r.ok) { location = "/"; return; }
    e.textContent = r.status === 429 ? "محاولات كثيرة، انتظر قليلاً"
      : r.status === 403 ? "دخول المدير غير متاح حاليًا"
        : "بيانات الدخول غير صحيحة";
  });
})();