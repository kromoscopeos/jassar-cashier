const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const A=require('./totp'); // Phase 0: zero-dep TOTP/base32/bounded-map/client-IP helpers
const V=require('./validate'),R=require('./retention'); // Phase 1: shared validators + backup retention (audit M2/M4)
const I=require('./invites'); // Phase 2: one-time invite code helpers (HMAC hash, name guard, redeem limiters)
const M=require('./menu'); // Menu: admin-added custom items + categories (strict validator, kv shape guard)
const ROOT=path.join(__dirname,'..'),DATA=process.env.DATA_DIR||path.join(ROOT,'data');
fs.mkdirSync(path.join(DATA,'backups'),{recursive:true});
const db=new DatabaseSync(path.join(DATA,'jassar.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY,role TEXT,salt TEXT,hash TEXT);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,createdAt TEXT,json TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY,date TEXT,category TEXT,halalas INTEGER,note TEXT,user TEXT,deleted TEXT)`);
// --- Phase 1 (M2/M4): orders stats columns + audit table. Additive ALTERs; legacy rows keep NULLs until the one-shot backfill below.
{const oc=db.prepare('PRAGMA table_info(orders)').all().map(c=>c.name);
 if(!oc.includes('cashier'))db.exec('ALTER TABLE orders ADD COLUMN cashier TEXT');
 if(!oc.includes('gross_halalas'))db.exec('ALTER TABLE orders ADD COLUMN gross_halalas INTEGER');
 if(!oc.includes('payment_method'))db.exec('ALTER TABLE orders ADD COLUMN payment_method TEXT');}
db.exec('CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,actor TEXT,action TEXT NOT NULL,detail TEXT)');
db.exec('CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at)');
const q=(s,...a)=>db.prepare(s).all(...a), run=(s,...a)=>db.prepare(s).run(...a);
const hash=(p,s)=>crypto.scryptSync(p,s,32).toString('hex');
const sha=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const eqBuf=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
const deviceOf=req=>{const u=String(req.headers['user-agent']||'').replace(/[\x00-\x1f\x7f]/g,'').trim();return u?u.slice(0,120):null}; // Phase 2: sanitized UA for sessions.device (control chars stripped, bounded)
const kv=(k,d)=>{const r=q('SELECT v FROM kv WHERE k=?',k)[0];return r?JSON.parse(r.v):d};
const setKv=(k,v)=>run('INSERT OR REPLACE INTO kv VALUES(?,?)',k,JSON.stringify(v));
// --- Phase 1 (M4): audit trail + retention pruning. Audit writes never break a request (try/catch).
const audit=(actor,action,detail)=>{try{run('INSERT INTO audit(at,actor,action,detail) VALUES(?,?,?,?)',new Date().toISOString(),String(actor==null?'':actor).slice(0,64),action,JSON.stringify(detail==null?{}:detail))}catch(e){console.error('audit: '+e.message)}};
const auditPrune=()=>{try{run('DELETE FROM audit WHERE at<?',new Date(Date.now()-90*864e5).toISOString())}catch(e){console.error('audit prune: '+e.message)}};
auditPrune(); // >90d at boot (PLAN item 5); also inside backup()
// One-shot idempotent stats backfill for pre-Phase-1 rows (SQLite JSON1; VM ships 3.54.1). Re-running is a no-op.
try{const r=run(`UPDATE orders SET gross_halalas=CAST(ROUND(json_extract(json,'$.totals.gross')*100) AS INTEGER),
 payment_method=CASE json_extract(json,'$.payment.method') WHEN 'cash' THEN 'cash' WHEN 'card' THEN 'card' WHEN 'split' THEN 'split' ELSE NULL END
 WHERE gross_halalas IS NULL AND json_valid(json)`);if(r.changes)console.log('orders: backfilled stats for '+r.changes+' legacy rows');}catch(e){console.error('orders backfill skipped: '+e.message)}
// Phase 1 (M2) whitelists — built from ACTUAL client usage, not invented: settings text keys = js/report.js openSettings patch
// ∪ js/data.js CAFE/DEFAULT_SETTINGS; prices keys = js/data.js ITEMS ids (keep in sync when the menu changes);
// expense categories = exact <option> values from server/manage.html.
const SET_TEXT_KEYS=new Set(['nameAr','nameEn','address','phone','crNumber','vatNumber','receiptFooter']);
const PRICE_KEYS=new Set(['tea-jassar','tea-smoked','tea-green','tea-karak','tea-maghribi','tea-iraqi','mint-saffron','sp-saudi','sp-turkish','v60','sp-karkadeh','sp-icedtea','pot-barad','pot-abuarbaa','snack-tray','snack-cake','puff-salty','puff-cheddar','puff-habanero','ad-mint','ad-habaq','ad-zatar','ad-saih','ad-khzama','ad-stevia']);
const EXPENSE_CATS=new Set(['مواد خام','رواتب','إيجار','كهرباء وماء','صيانة','أخرى']);
// --- sessions (Phase 0 / H1): surrogate id PK + SHA-256 token hash; plaintext tokens are never stored.
// Admin: 7-day sliding exp + 30-day absolute cap (D1). Cashier: long-lived (exp NULL), cookie renewed daily.
const SESS=`CREATE TABLE sessions(id INTEGER PRIMARY KEY AUTOINCREMENT,token_hash TEXT NOT NULL UNIQUE,name TEXT NOT NULL,role TEXT NOT NULL,exp INTEGER,abs_exp INTEGER,created_at INTEGER NOT NULL,last_seen INTEGER NOT NULL,CHECK(role!='admin' OR exp IS NOT NULL))`;
const sessCols=db.prepare('PRAGMA table_info(sessions)').all().map(c=>c.name);
if(!sessCols.length) db.exec(SESS);
else if(!sessCols.includes('token_hash')){ // legacy plaintext-token table -> hash in place; live sessions survive the upgrade
  try{
    db.exec('BEGIN');db.exec('ALTER TABLE sessions RENAME TO sessions_legacy');db.exec(SESS);
    const now=Date.now();
    for(const r of q('SELECT token,name,role,exp FROM sessions_legacy')){const ad=r.role==='admin';
      run('INSERT INTO sessions(token_hash,name,role,exp,abs_exp,created_at,last_seen) VALUES(?,?,?,?,?,?,?)',sha(r.token),r.name,r.role,ad?r.exp:null,ad?r.exp:null,now,now);}
    db.exec('DROP TABLE sessions_legacy');db.exec('COMMIT');
    console.log('sessions: migrated legacy token column to token_hash');
  }catch(e){try{db.exec('ROLLBACK')}catch(_){};throw e}
}
// --- Phase 2: invites — one-time 8-digit codes (PLAN schema verbatim). code_hash = HMAC-SHA256(INVITE_PEPPER, code);
// plaintext exists only in the issuance response, never stored. `attempts` is schema-fidelity per PLAN.md but is
// NEVER incremented: a wrong code matches zero rows, so per-invite counting is unenforceable (audit C1) — failure
// counting lives at IP/global level in /api/redeem. The partial unique index scope (used_at IS NULL) is exactly
// what the issuance collision-check must match, or INSERT could throw SQLITE_CONSTRAINT.
db.exec(`CREATE TABLE IF NOT EXISTS invites(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,code_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,used_at INTEGER,issued_by TEXT,issued_at INTEGER NOT NULL)`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_invites_code_active ON invites(code_hash) WHERE used_at IS NULL');
// Phase 3: additive revoked_at so the admin console can tell 'revoked' from 'redeemed' (both set used_at; the
// Phase 2 revoke endpoint marks used_at only). Redeemed/revoked rows stay OUT of the partial unique index
// scope (used_at IS NULL) exactly as before — this column is metadata for GET /api/admin/invites only.
{const ic=db.prepare('PRAGMA table_info(invites)').all().map(c=>c.name);
 if(!ic.includes('revoked_at'))db.exec('ALTER TABLE invites ADD COLUMN revoked_at INTEGER');}
// --- Phase 2: additive session columns (Phase 1 ALTER pattern; legacy/migrated rows keep NULLs).
// last_order_at = real activity signal (updated on order insert) — distinct from last_seen (1/min polling);
// device = sanitized User-Agent captured at session creation (login or redeem).
{const sc=db.prepare('PRAGMA table_info(sessions)').all().map(c=>c.name);
 if(!sc.includes('last_order_at'))db.exec('ALTER TABLE sessions ADD COLUMN last_order_at INTEGER');
 if(!sc.includes('device'))db.exec('ALTER TABLE sessions ADD COLUMN device TEXT');}
// --- users: seed-if-absent only. The DB is the source of truth after first seed; env passwords apply only as a
// deliberate rotation (kv sentinel records the last accepted value). Normal restarts never clobber DB-changed
// credentials and never touch sessions.
// Phase 2 (M3): an ADMIN credential change at boot invalidates admin sessions — executed below once `renewals`
// exists (TDZ). CASHIER_PASSWORD is retired in production (Phase 2): the seed entry remains only so deliberate
// env rotation keeps working for deployments that still set it; with the env key absent the shared cashier
// login is dead (410 gate in /api/login).
let adminCredChanged=false;
for(const [name,role,pw] of [['admin','admin',process.env.ADMIN_PASSWORD],['cashier','cashier',process.env.CASHIER_PASSWORD]]){
  if(pw&&pw.length<8) throw new Error(name+': password must be 8+ characters');
  const row=q('SELECT * FROM users WHERE name=?',name)[0];
  if(!row){ if(pw){const s=crypto.randomBytes(16).toString('hex');run('INSERT INTO users VALUES(?,?,?,?)',name,role,s,hash(pw,s));setKv('pw_sentinel:'+name,sha(pw));console.log('seeded '+name+' from env')} continue }
  if(!pw) continue;
  if(eqBuf(hash(pw,row.salt),row.hash)){ if(kv('pw_sentinel:'+name)!==sha(pw))setKv('pw_sentinel:'+name,sha(pw)); continue }
  if(kv('pw_sentinel:'+name)===sha(pw)) continue; // this env value was already accepted before; DB changed elsewhere -> respect DB
  const s=crypto.randomBytes(16).toString('hex');run('UPDATE users SET salt=?,hash=? WHERE name=?',s,hash(pw,s),name);setKv('pw_sentinel:'+name,sha(pw));
  if(name==='admin')adminCredChanged=true; // M3: admin credential change -> revokeOtherAdminSessions() at boot (executed once `renewals` exists)
  console.log('applied deliberate env password change for '+name+(name==='admin'?' (admin sessions revoked)':' (sessions kept)'));
}
if(!q("SELECT 1 FROM users WHERE name='admin'").length) throw new Error('First run: set ADMIN_PASSWORD in the environment (cashiers join via one-time invite codes — see server/README.md)');
// --- admin TOTP secret: validated at boot, crash-fast on a bad value; the secret value is never logged.
let totpKey=null;
{ const raw=String(process.env.ADMIN_TOTP_SECRET||'');
  if(raw.trim()){ try{ totpKey=A.b32key(raw) }catch(e){ console.error('ADMIN_TOTP_SECRET invalid: '+e.message); process.exit(1) } }
  // Phase 2 (M3): TOTP secret rotation detected via kv sentinel (SHA-256 — same pattern as pw_sentinel; never
  // plaintext). First set records silently; a later CHANGE invalidates admin sessions (executed after boot setup).
  if(raw.trim()){ const cur=sha(raw.trim()),prev=kv('totp_sentinel',null);
    if(prev&&prev!==cur)adminCredChanged=true;
    setKv('totp_sentinel',cur); } }
// --- Phase 2 (C1/pepper): INVITE_PEPPER — HMAC key for invite codes; 32+ random bytes, hex.
// Invalid value crashes fast (same posture as ADMIN_TOTP_SECRET; the value is never echoed). Absent value = code
// login FAILS CLOSED: issuance + redemption answer 503 with a loud log line — no silent ephemeral pepper (a
// random-per-boot pepper would make every outstanding invite unverifiable after restart). Admin login is
// unaffected, so the café keeps working while the owner fixes the env.
let invitePepper=null;
{ const raw=String(process.env.INVITE_PEPPER||'').trim();
  if(raw){ if(!/^[0-9a-fA-F]{64,}$/.test(raw)){ console.error('INVITE_PEPPER invalid: expected 64+ hex characters (32+ random bytes) — see server/README.md'); process.exit(1) }
    invitePepper=Buffer.from(raw.toLowerCase(),'hex'); }
  else if(!process.env.CASHIER_PASSWORD) console.error('CONFIG: INVITE_PEPPER is not set and CASHIER_PASSWORD is retired — invite issuance and redemption are DISABLED (fail-closed): cashiers cannot log in. Set INVITE_PEPPER in /etc/jassar/cashier.env, then restart.');
  else console.warn('WARNING: INVITE_PEPPER is not set — invite issuance and redemption are disabled (fail-closed). Cashier password login is still active.'); }
if(!totpKey&&process.env.ALLOW_NO_TOTP!=='1') console.warn('WARNING: ADMIN_TOTP_SECRET is not set — admin logins are DENIED (fail-closed) until it is set, or ALLOW_NO_TOTP=1 is configured (documented rollback mode)');
const day=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Riyadh'});
function backup(){const f=path.join(DATA,'backups',day()+'.db'); if(!fs.existsSync(f)) db.exec(`VACUUM INTO '${f.replace(/'/g,"''")}'`); R.pruneBackupsDir(path.join(DATA,'backups'),{today:day(),log:m=>console.log(m)}); auditPrune();} // Phase 1 (M4): retention (30 dailies + monthlies; never today's/newest) + audit prune — runs at boot and hourly
try{fs.chmodSync(DATA,0o700);fs.chmodSync(path.join(DATA,'backups'),0o700)}catch(_){} // Phase 1 (M4): private data dir (best-effort; systemd UMask=0077 covers new files)
backup(); setInterval(backup,3600e3);
// --- bounded fails maps (5-min sweep, 10k cap) + per-IP login rate limit + cookie-renewal state
const loginRate=A.boundedMap(10000),totpFails=A.boundedMap(10000),redeemRate=A.boundedMap(10000),renewals=new Map();
setInterval(()=>{A.sweepBounded(loginRate,300e3);A.sweepBounded(totpFails,1800e3);A.sweepBounded(redeemRate,3900e3);if(renewals.size>5000)renewals.clear()},300e3); // redeem entries live 65 min > the 1-h window they count
// --- Phase 2 (C1): redeem flood control — per-IP 10/min + 50/hr (bounded+swept above) AND a GLOBAL cap:
// 15 failed redeems / 10 min across all IPs opens a 429 window. Attempt counting lives HERE (IP/global),
// never per-invite: a wrong code matches zero rows, so per-invite counters are unenforceable by design.
const redeemLimit=I.makeIpRedeemLimiter(10,50),redeemCap=I.makeGlobalCap(15,600e3);
/* Phase 2 (M3) reusable revocation: kill admin sessions except `keepId` (null = keep none — boot-time credential
 * rotations have no "current" session). Phase 3's admin-console change-password/change-TOTP endpoints MUST call
 * this with their own session id. Wired today to: boot-time env rotations (admin password OR TOTP secret change —
 * flags set in the seed loop / TOTP block above, executed here once `renewals` exists). */
function revokeOtherAdminSessions(keepId){
  const rows=keepId==null?q('SELECT id,name FROM sessions WHERE role=\'admin\''):q('SELECT id,name FROM sessions WHERE role=\'admin\' AND id<>?',keepId);
  for(const r of rows){run('DELETE FROM sessions WHERE id=?',r.id);renewals.delete(r.id)}
  return rows.length;
}
if(adminCredChanged){const n=revokeOtherAdminSessions(null);if(n)console.log('sessions: revoked '+n+' admin session(s) after credential change (M3)');adminCredChanged=false;}
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.webp':'image/webp','.png':'image/png','.woff2':'font/woff2','.webmanifest':'application/manifest+json; charset=utf-8'};
const send=(res,code,body,type='application/json',h={})=>{res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store',...h});res.end(type==='application/json'?JSON.stringify(body):body)};
const read=req=>new Promise((ok,no)=>{let b='';req.on('data',c=>{b+=c;if(b.length>1e6){req.destroy();no()}});req.on('end',()=>{try{ok(JSON.parse(b||'{}'))}catch(e){no(e)}})});
const file=(res,f)=>fs.readFile(f,(e,d)=>e?send(res,404,{}):send(res,200,d,TYPES[path.extname(f)]));
const SRV={'/server/sync.js':'sync.js','/server/login.js':'login.js','/server/manage.js':'manage.js','/server/pages.css':'pages.css'};
function rateLimited(ip){const now=Date.now();const e=loginRate.get(ip); // 10 login attempts / minute per IP
  if(!e||now>e.reset){loginRate.set(ip,{n:1,reset:now+60e3,last:now});return false}
  e.n++;e.last=now;return e.n>10}
http.createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://x'),p=url.pathname,m0=req.method,m=m0==='HEAD'?'GET':m0; // Phase 1: HEAD behaves like GET minus body (Node suppresses the body); previously 415'd at the content-type gate below
  if(m!=='GET'&&!(req.headers['content-type']||'').startsWith('application/json')) return send(res,415,{});
  const token=/(?:^|; )sid=(\w+)/.exec(req.headers.cookie||'')?.[1];
  const now=Date.now();
  const user=token&&q('SELECT id,name,role,exp,abs_exp,last_seen FROM sessions WHERE token_hash=? AND (exp IS NULL OR exp>?) AND (abs_exp IS NULL OR abs_exp>?)',sha(token),now,now)[0];
  const secure=req.headers['x-forwarded-proto']==='https'?'; Secure':'';
  if(user){ // keep-alive: last_seen ~1/min; throttled cookie renewal (admin hourly + exp slide, cashier daily)
    if(now-user.last_seen>60e3) run('UPDATE sessions SET last_seen=? WHERE id=?',now,user.id);
    if(now-(renewals.get(user.id)||0)>(user.role==='admin'?3600e3:86400e3)){
      renewals.set(user.id,now);
      if(user.role==='admin') run('UPDATE sessions SET exp=? WHERE id=?',Math.min(now+7*864e5,user.abs_exp||now+30*864e5),user.id);
      res.setHeader('Set-Cookie','sid='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+(user.role==='admin'?604800:34560000)+secure);
    }
  }
  if(p==='/login'&&m==='GET') return file(res,path.join(__dirname,'login.html'));
  if(p==='/server/login.js'||p==='/server/pages.css') return file(res,path.join(__dirname,SRV[p])); // public login page assets
  if(p==='/api/login'&&m==='POST'){
    const ip=A.clientIp(req); // X-Real-IP trusted only from the local proxy (Caddy) — see totp.js
    if(rateLimited(ip)) return send(res,429,{});
    const b=await read(req);
    const name=String(b.name||'').slice(0,64),password=String(b.password||'');
    // Phase 2: the shared CASHIER_PASSWORD login is RETIRED (410 Gone). The gate fires only when the env key is
    // absent — deployments that still set it keep the Phase 0/1 behavior (frozen tests pin that). Break-glass now:
    // an admin issues a fresh one-time invite code. Fixed response, no input echo, audited.
    if(name==='cashier'&&!process.env.CASHIER_PASSWORD){audit(name,'login_fail',{reason:'cashier_password_retired',ip});return send(res,410,{})}
    if(Buffer.byteLength(password)>128) return send(res,401,{}); // cap pre-scrypt (DoS)
    const u=q('SELECT * FROM users WHERE name=?',name)[0];
    const calc=hash(password,u?u.salt:'00000000000000000000000000000000'); // always scrypt: no user-enumeration timing
    if(!u||!eqBuf(calc,u.hash)){audit(name,'login_fail',{reason:'password',ip});return send(res,401,{})} // password gate FIRST — TOTP failures only count with a valid password
    if(u.role==='admin'){
      if(!totpKey){
        if(process.env.ALLOW_NO_TOTP!=='1'){console.warn('admin login denied from '+ip+': ADMIN_TOTP_SECRET not set (fail-closed)');return send(res,403,{})}
      }else{
        const e=totpFails.get(u.name)||{n:0,until:0,last:0};
        if(e.until>now){e.last=now;totpFails.set(u.name,e);return send(res,429,{})} // locked: no code check while locked
        const step=A.verifyTotp(totpKey,String(b.totp||''),now),lastStep=kv('last_totp_step',0);
        if(step===null||step<=lastStep){ // wrong code, or replay of an already-accepted step
          e.n++;e.until=now+A.totpLockMs(e.n);e.last=now;totpFails.set(u.name,e);
          console.warn('admin TOTP fail #'+e.n+' from '+ip+' — retry window until '+new Date(e.until).toISOString());
          audit(u.name,'login_fail',{reason:'totp',n:e.n,ip}); // Phase 1 (M4): wire Phase 0's lockout ladder into audit
          if(e.n===5||e.n===10||e.n===15)audit(u.name,'totp_lockout',{n:e.n,until:new Date(e.until).toISOString()});
          return send(res,401,{})
        }
        setKv('last_totp_step',step);totpFails.delete(u.name); // record accepted step (replay guard); reset lockout
      }
    }
    const t=crypto.randomBytes(32).toString('hex'),ad=u.role==='admin';
    run('INSERT INTO sessions(token_hash,name,role,exp,abs_exp,created_at,last_seen,device) VALUES(?,?,?,?,?,?,?,?)',sha(t),u.name,u.role,ad?now+7*864e5:null,ad?now+30*864e5:null,now,now,deviceOf(req)); // Phase 2: device column (sanitized UA)
    audit(u.name,'login_ok',{role:u.role});
    return send(res,200,{},undefined,{'Set-Cookie':'sid='+t+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+(ad?604800:34560000)+secure});
  }
  if(p==='/api/redeem'&&m==='POST'){ // Phase 2 (C1): PUBLIC one-time-code redemption. Atomic single-statement
    // UPDATE..RETURNING (no TOCTOU: concurrent redeems serialize in SQLite; exactly one wins — a wrong or
    // already-used code matches zero rows). Fail-closed without INVITE_PEPPER; flood control = per-IP limiter +
    // GLOBAL failure cap (setup above), NOT per-invite counting (unenforceable: wrong code = zero rows).
    if(!invitePepper){console.warn('redeem rejected from '+A.clientIp(req)+': INVITE_PEPPER not set (fail-closed)');return send(res,503,{})}
    const rip=A.clientIp(req);
    if(redeemLimit(redeemRate,rip,now)||redeemCap.locked(now))return send(res,429,{});
    let rb={};try{rb=await read(req)}catch(_){} // garbage bodies degrade to 401, never 500 (external smoke requirement)
    const code=typeof rb.code==='string'?rb.code.trim():'';
    if(!/^[0-9]{8}$/.test(code)){redeemCap.noteFail(now);audit(null,'redeem_fail',{reason:'format',ip:rip});return send(res,401,{})}
    const row=db.prepare('UPDATE invites SET used_at=? WHERE code_hash=? AND used_at IS NULL AND expires_at>? RETURNING id,name').get(now,I.codeHash(invitePepper,code),now);
    if(!row){ // bounded audit detail: one indexed read-only lookup classifies the miss; the client still gets a fixed 401
      let reason='nomatch';const ex=q('SELECT used_at,expires_at FROM invites WHERE code_hash=?',I.codeHash(invitePepper,code))[0];
      if(ex)reason=ex.used_at!=null?'used':(ex.expires_at<=now?'expired':'nomatch');
      redeemCap.noteFail(now);audit(null,'redeem_fail',{reason:reason,ip:rip});return send(res,401,{})}
    // Success. Role is HARDCODED 'cashier' (C2) — never derived from the invite name, so even a hand-inserted
    // invite named 'admin' can never mint an admin session. Users row seeded INSERT OR IGNORE with an unguessable
    // random password (password login stays uniformly scrypt'd — no NULL-hash crash, no timing oracle).
    const us=crypto.randomBytes(16).toString('hex');
    run('INSERT OR IGNORE INTO users VALUES(?,?,?,?)',row.name,'cashier',us,hash(crypto.randomBytes(32).toString('hex'),us));
    const t=crypto.randomBytes(32).toString('hex');
    // Permanent session (M1/PLAN): cashier exp=NULL + abs_exp=NULL; cookie Max-Age 34560000 (Phase 0 pattern);
    // the daily throttled renewal is handled by the keep-alive block above (role!=='admin' path).
    run('INSERT INTO sessions(token_hash,name,role,exp,abs_exp,created_at,last_seen,device) VALUES(?,?,?,?,?,?,?,?)',sha(t),row.name,'cashier',null,null,now,now,deviceOf(req));
    audit(row.name,'invite_redeemed',{id:row.id,ip:rip}); // the code itself appears in no response, log, or audit row
    return send(res,200,{},undefined,{'Set-Cookie':'sid='+t+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=34560000'+secure});
  }
  // --- Phase 3 (H5/D4): admin console — gated SERVER-SIDE before the generic auth redirect below.
  // Anonymous or non-admin visitors (incl. logged-in cashiers) are bounced to /login?next=/admin;
  // login.js validates `next` (single leading '/', never '//' or '/\' — no open redirect). The console
  // assets are gated too: only an admin session ever sees the console HTML/JS/CSS. The service worker
  // never caches any of it (sw.js FILES list is built server-side and excludes /admin*).
  if(p==='/admin'||p==='/admin/'||p==='/admin/admin.js'||p==='/admin/admin.css'){
    if(!user||user.role!=='admin')return send(res,302,'','text/plain',{Location:'/login?next=%2Fadmin'});
    const f=p==='/admin/admin.js'?'admin.js':p==='/admin/admin.css'?'admin.css':'index.html';
    return file(res,path.join(__dirname,'admin',f));
  }
  if(!user) return p.startsWith('/api/')?send(res,401,{}):send(res,302,'','text/plain',{Location:'/login'});
  const admin=user.role==='admin';
  if(p==='/'||p==='/index.html'){const h=fs.readFileSync(path.join(ROOT,'index.html'),'utf8').replace(/(<script src="js\/store\.js"><\/script>)/,'$1<script src="server/sync.js"></script>');return send(res,200,h,TYPES['.html'])}
  if(p==='/manage') return file(res,path.join(__dirname,'manage.html'));
  if(p==='/manifest.webmanifest') return file(res,path.join(ROOT,'manifest.webmanifest')); // PWA manifest (names + icon URLs only — nothing secret)
  if(p==='/sw.js'){const list=['/','/fonts.css','/manifest.webmanifest','/server/sync.js','/server/login.js','/server/manage.js','/server/pages.css'];for(const d of ['css','js','assets/img','assets/fonts'])for(const n of fs.readdirSync(path.join(ROOT,d)))list.push('/'+d+'/'+n);return send(res,200,fs.readFileSync(path.join(__dirname,'sw.js'),'utf8').replace('__FILES__',JSON.stringify(list)),TYPES['.js'])}
  if(SRV[p]) return file(res,path.join(__dirname,SRV[p]));
  if(/^\/(fonts\.css|(css|js|assets)\/[\w\-./]+)$/.test(p)&&!p.includes('..')) return file(res,path.join(ROOT,p));
  const b=m==='GET'?{}:await read(req);
  if(p==='/api/logout'&&m==='POST'){run('DELETE FROM sessions WHERE token_hash=?',sha(token));renewals.delete(user.id);audit(user.name,'logout',{});return send(res,200,{},undefined,{'Set-Cookie':'sid=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict'+secure})}
  if(p==='/api/me') return send(res,200,{id:user.id,name:user.name,role:user.role}); // surrogate id only — never tokens
  // --- Phase 2: admin session management (H1/M3/L2). Surrogate ids only — token_hash NEVER leaves the server
  // (explicit column list; no SELECT *). `current` marks the caller's own session.
  if(p==='/api/admin/sessions'&&m==='GET'){
    if(!admin)return send(res,403,{});
    return send(res,200,q('SELECT id,name,role,created_at,last_seen,last_order_at,device FROM sessions ORDER BY last_seen DESC').map(r=>({id:r.id,name:r.name,role:r.role,createdAt:r.created_at,lastSeen:r.last_seen,lastOrderAt:r.last_order_at,device:r.device,current:r.id===user.id})));
  }
  if(p==='/api/admin/sessions/revoke'&&m==='POST'){ // H1: revoke by surrogate id only. Self-revoke is refused — use /api/logout
    if(!admin)return send(res,403,{});
    const id=Number(b.id);
    if(!Number.isInteger(id)||id<=0)return send(res,400,{error:'id'});
    if(id===user.id)return send(res,400,{error:'self-revoke: use logout'});
    const tgt=q('SELECT id,name FROM sessions WHERE id=?',id)[0];
    if(!tgt)return send(res,404,{});
    run('DELETE FROM sessions WHERE id=?',id);renewals.delete(id);
    audit(user.name,'session_revoked',{id:id,name:tgt.name});
    return send(res,200,{});
  }
  // --- Phase 2: invite issuance (admin-only). The plaintext code is returned ONCE and stored nowhere (HMAC only).
  if(p==='/api/admin/invites'&&m==='POST'){
    if(!admin)return send(res,403,{});
    if(!invitePepper)return send(res,503,{}); // fail-closed (same posture as redemption)
    const v=I.validateName(b.name);
    if(!v.ok)return send(res,400,{error:v.err});
    // collision regen scoped EXACTLY like the partial unique index (used_at IS NULL — expired-but-unused rows
    // still occupy their slot, so they must count as taken or INSERT would throw SQLITE_CONSTRAINT).
    const code=I.genCode(c=>!!q('SELECT 1 FROM invites WHERE code_hash=? AND used_at IS NULL',I.codeHash(invitePepper,c)).length);
    if(!code)return send(res,500,{}); // 100 consecutive collisions in a 10^8 space — astronomically unlikely
    const exp=now+I.INVITE_TTL_MS;
    const iid=Number(run('INSERT INTO invites(name,code_hash,expires_at,issued_by,issued_at) VALUES(?,?,?,?,?)',v.name,I.codeHash(invitePepper,code),exp,user.name,now).lastInsertRowid);
    audit(user.name,'invite_issued',{id:iid,name:v.name}); // the code itself is NEVER audited
    return send(res,200,{id:iid,name:v.name,code:code,expiresAt:exp});
  }
  if(p==='/api/admin/invites/revoke'&&m==='POST'){ // M3: mis-issue / suspected interception — the code dies permanently
    if(!admin)return send(res,403,{});
    const id=Number(b.id);
    if(!Number.isInteger(id)||id<=0)return send(res,400,{error:'id'});
    const inv=q('SELECT id,used_at FROM invites WHERE id=?',id)[0];
    if(!inv)return send(res,404,{});
    if(inv.used_at!=null)return send(res,409,{error:'not outstanding'}); // already redeemed or revoked
    // Mark used_at + revoked_at (Phase 3 additive column): the code can never redeem again (the redeem
    // UPDATE's used_at IS NULL never matches), the partial-index slot frees for future codes, and
    // revoked_at lets GET /api/admin/invites report 'revoked' distinctly from 'used' (redeemed).
    // The audit action (invite_revoked vs invite_redeemed) preserves the same forensic split.
    run('UPDATE invites SET used_at=?,revoked_at=? WHERE id=? AND used_at IS NULL',now,now,id);
    audit(user.name,'invite_revoked',{id:id});
    return send(res,200,{});
  }
  // --- Phase 3: admin console data endpoints (H5). METADATA ONLY — code_hash/plaintext codes and
  // token material never leave the server (explicit column lists; no SELECT *). Anonymous callers get
  // 401 from the auth gate above; the 403 here covers logged-in NON-admins — same posture as
  // /api/admin/sessions. Server-side authority only: UI gating is cosmetic.
  if(p==='/api/admin/invites'&&m==='GET'){
    if(!admin)return send(res,403,{});
    const rows=q('SELECT id,name,issued_at,expires_at,used_at,revoked_at,issued_by FROM invites ORDER BY id DESC LIMIT 200');
    return send(res,200,rows.map(r=>({id:r.id,name:r.name,issuedAt:r.issued_at,expiresAt:r.expires_at,issuedBy:r.issued_by,
      // status: revoked (admin-cancelled) vs used (redeemed) — both set used_at; revoked_at is the Phase 3 marker.
      status:r.used_at==null?(r.expires_at<=now?'expired':'active'):(r.revoked_at!=null?'revoked':'used')})));
  }
  if(p==='/api/admin/audit'&&m==='GET'){ // recent events; optional exact actor/action filters; limit ≤200 (default 50); newest first
    if(!admin)return send(res,403,{});
    const s=url.searchParams;
    let lim=Number(s.get('limit'));if(!Number.isInteger(lim)||lim<1)lim=50;if(lim>200)lim=200;
    const w=[],a=[];
    const actor=(s.get('actor')||'').trim().slice(0,64),action=(s.get('action')||'').trim().slice(0,64);
    if(actor){w.push('actor=?');a.push(actor)}
    if(action){w.push('action=?');a.push(action)}
    const rows=q('SELECT id,at,actor,action,detail FROM audit'+(w.length?' WHERE '+w.join(' AND '):'')+' ORDER BY id DESC LIMIT '+lim,...a);
    return send(res,200,rows.map(r=>{let d=null;try{d=JSON.parse(r.detail)}catch(_){}return{id:r.id,at:r.at,actor:r.actor,action:r.action,detail:d}}));
  }
  if(p==='/api/admin/password'&&m==='POST'){ // in-console admin password change. DB is the source of truth;
    // the env ADMIN_PASSWORD seed never re-applies (pw_sentinel records the last ACCEPTED env value and is
    // deliberately NOT touched here, so the boot seed loop keeps deferring to the DB — see the seed loop above).
    if(!admin)return send(res,403,{});
    const ip=A.clientIp(req);
    const cur=typeof b.current==='string'?b.current:'',nw=typeof b.new==='string'?b.new:'';
    if(Buffer.byteLength(cur)>128)return send(res,401,{}); // cap pre-scrypt (DoS parity with /api/login)
    const u=q('SELECT salt,hash FROM users WHERE name=\'admin\'')[0];
    const calc=hash(cur,u?u.salt:'00000000000000000000000000000000'); // always scrypt: no user-existence timing
    if(!u||!eqBuf(calc,u.hash)){audit(user.name,'password_fail',{reason:'current',ip});return send(res,401,{})}
    if(nw.length<12||nw.length>128||/[\x00-\x1f\x7f-\x9f]/.test(nw))return send(res,400,{error:'new'}); // 12–128 chars, no control chars (stricter than the 8-char boot seed: console-only rule)
    const s=crypto.randomBytes(16).toString('hex');
    run('UPDATE users SET salt=?,hash=? WHERE name=\'admin\'',s,hash(nw,s));
    audit(user.name,'password_changed',{ip});
    // M3: the caller's session survives (keepId); every OTHER admin session dies; cashier sessions untouched.
    const n=revokeOtherAdminSessions(user.id);
    return send(res,200,{revoked:n});
  }
  // --- Menu: admin-added custom items (name + free-form price tiers) stored in kv 'menu' as {items,cats}.
  // Server-side authority: only admins mutate; ids are server-generated (cx-/cat- prefixes) so built-in
  // items (PRICE_KEYS) can never be touched through these routes. Cashier devices pick changes up via
  // /api/state.menu on page refresh — same posture as the price-override kv.
  // menuKv: kv() JSON.parses without a guard, so a hand-corrupted 'menu' value would 500 the route —
  // read it defensively and let menuState() degrade it to an empty menu instead.
  const menuKv=()=>{let raw=null;try{raw=kv('menu',null)}catch(_){}return M.menuState(raw)};
  if(p==='/api/admin/menu'&&m==='POST'){
    if(!admin)return send(res,403,{});
    const cur=menuKv();
    const creating=b.id==null; // English name (nameEn) is mandatory at creation — i18n convention
    const v=M.validateMenuItem(b,cur,{requireEn:creating});
    if(!v.ok)return send(res,400,{error:v.err});
    let items=cur.items,cats=cur.cats,id=null;
    if(b.id!=null){ // update: id must be a custom cx- id that exists (built-ins are unreachable)
      if(typeof b.id!=='string'||!M.ID_RE.test(b.id))return send(res,400,{error:'id'});
      const ix=items.findIndex(x=>x&&x.id===b.id);
      if(ix<0)return send(res,404,{});
      const old=items[ix];
      id=b.id;v.item.id=id;
      if(v.item.nameEn==null&&typeof old.nameEn==='string'&&old.nameEn)v.item.nameEn=old.nameEn; // omitted -> keep stored (the API cannot strip an existing English name)
      items=items.slice();items[ix]=v.item;
    }else{
      if(items.length>=M.LIMITS.items)return send(res,400,{error:'cap'});
      const taken=new Set(PRICE_KEYS);items.forEach(x=>x&&taken.add(x.id));
      id=M.genId('cx',taken);
      if(!id)return send(res,500,{});
      v.item.id=id;
      items=items.concat([v.item]);
    }
    if(v.newCatName){ // brand-new category: cap + generated id, then the item points at it
      if(cats.length>=M.LIMITS.cats)return send(res,400,{error:'catCap'});
      const cid=M.genId('cat',new Set(cats.map(c=>c&&c.id)));
      if(!cid)return send(res,500,{});
      v.item.cat=cid;
      cats=cats.concat([{id:cid,name:v.newCatName}]);
    }
    cats=M.pruneCats(cats,items); // custom cats left empty by a move/delete disappear (no empty cards on tills)
    setKv('menu',{items:items,cats:cats});
    audit(user.name,b.id!=null?'menu_update':'menu_add',{id:id,name:v.item.name});
    return send(res,200,{id:id});
  }
  if(p==='/api/admin/menu/delete'&&m==='POST'){
    if(!admin)return send(res,403,{});
    const id=typeof b.id==='string'?b.id:'';
    if(!M.ID_RE.test(id))return send(res,400,{error:'id'}); // built-in ids can never match cx- prefix
    const cur=menuKv();
    const ix=cur.items.findIndex(x=>x&&x.id===id);
    if(ix<0)return send(res,404,{});
    const items=cur.items.slice();const rm=items.splice(ix,1)[0];
    setKv('menu',{items:items,cats:M.pruneCats(cur.cats,items)});
    audit(user.name,'menu_delete',{id:id,name:rm.name});
    return send(res,200,{});
  }
  if(p==='/api/state') return send(res,200,{settings:kv('settings',{}),prices:kv('prices',{}),menu:menuKv(),zmark:kv('zmark',null),next:kv('seq_'+day(),0)+1});
  if(p==='/api/orderno'&&m==='POST'){const n=kv('seq_'+day(),0)+1;setKv('seq_'+day(),n);return send(res,200,{no:n})}
  if(p==='/api/orders'&&m==='POST'){ // Phase 1 (M2): shared strict validator. cashier = session identity name (Phase 2 invite names flow into the same column; imported legacy rows stay NULL — attribution unknown)
    const v=V.validateOrder(b);
    if(!v.ok)return send(res,400,{error:'invalid order: '+v.err});
    run('INSERT OR IGNORE INTO orders(id,createdAt,json,cashier,gross_halalas,payment_method) VALUES(?,?,?,?,?,?)',String(b.id),String(b.createdAt),JSON.stringify(b),user.name,V.grossHalalas(b.totals),V.payMethod(b.payment));
    run('UPDATE sessions SET last_order_at=? WHERE id=?',now,user.id); // Phase 2 (L2): real activity signal, distinct from last_seen polling (bulk /api/import intentionally does not count — it is admin tooling, not shift activity)
    return send(res,200,{})}
  if(p==='/api/import'&&m==='POST'){ // Phase 1 (M2): same validator per order; a bad batch chunk is rejected whole (client alerts + stops)
    if(!admin)return send(res,403,{});
    const arr=Array.isArray(b.orders)?b.orders:[];
    for(let i=0;i<arr.length;i++){const v=V.validateOrder(arr[i]);if(!v.ok)return send(res,400,{error:'orders['+i+']: '+v.err})}
    if(b.zmark!=null&&b.zmark!==''&&!V.isISO(b.zmark))return send(res,400,{error:'zmark must be ISO-8601 or null'});
    let added=0;
    for(const o of arr)added+=Number(run('INSERT OR IGNORE INTO orders(id,createdAt,json,cashier,gross_halalas,payment_method) VALUES(?,?,?,?,?,?)',String(o.id),String(o.createdAt),JSON.stringify(o),null,V.grossHalalas(o.totals),V.payMethod(o.payment)).changes);
    if(b.zmark&&b.zmark>(kv('zmark','')||'')){const from=kv('zmark',null);setKv('zmark',b.zmark);audit(user.name,'zmark',{from:from,to:b.zmark})}
    audit(user.name,'import',{added:added,orders:arr.length});
    return send(res,200,{added})}
  if(p==='/api/orders'){ // Phase 1 (L2): generous caps — bare fetch (sync.js caches newest 500 of it) 5000; ranged (manage.js month view) 20000 ≈ 645 orders/day for a month, far beyond café volume
    const s=url.searchParams;const lim=(s.get('since')||s.get('until'))?20000:5000;
    return send(res,200,q('SELECT json FROM orders WHERE createdAt>=? AND createdAt<=? ORDER BY createdAt DESC LIMIT '+lim,s.get('since')||'',s.get('until')||'9999').map(r=>JSON.parse(r.json)))}
  if(p==='/api/zmark'&&m==='POST'){ // Phase 1 (M2): ISO-8601 or null (clear), audited
    const v=(b.v==null||b.v==='')?null:b.v;
    if(v!==null&&!V.isISO(v))return send(res,400,{error:'zmark must be ISO-8601 or null'});
    const from=kv('zmark',null);setKv('zmark',v);audit(user.name,'zmark',{from:from,to:v});
    return send(res,200,{})}
  if((p==='/api/settings'||p==='/api/prices')&&m==='POST'){ // Phase 1 (M2): key whitelist — unknown keys are DROPPED silently (200; keeps the Phase-0 probe test green); values bounded
    if(!admin)return send(res,403,{});
    const k=p.slice(5);const src=(b&&typeof b==='object'&&!Array.isArray(b))?b:{};const out={};
    if(k==='settings'){
      for(const key of Object.keys(src)){
        const v=src[key];
        if(key==='vatRate'){if(typeof v==='number'&&isFinite(v)&&v>=0&&v<=1)out[key]=v}
        else if(key==='vatInclusive'||key==='autoPrint'){if(typeof v==='boolean')out[key]=v}
        else if(SET_TEXT_KEYS.has(key)){if(typeof v==='string'&&v.length<=500)out[key]=v}
      }
    }else{ // prices: item id -> array of finite variant prices (js/data.js menu)
      for(const key of Object.keys(src)){
        if(!PRICE_KEYS.has(key))continue;
        const v=src[key];
        if(Array.isArray(v)&&v.length<=8&&v.every(x=>typeof x==='number'&&isFinite(x)&&x>=0&&x<=100000))out[key]=v;
      }
    }
    setKv(k,k==='settings'?{...kv(k,{}),...out}:out);
    audit(user.name,k+'_update',{keys:Object.keys(out)});
    return send(res,200,{})}
  if(p==='/api/expenses'&&m==='POST'){ // Phase 1 (M2): amount ≤ 100000 SAR, note ≤ 300 chars, category from manage.html's fixed list
    const h=Math.round(Number(b.amount)*100);
    const note=String(b.note==null?'':b.note);
    if(!(h>0)||h>10000000||note.length>300||!EXPENSE_CATS.has(String(b.category))||!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date||'')))return send(res,400,{});
    run('INSERT INTO expenses(date,category,halalas,note,user) VALUES(?,?,?,?,?)',String(b.date),String(b.category),h,note,user.name);return send(res,200,{})}
  if(p==='/api/expenses') return send(res,200,q('SELECT * FROM expenses WHERE deleted IS NULL AND date LIKE ? ORDER BY date DESC,id DESC',(url.searchParams.get('month')||day().slice(0,7))+'%'));
  if(p==='/api/expenses/delete'&&m==='POST'){if(!admin)return send(res,403,{});run('UPDATE expenses SET deleted=? WHERE id=?',user.name+' '+new Date().toISOString(),Number(b.id));audit(user.name,'expense_delete',{id:Number(b.id)});return send(res,200,{})}
  send(res,404,{});
}catch(e){console.error(e);if(!res.headersSent)send(res,500,{})}}).listen(process.env.PORT||3000,process.env.HOST||'127.0.0.1',function(){console.log('Jassar cashier running on port '+this.address().port)});