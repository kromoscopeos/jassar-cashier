const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const A=require('./totp'); // Phase 0: zero-dep TOTP/base32/bounded-map/client-IP helpers
const V=require('./validate'),R=require('./retention'); // Phase 1: shared validators + backup retention (audit M2/M4)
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
// --- users: seed-if-absent only. The DB is the source of truth after first seed; env passwords apply only as a
// deliberate rotation (kv sentinel records the last accepted value). Normal restarts never clobber DB-changed
// credentials and never touch sessions.
for(const [name,role,pw] of [['admin','admin',process.env.ADMIN_PASSWORD],['cashier','cashier',process.env.CASHIER_PASSWORD]]){
  if(pw&&pw.length<8) throw new Error(name+': password must be 8+ characters');
  const row=q('SELECT * FROM users WHERE name=?',name)[0];
  if(!row){ if(pw){const s=crypto.randomBytes(16).toString('hex');run('INSERT INTO users VALUES(?,?,?,?)',name,role,s,hash(pw,s));setKv('pw_sentinel:'+name,sha(pw));console.log('seeded '+name+' from env')} continue }
  if(!pw) continue;
  if(eqBuf(hash(pw,row.salt),row.hash)){ if(kv('pw_sentinel:'+name)!==sha(pw))setKv('pw_sentinel:'+name,sha(pw)); continue }
  if(kv('pw_sentinel:'+name)===sha(pw)) continue; // this env value was already accepted before; DB changed elsewhere -> respect DB
  const s=crypto.randomBytes(16).toString('hex');run('UPDATE users SET salt=?,hash=? WHERE name=?',s,hash(pw,s),name);setKv('pw_sentinel:'+name,sha(pw));
  console.log('applied deliberate env password change for '+name+' (sessions kept)');
}
if(!q("SELECT 1 FROM users WHERE name='admin'").length) throw new Error('First run: set ADMIN_PASSWORD (and CASHIER_PASSWORD) in the environment');
// --- admin TOTP secret: validated at boot, crash-fast on a bad value; the secret value is never logged.
let totpKey=null;
{ const raw=String(process.env.ADMIN_TOTP_SECRET||'');
  if(raw.trim()){ try{ totpKey=A.b32key(raw) }catch(e){ console.error('ADMIN_TOTP_SECRET invalid: '+e.message); process.exit(1) } } }
if(!totpKey&&process.env.ALLOW_NO_TOTP!=='1') console.warn('WARNING: ADMIN_TOTP_SECRET is not set — admin logins are DENIED (fail-closed) until it is set, or ALLOW_NO_TOTP=1 is configured (documented rollback mode)');
const day=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Riyadh'});
function backup(){const f=path.join(DATA,'backups',day()+'.db'); if(!fs.existsSync(f)) db.exec(`VACUUM INTO '${f.replace(/'/g,"''")}'`); R.pruneBackupsDir(path.join(DATA,'backups'),{today:day(),log:m=>console.log(m)}); auditPrune();} // Phase 1 (M4): retention (30 dailies + monthlies; never today's/newest) + audit prune — runs at boot and hourly
try{fs.chmodSync(DATA,0o700);fs.chmodSync(path.join(DATA,'backups'),0o700)}catch(_){} // Phase 1 (M4): private data dir (best-effort; systemd UMask=0077 covers new files)
backup(); setInterval(backup,3600e3);
// --- bounded fails maps (5-min sweep, 10k cap) + per-IP login rate limit + cookie-renewal state
const loginRate=A.boundedMap(10000),totpFails=A.boundedMap(10000),renewals=new Map();
setInterval(()=>{A.sweepBounded(loginRate,300e3);A.sweepBounded(totpFails,1800e3);if(renewals.size>5000)renewals.clear()},300e3);
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.webp':'image/webp','.png':'image/png','.woff2':'font/woff2'};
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
    run('INSERT INTO sessions(token_hash,name,role,exp,abs_exp,created_at,last_seen) VALUES(?,?,?,?,?,?,?)',sha(t),u.name,u.role,ad?now+7*864e5:null,ad?now+30*864e5:null,now,now);
    audit(u.name,'login_ok',{role:u.role});
    return send(res,200,{},undefined,{'Set-Cookie':'sid='+t+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+(ad?604800:34560000)+secure});
  }
  if(!user) return p.startsWith('/api/')?send(res,401,{}):send(res,302,'','text/plain',{Location:'/login'});
  const admin=user.role==='admin';
  if(p==='/'||p==='/index.html'){const h=fs.readFileSync(path.join(ROOT,'index.html'),'utf8').replace(/(<script src="js\/store\.js"><\/script>)/,'$1<script src="server/sync.js"></script>');return send(res,200,h,TYPES['.html'])}
  if(p==='/manage') return file(res,path.join(__dirname,'manage.html'));
  if(p==='/sw.js'){const list=['/','/fonts.css','/server/sync.js','/server/login.js','/server/manage.js','/server/pages.css'];for(const d of ['css','js','assets/img','assets/fonts'])for(const n of fs.readdirSync(path.join(ROOT,d)))list.push('/'+d+'/'+n);return send(res,200,fs.readFileSync(path.join(__dirname,'sw.js'),'utf8').replace('__FILES__',JSON.stringify(list)),TYPES['.js'])}
  if(SRV[p]) return file(res,path.join(__dirname,SRV[p]));
  if(/^\/(fonts\.css|(css|js|assets)\/[\w\-./]+)$/.test(p)&&!p.includes('..')) return file(res,path.join(ROOT,p));
  const b=m==='GET'?{}:await read(req);
  if(p==='/api/logout'&&m==='POST'){run('DELETE FROM sessions WHERE token_hash=?',sha(token));renewals.delete(user.id);audit(user.name,'logout',{});return send(res,200,{},undefined,{'Set-Cookie':'sid=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict'+secure})}
  if(p==='/api/me') return send(res,200,{id:user.id,name:user.name,role:user.role}); // surrogate id only — never tokens
  if(p==='/api/state') return send(res,200,{settings:kv('settings',{}),prices:kv('prices',{}),zmark:kv('zmark',null),next:kv('seq_'+day(),0)+1});
  if(p==='/api/orderno'&&m==='POST'){const n=kv('seq_'+day(),0)+1;setKv('seq_'+day(),n);return send(res,200,{no:n})}
  if(p==='/api/orders'&&m==='POST'){ // Phase 1 (M2): shared strict validator. cashier = session identity name (Phase 2 invite names flow into the same column; imported legacy rows stay NULL — attribution unknown)
    const v=V.validateOrder(b);
    if(!v.ok)return send(res,400,{error:'invalid order: '+v.err});
    run('INSERT OR IGNORE INTO orders(id,createdAt,json,cashier,gross_halalas,payment_method) VALUES(?,?,?,?,?,?)',String(b.id),String(b.createdAt),JSON.stringify(b),user.name,V.grossHalalas(b.totals),V.payMethod(b.payment));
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