const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {DatabaseSync}=require('node:sqlite');
const ROOT=path.join(__dirname,'..'),DATA=process.env.DATA_DIR||path.join(ROOT,'data');
fs.mkdirSync(path.join(DATA,'backups'),{recursive:true});
const db=new DatabaseSync(path.join(DATA,'jassar.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(name TEXT PRIMARY KEY,role TEXT,salt TEXT,hash TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,name TEXT,role TEXT,exp INTEGER);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,createdAt TEXT,json TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT);
CREATE TABLE IF NOT EXISTS expenses(id INTEGER PRIMARY KEY,date TEXT,category TEXT,halalas INTEGER,note TEXT,user TEXT,deleted TEXT)`);
const q=(s,...a)=>db.prepare(s).all(...a), run=(s,...a)=>db.prepare(s).run(...a);
const hash=(p,s)=>crypto.scryptSync(p,s,32).toString('hex');
for(const [name,role,pw] of [['admin','admin',process.env.ADMIN_PASSWORD],['cashier','cashier',process.env.CASHIER_PASSWORD]]){
  if(pw){ if(pw.length<8) throw new Error(name+': password must be 8+ characters');
    const s=crypto.randomBytes(16).toString('hex'); run('INSERT OR REPLACE INTO users VALUES(?,?,?,?)',name,role,s,hash(pw,s)); run('DELETE FROM sessions WHERE name=?',name); }
}
if(!q('SELECT 1 FROM users').length) throw new Error('First run: set ADMIN_PASSWORD and CASHIER_PASSWORD');
const day=()=>new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Riyadh'});
const kv=(k,d)=>{const r=q('SELECT v FROM kv WHERE k=?',k)[0];return r?JSON.parse(r.v):d};
const setKv=(k,v)=>run('INSERT OR REPLACE INTO kv VALUES(?,?)',k,JSON.stringify(v));
function backup(){const f=path.join(DATA,'backups',day()+'.db'); if(!fs.existsSync(f)) db.exec(`VACUUM INTO '${f.replace(/'/g,"''")}'`);}
backup(); setInterval(backup,3600e3);
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.webp':'image/webp','.png':'image/png','.woff2':'font/woff2'};
const fails={};
const send=(res,code,body,type='application/json',h={})=>{res.writeHead(code,{'Content-Type':type,'Cache-Control':'no-store',...h});res.end(type==='application/json'?JSON.stringify(body):body)};
const read=req=>new Promise((ok,no)=>{let b='';req.on('data',c=>{b+=c;if(b.length>1e6){req.destroy();no()}});req.on('end',()=>{try{ok(JSON.parse(b||'{}'))}catch(e){no(e)}})});
const file=(res,f)=>fs.readFile(f,(e,d)=>e?send(res,404,{}):send(res,200,d,TYPES[path.extname(f)]));
http.createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://x'),p=url.pathname,m=req.method;
  if(m!=='GET'&&!(req.headers['content-type']||'').startsWith('application/json')) return send(res,415,{});
  const token=/(?:^|; )sid=(\w+)/.exec(req.headers.cookie||'')?.[1];
  const user=token&&q('SELECT * FROM sessions WHERE token=? AND exp>?',token,Date.now())[0];
  const secure=req.headers['x-forwarded-proto']==='https'?'; Secure':'';
  if(p==='/login'&&m==='GET') return file(res,path.join(__dirname,'login.html'));
  if(p==='/api/login'&&m==='POST'){
    const b=await read(req),key=String(b.name),f=fails[key]||{n:0,until:0};
    if(f.until>Date.now()) return send(res,429,{});
    const u=q('SELECT * FROM users WHERE name=?',key)[0];
    if(!u||hash(String(b.password),u.salt)!==u.hash){f.n++;if(f.n>=5){f.until=Date.now()+300e3;f.n=0}fails[key]=f;return send(res,401,{})}
    delete fails[key]; const t=crypto.randomBytes(32).toString('hex');
    run('INSERT INTO sessions VALUES(?,?,?,?)',t,u.name,u.role,Date.now()+30*864e5);
    return send(res,200,{},undefined,{'Set-Cookie':`sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`});
  }
  if(!user) return p.startsWith('/api/')?send(res,401,{}):send(res,302,'','text/plain',{Location:'/login'});
  const admin=user.role==='admin';
  if(p==='/'||p==='/index.html'){const h=fs.readFileSync(path.join(ROOT,'index.html'),'utf8').replace(/(<script src="js\/store\.js"><\/script>)/,'$1<script src="server/sync.js"></script>');return send(res,200,h,TYPES['.html'])}
  if(p==='/manage') return file(res,path.join(__dirname,'manage.html'));
  if(p==='/sw.js'){const list=['/','/fonts.css','/server/sync.js'];for(const d of ['css','js','assets/img','assets/fonts'])for(const n of fs.readdirSync(path.join(ROOT,d)))list.push('/'+d+'/'+n);return send(res,200,fs.readFileSync(path.join(__dirname,'sw.js'),'utf8').replace('__FILES__',JSON.stringify(list)),TYPES['.js'])}
  if(p==='/server/sync.js') return file(res,path.join(__dirname,'sync.js'));
  if(/^\/(fonts\.css|(css|js|assets)\/[\w\-./]+)$/.test(p)&&!p.includes('..')) return file(res,path.join(ROOT,p));
  const b=m==='GET'?{}:await read(req);
  if(p==='/api/logout'&&m==='POST'){run('DELETE FROM sessions WHERE token=?',token);return send(res,200,{})}
  if(p==='/api/me') return send(res,200,{name:user.name,role:user.role});
  if(p==='/api/state') return send(res,200,{settings:kv('settings',{}),prices:kv('prices',{}),zmark:kv('zmark',null),next:kv('seq_'+day(),0)+1});
  if(p==='/api/orderno'&&m==='POST'){const n=kv('seq_'+day(),0)+1;setKv('seq_'+day(),n);return send(res,200,{no:n})}
  if(p==='/api/orders'&&m==='POST'){if(!b.id||!b.createdAt)return send(res,400,{});run('INSERT OR IGNORE INTO orders VALUES(?,?,?)',String(b.id),String(b.createdAt),JSON.stringify(b));return send(res,200,{})}
  if(p==='/api/import'&&m==='POST'){if(!admin)return send(res,403,{});let added=0;for(const o of b.orders||[])if(o&&o.id&&o.createdAt&&o.totals)added+=Number(run('INSERT OR IGNORE INTO orders VALUES(?,?,?)',String(o.id),String(o.createdAt),JSON.stringify(o)).changes);if(b.zmark&&b.zmark>(kv('zmark','')||''))setKv('zmark',b.zmark);return send(res,200,{added})}
  if(p==='/api/orders'){const s=url.searchParams;return send(res,200,q('SELECT json FROM orders WHERE createdAt>=? AND createdAt<=? ORDER BY createdAt DESC',s.get('since')||'',s.get('until')||'9999').map(r=>JSON.parse(r.json)))}
  if(p==='/api/zmark'&&m==='POST'){setKv('zmark',b.v||null);return send(res,200,{})}
  if((p==='/api/settings'||p==='/api/prices')&&m==='POST'){if(!admin)return send(res,403,{});const k=p.slice(5);setKv(k,k==='settings'?{...kv(k,{}),...b}:b);return send(res,200,{})}
  if(p==='/api/expenses'&&m==='POST'){
    const h=Math.round(Number(b.amount)*100);
    if(!(h>0)||!/^\d{4}-\d\d-\d\d$/.test(b.date)) return send(res,400,{});
    run('INSERT INTO expenses(date,category,halalas,note,user) VALUES(?,?,?,?,?)',b.date,String(b.category),h,String(b.note||''),user.name);return send(res,200,{})}
  if(p==='/api/expenses') return send(res,200,q('SELECT * FROM expenses WHERE deleted IS NULL AND date LIKE ? ORDER BY date DESC,id DESC',(url.searchParams.get('month')||day().slice(0,7))+'%'));
  if(p==='/api/expenses/delete'&&m==='POST'){if(!admin)return send(res,403,{});run('UPDATE expenses SET deleted=? WHERE id=?',user.name+' '+new Date().toISOString(),Number(b.id));return send(res,200,{})}
  send(res,404,{});
}catch(e){console.error(e);if(!res.headersSent)send(res,500,{})}}).listen(process.env.PORT||3000,process.env.HOST||'127.0.0.1',()=>console.log('Jassar cashier running'));
