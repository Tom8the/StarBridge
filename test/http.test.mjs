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
 assert.equal(await status('/api/sessions/'+'0'.repeat(32)+'/files/'+'1'.repeat(32)+'/download'),401);
 assert.equal(await status('/api/sessions/'+'0'.repeat(32)+'/videos/'+'1'.repeat(32),{Range:'bytes=0-99'}),401);
 assert.equal(await status('/api/send',{Origin:origin,'Content-Type':'application/json'},'POST'),400);
 assert.equal(await status('/api/send',{Origin:origin,'Content-Type':'multipart/form-data; boundary=sample'},'POST'),401);
 assert.equal(await status('/api/pair',{Origin:'https://example.invalid','Content-Type':'application/json'},'POST'),403);
 assert.equal(await status('/api/status',{Host:'example.invalid'}),403);
 assert.equal(await status('/local.json'),401);
 assert.notEqual(await status('/admin.js'),200);
 assert.notEqual(await status('/request',{Origin:origin,'Content-Type':'application/json'},'POST'),200);
});
