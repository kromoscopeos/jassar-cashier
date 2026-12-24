# التشغيل على السيرفر (Ubuntu) — يحتاج Node.js 22.13 أو أحدث

1. انسخ المجلد إلى السيرفر، مثلاً /opt/jassar
2. أول تشغيل (غيّر كلمتي المرور، 8 خانات على الأقل):

       cd /opt/jassar
       ADMIN_PASSWORD='...' CASHIER_PASSWORD='...' node server/server.js

3. HTTPS (ضروري): وجّه دومينك لعنوان السيرفر، ثبّت Caddy، وضع في /etc/caddy/Caddyfile:

       cashier.example.com {
           reverse_proxy 127.0.0.1:3000
       }

   ثم: sudo systemctl reload caddy

4. تشغيل دائم: أوقف التشغيل الأول (Ctrl+C) ثم:

       sudo systemd-run --unit=jassar -p Restart=always -p WorkingDirectory=/opt/jassar $(which node) server/server.js

   هذا يستمر حتى إعادة تشغيل السيرفر؛ بعدها أعد الأمر (أو أنشئ ملف خدمة systemd دائم).

البيانات في data/jassar.db ونسخة يومية في data/backups — انسخها دورياً خارج السيرفر.

## العمل بدون إنترنت
افتح الكاشير مرة واحدة على كل جهاز وهو متصل (عبر HTTPS). بعدها يبيع بدون إنترنت ويرفع الطلبات تلقائياً.

## نقل الطلبات القديمة
1. ارفع export-old.html إلى مستودع GitHub (بجانب index.html).
2. على كل جهاز قديم، وبنفس المتصفح، افتح .../jassar-cashier/export-old.html ونزّل الملف.
3. في السيرفر الجديد ادخل كمدير > ﷼ > استيراد الطلبات القديمة.
