const CACHE='exxo-v4',SHELL=['/','/manifest.webmanifest'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);if(u.origin!==location.origin&&u.hostname!=='tile.openstreetmap.org')return;e.respondWith(fetch(r).then(response=>{const copy=response.clone();caches.open(CACHE).then(c=>c.put(r,copy));return response}).catch(()=>caches.match(r).then(hit=>hit||caches.match('/'))));});
self.addEventListener('push',e=>{
  let data={};
  try{data=e.data?.json()||{}}catch{data={title:'EXXO',body:e.data?.text()||''}}
  e.waitUntil(self.registration.showNotification(data.title||'EXXO',{
    body:data.body||'',
    data:{href:data.href||'/'},
  }));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  const href=e.notification.data?.href||'/';
  e.waitUntil(self.clients.matchAll({type:'window'}).then(list=>{
    for(const c of list) if('focus' in c) return c.focus();
    if(self.clients.openWindow) return self.clients.openWindow(href);
  }));
});
