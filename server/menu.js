/* server/menu.js — admin-added custom menu items + categories (zero deps, node built-ins only).
 *
 * The café menu lives in js/data.js (code-managed, mirrored by the public menu site). This module
 * backs the admin console's "add new items" surface: items with free-form price tiers
 * (e.g. قزاز كبير / قزاز صغير / ورق كبير / ورق صغير — or any labels the owner types) stored in
 * kv 'menu' as {items:[], cats:[]}. Cashier devices merge them into JC.DATA via /api/state.menu
 * on page refresh (same posture as the price-override kv).
 *
 * Security posture (same as validate.js / invites.js): strict field validation with fixed error
 * labels (input is never echoed); free-text fields reject control chars AND HTML/attribute
 * breakers (< > " ' `) because js/app.js renders item names into innerHTML (text + aria-label
 * contexts) on every till; ids are server-generated only (cx-/cat- prefixes) so built-in item
 * ids in PRICE_KEYS can never be targeted by update/delete.
 *
 * validateMenuItem(b, cur) -> {ok:true, item:{cat,name,sub?,free?|price?|variants?}, newCatName?}
 *                            | {ok:false, err:'<fixed field label>'}
 * genId(prefix, taken)     -> random hex id, or null after 50 collisions.
 * menuState(raw)           -> shape guard for the kv value.
 * pruneCats(cats, items)   -> drop custom cats that hold zero items.
 */
"use strict";
const crypto = require("crypto");

/* control chars + HTML text/attribute breakers (innerHTML sinks in js/app.js + admin.js) */
const BAD = /[\x00-\x1f\x7f-\x9f<>"'`]/;
/* nameEn relaxes the apostrophe ONLY: English transliterations legitimately carry it (the
 * built-in menu already translates زعتر as "Za'atar"), and every current sink renders names
 * as text nodes, double-quoted aria-labels, or through esc() — ' is inert in all of them.
 * The Arabic name keeps the strict set (no legitimate apostrophe use there). */
const BAD_EN = /[\x00-\x1f\x7f-\x9f<>"`]/;
const ID_RE = /^cx-[0-9a-f]{8}$/;
const CAT_ID_RE = /^cat-[0-9a-f]{8}$/;
/* built-in categories — mirror js/data.js CATEGORIES (keep in sync when the menu changes) */
const BUILTIN_CATS = { teas: "أنواع الشاي", specialists: "مشروبات مختصة", pots: "البراد والمقبلات", puff: "بف", addons: "الإضافات" };
const LIMITS = { name: 60, sub: 60, label: 40, cat: 40, tiers: 8, items: 200, cats: 20, price: 100000 };

function genId(prefix, taken) {
  for (let i = 0; i < 50; i++) {
    const id = prefix + "-" + crypto.randomBytes(4).toString("hex");
    if (!taken || !taken.has(id)) return id;
  }
  return null;
}

/* shape guard: anything hand-corrupted in kv degrades to an empty menu, never a crash */
function menuState(raw) {
  if (raw && Array.isArray(raw.items) && Array.isArray(raw.cats)) return { items: raw.items, cats: raw.cats };
  return { items: [], cats: [] };
}

/* custom cats holding zero items are dropped after every mutation (no empty cards on tills) */
function pruneCats(cats, items) {
  return cats.filter(c => c && items.some(it => it && it.cat === c.id));
}

/* trimmed string within bounds and free of BAD chars; null when invalid */
function text(v, max, bad) {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t || t.length > max || (bad || BAD).test(t)) return null;
  return t;
}

/* resolve the category: existing id (built-in or custom), a typed name that maps onto a
 * built-in category, an existing custom cat with the same name (reuse), or a brand-new name. */
function resolveCat(b, cur) {
  if (typeof b.cat === "string" && b.cat.trim()) {
    const c = b.cat.trim();
    if (BUILTIN_CATS[c] !== undefined) return { ok: true, catId: c };
    const ex = cur.cats.find(x => x && x.id === c);
    if (ex) return { ok: true, catId: ex.id };
    return { ok: false, err: "cat" };
  }
  if (typeof b.newCat === "string" && b.newCat.trim()) {
    const nm = b.newCat.trim();
    if (nm.length > LIMITS.cat || BAD.test(nm)) return { ok: false, err: "newCat" };
    const bid = Object.keys(BUILTIN_CATS).find(k => BUILTIN_CATS[k] === nm);
    if (bid) return { ok: true, catId: bid }; // typed a built-in category's name -> reuse it
    const ex = cur.cats.find(x => x && x.name === nm);
    if (ex) return { ok: true, catId: ex.id }; // same name already exists -> reuse its id
    return { ok: true, catId: null, newCatName: nm };
  }
  return { ok: false, err: "cat" };
}

function validateMenuItem(b, cur, opts) {
  opts = opts || {};
  if (!b || typeof b !== "object" || Array.isArray(b)) return { ok: false, err: "item" };
  cur = menuState(cur);
  const name = text(b.name, LIMITS.name);
  if (!name) return { ok: false, err: "name" };
  /* English name (js/data.js i18n convention — the cashier resolver falls back to Arabic when
   * it is missing). Mandatory at creation (opts.requireEn, set by the server when no id is
   * present); optional at update, where the route keeps the stored value if omitted, so the
   * API can never strip an existing English name. */
  let nameEn = null;
  if (b.nameEn != null && b.nameEn !== "") {
    nameEn = text(b.nameEn, LIMITS.name, BAD_EN);
    if (!nameEn) return { ok: false, err: "nameEn" };
  }
  if (opts.requireEn && !nameEn) return { ok: false, err: "nameEn" };
  let sub = "";
  if (b.sub != null && b.sub !== "") {
    sub = text(b.sub, LIMITS.sub);
    if (!sub) return { ok: false, err: "sub" };
  }
  const cat = resolveCat(b, cur);
  if (!cat.ok) return cat;
  const item = { cat: cat.catId, name: name };
  if (nameEn) item.nameEn = nameEn;
  if (sub) item.sub = sub;
  /* free/addon item: no prices (mirrors the addons in js/data.js) */
  if (b.free === true) { item.free = true; return { ok: true, item: item, newCatName: cat.newCatName }; }
  if (!Array.isArray(b.tiers) || b.tiers.length < 1 || b.tiers.length > LIMITS.tiers) return { ok: false, err: "tiers" };
  const vs = [];
  for (const t of b.tiers) {
    if (!t || typeof t !== "object" || Array.isArray(t)) return { ok: false, err: "tier" };
    const p = t.price;
    if (typeof p !== "number" || !isFinite(p) || p < 0 || p > LIMITS.price) return { ok: false, err: "price" };
    let label = "";
    if (t.label != null && t.label !== "") {
      label = text(t.label, LIMITS.label);
      if (!label) return { ok: false, err: "label" };
    }
    if (b.tiers.length > 1 && !label) return { ok: false, err: "label" }; // multiple tiers each need a label
    vs.push(label ? { label: label, price: p } : { price: p });
  }
  /* single unlabeled tier -> plain price (js/data.js convention: {price} vs {variants}) */
  if (vs.length === 1 && vs[0].label === undefined) item.price = vs[0].price;
  else item.variants = vs;
  return { ok: true, item: item, newCatName: cat.newCatName };
}

module.exports = { validateMenuItem, genId, menuState, pruneCats, ID_RE, CAT_ID_RE, LIMITS, BUILTIN_CATS };