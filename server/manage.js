/* server/manage.js — manage page logic (extracted verbatim from the inline <script>
 * in manage.html so the enforced CSP (script-src 'self') keeps working). */
const api=async(u,b)=>{const r=await fetch(u,b&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});if(r.status===401)location='/login';if(!r.ok){alert('لم يتم الحفظ');throw 0}return r.json()};
const today=new Date().toLocaleDateString('en-CA');d.value=today;m.value=today.slice(0,7);let admin;
const row=(tb,cells)=>{const tr=tb.insertRow();cells.forEach(x=>tr.insertCell().append(x))};
async function load(){
  const ex=await api('/api/expenses?month='+m.value),[y,mo]=m.value.split('-').map(Number);
  const os=await api('/api/orders?since='+new Date(y,mo-1,1).toISOString()+'&until='+new Date(new Date(y,mo,1)-1).toISOString());
  const sales=os.reduce((s,o)=>s+o.totals.gross,0),spent=ex.reduce((s,e)=>s+e.halalas,0)/100;
  sum.textContent=`المبيعات ${sales.toFixed(2)} − المصروفات ${spent.toFixed(2)} = الفرق ${(sales-spent).toFixed(2)} ريال`;
  t.innerHTML='';ex.forEach(e=>{const x=document.createElement('button');x.textContent='حذف';x.hidden=!admin;x.onclick=async()=>{if(confirm('حذف المصروف؟')){await api('/api/expenses/delete',{id:e.id});load()}};row(t,[e.date,e.category,(e.halalas/100).toFixed(2),e.note,e.user,x])});
}
f.onsubmit=async ev=>{ev.preventDefault();await api('/api/expenses',{date:d.value,category:c.value,amount:a.value,note:note.value});a.value=note.value='';load()};
m.onchange=load;
(async()=>{admin=(await api('/api/me')).role==='admin';load();if(!admin)return;adm.hidden=false;
  imp.onchange=async()=>{const x=JSON.parse(await imp.files[0].text());let n=0;for(let i=0;i<x.orders.length;i+=50)n+=(await api('/api/import',{orders:x.orders.slice(i,i+50),zmark:x.zmark})).added;alert('انضاف '+n+' طلب');load()};
  const saved=(await api('/api/state')).prices,inputs={};
  JC.DATA.ITEMS.filter(i=>!i.free).forEach(it=>{const box=document.createElement('span');inputs[it.id]=(it.variants||[it]).map((v,i)=>{const inp=document.createElement('input');inp.type='number';inp.step='0.01';inp.min='0';inp.className='p';inp.value=saved[it.id]?.[i]??v.price;box.append(v.label?' '+v.label+' ':'',inp);return inp});row(pr,[it.name,box])});
  save.onclick=async()=>{const o={};for(const k in inputs)o[k]=inputs[k].map(i=>Number(i.value));await api('/api/prices',o);alert('تم الحفظ، حدّث صفحة الكاشير')};
})();