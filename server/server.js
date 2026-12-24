const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const A=require('./totp'); // Phase 0: zero-dep TOTP/base32/bounded-map/client-IP helpers
const ROOT=path.join(__dirname,'..'),DATA=process.env.DATA_DIR||path.join(ROOT,'data');
fs.mkdirSync(path.join(DATA,'backups'),{recursive:true});
const db=new DatabaseSync(path.join(DATA,'jassar.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY,role TEXT,salt TEXT,hash TEXT);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,createdAt TEXT,json TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY,date TEXT,category TEXT,halalas INTEGER,note TEXT,user TEXT,deleted TEXT)`);
const q=(s,...a)=>db.prepare(s).all(...a), run=(s,...a)=>db.prepare(s).run(...a);
const hash=(p,s)=>crypto.scryptSync(p,s,32).toString('hex');
const sha=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const eqBuf=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
const kv=(k,d)=>{const r=q('SELECT v FROM kv WHERE k=?',k)[0];return r?JSON.parse(r.v):d};
const setKv=(k,v)=>run('INSERT OR REPLACE INTO kv VALUES(?,?)',k,JSON.stringify(v));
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
function backup(){const f=path.join(DATA,'backups',day()+'.db'); if(!fs.existsSync(f)) db.exec(`VACUUM INTO '${f.replace(/'/g,"''")}'`);}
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
  const url=new URL(req.url,'http://x'),p=url.pathname,m=req.method;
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
    if(!u||!eqBuf(calc,u.hash)) return send(res,401,{}); // password gate FIRST — TOTP failures only count with a valid password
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
          return send(res,401,{})
        }
        setKv('last_totp_step',step);totpFails.delete(u.name); // record accepted step (replay guard); reset lockout
      }
    }
    const t=crypto.randomBytes(32).toString('hex'),ad=u.role==='admin';
    run('INSERT INTO sessions(token_hash,name,role,exp,abs_exp,created_at,last_seen) VALUES(?,?,?,?,?,?,?)',sha(t),u.name,u.role,ad?now+7*864e5:null,ad?now+30*864e5:null,now,now);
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
  if(p==='/api/logout'&&m==='POST'){run('DELETE FROM sessions WHERE token_hash=?',sha(token));renewals.delete(user.id);return send(res,200,{},undefined,{'Set-Cookie':'sid=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict'+secure})}
  if(p==='/api/me') return send(res,200,{id:user.id,name:user.name,role:user.role}); // surrogate id only — never tokens
  if(p==='/api/state') return send(res,200,{settings:kv('settings',{}),prices:kv('prices',{}),zmark:kv('zmark',null),next:kv('seq_'+day(),0)+1});
  if(p==='/api/orderno'&&m==='POST'){const n=kv('seq_'+day(),0)+1;setKv('seq_'+day(),n);return send(res,200,{no:n})}
  if(p==='/api/orders'&&m==='POST'){if(!b.id||!b.createdAt)return send(res,400,{});run('INSERT OR IGNORE INTO orders VALUES(?,?,?)',String(b.id),String(b.createdAt),JSON.stringify(b));return send(res,200,{})}
  if(p==='/api/import'&&m==='POST'){if(!admin)return send(res,403,{});let added=0;for(const o of b.orders||[])if(o&&o.id&&o.createdAt&&o.totals)added+=Number(run('INSERT OR IGNORE INTO orders VALUES(?,?,?)',String(o.id),String(o.createdAt),JSON.stringify(o)).changes);if(b.zmark&&b.zmark>(kv('zmark','')||''))setKv('zmark',b.zmark);return send(res,200,{added})}
  if(p==='/api/orders'){const s=url.searchParams;return send(res,200,q('SELECT json FROM orders WHERE createdAt>=? AND createdAt<=? ORDER BY createdAt DESC',s.get('since')||'',s.get('until')||'9999').map(r=>JSON.parse(r.json)))}
  if(p==='/api/zmark'&&m==='POST'){setKv('zmark',b.v||null);return send(res,200,{})}
  if((p==='/api/settings'||p==='/api/prices')&&m==='POST'){if(!admin)return send(res,403,{});const k=p.slice(5);setKv(k,k==='settings'?{...kv(k,{}),...b}:b);return send(res,200,{})}
  if(p==='/api/expenses'&&m==='POST'){
    const h=Math.round(Number(b.amount)*100);
    if(!(h>0)||!/^\d{4}-\d{2}-\d{2}$/.test(b.date)) return send(res,400,{});
    run('INSERT INTO expenses(date,category,halalas,note,user) VALUES(?,?,?,?,?)',b.date,String(b.category),h,String(b.note||''),user.name);return send(res,200,{})}
  if(p==='/api/expenses') return send(res,200,q('SELECT * FROM expenses WHERE deleted IS NULL AND date LIKE ? ORDER BY date DESC,id DESC',(url.searchParams.get('month')||day().slice(0,7))+'%'));
  if(p==='/api/expenses/delete'&&m==='POST'){if(!admin)return send(res,403,{});run('UPDATE expenses SET deleted=? WHERE id=?',user.name+' '+new Date().toISOString(),Number(b.id));return send(res,200,{})}
  send(res,404,{});
}catch(e){console.error(e);if(!res.headersSent)send(res,500,{})}}).listen(process.env.PORT||3000,process.env.HOST||'127.0.0.1',function(){console.log('Jassar cashier running on port '+this.address().port)});