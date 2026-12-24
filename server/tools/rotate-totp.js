#!/usr/bin/env node
/* server/tools/rotate-totp.js — Phase 3 (C3/D6): ROOT CLI that rotates the admin TOTP secret.
 *
 * WHY a root script and NOT an in-console button: the service runs under ProtectSystem=strict,
 * so the node process CANNOT write root:600 /etc/jassar/cashier.env, and a DB-stored secret would
 * end up in every backup. Rotation therefore happens on the host, as root, by hand:
 *
 *   sudo /usr/local/bin/node /srv/jassar/cashier/server/tools/rotate-totp.js
 *
 * What it does (in order):
 *   1. generates a fresh secret (20 random bytes -> base32, 32 chars) and validates it with the
 *      SAME checker the server applies at boot (server/totp.js b32key: alphabet + >=16 bytes);
 *   2. backs up the env file next to itself (mode 600, original owner preserved) — the backup
 *      contains the OLD secret by design; delete it once the new secret is verified;
 *   3. replaces every ADMIN_TOTP_SECRET line (or appends one if absent) via an atomic
 *      write-tmp + rename, preserving the original owner and mode;
 *   4. resets the kv `last_totp_step` replay guard in the DB (a rotation followed by an immediate
 *      re-login inside the same 30s window would otherwise look like a TOTP replay). The DB is
 *      opened with busy_timeout (the service may hold it); afterwards -wal/-shm/db ownership is
 *      restored to the DB's original owner — root may have created those files while the service
 *      was stopped, and the service user must keep write access;
 *   5. prints the otpauth:// URI ONCE to stdout (the operator pastes it into Bitwarden).
 *
 * Secrets hygiene: the old secret is never printed; the new secret appears only in the otpauth
 * URI on stdout, in the env file (its protected home), and in the root:600 backup above. It is
 * never written to any log, never passed via argv, and never committed. `totp_sentinel` in kv is
 * deliberately NOT touched: the next boot detects the change and revokes existing admin sessions
 * (Phase 2 M3 behaviour) — that is the desired outcome of a rotation.
 *
 * Usage:  rotate-totp.js [envFile] [dbFile]
 *   Defaults: /etc/jassar/cashier.env and /var/lib/jassar/cashier/jassar.db.
 *   Custom paths skip the root requirement (operator testing against temp files).
 */
"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const A = require("../totp"); // Phase 0 base32 validation — the SAME rules boot enforces

const DEFAULT_ENV = "/etc/jassar/cashier.env";
const DEFAULT_DB = "/var/lib/jassar/cashier/jassar.db";
const argv = process.argv.slice(2);
const envFile = argv[0] || DEFAULT_ENV;
const dbFile = argv[1] || DEFAULT_DB;
const isDefault = argv.length === 0;

function die(msg) { console.error(msg); process.exit(1); }

/* Root is only required for the production defaults (a custom path = the operator's own files). */
if (isDefault && typeof process.getuid === "function" && process.getuid() !== 0) {
  die("Production paths require root — run: sudo /usr/local/bin/node " + process.argv[1]);
}

/* 1. read the env file (a failure here is the usual 'run with sudo' case on the production path) */
let raw;
try { raw = fs.readFileSync(envFile, "utf8"); }
catch (e) { die("Cannot read " + envFile + " — " + e.code + (isDefault ? " — run with sudo" : "")); }

/* 2. fresh secret: 20 random bytes -> base32 (32 chars), boot-validated */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32encode(buf) {
  let bits = 0, val = 0, out = "";
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
const secret = b32encode(crypto.randomBytes(20));
try { A.b32key(secret); } catch (e) { die("generated secret failed boot-style validation (bug): " + e.message); }

/* 3. backup BEFORE touching the original (contains the OLD secret — that is its purpose) */
let st;
try { st = fs.statSync(envFile); } catch (e) { die("stat failed on " + envFile + ": " + e.message); }
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const bak = envFile + ".bak-" + stamp;
try {
  fs.copyFileSync(envFile, bak);
  fs.chmodSync(bak, 0o600);
  try { fs.chownSync(bak, st.uid, st.gid); } catch (_) { /* best effort (custom-path test runs) */ }
} catch (e) { die("Backup failed: " + e.message); }

/* 4. replace every ADMIN_TOTP_SECRET line (or append one) — atomic tmp+rename, owner/mode preserved */
const KEY = "ADMIN_TOTP_SECRET";
const LINE = KEY + "=" + secret;
const lines = raw.split("\n");
let found = 0;
const out = lines.map(l => { if (l.indexOf(KEY + "=") === 0) { found++; return LINE; } return l; });
if (!found) { if (out.length && out[out.length - 1] !== "") out.push(""); out.push(LINE); }
const tmp = envFile + ".tmp-" + process.pid;
try {
  fs.writeFileSync(tmp, out.join("\n"), { mode: 0o600 });
  try { fs.chownSync(tmp, st.uid, st.gid); } catch (_) { }
  fs.renameSync(tmp, envFile);
} catch (e) {
  try { fs.unlinkSync(tmp); } catch (_) { }
  die("Cannot write " + envFile + " — " + e.message + (isDefault ? " — run with sudo" : ""));
}

/* 5. reset the kv replay guard (busy_timeout covers a running service; ownership restored after) */
let kvNote;
if (fs.existsSync(dbFile)) {
  let dst = null;
  try {
    const { DatabaseSync } = require("node:sqlite");
    dst = fs.statSync(dbFile);
    const db = new DatabaseSync(dbFile);
    try {
      db.exec("PRAGMA busy_timeout=5000");
      db.exec("DELETE FROM kv WHERE k='last_totp_step'");
    } finally { db.close(); }
    kvNote = "kv last_totp_step reset (replay guard cleared).";
  } catch (e) {
    kvNote = "WARNING: could not reset the kv replay guard (" + e.message + "). If the first admin login is rejected as a replay, wait 30s and retry — or re-run this script after stopping the service.";
  }
  for (const suffix of ["", "-wal", "-shm"]) { /* root may have created -wal/-shm while the service was stopped */
    try { if (dst && fs.existsSync(dbFile + suffix)) { fs.chownSync(dbFile + suffix, dst.uid, dst.gid); fs.chmodSync(dbFile + suffix, dst.mode & 0o777); } } catch (_) { }
  }
} else {
  kvNote = "No DB at " + dbFile + " yet — nothing to reset (a fresh install has no kv rows).";
}

/* 6. the URI, ONCE, to stdout only */
console.log("otpauth://totp/ShayJassar:admin?secret=" + secret + "&issuer=ShayJassar");
console.log("");
console.log("TOTP secret rotated. Next steps:");
console.log("  1. Update the Bitwarden TOTP field with the URI above (printed ONCE — nowhere else).");
console.log("  2. Restart the service:  sudo systemctl restart jassar-cashier");
console.log("     Boot detects the changed totp_sentinel and revokes existing admin sessions (M3).");
console.log("  3. Env backup: " + bak + " (contains the OLD secret, mode 600 — delete it once the new secret is verified).");
console.log("  " + kvNote);
console.log("Never paste secrets into chat, argv, or logs — this script writes them only to the env file and its backup.");
