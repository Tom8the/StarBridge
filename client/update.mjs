import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import {createHash,randomUUID,X509Certificate} from 'node:crypto';
import {serverTLS} from './connection.mjs';

export const files=['web.mjs','starbridge.mjs','session.mjs','skills.mjs','connection.mjs'];
export const hash=data=>createHash('sha256').update(data).digest('hex');
const valid=v=>typeof v==='string'&&/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(v);
export function newer(a,b){
  if(!valid(a)||!valid(b))throw Error('版本无效');
  const x=a.split('.').map(Number),y=b.split('.').map(Number);
  return (x[0]-y[0]||x[1]-y[1]||x[2]-y[2])>0;
}
export function installed(root){
  const base=fs.readFileSync(path.join(root,'version.txt'),'utf8').trim();
  if(!valid(base))throw Error('客户端版本无效');
  try{
    const version=fs.readFileSync(path.join(root,'current.txt'),'utf8').trim();
    if(newer(version,base)&&files.every(f=>fs.statSync(path.join(root,'app-'+version,f)).isFile()))return version;
  }catch{}
  return base;
}
function download(url,tls,limit,timeout){
  return new Promise((resolve,reject)=>{
    const req=https.get(url,{...tls,agent:false,signal:AbortSignal.timeout(timeout)},res=>{
      const chunks=[];
      let size=0;
      res.on('error',reject);
      if(res.statusCode!==200){res.destroy();return reject(Error('更新服务不可用'))}
      res.on('data',chunk=>{
        if((size+=chunk.length)>limit)return res.destroy(Error('更新过大'));
        chunks.push(chunk);
      });
      res.on('end',()=>resolve(Buffer.concat(chunks)));
    });
    req.on('error',reject);
  });
}
export function source(root){
  const cert=new X509Certificate(fs.readFileSync(path.join(root,'StarBridge.cer')));
  const cfg=JSON.parse(fs.readFileSync(path.join(root,'server.json'),'utf8').replace(/^\uFEFF/,''));
  return name=>download('https://'+cfg.ip+':'+cfg.port+'/client/'+name,serverTLS(cert),
    name==='manifest'?1024:4*1024*1024,name==='manifest'?3000:15000);
}
export async function stage(root,current,get){
  const {version,sha256}=JSON.parse(await get('manifest'));
  if(!newer(version,current))return;
  console.log('正在下载星桥客户端 '+version+' …');
  const bytes=await get('package');
  if(hash(bytes)!==sha256)throw Error('更新校验失败');
  const data=JSON.parse(bytes);
  if(data.version!==version||Object.keys(data.files).length!==files.length||
     !files.every(f=>typeof data.files[f]==='string'&&data.files[f].length))throw Error('更新内容不完整');
  const target=path.join(root,'app-'+version);
  const tmp=fs.mkdtempSync(path.join(root,'.download-'));
  try{
    for(const f of files)fs.writeFileSync(path.join(tmp,f),data.files[f],{flag:'wx'});
    // Another launcher or an interrupted activation may have already staged it.
    try{fs.renameSync(tmp,target)}
    catch(error){
      if(!files.every(f=>fs.readFileSync(path.join(target,f),'utf8')===data.files[f]))throw error;
    }
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
  return version;
}
export function activate(root,version){
  if(!newer(version,installed(root)))return;
  const temp=path.join(root,randomUUID()+'.tmp');
  fs.writeFileSync(temp,version,{flag:'wx'});
  try{fs.renameSync(temp,path.join(root,'current.txt'))}
  finally{fs.rmSync(temp,{force:true})}
}
