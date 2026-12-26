/* sw.js — service worker for the STATIC builds (GitHub Pages / plain static host).
 * Server mode does NOT use this file: server/server.js serves its own generated
 * /sw.js (see server/README.md). Scope = the directory this file lives in, so the
 * same repo works at a domain root (Pages, cashier subdomain) and under a subpath
 * (shayjassar.alatawi.me/cashier/).
 * Strategy: precache the app shell on install; network-first with cache fallback
 * afterwards (offline-first like the rest of the app). Bump CACHE when the shell
 * changes so stale precache is dropped on activate. */
var CACHE = "jc-static-v1";
var SHELL = [
  "./",
  "./index.html",
  "./fonts.css",
  "./manifest.webmanifest",
  "./css/app.css",
  "./css/modals.css",
  "./css/print.css",
  "./js/data.js",
  "./js/i18n.js",
  "./js/vat.js",
  "./js/store.js",
  "./js/receipt.js",
  "./js/payment.js",
  "./js/report.js",
  "./js/pwa.js",
  "./js/app.js",
  "./assets/img/icon-192.png",
  "./assets/img/icon-512.png",
  "./assets/img/icon-maskable-512.png",
  "./assets/img/apple-touch-icon.png"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== CACHE) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== location.origin) return;

  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then(function (r) {
        var copy = r.clone();
        caches.open(CACHE).then(function (c) { c.put("./index.html", copy); });
        return r;
      }).catch(function () { return caches.match("./index.html"); })
    );
    return;
  }

  e.respondWith(
    fetch(req).then(function (r) {
      if (r.ok && !r.redirected) {
        var copy = r.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return r;
    }).catch(function () { return caches.match(req); })
  );
});