import path from 'node:path';
import fs from 'node:fs';
import {crc32} from 'node:zlib';
import {read,save,validId,uid,mask} from './env.mjs';
function check(ok){if(!ok)throw Object.assign(Error('请检查项目、会话和输入长度'),{status:400})}
export function workspace(bridge,owner,change){
 check(validId(owner));
 const file=path.join(path.dirname(bridge.dir),'projects-'+owner+'.json');
 const data=fs.existsSync(file)?read(file):{projects:[],sessions:{},stars:[]};
 if(!change)return data;
 const {action,id,title,note,project}=change;
 if(action==='project'){
   check(typeof title==='string'&&title.trim()&&title.length<=60&&typeof note==='string'&&note.length<=12000);
   const p=id?data.projects.find(x=>x.id===id):{id:uid()};
   check(p&&(id||data.projects.length<100));
   Object.assign(p,{title:mask(title),note:mask(note),updated:Date.now()});
   if(!id)data.projects.push(p);
 }else if(action==='remove'){
   check(data.projects.some(p=>p.id===id));
   data.projects=data.projects.filter(p=>p.id!==id);
   for(const row of Object.values(data.sessions))if(row.project===id)delete row.project;
 }else if(action==='star'){
   check(validId(id)&&bridge.library(owner).some(x=>x.id===id));
   data.stars=data.stars.includes(id)?data.stars.filter(x=>x!==id):[id,...data.stars];
 }else{
   check(validId(id));bridge.owned(id,owner);
   const row=data.sessions[id]??={};
   if(action==='move'){check(!project||data.projects.some(p=>p.id===project));row.project=project||''}
   else if(action==='pin'||action==='archive')row[action]=!row[action];
   else if(action==='rename'){check(typeof title==='string'&&title.trim()&&title.length<=80);row.title=mask(title)}
   else check(false);
 }
 save(file,data);bridge.notify('workspace',owner);
 return data;
}
// ZIP store, UTF-8 names. Read only snapshots already indexed for this account.
export function bundle(bridge,owner,ids){
 check(Array.isArray(ids)&&ids.length>0&&ids.length<=32&&ids.every(validId));
 const index=new Map(bridge.library(owner).map(f=>[f.id,f]));
 const chunks=[],directory=[];
 let offset=0;
 for(const id of ids){
   const f=index.get(id);check(f&&offset+f.size<=128*1024*1024);
   const method=({images:'image',files:'download',videos:'video',uploads:'upload'})[f.kind];
   const {bytes}=bridge[method](f.session,id,owner);
   const name=Buffer.from(String(directory.length+1)+'-'+f.name.replace(/[^\p{L}\p{N}_. -]/gu,'_').slice(-140));
   const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(2048,6);
   h.writeUInt16LE(33,12);h.writeUInt32LE(crc32(bytes),14);h.writeUInt32LE(bytes.length,18);h.writeUInt32LE(bytes.length,22);h.writeUInt16LE(name.length,26);
   const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);h.copy(c,6,4);c.writeUInt32LE(offset,42);
   chunks.push(h,name,bytes);directory.push(Buffer.concat([c,name]));offset+=h.length+name.length+bytes.length;
 }
 const tail=Buffer.alloc(22),central=Buffer.concat(directory);
 tail.writeUInt32LE(0x06054b50);tail.writeUInt16LE(ids.length,8);tail.writeUInt16LE(ids.length,10);
 tail.writeUInt32LE(central.length,12);tail.writeUInt32LE(offset,16);
 return Buffer.concat([...chunks,central,tail]);
}
