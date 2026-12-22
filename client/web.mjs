// Trusted desktop convenience launcher. All LAN traffic goes over verified HTTPS.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { X509Certificate, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { connectionProblem, probe, serverTLS } from './connection.mjs';

const cert=new X509Certificate(fs.readFileSync(new URL('StarBridge.cer',import.meta.url)));
const cfg=JSON.parse(fs.readFileSync(new URL('server.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
const remote='https://'+cfg.ip+':'+cfg.port;
const port=13445,host='127.0.0.1:'+port,origin='http://'+host;
const alias='sbl_'+createHash('sha256').update(cert.raw).digest('hex').slice(0,16);
const tls=serverTLS(cert);
const srv=http.createServer((req,res)=>{
 const h=req.headers;
 if(h.host!==host || !['GET','POST'].includes(req.method) || !/^\/(?:|api\/[a-z/0-9]+|style\.css|app\.js|mark\.svg)$/.test(req.url)
   || (h.origin&&h.origin!==origin) || (req.method==='POST'&&h.origin!==origin)){
   res.writeHead(403);return res.end();
 }
 const token=(h.cookie||'').split(/;\s*/).find(p=>p.startsWith(alias+'='))?.split('=')[1];
 const headers={origin:remote};
 if(token&&/^[a-f0-9]{64}$/.test(token))headers.cookie='__Host-starbridge='+token;
 if(h['content-type'])headers['content-type']=h['content-type'];
 if(h.range&&req.method==='GET')headers.range=h.range;
 if(h['content-length']&&req.method==='POST')headers['content-length']=h['content-length'];
 const upstream=https.request(remote+req.url,{...tls,method:req.method,headers},response=>{
    const result={};
    for(const k of ['content-type','content-disposition','content-length','accept-ranges','content-range','cross-origin-resource-policy','cache-control','x-frame-options','referrer-policy','x-content-type-options','content-security-policy']){
      if(response.headers[k])result[k]=response.headers[k];
    }
    const pair=response.headers['set-cookie']?.[0];
    if(pair?.startsWith('__Host-starbridge='))result['set-cookie']=pair.replace('__Host-starbridge=',alias+'=').replace(/; Secure/i,'');
    res.writeHead(response.statusCode,result);
    response.on('error',()=>res.destroy());response.pipe(res);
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
srv.on('error',()=>{console.error('本机 13445 端口正在使用。请检查是否已启动星桥客户端。');process.exitCode=1});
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
 srv.listen(port,'127.0.0.1',()=>{
   console.log('已验证服务器证书。打开 '+origin+' 使用星桥。使用期间保留窗口，按 Ctrl+C 退出。');
   if(process.platform==='win32'&&!process.argv.includes('--no-open')){
     const launcher=spawn('explorer.exe',[origin],{stdio:'ignore',windowsHide:true});
     launcher.on('error',()=>console.log('请手动打开 '+origin));
   }
 });
}
start().catch(error=>{console.error(connectionProblem(error,remote));process.exitCode=1});
