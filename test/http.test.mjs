import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import {configFile,read,runtime} from '../env.mjs';

test('HTTPS 证书、未授权、跨源和路径检查',{skip:process.env.STARBRIDGE_LIVE!=='1'},async t=>{
 const cfg=read(configFile),origin='https://'+cfg.ip+':'+cfg.port;
 const ca=fs.readFileSync(path.join(runtime,'tls.crt'));
 async function status(url,headers={},method='GET'){
   return new Promise((resolve,reject)=>{
     const r=https.request(origin+url,{method,ca,headers,servername:'localhost'},res=>{res.resume();resolve(res.statusCode)});
     r.on('error',reject);r.end();
   });
 }
 assert.equal(await status('/api/status'),200);
 assert.equal(await status('/api/events'),401);
 for(const url of ['library','workspace','receipt','search','bundle'])assert.equal(await status('/api/'+url),401);
 assert.equal(await status('/api/sessions/'+'0'.repeat(32)+'/context'),401);
 assert.equal(await status('/api/sessions/'+'0'.repeat(32)+'/files/'+'1'.repeat(32)+'/download'),401);
 assert.equal(await status('/api/sessions/'+'0'.repeat(32)+'/videos/'+'1'.repeat(32),{Range:'bytes=0-99'}),401);
 assert.equal(await status('/api/send',{Origin:origin,'Content-Type':'application/json'},'POST'),400);
 assert.equal(await status('/api/send',{Origin:origin,'Content-Type':'multipart/form-data; boundary=sample'},'POST'),401);
 assert.equal(await status('/api/pair',{Origin:'https://example.invalid','Content-Type':'application/json'},'POST'),403);
 const legacy=await new Promise((resolve,reject)=>{
   const r=https.request(origin+'/api/pair',{method:'POST',ca,headers:{Origin:origin,'Content-Type':'application/json'}},res=>{
     let body='';res.setEncoding('utf8');res.on('data',s=>body+=s);
     res.on('end',()=>resolve({status:res.statusCode,issued:!!res.headers['set-cookie'],body}));
   });
   r.on('error',reject);r.end(JSON.stringify({kind:'mcp',name:'旧版入口测试'}));
 });
 assert.equal(legacy.status,400);
 assert.equal(legacy.issued,false);
 assert.match(legacy.body,/打开星桥/);
 assert.equal(await status('/api/status',{Host:'example.invalid'}),403);
 assert.equal(await status('/local.json'),401);
 assert.notEqual(await status('/admin.js'),200);
 assert.notEqual(await status('/request',{Origin:origin,'Content-Type':'application/json'},'POST'),200);
});
