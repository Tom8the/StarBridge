import fs from 'node:fs';
import path from 'node:path';
import {isUtf8} from 'node:buffer';
import {digest,validId} from './env.mjs';
import {imageArchive,readWorkspaceFile} from './files.mjs';
import {requireDirectory} from './spaces.mjs';

const maxBytes=16*1024*1024;
const types={png:'image/png',jpg:'image/jpeg',gif:'image/gif',webp:'image/webp',svg:'image/svg+xml'};
export const imageName=name=>typeof name==='string'&&/\.(?:png|jpe?g|gif|webp|svg)$/i.test(name);
export function identify(data){
  if(!data.length||data.length>maxBytes)throw Error('图片大小无效');
  if(data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'png';
  if(data[0]===255&&data[1]===216&&data[2]===255)return 'jpg';
  if(/^GIF8[79]a/.test(data.toString('latin1',0,6)))return 'gif';
  if(data.toString('latin1',0,4)==='RIFF'&&data.toString('latin1',8,12)==='WEBP')return 'webp';
  if(isUtf8(data)){
    const xml=data.toString().trimStart().replace(/^<\?xml\s[^>]*\?>\s*/i,'').replace(/^(?:<!--[\s\S]*?-->\s*)+/,'');
    if(/^<svg(?:\s|>)/.test(xml)&&!/<!(?:ENTITY|DOCTYPE)|<\?|<(?:[\w.-]+:)?(?:script|foreignObject)\b|\son[\w-]+\s*=/i.test(xml))return 'svg';
  }
  throw Error('图片内容不受支持');
}
function archive(root,create){
  const dir=path.join(requireDirectory(root),imageArchive);
  if(create&&!fs.existsSync(dir))fs.mkdirSync(dir);
  return requireDirectory(dir);
}
// Snapshots are private to an account. The client only receives an opaque ID scoped to a session.
export function capture(root,data,name){
  const ext=identify(data),id=digest(data).slice(0,32);
  const file=path.join(archive(root,true),id);
  if(!fs.existsSync(file))fs.writeFileSync(file,data,{flag:'wx',mode:0o600});
  const base=name?path.win32.basename(name,path.win32.extname(name)):'StarBridge-'+id.slice(0,8);
  return {id,name:base+'.'+ext,mime:types[ext],size:data.length};
}
export function captureFile(root,name){
  if(!imageName(name))throw Error('无效的图片文件名');
  return capture(root,readWorkspaceFile(root,name,maxBytes),name);
}
export function readSnapshot(root,image){
  if(!validId(image?.id))throw Error('图片不可用');
  const target=path.join(archive(root,false),image.id);
  const st=fs.lstatSync(target);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size!==image.size||st.size>maxBytes)throw Error('图片不可用');
  const bytes=fs.readFileSync(target);
  if(digest(bytes).slice(0,32)!==image.id||types[identify(bytes)]!==image.mime)throw Error('图片内容已变更');
  return bytes;
}
export async function captureGenerated(job,item,turnId){
  // Resolve the attachment using the live isolated thread, never a path supplied by the client.
  if(item.failure||item.status==='failed')throw Error('图片生成失败');
  let encoded=item.result;
  if(!encoded&&item.savedPath){
    try{return captureFile(job.dir,path.relative(job.dir,item.savedPath))}catch{}
  }
  if(!encoded){
    const r=await job.client.request('thread/images/read',{threadId:job.native,turnId,itemId:item.id,index:0},20000);
    encoded=r.result||r.url;
  }
  if(job.ended||job.stopping||typeof encoded!=='string'||encoded.length>maxBytes*1.4)throw Error('图片不可用');
  const payload=encoded.replace(/^data:image\/[\w+.-]+;base64,/i,'');
  if(!/^[A-Za-z0-9+/=\r\n]+$/.test(payload))throw Error('图片编码无效');
  return capture(job.dir,Buffer.from(payload,'base64'));
}
