const FILES=__FILES__;
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open('jc').then(c=>c.addAll(FILES)))});
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin||!FILES.includes(u.pathname))return;
  e.respondWith(fetch(e.request).then(r=>{if(r.ok&&!r.redirected){const c=r.clone();caches.open('jc').then(x=>x.put(u.pathname,c))}return r}).catch(()=>caches.match(u.pathname)))});
