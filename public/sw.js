const CACHE='exxo-v6',MAPS='exxo-maps-v1',MAP_LIMIT=900,SHELL=['/','/manifest.webmanifest'];
// Ortofoto, tile-uri și fonturi de hartă: cache-first, ca harta și twin-ul să meargă fără semnal.
const MAP_HOSTS=['server.arcgisonline.com','fonts.openmaptiles.org'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE&&k!==MAPS).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
async function trimMaps(){const c=await caches.open(MAPS);const keys=await c.keys();if(keys.length<=MAP_LIMIT)return;await Promise.all(keys.slice(0,keys.length-MAP_LIMIT).map(k=>c.delete(k)));}
async function mapFirst(r){const c=await caches.open(MAPS);const hit=await c.match(r);if(hit)return hit;const response=await fetch(r);if(response.ok||response.type==='opaque'){await c.put(r,response.clone());trimMaps();}return response;}
self.addEventListener('fetch',e=>{const r=e.request;if(r.method!=='GET')return;const u=new URL(r.url);
if(MAP_HOSTS.includes(u.hostname)){e.respondWith(mapFirst(r).catch(()=>caches.match(r).then(hit=>hit||Response.error())));return;}
if(u.origin!==location.origin)return;
// API-ul, fișierele și fișele publice nu se cache-uiesc; un PDF eșuat nu trebuie
// să se transforme în pagina aplicației (asta trimitea utilizatorul „înapoi în meniu”).
if(/^\/(api|files|p)\//.test(u.pathname))return;
e.respondWith(fetch(r).then(response=>{if(response.ok){const copy=response.clone();caches.open(CACHE).then(c=>c.put(r,copy));}return response}).catch(()=>caches.match(r).then(hit=>hit||(r.mode==='navigate'?caches.match('/'):Response.error()))));});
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
