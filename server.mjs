import {workspace,bundle} from './workspace.mjs';
import {execFile} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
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
import {Bridge,skillBinding} from './bridge.mjs';
import {createAdmin,adminPort} from './admin.mjs';
import {discardUploads,unpack,uploadLimit,uploadRules} from './uploads.mjs';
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
function probeImages(){
  execFile(path.join(process.env.ProgramFiles,'Docker','Docker','resources','bin','docker.exe'),
    ['image','ls','--format','{{.Repository}}:{{.Tag}}'],{timeout:8000,windowsHide:true},(error,out)=>{
      const images=new Set(error?[]:out.split(/\s+/));
      bridge.health=Object.fromEntries(Object.entries({Docker:null,文档读取:'starbridge-docs:1',文档导出:'starbridge-export:1',视频:'starbridge-video:1',Node:'node:24-bookworm-slim',Python:'python:3.13-slim'}).map(([k,v])=>[k,v?images.has(v):!error]));
    });
}
probeImages();setInterval(probeImages,60000).unref();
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
// Keep the existing single module URL so older desktop proxies can load the client.
const app=assets.get('/app.js');
const markdownBundle=new URL('./browser/markdown-it.umd.min.js',import.meta.resolve('markdown-it'));
app.body=Buffer.from([
  fs.readFileSync(markdownBundle,'utf8'),
  fs.readFileSync(path.join(root,'client','skills.mjs'),'utf8'),
  fs.readFileSync(path.join(root,'web','skills.js'),'utf8'),
  fs.readFileSync(path.join(root,'web','markdown.js'),'utf8'),
  app.body.toString(),
  fs.readFileSync(path.join(root,'web','hub.js'),'utf8')
].join('\n;\n'));
const requireThat=(ok,status,msg)=>{if(!ok)throw Object.assign(new Error(msg),{status})};
const requests=new Map();
let uploads=0;
function limit(ip){
  const t=now(),a=(requests.get(ip)||[]).filter(x=>x>t-60000);
  requireThat(a.length<6,429,'请稍后再申请配对');
  a.push(t);requests.set(ip,a);
}
async function handle(req,res){
  let files=[];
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
    if(secure&&get&&(url==='/client/manifest'||url==='/client/package')){
      const name=url==='/client/manifest'?'manifest':'package';
      const file=path.join(root,'outputs','client-'+name+'.json');
      if(!fs.existsSync(file))return json({error:'暂无更新'},404);
      const data=await fs.promises.readFile(file);
      res.writeHead(200,{'Content-Type':'application/json','Content-Length':data.length});
      return res.end(data);
    }
    if(get&&assets.has(url)){
      const a=assets.get(url);res.writeHead(200,{'Content-Type':a.type+'; charset=utf-8'});res.end(a.body);return;
    }
    const t=(req.headers.cookie||'').split(/;\s*/).find(s=>s.startsWith(cookieName+'='))?.split('=')[1]||'';
    const key=digest(t);
    let body;
    if(!get){
      const type=req.headers['content-type'];
      const multipart=url==='/api/send'&&/^multipart\/form-data;\s*boundary=/i.test(type);
      requireThat(req.method==='POST'&&req.headers.origin===origin&&(type==='application/json'||multipart),403,'来源或格式不匹配');
      if(multipart)requireThat(auth.get('devices',key)?.account,401,'请先配对');
      const max=multipart?uploadLimit:url==='/api/send'?196608:100000;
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
      if(!device){
        res.setHeader('X-StarBridge-Pairing',waiting?'pending':'none');
        return json(pendingStatus(waiting));
      }
      auth.resolve(owner);
      res.setHeader('X-StarBridge-Pairing',device.kind==='mcp'?'legacy':'browser');
      const providers=bridge.clientProviders(owner),codex=providers.find(p=>p.id==='codex');
      return json({paired:true,...skillBinding(device),version:codex?.version,model:codex?.model,providers,name:device.name,account:owner,
        projects:[{id:'lab',name:'我的工作区'}],sessions:bridge.list(owner),accountTaskLimit:bridge.limit(owner).max,health:bridge.health,release:'1.0.0',boot,uploadRules});
    }
    if(!get&&url==='/api/pair'&&!device){
      requireThat(body.kind===undefined||body.kind==='browser',400,'请更新客户端，双击「打开星桥.cmd」在网页申请一次配对，MCP 共用网页授权。');
      const pending=auth.get('pending',key);
      if(pending)return json(pendingStatus(pending));
      limit(ip);
      requireThat(auth.list('pending').length<24,429,'待处理设备过多');
      const name=String(body.name||'').trim();
      requireThat(/^[\p{L}\p{N} ._()（）-]{1,30}$/u.test(name),400,'请输入 1–30 字的设备名称');
      const {token,item}=auth.request(ip,name);
      setCookie(token,30*86400);
      return json(pendingStatus(item));
    }
    if(!get&&url==='/api/pair/cancel'&&!device){
      requireThat(auth.decline(key),409,'申请已处理，请刷新确认。');
      setCookie('',0);
      return json({paired:false});
    }
    requireThat(device,401,'请先配对');
    if(url==='/api/workspace')return json(workspace(bridge,owner,get?undefined:body));
    if(!get&&url==='/api/bundle'){
      const bytes=bundle(bridge,owner,body.ids);
      res.writeHead(200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename=StarBridge.zip'});
      return res.end(bytes);
    }
    if(!get&&url==='/api/tail'){
      const s=bridge.view(body.id,owner);
      const start=s.messages.findLastIndex(m=>m.type==='user');
      const offset=start>=0&&Number.isInteger(body.start)&&body.start>=0&&body.start<=start&&body.boot===boot?body.start:0;
      return json({...s,offset,messages:s.messages.slice(offset)});
    }
    if(get&&url==='/api/library')return json(bridge.library(owner));
    if(!get&&url==='/api/search')return json(bridge.search(owner,body.q));
    if(!get&&url==='/api/receipt'){
      requireThat(validId(body.key),400,'无效编号');
      return json({id:[...bridge.sessions.values()].find(s=>s.owner===owner&&s.requests.includes(body.key))?.id});
    }
    if(get&&url==='/api/events'){
      requireThat(streams.size<64,429,'在线连接过多');
      res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});
      streams.set(res,key);res.on('close',()=>streams.delete(res));res.write('data: ready\n\n');return;
    }
    if(get&&/^\/api\/sessions\/[0-9a-f]{32}$/.test(url))return json(bridge.view(url.slice(14),owner));
    if(get&&/^\/api\/sessions\/[0-9a-f]{32}\/context$/.test(url))return json(bridge.contextView(url.split('/')[3],owner));
    const file=get&&/^\/api\/sessions\/([0-9a-f]{32})\/(images|files|videos|uploads)\/([0-9a-f]{32})(\/download)?$/.exec(url);
    if(file){
      const [,session,kind,id,download]=file;
      requireThat(!['files','uploads'].includes(kind)||download,404,'请使用下载链接');
      const result=kind==='uploads'?bridge.upload(session,id,owner,true):kind==='videos'?bridge.video(session,id,owner,true):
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
        if(bytes.range)return await pipeline(bytes.range(start,end),res);
        return res.end(bytes.subarray(start,end+1));
      }
      res.writeHead(200,{'Content-Type':meta.mime,'Content-Length':bytes.length});
      if(bytes.stream)return await pipeline(bytes.stream(),res);
      return res.end(bytes);
    }
    if(!get&&url==='/api/logout'){auth.revoke(key);bridge.expire();setCookie('',0);return json({ok:true})}
    if(!get&&url==='/api/send')return json({id:bridge.submit(body,device,files)});
    if(!get&&url==='/api/stop'){bridge.stop(body.id,owner);return json({ok:true})}
    json({error:'未找到接口'},404);
  }catch(e){if(!res.headersSent)json({error:e.status?e.message:'服务暂时不可用'},e.status||500);else res.end()}
  finally{discardUploads(files)}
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
  srv.requestTimeout=3600000;
  srv.on('error',err=>{console.error('Listener error',err.code);process.exit(1)});
  srv.on('listening',()=>{if(lan.listening&&local.listening)save(path.join(runtime,'server.json'),{pid:process.pid,boot})});
}
