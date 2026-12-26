/* server/sync.js — Phase 2: replaces localStorage persistence with the shared server (cart stays per device).
 * H2 fixes: a 401 from background polling now bounces the page (clearing the SERVER caches but KEEPING the
 * offline queue), a 400 on order upload quarantines instead of head-of-line blocking the whole queue, and the
 * queue is tagged with its issuing cashier so a different logged-in cashier must confirm before their orders
 * upload under the wrong name. Pure policy helpers live at the top and are exported for node tests (module
 * guard below — browser never sees `module`); the browser bootstrap keeps its original shape. All logic stays
 * in this external file: CSP is enforced (script-src 'self'), no inline script/style may be reintroduced. */
(function(){
/* ---- pure policy helpers: no DOM/XHR/localStorage access; exported for tests/phase2.test.js ---- */
var SRV_CACHE_KEYS=['jc_srv_orders','jc_srv_state']; // server-derived caches cleared on 401; jc_queue (offline work) is NEVER cleared
var QUEUE_ERR_CAP=100; // quarantine bound — newest kept, so a poison order cannot grow localStorage without limit
function decideUpload(status){ // 401 -> bounce to login; 400 -> quarantine (H2: no head-of-line blocking); 2xx -> ok; anything else -> retry next tick
  if(status===401)return 'reauth';
  if(status===400)return 'quarantine';
  return status>=200&&status<300?'ok':'retry';
}
function quarantinePush(list,o,cap){var a=list.concat([o]);return a.length>cap?a.slice(a.length-cap):a}
if(typeof module!=='undefined'&&module.exports){module.exports={SRV_CACHE_KEYS:SRV_CACHE_KEYS,QUEUE_ERR_CAP:QUEUE_ERR_CAP,decideUpload:decideUpload,quarantinePush:quarantinePush};return}
/* ---- browser bootstrap ---- */
var me=null; // session identity (name/role) — fetched once at load; null when unknown (owner check degrades gracefully)
try{var xm0=new XMLHttpRequest();xm0.open('GET','/api/me',false);xm0.send();if(xm0.status===200)me=JSON.parse(xm0.responseText)}catch(e){}
function api(url,body){
  var x=new XMLHttpRequest(); x.open(body===undefined?'GET':'POST',url,false);
  if(body!==undefined)x.setRequestHeader('Content-Type','application/json');
  try{x.send(body===undefined?null:JSON.stringify(body))}catch(e){x={status:0}}
  if(x.status===401){on401();throw new Error('login')}
  if(x.status!==200){alert(x.status===403?'هذي الصلاحية للمدير فقط':'تعذر الاتصال بالسيرفر، لم يتم الحفظ');throw new Error('api '+x.status)}
  return JSON.parse(x.responseText);
}
var S=JC.store,base=S.getSettings;
function load(k,d){try{return JSON.parse(localStorage.getItem(k))||d}catch(e){return d}}
function save(k,v){localStorage.setItem(k,JSON.stringify(v))}
/* H2: session dead/revoked — clear the SERVER caches (a revoked tablet must not keep serving stale orders/
 * settings out of localStorage), KEEP the offline queue (+ its owner tag), bounce to login. The service worker
 * may still serve the cached shell while offline; this is the online 401 path that ends silent cached fallback. */
function on401(){
  try{for(var i=0;i<SRV_CACHE_KEYS.length;i++)localStorage.removeItem(SRV_CACHE_KEYS[i])}catch(e){}
  if(location.pathname!=='/login')location.href='/login';
}
var cache=load('jc_srv_state',null),busy=false,holdFlush=false; // holdFlush: cashier declined the cross-cashier confirm; resets on page load
function refresh(){cache=api('/api/state');save('jc_srv_state',cache)}
if(navigator.onLine){try{var x=new XMLHttpRequest();x.open('GET','/api/state',false);x.send();if(x.status===200){cache=JSON.parse(x.responseText);save('jc_srv_state',cache)}else if(x.status===401)on401()}catch(e){}}
cache=cache||{settings:{},prices:{},zmark:null,next:1};
var dev=load('jc_dev',null);if(!dev){dev=Math.random().toString(36).slice(2,4).toUpperCase();save('jc_dev',dev)}
function queue(){return load('jc_queue',[])}
var badge=document.createElement('div');badge.style.cssText='position:fixed;top:4px;left:50%;transform:translateX(-50%);z-index:999;pointer-events:none;background:#a33;color:#fff;padding:6px 10px;border-radius:8px;display:none';document.body.appendChild(badge);
function show(){var n=queue().length,err=load('jc_queue_err',[]).length,off=!navigator.onLine;
  badge.style.display=n||off?'block':'none';
  badge.textContent=(off?'بدون إنترنت':(holdFlush&&n?'بانتظار تأكيد الكاشير':'بانتظار الإرسال'))+' · طلبات غير مرفوعة: '+n+(err?' · مرفوضة: '+err:'')}
function quarantine(o){try{save('jc_queue_err',quarantinePush(load('jc_queue_err',[]),o,QUEUE_ERR_CAP))}catch(e){}}
async function flush(){
  if(busy)return;busy=true;
  try{var q=queue();
    // H2 (misattribution): orders queued by cashier A would upload under cashier B's session. The queue is tagged
    // with its issuing cashier; a different logged-in cashier must confirm before the batch uploads.
    if(q.length&&me){var own=load('jc_queue_owner',null);
      if(own&&own!==me.name&&!holdFlush){
        if(!confirm('طلبات مسجلة باسم «'+own+'» وأنت مسجل باسم «'+me.name+'» — ترفعها باسمك؟')){holdFlush=true;busy=false;show();return}}}
    for(var i=0;i<q.length;i++){
      var r=await fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(q[i])});
      var d=decideUpload(r.status);
      if(d==='reauth'){on401();return}
      if(d==='quarantine'){quarantine(q[i]);var bad=q[i].id;save('jc_queue',queue().filter(function(o){return o.id!==bad}));continue} // H2: skip the poison order, keep the queue moving
      if(d!=='ok')break; // 5xx/network: keep the queue for the next tick
      var id=q[i].id;save('jc_queue',queue().filter(function(o){return o.id!==id}))}
    if(!queue().length){try{localStorage.removeItem('jc_queue_owner')}catch(e){}}
    var st=await fetch('/api/state');
    if(st.status===401){on401();return}
    if(st.ok){cache=await st.json();save('jc_srv_state',cache)}
  }catch(e){}
  busy=false;show();
}
S.getSettings=function(){return Object.assign({},base(),cache.settings)};
S.saveSettings=function(p){api('/api/settings',p);refresh();return S.getSettings()};
function localNo(){var d=new Date().toLocaleDateString('en-CA'),c=load('jc_off',{});return{d:d,n:(c.d===d?c.n:0)+1}}
S.peekOrderNo=function(){return navigator.onLine?cache.next:dev+'-'+localNo().n};
S.nextOrderNo=function(){
  if(navigator.onLine){try{var x=new XMLHttpRequest();x.open('POST','/api/orderno',false);x.setRequestHeader('Content-Type','application/json');x.send('{}');
    if(x.status===200){var n=JSON.parse(x.responseText).no;cache.next=n+1;return n}
    if(x.status===401)on401() // H2: bounce (caches cleared); the local number keeps the till coherent while the page navigates
  }catch(e){}}
  var c=localNo();save('jc_off',c);return dev+'-'+c.n};
S.addOrder=function(o){var q=queue();if(!q.length&&me)save('jc_queue_owner',me.name);q.push(o);save('jc_queue',q);show();flush()}; // tag queue with issuing cashier (H2)
S.getOrders=function(o){o=o||{};var all=load('jc_srv_orders',[]);
  if(navigator.onLine){try{var x=new XMLHttpRequest();x.open('GET','/api/orders',false);x.send();
    if(x.status===200){all=JSON.parse(x.responseText);try{save('jc_srv_orders',all.slice(0,500))}catch(e){}}
    else if(x.status===401){on401();all=[]} // H2: no silent cached fallback — revoked tablets must not keep serving stale orders
  }catch(e){}}
  var ids={};all.forEach(function(r){ids[r.id]=1});
  var a=all.concat(queue().filter(function(r){return !ids[r.id]})).filter(function(r){return(!o.since||r.createdAt>=o.since)&&(!o.until||r.createdAt<=o.until)});
  a.sort(function(p,n){return p.createdAt<n.createdAt?1:-1});if(o.desc===false)a.reverse();return o.limit>0?a.slice(0,o.limit):a};
S.getOrder=function(id){return S.getOrders().find(function(o){return o.id===id})||null};
S.getZMark=function(){return cache.zmark};
S.setZMark=function(v){if(queue().length){alert('انتظر رفع الطلبات قبل إقفال الوردية');throw new Error('queue')}api('/api/zmark',{v:v});refresh();return v};
var prices=cache.prices;
JC.DATA.ITEMS.forEach(function(it){var p=prices[it.id];if(!p)return;if(it.variants)it.variants.forEach(function(v,i){v.price=p[i]});else it.price=p[0]});
/* Admin-added custom menu (kv 'menu' via /api/state): merge categories first (catCard renders a
 * text-only card for categories without artwork), then items. Built-ins win on id collision —
 * server-generated cx-/cat- prefixes make collisions impossible in practice. Applied on page
 * refresh, same posture as the price overrides above; offline cache carries the menu too. */
var menu=(cache.menu&&Array.isArray(cache.menu.items)&&Array.isArray(cache.menu.cats))?cache.menu:{items:[],cats:[]};
menu.cats.forEach(function(c){if(c&&typeof c.id==='string'&&typeof c.name==='string'&&!JC.DATA.CATEGORIES.some(function(x){return x.id===c.id}))JC.DATA.CATEGORIES.push({id:c.id,name:c.name})});
menu.items.forEach(function(it){if(it&&typeof it.id==='string'&&typeof it.name==='string'&&typeof it.cat==='string'&&!JC.DATA.ITEMS.some(function(x){return x.id===it.id}))JC.DATA.ITEMS.push(it)});
var b=document.createElement('a');b.className='rail-btn';b.href='/manage';b.title='المصروفات والإدارة';b.textContent='﷼';
var out=document.getElementById('railLogout');out.parentNode.insertBefore(b,out);
out.addEventListener('click',function(){if(queue().length)return alert('فيه طلبات ما انرفعت، لا تسجل خروج الحين');api('/api/logout',{});location.href='/login'});
function tick(){flush().then(function(){var e=document.getElementById('ordernumNo');if(e)e.textContent='#'+String(S.peekOrderNo()).padStart(4,'0')});show()}
window.addEventListener('online',tick);window.addEventListener('offline',tick);setInterval(tick,10000);tick();
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js');
})();