import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {root,runtime,uid,now,digest,validId,mask} from './env.mjs';
import {pipeline} from 'node:stream/promises';
import {uploadSource} from './uploads.mjs';
import {requireDirectory} from './spaces.mjs';

export const adminPort=13446;
export const adminUrl='http://127.0.0.1:'+adminPort+'/';
const lifetime=2*60*60*1000;
const validTicket=t=>typeof t==='string'&&/^[a-f0-9]{64}$/.test(t);
function approvalDir(base){
  const dir=path.join(requireDirectory(base),'admin-approvals');
  fs.mkdirSync(dir,{recursive:true});
  return requireDirectory(dir);
}
// The local manager signs off only on its own launch. HTTP alone cannot do this.
export async function createAdminLaunch(base=runtime,url=adminUrl){
  const response=await fetch(url+'request',{method:'POST',headers:{Origin:new URL(url).origin,
    'Content-Type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(3000)});
  check(response.ok);
  const {ticket}=await response.json();
  check(validTicket(ticket));
  fs.writeFileSync(path.join(approvalDir(base),digest(ticket)+'.launch'),'',{flag:'wx',mode:0o600});
  return url+'#launch='+ticket;
}
function check(ok,status=403){if(!ok)throw Object.assign(Error('Denied'),{status})}
const active=s=>['waiting','starting','running','stopping'].includes(s.status);
const filesOf=m=>(m.files?.length??0)+(m.image?1:0);
const metadata=f=>({id:f.id,name:f.name,mime:f.mime,size:f.size});
function detail(s){
  return {id:s.id,status:s.status,title:s.title,provider:s.provider,model:s.model,effort:s.effort,updated:s.updated,problem:mask(s.problem),
    messages:s.messages.map(m=>({
      type:m.type,at:m.at,status:m.status,model:m.model,effort:m.effort,imageEngine:m.imageEngine,flow:m.flow,
      text:m.type==='command'?'临时环境测试':mask(m.text),error:mask(m.imageError||m.fileError),
      image:m.image&&metadata(m.image),files:m.files?.map(metadata),
      attachments:m.attachments?.map(f=>({...metadata(f),image:f.image&&metadata(f.image)}))
    }))};
}
function catalogue(bridge,auth,connected,query){
  const accounts=auth.accounts().filter(a=>validId(a.id)).map(({id,name})=>({id,name,devices:[],online:false,count:0,active:0,images:0,files:0,updated:0}));
  const owners=new Map(accounts.map(a=>[a.id,a]));
  for(const d of auth.list('devices')){
    const a=owners.get(d.account);if(!a)continue;
    const online=connected.has(d.id);a.online||=online;
    a.devices.push({name:d.name,kind:d.kind,online});
  }
  const sessions=[];
  for(const s of bridge.sessions.values()){
    const a=owners.get(s.owner);if(!a)continue;
    const images=s.messages.filter(m=>m.image).length;
    const files=s.messages.reduce((n,m)=>n+filesOf(m),0);
    a.runs=(a.runs||0)+(s.requests?.length||0);
    a.failed=(a.failed||0)+Number(s.status==='failed');
    a.bytes=(a.bytes||0)+s.messages.reduce((total,m)=>total+(m.image?.size||0)+[...m.files??[],...m.attachments??[]].reduce((n,f)=>n+(f.size||0),0),0);
    a.count++;a.active+=Number(active(s));a.updated=Math.max(a.updated,s.updated);
    a.images+=images;a.files+=files;
    if(query&&![s.title,a.name].some(v=>v.toLowerCase().includes(query))&&!s.messages.some(m=>
       (m.type!=='command'&&m.text?.toLowerCase().includes(query))||
       [...m.files??[],...m.attachments??[],m.image].some(f=>f?.name.toLowerCase().includes(query))))continue;
    sessions.push({id:s.id,owner:a.id,title:s.title,status:s.status,updated:s.updated,files,active:active(s)});
  }
  sessions.sort((a,b)=>Number(b.active)-Number(a.active)||b.updated-a.updated);
  return {accounts,sessions};
}
export function createAdmin({bridge,auth,connected=()=>new Set(),base=runtime}){
  const dir=approvalDir(base),pending=new Map(),sessions=new Map();
  const assets=new Map([['/','admin/index.html','text/html'],['/admin.css','admin/admin.css','text/css'],
    ['/admin.js','admin/admin.js','text/javascript'],['/mark.svg','web/mark.svg','image/svg+xml']]
    .map(([url,name,type])=>[url,{data:fs.readFileSync(path.join(root,name)),type}]));
  const audit=(admin,action,session,file,change)=>fs.appendFileSync(path.join(base,'admin-audit.jsonl'),
    JSON.stringify({at:new Date().toISOString(),viewer:admin.viewer,action,owner:session?.owner,session:session?.id,file,...change})+'\n',{mode:0o600});
  function purge(){
    for(const [key,expires] of pending)if(expires<=now())pending.delete(key);
    for(const [key,p] of sessions)if(p.expires<=now())sessions.delete(key);
    for(const name of fs.readdirSync(dir)){
      if(!/^(?:[a-f0-9]{64}\.launch|[A-F0-9]{10}\.(pending|approved))$/.test(name))continue;
      const file=path.join(dir,name);
      try{if(fs.lstatSync(file).mtimeMs<now()-180000)fs.unlinkSync(file)}catch{}
    }
  }
  const server=http.createServer(async(req,res)=>{
    const host='127.0.0.1:'+req.socket.localPort,origin='http://'+host;
    const url=req.url,get=req.method==='GET';
    const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data))};
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try{
      check(req.socket.localAddress==='127.0.0.1'&&req.socket.remoteAddress==='127.0.0.1'&&req.headers.host===host);
      check(!req.headers.origin||req.headers.origin===origin);
      if(get&&assets.has(url)){
        const asset=assets.get(url);res.writeHead(200,{'Content-Type':asset.type+'; charset=utf-8'});return res.end(asset.data);
      }
      check(get||req.method==='POST'&&req.headers.origin===origin&&req.headers['content-type']==='application/json');
      let body;
      if(!get){
        let raw='';req.setEncoding('utf8');
        for await(const chunk of req){raw+=chunk;check(raw.length<=2048,413)}
        try{body=JSON.parse(raw)}catch{check(false,400)}
      }
      if(!get&&url==='/request'){
        purge();check(pending.size<24,429);
        const ticket=uid()+uid();
        pending.set(digest(ticket),now()+60000);
        return json({ticket});
      }
      if(!get&&url==='/launch'){
        check(validTicket(body?.ticket),401);
        const id=digest(body.ticket),proof=path.join(dir,id+'.launch');
        check(pending.get(id)>now()&&fs.lstatSync(proof,{throwIfNoEntry:false})?.isFile(),401);
        fs.unlinkSync(proof);pending.delete(id);
        const token=uid()+uid(),admin={viewer:uid(),expires:now()+lifetime};
        audit(admin,'login');sessions.set(digest(token),admin);
        return json({token,expires:admin.expires});
      }
      const header=req.headers.authorization??'';
      check(/^Bearer [a-f0-9]{64}$/.test(header),401);
      const key=digest(header.slice(7));
      const admin=sessions.get(key);
      check(admin&&admin.expires>now(),401);
      if(get&&url==='/verify')return json({expires:admin.expires});
      if(!get&&url==='/logout'){sessions.delete(key);audit(admin,'logout');return json({ok:true})}
      const requestRef=d=>digest(admin.viewer+':pair:'+d.id).slice(0,32);
      if(!get&&url==='/pairing'){
        check(body&&Object.keys(body).length===2&&validId(body.request)&&['approve','decline'].includes(body.action),400);
        const item=auth.list('pending').find(d=>requestRef(d)===body.request);
        check(item,409);
        // The web approval action only grants a fresh, empty account. Existing
        // account access requires the local manager's separate confirmation.
        let owner;
        if(body.action==='approve')owner=auth.approve(item.id);
        else check(auth.decline(item.id),409);
        audit(admin,'pair-'+body.action,null,null,{kind:item.kind,owner,request:body.request});
        return json({ok:true});
      }
      if(!get&&url==='/flow-mode'){
        check(body&&Object.keys(body).length===1&&Object.hasOwn(body,'mode'),400);
        bridge.setFlowMode(body.mode);
        audit(admin,'flow-mode',null,null,{mode:body.mode});
        return json({providers:bridge.providers()});
      }
      if(!get&&url==='/image-engine'){
        check(body&&Object.keys(body).length===1&&Object.hasOwn(body,'engine'),400);
        bridge.setImageEngine(body.engine);
        audit(admin,'image-engine',null,null,{engine:body.engine});
        return json({providers:bridge.providers()});
      }
      if(!get&&url==='/limits'){
        check(auth.accounts().some(a=>a.id===body?.owner),400);
        bridge.configure(body.owner,body.max,body.disabled);
        audit(admin,'limits',null,null,{owner:body.owner,max:body.max,disabled:body.disabled});
        return json({ok:true});
      }
      if(!get&&url==='/providers'){
        check(body&&Object.keys(body).length===2&&Object.hasOwn(body,'id')&&typeof body.enabled==='boolean',400);
        bridge.setProvider(body.id,body.enabled);
        audit(admin,'provider',null,null,{provider:body.id,enabled:body.enabled});
        return json({providers:bridge.providers()});
      }
      if(!get&&url==='/index'){
        check(typeof body?.q==='string'&&body.q.length<=120,400);
        const q=body.q.trim().toLowerCase();
        if(admin.query!==q){audit(admin,q?'search':'list');admin.query=q}
        const result=catalogue(bridge,auth,connected(),q);
        result.pairings=auth.list('pending').map(d=>({
          request:requestRef(d),name:d.name,ip:d.ip,kind:d.kind,created:d.created,expires:d.expires
        }));
        for(const a of result.accounts)a.limit=bridge.limit(a.id);
        result.health=bridge.health;
        result.providers=bridge.providers();
        result.imageUsage=bridge.imageUsage();
        const tag=digest(JSON.stringify(result));
        return json(body.tag===tag?{tag}:{...result,tag});
      }
      const route=get&&/^\/sessions\/([a-f0-9]{32})(?:\/(images|files|uploads)\/([a-f0-9]{32})(\/download)?)?$/.exec(url);
      check(route,404);
      const [,id,kind,fileId,download]=route;
      const session=bridge.sessions.get(id);
      check(session&&validId(session.owner),404);
      const workspace=auth.resolve(session.owner);
      if(!kind){
        if(admin.last!==id||now()-admin.viewAt>300000||req.headers['x-view']==='open'){
          audit(admin,'view',session);admin.last=id;admin.viewAt=now();
        }
        return json(detail(session));
      }
      check(kind==='images'||download,404);
      let data,meta;
      if(kind==='uploads'){
        meta=session.messages.flatMap(m=>m.attachments??[]).find(f=>!f.image&&f.id===fileId);
        check(meta,404);data=uploadSource(workspace,meta);check(data.length===meta.size,404);
      }else{
        const result=kind==='files'?bridge.download(id,fileId,session.owner):bridge.image(id,fileId,session.owner);
        meta=result.file??result.image;data=result.bytes;
      }
      audit(admin,download?'download':'preview',session,fileId);
      const name=encodeURIComponent(meta.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
      res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
      res.setHeader('Content-Disposition',(download?'attachment':'inline')+"; filename*=UTF-8''"+name);
      res.writeHead(200,{'Content-Type':meta.mime||'application/octet-stream','Content-Length':data.length});
      if(data.stream)return await pipeline(data.stream(),res);
      res.end(data);
    }catch(e){if(!res.headersSent)json({error:'请求未完成'},e.status||500);else res.end()}
  });
  const timer=setInterval(()=>{try{purge()}catch{}},60000);timer.unref();
  server.on('close',()=>clearInterval(timer));
  return server;
}
