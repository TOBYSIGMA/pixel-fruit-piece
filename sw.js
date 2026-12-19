// Pixel Fruit Piece • PWA protocol 1. Cloud API and admin.html always bypass this cache.
const types={'index.html':/text\/html/i,'manifest.webmanifest':/(manifest\+json|application\/json|octet-stream)/i,'sw.js':/javascript/i,
 ...Object.fromEntries(['favicon','icon-192','icon-512','icon-maskable','apple-touch-icon'].map(n=>[n+'.png',/image\/png/i]))};
const releaseFiles=Object.keys(types);
function checked(m){
 const good=s=>typeof s==='string'&&s.trim().length>0&&s.length<=1500;
 if(!m||!good(m.version)||!/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(m.version)||
 !good(m.build)||!/^\d{8,16}$/.test(m.build)||!/^\d{4}-\d\d-\d\d$/.test(m.date)||!Number.isFinite(Date.parse(m.date))||
 m.compatibility?.protocol!==1||m.compatibility.minSave!==3||!Number.isInteger(m.saveSchema)||m.saveSchema<7||
 !['vi','en'].every(l=>['new','balance','fixes'].every(k=>good(m.notes?.[l]?.[k])))||
 !Array.isArray(m.resources)||m.resources.length!==releaseFiles.length||
 !releaseFiles.every(f=>m.resources.some(a=>a?.path===f&&/^[a-f0-9]{64}$/.test(a.sha256)&&Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<60000000)))throw Error('manifest');
 return m
}
function newer(a,b){
 const x=a.version.split('.'),y=b.version.split('.');
 for(let i=0;i<3;i++)if(+x[i]!==+y[i])return +x[i]>+y[i]&&BigInt(a.build)>BigInt(b.build);
 return false
}
async function readRelease(base,signal){
 const r=await fetch(new URL('version.json?check='+Date.now(),base),{signal,cache:'no-store',redirect:'error'});
 if(!r.ok||!r.headers.get('Content-Type')?.includes('json'))throw Error('manifest');
 return checked(await r.json())
}
// Protocol 1. The worker is stable across game releases. Never force a waiting worker.
const base=self.registration.scope, prefix='pfp-v1:'+base, meta=prefix+'meta', pointer=base+'__current';
const bucket=id=>prefix+'build-'+id;
async function statusOf(){
 const r=await (await caches.open(meta)).match(pointer);
 return r?await r.json():{}
}
async function setStatus(state){
 await (await caches.open(meta)).put(pointer,Response.json(state))
}
async function verify(file,r){
 if(!r||r.status!==200||r.redirected||!types[file.path].test(r.headers.get('Content-Type')||''))throw Error('resource '+file.path);
 const buf=await r.clone().arrayBuffer();
 if(buf.byteLength!==file.bytes)throw Error('size '+file.path);
 const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buf)),x=>x.toString(16).padStart(2,'0')).join('');
 if(sha!==file.sha256)throw Error('digest '+file.path);
 if(file.path==='manifest.webmanifest'){
  const manifest=await r.clone().json();
  if(!['id','start_url','scope'].every(k=>manifest[k]==='./'))throw Error('scope')
 }
}
async function embedded(m,c){
 const html=await (await c.match(base+'index.html')).text();
 if(!html.includes('content="pfp-'+m.build+'"')||!html.includes('/*release*/'+JSON.stringify({version:m.version,build:m.build,date:m.date,saveSchema:m.saveSchema,compatibility:m.compatibility,notes:m.notes})+'/*end*/'))throw Error('build')
}
async function complete(id,recheck=false){
 if(!id)return null;
 const c=await caches.open(bucket(id)),doc=await c.match(base+'version.json');
 if(!doc)return null;
 const m=checked(await doc.json());
 if(id!==m.build)return null;
 for(const a of m.resources){
  const r=await c.match(base+a.path);
  if(!r)return null;
  if(recheck)await verify(a,r)
 }
 return m
}
async function clearUnused(s){
 for(const k of await caches.keys())if(k.startsWith(prefix+'build-')&&![s.live,s.prior,s.staged].some(id=>bucket(id)===k))await caches.delete(k)
}
async function stage(m,report=()=>{}){
 const s=await statusOf(),old=await complete(s.live);
 if(old&&!newer(m,old))throw Error('version');
 if(m.build===s.live&&old)throw Error('build');
 const c=await caches.open(bucket(m.build));
 let count=0;
 for(const file of m.resources){
  let r=await c.match(base+file.path);
  if(r)try{await verify(file,r)}catch{r=null}
  if(!r){
   r=await fetch(base+file.path+'?release='+m.build,{cache:'no-store',redirect:'error'});
   await verify(file,r);
   await c.put(base+file.path,r)
  }
  report(++count,m.resources.length)
 }
 await embedded(m,c);
 await c.put(base+'version.json',Response.json(m));
 if(!await complete(m.build,true))throw Error('incomplete');
 if(!old)await setStatus({live:m.build,prior:s.prior});
 else await setStatus({...s,staged:m.build,trial:null});
}
let queue=Promise.resolve();
function serial(fn){const result=queue.then(fn,fn);queue=result.catch(()=>{});return result}
self.addEventListener('install',event=>event.waitUntil(serial(async()=>{
 const s=await statusOf();
 if(!await complete(s.live))await stage(await readRelease(base))
})));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
async function solo(){
 const list=await clients.matchAll({type:'window',includeUncontrolled:true});
 if(list.filter(c=>c.url.startsWith(base)).length>1)throw Error('tabs')
}
self.addEventListener('message',e=>{
 if(!e.source?.url.startsWith(base)||!e.ports[0])return;
 const port=e.ports[0],{op,id,token}=e.data;
 e.waitUntil(serial(async()=>{
  const s=await statusOf();
  if(op==='status')return {live:s.live,ready:!!await complete(s.live),staged:s.staged};
  if(op==='repair'){
   if(!await complete(s.live)){
    const m=await readRelease(base);
    if(m.build!==id||s.live&&s.live!==id)throw Error('version');
    await stage(m)
   }
   return true
  }
  if(op==='stage'){
   const m=await readRelease(base);
   if(m.build!==id)throw Error('version');
   if(!await complete(s.live))throw Error('incomplete');
   await stage(m,(done,total)=>port.postMessage({done,total}));return true
  }
  if(op==='trial'){
   await solo();
   if(!await complete(s.live)||s.staged!==id||!await complete(id,true))throw Error('incomplete');
   const key=crypto.randomUUID();
   await setStatus({...s,trial:key});return key
  }
  if(op==='confirm'){
   await solo();
   if(!token||token!==s.trial||id!==s.staged||!await complete(id))throw Error('trial');
   const next={live:id,prior:s.live};
   await setStatus(next);await clearUnused(next).catch(()=>{});return true
  }
  if(op==='healthy'&&id===s.live&&await complete(id))await clearUnused(s);
  return true
 }).then(value=>port.postMessage({value}),err=>port.postMessage({error:String(err.message)})))
});
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);
 if(e.request.method!=='GET'||!u.href.startsWith(base))return;
 const path=u.pathname.slice(new URL(base).pathname.length)||'index.html';
 if(!releaseFiles.includes(path)||path==='sw.js')return;
 e.respondWith((async()=>{
  const s=await statusOf(),trial=path==='index.html'&&s.trial&&u.searchParams.get('pfpTrial')===s.trial;
  for(const id of [trial?s.staged:null,s.live,s.prior]){
   if(!id)continue;
   const r=await (await caches.open(bucket(id))).match(base+path);
   if(r)return r
  }
  return fetch(e.request)
 })().catch(()=>fetch(e.request)).catch(()=>new Response('Pixel Fruit Piece • Cần mạng để tải lại trò chơi. Vui lòng kết nối và mở lại.',{status:503,headers:{'Content-Type':'text/plain;charset=utf-8'}})))
});
