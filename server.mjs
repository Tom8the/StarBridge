import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {X509Certificate} from 'node:crypto';
import {findCodex,detectModel} from './codex.mjs';
import {findAntigravity} from './antigravity.mjs';
import {Muse} from './muse.mjs';
import {Flow} from './flow.mjs';
import {access} from './access.mjs';
import {Bridge,accountTaskLimit} from './bridge.mjs';
import {createAdmin,adminPort} from './admin.mjs';
import {unpack,uploadLimit,uploadRules} from './uploads.mjs';
import {byteRange} from './video.mjs';
import {configFile,runtime,root,digest,read,validId,now,save,uid} from './env.mjs';

const cfg=read(configFile), auth=access();
const binary=findCodex(cfg.codex);
const antigravity=findAntigravity(cfg.agy);
const muse=cfg.muse===true?new Muse():undefined;
const cert=fs.readFileSync(path.join(runtime,'tls.crt'));
if(!new X509Certificate(cert).checkIP(cfg.ip))throw Error('IP 地址与证书不符');
const hosts=[cfg.ip+':'+cfg.port,'127.0.0.1:'+cfg.localPort];
const boot=uid();
const streams=new Map();
auth.migrate();
const bridge=new Bridge(path.join(runtime,'sessions'),binary.file,auth,(id,owner)=>{
  for(const [r,key] of streams){
    const device=auth.get('devices',key);
    if(!device||r.writableLength>64000)r.end();
    else if(device.account===owner||id==='providers')r.write('data: '+id+'\n\n');
  }
},undefined,antigravity,muse,new Flow());
bridge.codexVersion=binary.version;
// Discover the server-selected model before the first user turn. No prompt is submitted.
detectModel(binary.file).then(model=>{bridge.model??=model}).catch(()=>{console.warn('Codex model unavailable at startup')});
setInterval(()=>bridge.expire(),2000).unref();
setInterval(()=>{
  for(const [r,key] of streams) {
    if(!auth.get('devices',key))r.end();
    else r.write(': heartbeat\n\n');
  }
},15000).unref();
const types={'/':'text/html','/app.js':'text/javascript','/style.css':'text/css','/mark.svg':'image/svg+xml'};
const assets=new Map(Object.entries(types).map(([url,type])=>[url,{type,body:fs.readFileSync(path.join(root,'web',url==='/'?'index.html':url.slice(1)))}]));
const requireThat=(ok,status,msg)=>{if(!ok)throw Object.assign(new Error(msg),{status})};
const requests=new Map();
let uploads=0;
function limit(ip){
  const t=now(),a=(requests.get(ip)||[]).filter(x=>x>t-60000);
  requireThat(a.length<6,429,'请稍后再申请配对');
  a.push(t);requests.set(ip,a);
}
async function handle(req,res){
  const secure=!!req.socket.encrypted;
  const ip=req.socket.remoteAddress, host=hosts[secure?0:1];
  const origin=(secure?'https://':'http://')+host;
  const cookieName=secure?'__Host-starbridge':'sbLocal';
  const setCookie=(token,age)=>res.setHeader('Set-Cookie',cookieName+'='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+age+(secure?'; Secure':''));
  function json(value,status=200){
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));
  }
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; form-action 'self'; base-uri 'none'");
  try{
    requireThat(req.headers.host===host && (secure?ip.startsWith(cfg.ip.slice(0,cfg.ip.lastIndexOf('.')+1)):ip==='127.0.0.1'),403,'仅限本机和指定局域网');
    requireThat(!req.headers.origin||req.headers.origin===origin,403,'来源不匹配');
    const url=req.url;
    const get=req.method==='GET';
    if(get&&assets.has(url)){
      const a=assets.get(url);res.writeHead(200,{'Content-Type':a.type+'; charset=utf-8'});res.end(a.body);return;
    }
    const t=(req.headers.cookie||'').split(/;\s*/).find(s=>s.startsWith(cookieName+'='))?.split('=')[1]||'';
    const key=digest(t);
    let body,files=[];
    if(!get){
      const type=req.headers['content-type'];
      const multipart=url==='/api/send'&&/^multipart\/form-data;\s*boundary=/i.test(type);
      requireThat(req.method==='POST'&&req.headers.origin===origin&&(type==='application/json'||multipart),403,'来源或格式不匹配');
      if(multipart)requireThat(auth.get('devices',key)?.account,401,'请先配对');
      const max=multipart?uploadLimit:100000;
      requireThat(!req.headers['content-length']||Number(req.headers['content-length'])<=max,413,'请求过大');
      async function* bounded(){
        let size=0;
        for await(const b of req){size+=b.length;requireThat(size<=max,413,'请求过大');yield b}
      }
      if(multipart){
        requireThat(uploads<3,429,'有附件正在上传，请稍后再试');
        uploads++;
        try{({body,files}=await unpack(bounded(),type))}
        finally{uploads--}
      }else{
        const chunks=[];
        for await(const b of bounded())chunks.push(b);
        try{body=JSON.parse(Buffer.concat(chunks))}catch{}
      }
      requireThat(body&&typeof body==='object',400,'请求无效');
    }
    const device=auth.get('devices',key);
    const owner=device?.account;
    if(device)requireThat(validId(owner),403,'授权未关联账号，请重新打开管理星桥');
    const pendingStatus=p=>p?{paired:false,pending:true,name:p.name,created:p.created,expires:p.expires}:{paired:false};
    if(get&&url==='/api/status'){
      const waiting=auth.get('pending',key);
      if(!device)return json(pendingStatus(waiting));
      auth.resolve(owner);
      const providers=bridge.clientProviders(),codex=providers.find(p=>p.id==='codex');
      return json({paired:true,version:codex?.version,model:codex?.model,providers,name:device.name,account:owner,
        projects:[{id:'lab',name:'我的工作区'}],sessions:bridge.list(owner),accountTaskLimit,boot,uploadRules});
    }
    if(!get&&url==='/api/pair'&&!device){
      const pending=auth.get('pending',key);
      if(pending)return json(pendingStatus(pending));
      limit(ip);
      requireThat(auth.list('pending').length<24,429,'待处理设备过多');
      const name=String(body.name||'').trim();
      requireThat(/^[\p{L}\p{N} ._()（）-]{1,30}$/u.test(name),400,'请输入 1–30 字的设备名称');
      const {token,item}=auth.request(ip,name,body.kind==='mcp'?'mcp':'browser');
      setCookie(token,30*86400);
      return json(pendingStatus(item));
    }
    if(!get&&url==='/api/pair/cancel'&&!device){
      requireThat(auth.decline(key),409,'申请已处理，请刷新确认。');
      setCookie('',0);
      return json({paired:false});
    }
    requireThat(device,401,'请先配对');
    if(get&&url==='/api/events'){
      requireThat(streams.size<64,429,'在线连接过多');
      res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});
      streams.set(res,key);res.on('close',()=>streams.delete(res));res.write('data: ready\n\n');return;
    }
    if(get&&/^\/api\/sessions\/[0-9a-f]{32}$/.test(url))return json(bridge.view(url.slice(14),owner));
    const file=get&&/^\/api\/sessions\/([0-9a-f]{32})\/(images|files|videos)\/([0-9a-f]{32})(\/download)?$/.exec(url);
    if(file){
      const [,session,kind,id,download]=file;
      requireThat(kind!=='files'||download,404,'请使用下载链接');
      const result=kind==='videos'?bridge.video(session,id,owner):
        kind==='images'?bridge.image(session,id,owner):bridge.download(session,id,owner);
      const meta=result.file??result.image,bytes=result.bytes;
      const name=encodeURIComponent(meta.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
      res.setHeader('Content-Security-Policy',"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
      res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      res.setHeader('Content-Disposition',(download?'attachment':'inline')+"; filename*=UTF-8''"+name);
      if(meta.mime==='video/mp4'){
        res.setHeader('Accept-Ranges','bytes');
        const range=byteRange(req.headers.range,bytes.length);
        if(!range){res.writeHead(416,{'Content-Range':'bytes */'+bytes.length});return res.end()}
        const {start,end,status}=range;
        if(status===206)res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+bytes.length);
        res.writeHead(status,{'Content-Type':meta.mime,'Content-Length':end-start+1});
        return res.end(bytes.subarray(start,end+1));
      }
      res.writeHead(200,{'Content-Type':meta.mime,'Content-Length':bytes.length});
      return res.end(bytes);
    }
    if(!get&&url==='/api/logout'){auth.revoke(key);bridge.expire();setCookie('',0);return json({ok:true})}
    if(!get&&url==='/api/send')return json({id:bridge.submit(body,device,files)});
    if(!get&&url==='/api/stop'){bridge.stop(body.id,owner);return json({ok:true})}
    json({error:'未找到接口'},404);
  }catch(e){if(!res.headersSent)json({error:e.status?e.message:'服务暂时不可用'},e.status||500);else res.end()}
}
const lan=https.createServer({cert,key:fs.readFileSync(path.join(runtime,'tls.key')),minVersion:'TLSv1.2'},handle);
const local=http.createServer(handle);
// The management service has its own listener, routes and authentication.
const admin=createAdmin({bridge,auth,connected:()=>new Set(streams.values())});
admin.on('error',err=>console.error('Local admin listener unavailable',err.code));
admin.listen(adminPort,'127.0.0.1');
lan.listen(cfg.port,cfg.ip);
local.listen(cfg.localPort,'127.0.0.1');
for(const srv of [lan,local]){
  srv.on('error',err=>{console.error('Listener error',err.code);process.exit(1)});
  srv.on('listening',()=>{if(lan.listening&&local.listening)save(path.join(runtime,'server.json'),{pid:process.pid,boot})});
}
