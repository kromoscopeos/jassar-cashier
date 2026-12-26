# شاي جسار — نظام الكاشير · Jassar Cashier

نظام كاشير مستقل لمقهى **شاي جسار** — عربي RTL + إنجليزي LTR، يعمل بدون إنترنت وبدون أي خطوة بناء (vanilla HTML/CSS/JS).

Standalone point-of-sale for **Shay Jassar** café — Arabic RTL + English LTR, offline-first, zero build step.

## المزايا · Features

- **قائمة كاملة** — 25 عنصرًا، 5 فئات، وصول سريع، بحث، خيارات (قزاز/ورق)، إضافات مجانية
- **سلة محفوظة** — تُمسح تلقائيًا عند إعادة التحميل (localStorage)
- **ضريبة القيمة المضافة 15%** — حساب شامل/منفصل، دقيقة حتى هللة واحدة (بلا انحراف)
- **الدفع** — نقدًا (مع حساب الباقي)، شبكة (مدى)، تقسيم
- **فاتورة** — معاينة + طباعة حرارية 58/80mm (ESC/POS)
- **تقرير الوردية (Z)** — عدد الطلبات، الإجمالي، الضريبة، حسب طريقة الدفع، الأكثر مبيعًا
- **سجل الطلبات** — آخر 50 طلبًا، إعادة فتح الفاتورة
- **إعدادات** — اسم المحل، بيانات الضريبة، شامل/منفصل، تذييل الفاتورة
- **ترقيم تلقائي** — طلب رقم #0001 تصاعدي يوميًا
- **أوفلاين أولًا** — كل شيء في المتصفح؛ لا خادم، لا تتبع
- **لغتان** — عربي RTL + إنجليزي LTR عبر زرّ التبديل (EN/ع) أعلى الشاشة؛ الواجهة والفواتير والتقارير تتبع اللغة المختارة، والاختيار محفوظ محليًا (jc_lang). أسماء الأصناف/Xيارات ثنائية اللغة في `js/data.js`، وتذييل الفاتورة له حقلان (عربي/إنجليزي) في الإعدادات
- **تثبيت كتطبيق (PWA)** — زر «إضافة اختصار» في الإعدادات يثبّت النظام على الشاشة الرئيسية للجهاز بأيقونته، مع عمل بدون إنترنت (manifest + service worker)

## التشغيل · Run

افتح `index.html` مباشرة (يعمل من `file://`)، أو زرّ نسخة GitHub Pages:
<https://kromoscopeos.github.io/jassar-cashier/>

لا يوجد خادم ولا تثبيت — افتح واستخدم.

## وضع الخادم (اختياري) · Server mode (optional)

مجلد `server/` يضيف تشغيلًا مشتركًا من خادم Node.js (SQLite): دخول المدير (كلمة مرور + TOTP)،
كاشيرونة مُسمّون برمزات دعوة لمرة واحدة، لوحة إدارة على `/admin` (رموز الدخول، الأجهزة، السجل،
الأسعار والاستيراد، تغيير كلمة المرور)، مزامنة الطلبات والإعدادات والأسعار بين الأجهزة، سجل
مصروفات، ورفع تلقائي للطلبات المؤجلة عند انقطاع الإنترنت.
**قاعدة تشغيلية: لا تدخل كمدير على أجهزة الكاشير المشتركة — جلسة المدير على جهازك الشخصي فقط.**
التعليمات الكاملة في [`server/README.md`](server/README.md). الوضع الأساسي يظل بلا خادم كما في الأعلى.

ولنقل الطلبات القديمة من جهاز قديم: افتح `export-old.html` (من نفس المتصفح)، نزّل ملف الطلبات، ثم استورده من وضع المدير.

## البنية · Structure

```
index.html          shell (RTL layout, mounts modules)
export-old.html     one-off page: export orders JSON from an old device for migration
server/             optional Node server mode (server.js, sync.js, sw.js, login/manage/admin console, tools/rotate-totp.js, README)
fonts.css           @font-face (Aref Ruqaa, Cairo, Riyal Sign ⃁)
css/app.css         main styles + brand tokens
css/modals.css      payment / receipt / report / settings modals
css/print.css       thermal receipt + Z-report print stylesheet (58/80mm)
js/data.js          JC.DATA — menu, categories, cafe info, defaults
js/vat.js           JC.vat — VAT engine (inclusive/exclusive, penny-safe)
js/store.js         JC.store — localStorage persistence (cart, orders, settings, seq)
js/i18n.js          JC.i18n — bilingual strings (ar/en), language state + toggle helpers
js/receipt.js       JC.receipt — receipt preview + print
js/payment.js       JC.payment — payment modal (cash/card/split)
js/report.js        JC.report — Z-report, order history, settings modals
js/app.js           main wiring (menu, cart, checkout flow, clock, rail nav)
tests/              node unit tests (vat, store, i18n) + playwright E2E (itest2.py)
assets/             images (webp) + fonts (woff2 subsets)
```

كل وحدة IIFE تركّب نفسها على النطاق العام الواحد `JC` — بلا ES modules، بلا CDN،
بلا أي اعتماديات خارجية. الترتيب في `index.html` هو ترتيب التبعية.

## الاختبارات · Tests

```bash
node tests/vat.test.js        # 68 assertion — VAT engine
node tests/store.test.js      # 101 assertion — persistence
node tests/i18n.test.js       # 52 assertion — bilingual strings + data completeness
python tests/itest2.py        # 75-check E2E (playwright + chromium, http server; includes EN mode)
```

## ملاحظات امتثال · Compliance notes

- الرموز النقدية تستخدم علامة الريال السعودي الرسمية ⃁ (U+20C1) وفق متطلبات ساما.
- النظام يولّد فواتير بالضريبة ونسبها؛ **التكامل مع منصة الفوترة الإلكترونية (ZATCA Phase 2 / QR + clearance)** غير مشمول — يحتاج ربطًا بخدمة معتمدة (ERPNext/Frappe أو بوابة ZATCA معتمدة) كمرحلة تالية.

## الرخصة · License

MIT — see `LICENSE`.