// Scoped to /rehearsal/. Never cache authenticated sessions, transcripts or call links.
const cacheName='kiki-rehearsal-v1';
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(cacheName);
  const r=await fetch('./turns.json',{cache:'reload'});
  if(!r.ok) throw Error('Missing prompts');
  const turns=await r.json();
  await cache.addAll(['./index.html','./turns.json',...Object.keys(turns).map(id=>'./audio/'+id+'.m4a')]);
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET' || !url.href.startsWith(self.registration.scope)) return;
  const path=url.pathname===new URL(self.registration.scope).pathname?'./index.html':url.href;
  event.respondWith((async()=>{
    const cache=await caches.open(cacheName);
    const stored=await cache.match(path);
    if(!stored) return fetch(event.request);
    const range=event.request.headers.get('Range');
    if(!range || !url.pathname.endsWith('.m4a')) return stored;
    const match=/^bytes=(\d+)-(\d*)$/.exec(range);
    if(!match) return stored;
    const data=await stored.arrayBuffer();
    const start=Number(match[1]),end=match[2]?Math.min(Number(match[2]),data.byteLength-1):data.byteLength-1;
    if(start>end) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+data.byteLength}});
    return new Response(data.slice(start,end+1),{status:206,headers:{
      'Content-Type':'audio/mp4','Accept-Ranges':'bytes','Content-Length':String(end-start+1),
      'Content-Range':'bytes '+start+'-'+end+'/'+data.byteLength,
    }});
  })());
});
