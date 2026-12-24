/* replaces localStorage persistence with the shared server (cart stays per device) */
(function(){
function api(url,body){
  var x=new XMLHttpRequest(); x.open(body===undefined?'GET':'POST',url,false);
  if(body!==undefined)x.setRequestHeader('Content-Type','application/json');
  try{x.send(body===undefined?null:JSON.stringify(body))}catch(e){x={status:0}}
  if(x.status===401){location.href='/login';throw new Error('login')}
  if(x.status!==200){alert(x.status===403?'هذي الصلاحية للمدير فقط':'تعذر الاتصال بالسيرفر، لم يتم الحفظ');throw new Error('api '+x.status)}
  return JSON.parse(x.responseText);
}
var S=JC.store,base=S.getSettings;
function load(k,d){try{return JSON.parse(localStorage.getItem(k))||d}catch(e){return d}}
function save(k,v){localStorage.setItem(k,JSON.stringify(v))}
var cache=load('jc_srv_state',null),busy=false;
function refresh(){cache=api('/api/state');save('jc_srv_state',cache)}
if(navigator.onLine){try{var x=new XMLHttpRequest();x.open('GET','/api/state',false);x.send();if(x.status===200){cache=JSON.parse(x.responseText);save('jc_srv_state',cache)}else if(x.status===401)location.href='/login'}catch(e){}}
cache=cache||{settings:{},prices:{},zmark:null,next:1};
var dev=load('jc_dev',null);if(!dev){dev=Math.random().toString(36).slice(2,4).toUpperCase();save('jc_dev',dev)}
function queue(){return load('jc_queue',[])}
var badge=document.createElement('div');badge.style.cssText='position:fixed;top:4px;left:50%;transform:translateX(-50%);z-index:999;pointer-events:none;background:#a33;color:#fff;padding:6px 10px;border-radius:8px;display:none';document.body.appendChild(badge);
function show(){var n=queue().length,off=!navigator.onLine;badge.style.display=n||off?'block':'none';badge.textContent=(off?'بدون إنترنت':'بانتظار الإرسال')+' · طلبات غير مرفوعة: '+n}
async function flush(){
  if(busy)return;busy=true;
  try{var q=queue();for(var i=0;i<q.length;i++){
    var r=await fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(q[i])});
    if(r.status===401){location.href='/login';break}
    if(!r.ok)break;
    var id=q[i].id;save('jc_queue',queue().filter(function(o){return o.id!==id}))}
    var st=await fetch('/api/state');if(st.ok){cache=await st.json();save('jc_srv_state',cache)}
  }catch(e){}
  busy=false;show();
}
S.getSettings=function(){return Object.assign({},base(),cache.settings)};
S.saveSettings=function(p){api('/api/settings',p);refresh();return S.getSettings()};
function localNo(){var d=new Date().toLocaleDateString('en-CA'),c=load('jc_off',{});return{d:d,n:(c.d===d?c.n:0)+1}}
S.peekOrderNo=function(){return navigator.onLine?cache.next:dev+'-'+localNo().n};
S.nextOrderNo=function(){
  if(navigator.onLine){try{var x=new XMLHttpRequest();x.open('POST','/api/orderno',false);x.setRequestHeader('Content-Type','application/json');x.send('{}');if(x.status===200){var n=JSON.parse(x.responseText).no;cache.next=n+1;return n}}catch(e){}}
  var c=localNo();save('jc_off',c);return dev+'-'+c.n};
S.addOrder=function(o){var q=queue();q.push(o);save('jc_queue',q);show();flush()};
S.getOrders=function(o){o=o||{};var all=load('jc_srv_orders',[]);
  if(navigator.onLine){try{var x=new XMLHttpRequest();x.open('GET','/api/orders',false);x.send();if(x.status===200){all=JSON.parse(x.responseText);try{save('jc_srv_orders',all.slice(0,500))}catch(e){}}}catch(e){}}
  var ids={};all.forEach(function(r){ids[r.id]=1});
  var a=all.concat(queue().filter(function(r){return !ids[r.id]})).filter(function(r){return(!o.since||r.createdAt>=o.since)&&(!o.until||r.createdAt<=o.until)});
  a.sort(function(p,n){return p.createdAt<n.createdAt?1:-1});if(o.desc===false)a.reverse();return o.limit>0?a.slice(0,o.limit):a};
S.getOrder=function(id){return S.getOrders().find(function(o){return o.id===id})||null};
S.getZMark=function(){return cache.zmark};
S.setZMark=function(v){if(queue().length){alert('انتظر رفع الطلبات قبل إقفال الوردية');throw new Error('queue')}api('/api/zmark',{v:v});refresh();return v};
var prices=cache.prices;
JC.DATA.ITEMS.forEach(function(it){var p=prices[it.id];if(!p)return;if(it.variants)it.variants.forEach(function(v,i){v.price=p[i]});else it.price=p[0]});
var b=document.createElement('a');b.className='rail-btn';b.href='/manage';b.title='المصروفات والإدارة';b.textContent='﷼';
var out=document.getElementById('railLogout');out.parentNode.insertBefore(b,out);
out.addEventListener('click',function(){if(queue().length)return alert('فيه طلبات ما انرفعت، لا تسجل خروج الحين');api('/api/logout',{});location.href='/login'});
function tick(){flush().then(function(){var e=document.getElementById('ordernumNo');if(e)e.textContent='#'+String(S.peekOrderNo()).padStart(4,'0')});show()}
window.addEventListener('online',tick);window.addEventListener('offline',tick);setInterval(tick,10000);tick();
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js');
})();
