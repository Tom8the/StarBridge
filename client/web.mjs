// Trusted desktop convenience launcher. All LAN traffic goes over verified HTTPS.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import http from 'node:http';
import https from 'node:https';
import { X509Certificate, createHash } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { connectionProblem, probe, serverTLS, stopPreviousProxy } from './connection.mjs';
import { clientSession } from './session.mjs';

const clientVersion=path.basename(import.meta.dirname).match(/^app-(\d+\.\d+\.\d+)$/)?.[1]
  ??fs.readFileSync(new URL('version.txt',import.meta.url),'utf8').trim();
const certificate=fs.readFileSync(new URL('StarBridge.cer',pathToFileURL(process.argv[1])));
const cert=new X509Certificate(certificate);
const cfg=JSON.parse(fs.readFileSync(new URL('server.json',pathToFileURL(process.argv[1])),'utf8').replace(/^\uFEFF/,''));
const remote='https://'+cfg.ip+':'+cfg.port;
const port=13445,host='127.0.0.1:'+port,origin='http://'+host;
const session=clientSession(cert),{alias}=session;
const tls=serverTLS(cert);
let applying=false;
const srv=http.createServer((req,res)=>{
 const h=req.headers;
 if(h.host!==host || !['GET','POST'].includes(req.method) || !/^\/(?:|api\/[a-z/0-9]+|style\.css|app\.js|mark\.svg)$/.test(req.url)
   || (h.origin&&h.origin!==origin) || (req.method==='POST'&&h.origin!==origin)){
   res.writeHead(403);return res.end();
 }
 const token=(h.cookie||'').split(/;\s*/).find(p=>p.startsWith(alias+'='))?.split('=')[1];
 const pairing=req.method==='POST'&&req.url==='/api/pair';
 if(pairing&&applying){
   res.writeHead(409,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
   return res.end(JSON.stringify({error:'配对正在提交，请刷新网页查看进度。'}));
 }
 if(pairing){applying=true;res.on('close',()=>{applying=false})}
 const headers={origin:remote};
 if(token&&/^[a-f0-9]{64}$/.test(token))headers.cookie='__Host-starbridge='+token;
 if(h['content-type'])headers['content-type']=h['content-type'];
 if(h.range&&req.method==='GET')headers.range=h.range;
 if(h['content-length']&&req.method==='POST')headers['content-length']=h['content-length'];
 const upstream=https.request(remote+req.url,{...tls,method:req.method,headers},async response=>{
    response.on('error',()=>res.destroy());
    const result={};
    // Only an HTTPS-confirmed browser grant can supply MCP. Never inject desktop
    // credentials into an unauthenticated browser or forward this header upstream.
    if(req.url==='/api/status'){
      result['X-StarBridge-Desktop']='shared';
      result['X-StarBridge-Client-Version']=clientVersion;
    }
    if(headers.cookie&&response.statusCode===200){
      try{
        if(req.url==='/api/status'&&req.method==='GET'){
          const state=response.headers['x-starbridge-pairing'];
          if(state==='browser'&&!await session.bind(headers.cookie,cookie=>probe(remote,tls,cookie)))
            result['X-StarBridge-Desktop']='conflict';
          if(state==='none')session.clear(headers.cookie);
        }else if(req.url==='/api/logout'&&req.method==='POST')session.clear(headers.cookie);
      }catch{
        result['X-StarBridge-Desktop']='error';
        console.warn('网页配对可用，未能同步 MCP 授权。请检查本机用户目录权限和服务器连接。');
      }
    }
    for(const k of ['content-type','content-disposition','content-length','accept-ranges','content-range','cross-origin-resource-policy','cache-control','x-frame-options','referrer-policy','x-content-type-options','content-security-policy']){
      if(response.headers[k])result[k]=response.headers[k];
    }
    const pair=response.headers['set-cookie']?.[0];
    if(pair?.startsWith('__Host-starbridge='))result['set-cookie']=pair.replace('__Host-starbridge=',alias+'=').replace(/; Secure/i,'');
    res.writeHead(response.statusCode,result);
    response.pipe(res);
 });
 upstream.on('error',error=>{
   if(res.destroyed)return;
   if(res.headersSent)return res.destroy();
   const detail=connectionProblem(error,remote)+(req.url==='/api/send'?' 请先核对会话记录，避免重复发送。':'');
   const api=req.url.startsWith('/api/');
   res.writeHead(502,{'Content-Type':(api?'application/json':'text/plain')+'; charset=utf-8','Cache-Control':'no-store'});
   res.end(api?JSON.stringify({error:detail}):detail);
 });
 req.on('error',()=>upstream.destroy());
 res.on('close',()=>upstream.destroy());req.pipe(upstream);
});
srv.requestTimeout=3600000;
async function listen(){
  srv.listen(port,'127.0.0.1');
  await once(srv,'listening');
}
async function bindProxy(){
  try{return await listen()}
  catch(error){
    if(error.code!=='EADDRINUSE'||process.platform!=='win32')throw error;
  }
  await stopPreviousProxy(createHash('sha256').update(certificate).digest('hex'));
  for(let retry=0;;retry++){
    try{return await listen()}
    catch(error){
      if(error.code!=='EADDRINUSE'||retry>=15)throw error;
      await delay(100);
    }
  }
}
async function start(){
 const checkOnly=process.argv.includes('--check');
 // Only retry the unauthenticated startup GET. Never resend a user request.
 const until=Date.now()+30000;
 let warned=false;
 for(;;){
   try{await probe(remote,tls);break}
   catch(error){
     if(checkOnly||error.code!=='ECONNREFUSED'||Date.now()>=until)throw error;
     if(!warned){
       console.warn(connectionProblem(error,remote)+' 客户端将在 30 秒内自动重试。');
       warned=true;
     }
     await delay(3000);
   }
 }
 if(checkOnly){console.log('星桥连接正常，服务器证书验证通过。');return}
 try{await bindProxy()}
 catch{
   console.error('本机 13445 端口无法使用，未能确认或关闭旧星桥客户端。请检查端口占用和系统权限。');
   process.exitCode=1;process.stdin.pause();return;
 }
 process.send?.('ready');
 console.log('已验证服务器证书。打开 '+origin+' 使用星桥。使用期间保留窗口，按 Ctrl+C 退出。');
 if(process.platform==='win32'&&!process.argv.includes('--no-open')){
   const launcher=spawn('explorer.exe',[origin],{stdio:'ignore',windowsHide:true});
   launcher.on('error',()=>console.log('请手动打开 '+origin));
 }
}
if(process.argv.includes('--tray'))process.stdin.resume().once('end',()=>process.exit(0));
start().catch(error=>{console.error(connectionProblem(error,remote));process.exitCode=1;process.stdin.pause()});
