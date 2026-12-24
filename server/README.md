# التشغيل على السيرفر (Ubuntu) — يحتاج Node.js 22.13 أو أحدث

## النشر (jassar-lite)
- الكود: `/srv/jassar/cashier` (مستودع git، فرع `main`). البيانات: `/var/lib/jassar/cashier` (`DATA_DIR`).
- المتغيرات: `/etc/jassar/cashier.env` (root:600). المفاتيح: `ADMIN_PASSWORD`, `CASHIER_PASSWORD`, `DATA_DIR`،
  إضافة `ADMIN_TOTP_SECRET` (سر TOTP — لا يوضع في المستودع أو القاعدة أو النسخ الاحتياطية أبداً)،
  و`ALLOW_NO_TOTP=1` في وضع الطوارئ الموثق أدناه.
- الخدمة: `jassar-cashier.service` تشغّل `server/server.js` على 127.0.0.1:3000 (محلي فقط).
- Caddy: النطاق `cashier.shayjassar.alatawi.me` يعمل reverse_proxy إلى المنفذ 3000 مع `X-Real-IP` وترويسات أمان
  (HSTS، nosniff، Referrer-Policy، X-Frame-Options، CSP صارم).
- تحديث الكود: `git -C /srv/jassar/cashier pull && sudo systemctl restart jassar-cashier`
- الاختبارات (صفر تبعيات): `node --test` من جذر المستودع.

## كلمات المرور والجلسات
- كلمات المرور تُزرع من المتغيرات فقط عند غياب صف المستخدم؛ بعد ذلك **قاعدة البيانات هي المصدر الوحيد**:
  إعادة التشغيل العادية لا تدهس كلمات المرور المعدلة ولا تحذف الجلسات.
- تغيير `ADMIN_PASSWORD` أو `CASHIER_PASSWORD` في env يُطبَّق فقط كتغيير مقصود (يُسجَّل آخر قيمة مقبولة في
  المفتاح `pw_sentinel:<name>` داخل kv). لو عُدّلت كلمة المرور في القاعدة مباشرة، env يتنازل عند الإقلاع التالي.
- الحد الأدنى 8 خانات. الجلسات: مدير 7 أيام انزلاقية + حد أقصى مطلق 30 يوماً (تجدد كوكي كل ساعة)؛
  كاشير طويلة الأجل (تجدد كوكي يومي، `Max-Age=34560000`). الخروج يحذف الجلسة ويمسح الكوكي (`Max-Age=0`).
- التوكنات تُخزن كـ SHA-256 (معرف بديل `id`)؛ التوكن الصريح لا يُخزن ولا يظهر في الـ API ولا في النسخ الاحتياطية.
- محاولات الدخول: 10/دقيقة لكل IP. `X-Real-IP` يُوثَّق فقط إذا جاء الاتصال من 127.0.0.1 (أي عبر Caddy) —
  الاتصال المباشر للسيرفر لا يقبل الترويسة.

## TOTP للمدير (المرحلة 0)
- `ADMIN_TOTP_SECRET`: سر base32 بـ ≥16 بايت بعد فك التشفير. يُفحص عند الإقلاع؛ القيمة غير الصالحة
  توقف السيرفر فوراً (crash-fast) والسر لا يُطبع في أي سجل.
- دخول المدير = كلمة المرور + رمز 6 أرقام (خطوة 30 ثانية، نافذة ±1). كل رمز يُقبل **مرة واحدة فقط**
  (منع إعادة الاستخدام عبر `last_totp_step` في kv).
- قفل مدير: 5 أخطاء رمز متتالية (مع كلمة مرور صحيحة) → 5 دقائق، 10 → 30 دقيقة، 15 → ساعتان.
  أخطاء كلمة المرور لا تشغّل عداد TOTP إطلاقاً (بوابة كلمة المرور أولاً).
- fail-closed: إذا غاب `ADMIN_TOTP_SECRET` يُرفض دخول المدير (403) حتى يُضبط السر أو يُضبط `ALLOW_NO_TOTP=1`.
- بيانات الدخول في Bitwarden: عنصر "Shay Jassar Admin" (مجلد "Not me") — كلمة المرور + TOTP + URI.

## التراجع (rollback) عن TOTP
احذف سطر `ADMIN_TOTP_SECRET` من `/etc/jassar/cashier.env`، أضف `ALLOW_NO_TOTP=1`، ثم
`sudo systemctl restart jassar-cashier` → دخول المدير بكلمة المرور فقط (وضع طوارئ موثق).

## ترويسات الأمان / CSP
Caddy يفرض على النطاق الفرعي: HSTS، `X-Content-Type-Options: nosniff`، `Referrer-Policy: no-referrer`،
`X-Frame-Options: DENY`، و CSP:
`default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
لذلك: صفحات السيرفر (`index.html`, `server/login.html`, `server/manage.html`) يجب ألا تحتوي على
`<script>`/`<style>` مضمّنة أو سمات `style="..."` أو معالجات `on*=` — كل شيء في ملفات خارجية
(`server/login.js`, `server/manage.js`, `server/pages.css`, `css/`, `js/`). أي خرق يظهر فوراً
كأخطاء CSP في Console المتصفح. ملفات السيرفر الداخلية (`/server/server.js`, `/server/totp.js`,
`/data/`, `/tests/`, `/.git/`) محجوبة عن Caddy ولا تُخدم من تطبيق العقدة.

## العمل بدون إنترنت
افتح الكاشير مرة واحدة على كل جهاز وهو متصل (عبر HTTPS). بعدها يبيع بدون إنترنت ويرفع الطلبات تلقائياً.

## نقل الطلبات القديمة
1. ارفع export-old.html إلى مستودع GitHub (بجانب index.html).
2. على كل جهاز قديم، وبنفس المتصفح، افتح .../jassar-cashier/export-old.html ونزّل الملف.
3. في السيرفر الجديد ادخل كمدير > ﷼ > استيراد الطلبات القديمة.