import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {root,read,save,uid} from '../env.mjs';
const sources=['runtime','workspaces','local.json','StarBridge.cer'];
function inventory(base){
 const list={};
 function walk(name){
   const p=path.join(base,name),s=fs.lstatSync(p);
   if(s.isSymbolicLink())throw Error('Links are not supported');
   if(s.isDirectory()){
     for(const child of fs.readdirSync(p).sort())walk(path.join(name,child));
   }else{
     if(!s.isFile()||s.nlink!==1)throw Error('Unsupported file');
     const hash=createHash('sha256'),buf=Buffer.alloc(1024*1024),fd=fs.openSync(p,'r');
     try{let n;while((n=fs.readSync(fd,buf))>0)hash.update(buf.subarray(0,n))}finally{fs.closeSync(fd)}
     list[name]=hash.digest('hex');
   }
 }
 for(const name of sources)walk(name);
 return list;
}
export function verify(dir){
 if(JSON.stringify(read(path.join(dir,'manifest.json')))!==JSON.stringify(inventory(dir)))throw Error('Backup mismatch');
}
export function snapshot(base){
 const state=path.join(base,'runtime','server.json');
 if(fs.existsSync(state)){
   const {pid}=read(state);
   try{process.kill(pid,0);throw Error('Stop StarBridge before backup')}catch(e){if(e.code!=='ESRCH')throw e}
 }
 const manifest=inventory(base),dir=path.join(base,'work','backups',Date.now()+'-'+uid());
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 for(const name of sources)fs.cpSync(path.join(base,name),path.join(dir,name),{recursive:true,errorOnExist:true,force:false});
 save(path.join(dir,'manifest.json'),manifest);
 verify(dir);
 if(JSON.stringify(manifest)!==JSON.stringify(inventory(base)))throw Error('Source changed during backup');
 return dir;
}
if(process.argv[1]===import.meta.filename){
 try{
   if(process.argv[2]==='verify'){
     if(!/^\d+-[a-f0-9]{32}$/.test(process.argv[3]))throw Error();
     verify(path.join(root,'work','backups',process.argv[3]));console.log('Backup verified');
   }else if(process.argv[2]==='create')console.log(snapshot(root));
   else throw Error();
 }catch{console.error('Backup failed. Stop StarBridge before creating a copy and check disk space and file integrity.');process.exitCode=1}
}
