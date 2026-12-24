/* server/retention.js — backup retention + audit pruning helpers (Phase 1, audit M4). Zero deps.
 *
 * Retention policy: keep 30 dailies (today back 29 days) PLUS the newest backup of every
 * calendar month older than that window. NEVER delete today's backup or the newest one.
 * planPrune(names, opts) is pure (unit-testable); pruneBackupsDir does the fs work and is
 * tested against dummy files in a temp dir — never by fabricating deletions in prod.
 */
"use strict";
const fs = require("fs"), path = require("path");

const NAME_RE = /^\d{4}-\d{2}-\d{2}\.db$/;

function dayStr(ms) { return new Date(ms).toISOString().slice(0, 10); }

/* names: backup file names. Returns the subset to delete (sorted). Pure. */
function planPrune(names, opts) {
  opts = opts || {};
  const today = opts.today || dayStr(Date.now());
  const keepDaily = opts.keepDaily || 30;
  const valid = names.filter(n => NAME_RE.test(n)).sort();
  if (!valid.length) return [];
  const cutoff = dayStr(Date.parse(today + "T00:00:00Z") - (keepDaily - 1) * 864e5);
  const keep = new Set([today + ".db", valid[valid.length - 1]]); // today + newest are never deleted
  const monthNewest = {};
  for (const n of valid) {
    const d = n.slice(0, 10);
    if (d >= cutoff) keep.add(n);            // daily window
    monthNewest[d.slice(0, 7)] = n;          // sorted names -> last write wins = newest of month
  }
  for (const m in monthNewest) {
    const n = monthNewest[m];
    if (n.slice(0, 10) < cutoff) keep.add(n); // monthly retention for older months
  }
  return valid.filter(n => !keep.has(n));
}

/* Prune a backups directory. Returns the deleted names. */
function pruneBackupsDir(dir, opts) {
  opts = opts || {};
  const log = opts.log || (() => {});
  let names;
  try { names = fs.readdirSync(dir); } catch (_) { return []; }
  const dead = planPrune(names, opts);
  for (const n of dead) {
    try { fs.unlinkSync(path.join(dir, n)); log("backup retention: removed " + n); }
    catch (e) { log("backup retention: could not remove " + n + " (" + e.message + ")"); }
  }
  return dead;
}

module.exports = { planPrune, pruneBackupsDir, dayStr, NAME_RE };