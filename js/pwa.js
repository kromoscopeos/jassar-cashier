/* js/pwa.js — install-as-app (PWA) helper.
 * Loads after js/i18n.js (order in index.html). Classic-script IIFE on the JC
 * global, node-safe: every browser API access is guarded, so loading this file
 * in node (tests) is a no-op.
 *
 * - Captures `beforeinstallprompt` so the settings modal controls when the native
 *   install prompt fires (the «add shortcut» button).
 * - Registers the static-build service worker (sw.js at the app root). Server mode
 *   serves its own generated /sw.js from server/server.js — the RELATIVE register
 *   path resolves to the same URL on every host (domain root, /cashier/ subpath,
 *   file:// skipped), and duplicate registrations dedupe in the browser.
 * - install() resolves: "accepted" | "dismissed" | "prompted" | "manual"
 *   ("manual" = no native prompt available/consumed → caller shows the
 *   Share → Add-to-Home-Screen instructions instead). */
(function (root) {
  "use strict";
  root.JC = root.JC || {};

  var deferredPrompt = null;
  var promptUsed = false;

  function isStandalone() {
    try {
      if (root.matchMedia && root.matchMedia("(display-mode: standalone)").matches) return true;
      if (root.navigator && root.navigator.standalone === true) return true; /* iOS Safari */
    } catch (e) { /* no matchMedia */ }
    return false;
  }

  function isIOS() {
    try {
      var ua = String((root.navigator && root.navigator.userAgent) || "");
      if (/iphone|ipad|ipod/i.test(ua)) return true;
      /* iPadOS 13+ reports as Macintosh — detect via touch points */
      return /macintosh/i.test(ua) &&
             typeof root.navigator.maxTouchPoints === "number" &&
             root.navigator.maxTouchPoints > 2;
    } catch (e) { return false; }
  }

  function canPrompt() { return !!deferredPrompt && !promptUsed; }

  if (root && typeof root.addEventListener === "function") {
    root.addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault(); /* we fire the prompt from the settings button, not on page load */
      deferredPrompt = e;
    });
  }

  function install() {
    if (promptUsed || !deferredPrompt) return Promise.resolve("manual");
    var p = deferredPrompt;
    promptUsed = true;
    try { p.prompt(); } catch (e) { promptUsed = false; return Promise.resolve("manual"); }
    if (p.userChoice && typeof p.userChoice.then === "function") {
      return p.userChoice.then(function (c) {
        if (c && c.outcome === "accepted") { deferredPrompt = null; return "accepted"; }
        return "dismissed";
      }, function () { return "dismissed"; });
    }
    return Promise.resolve("prompted");
  }

  function registerSW() {
    try {
      if (!root.navigator || !root.navigator.serviceWorker) return;
      var proto = root.location && root.location.protocol;
      if (proto !== "https:" && proto !== "http:") return; /* file:// — SW unavailable */
      root.navigator.serviceWorker.register("sw.js").catch(function () { /* not fatal */ });
    } catch (e) { /* node / odd host — not fatal */ }
  }
  registerSW();

  root.JC.pwa = {
    isStandalone: isStandalone,
    isIOS: isIOS,
    canPrompt: canPrompt,
    install: install
  };
})(typeof window !== "undefined" ? window : globalThis);