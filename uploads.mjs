import fs from 'node:fs';
import path from 'node:path';
import busboy from 'busboy';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {isUtf8} from 'node:buffer';
import {root,digest,uid,validId} from './env.mjs';
import {attachmentArchive} from './files.mjs';
import {requireDirectory} from './spaces.mjs';
import {capture,identify} from './images.mjs';
import {extractDocument,imagePreview} from './runner.mjs';

import {documentExtensions,documentKind} from './office.mjs';
const mb=1024*1024;
// Shared with the paired browser. Keep every size in bytes, like File.size.
const gib=1024*mb;
export const uploadRules={documentExtensions,count:8,video:gib,audio:gib,ordinary:gib,ordinaryTotal:gib,total:gib};
export const uploadLimit=uploadRules.total+256*1024;
export const mediaKind=name=>/\.mp4$/i.test(name)?'video':/\.(mp3|m4a|wav)$/i.test(name)?'audio':null;
export const isMedia=file=>file.kind==='video'||file.kind==='audio';
const sizeLimit=kind=>kind==='video'?uploadRules.video:kind==='audio'?uploadRules.audio:uploadRules.ordinary;
export const mp4Header=bytes=>bytes.length>=16&&bytes.toString('latin1',4,8)==='ftyp'&&
  (bytes.readUInt32BE(0)===1||bytes.readUInt32BE(0)>=16&&bytes.readUInt32BE(0)<=bytes.length);
function check(ok,message){if(!ok)throw Object.assign(Error(message),{status:400})}
const staging=new WeakMap();
export function discardUploads(files){
  for(const f of files){
    const temp=staging.get(f);
    if(temp){fs.rmSync(temp,{force:true});staging.delete(f)}
  }
}
export async function unpack(bytes,contentType){
  const files=[],writes=[];
  let body,invalid=false,total=0;
  const dir=path.join(root,'work','incoming');
  fs.mkdirSync(dir,{recursive:true});requireDirectory(dir);
  try{
    const form=busboy({headers:{'content-type':contentType},defParamCharset:'utf8',preservePath:true,
      limits:{files:uploadRules.count,fields:1,fieldSize:196609,fileSize:uploadRules.total+1}});
    for(const event of ['fieldsLimit','filesLimit'])form.on(event,()=>{invalid=true});
    form.on('field',(key,value,info)=>{
      if(key!=='payload'||info.valueTruncated||Buffer.byteLength(value)>196608){invalid=true;return}
      try{body=JSON.parse(value)}catch{invalid=true}
    });
    form.on('file',(key,source,{filename:name})=>{
      if(key!=='files'||!name){invalid=true;source.resume();return}
      const file={name,size:0},temp=path.join(dir,uid()+'.part');
      files.push(file);staging.set(file,temp);
      const hash=createHash('sha256');
      source.on('data',b=>{
        file.size+=b.length;total+=b.length;hash.update(b);
        if(total>uploadRules.total)invalid=true;
      });
      const out=fs.createWriteStream(temp,{flags:'wx',mode:0o600});
      writes.push(pipeline(source,out).then(()=>{file.hash=hash.digest('hex')},()=>{
        invalid=true;form.destroy(Error('写入上传文件失败'));
      }));
    });
    await pipeline(Readable.from(Buffer.isBuffer(bytes)?[bytes]:bytes),form);
    await Promise.all(writes);
    check(total<=uploadRules.total,'单次附件合计不能超过 1 GiB');
    check(!invalid&&body&&typeof body==='object'&&!Array.isArray(body)&&files.length&&files.every(f=>f.size),'附件无效，每次最多 8 个非空文件');
    for(const f of files){
      const temp=staging.get(f);
      if(f.size<=16*mb){
        f.bytes=await fs.promises.readFile(temp);discardUploads([f]);
      }else{
        const fd=await fs.promises.open(temp,'r');
        try{f.bytes=Buffer.alloc(1024);await fd.read(f.bytes)}finally{await fd.close()}
        const kind=parse(f);
        if(kind==='text'){
          const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
          let length=0,offset=0;f.index=[];
          for await(const chunk of fs.createReadStream(temp,{highWaterMark:mb})){
            check(!chunk.includes(0),'文本含二进制数据');
            const decoded=decoder.decode(chunk,{stream:true});
            if(!f.index.length||offset-f.index.at(-1)[0]>=4*mb)f.index.push([offset,length]);
            length+=decoded.length;offset+=Buffer.byteLength(decoded);
          }
          f.length=length+decoder.decode().length;
        }
        if(kind==='image')f.preview=await imagePreview({length:f.size,stream:()=>fs.createReadStream(temp)});
      }
    }
    return {body,files};
  }catch(e){
    await Promise.all(writes);discardUploads(files);
    if(e.status)throw e;
    check(false,'无法读取附件，请检查文件格式、UTF-8 编码及服务器空间');
  }
}
function parse(file){
  const {name,bytes}=file;
  check(typeof name==='string'&&name.length>0&&name.length<=180&&!/[\\/:<>"|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/u.test(name),'文件名无效');
  const kind=mediaKind(name);
  check(Buffer.isBuffer(bytes)&&bytes.length&&bytes.length<=sizeLimit(kind),'单个附件上限 1 GiB，文件不能为空');
  const ext=path.extname(name).slice(1).toLowerCase();
  if(kind){
    const header=bytes.toString('latin1',0,4);
    check(ext==='mp3'?header.startsWith('ID3')||bytes[0]===255&&(bytes[1]&224)===224:
      ext==='wav'?header==='RIFF'&&bytes.toString('latin1',8,12)==='WAVE':mp4Header(bytes),
      '媒体文件与后缀不符，请选择有效的 MP4、MP3、M4A 或 WAV');
    return kind;
  }
  const document=documentKind(ext,bytes);
  if(document)return document;
  let image;
  try{image=identify(bytes)}catch{}
  if(image&&image!=='svg')return 'image';
  check(!['png','jpg','jpeg','webp','gif','heic','bmp','tiff','avif'].includes(ext),'图片格式无效，请使用 PNG、JPEG、WebP 或 GIF');
  if(['csv','tsv'].includes(ext)){
    if((bytes[0]===255&&bytes[1]===254)||(bytes[0]===254&&bytes[1]===255))return 'office-csv';
    if(!staging.has(file)&&!bytes.includes(0)&&!isUtf8(bytes))return 'office-csv';
  }
  check(!bytes.includes(0)&&(staging.has(file)||isUtf8(bytes)),'不支持该格式，请上传 MP4、MP3、M4A、WAV、UTF-8 文本、图片、PDF 或 Office 文档');
  return 'text';
}
function folder(dir){
  const target=path.join(requireDirectory(dir),attachmentArchive);
  if(!fs.existsSync(target))fs.mkdirSync(target);
  return requireDirectory(target);
}
function rawPath(dir,id,suffix,limit=uploadRules.ordinary){
  if(!validId(id))throw Error('无效附件编号');
  const file=path.join(folder(dir),id+suffix),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>limit)throw Error('无法读取附件');
  return file;
}
function rawFile(...args){return fs.readFileSync(rawPath(...args))}
export function uploadSource(dir,file){
  if(file.size<=16*mb)return uploadedBytes(dir,file);
  const p=rawPath(dir,file.id,'.raw',file.size);
  check(fs.statSync(p).size===file.size,'原件大小已变化');
  return {length:file.size,range:(start,end)=>fs.createReadStream(p,{start,end}),stream:async function*(){
    const hash=createHash('sha256');
    for await(const b of fs.createReadStream(p,{highWaterMark:mb})){hash.update(b);yield b}
    if(file.hash&&hash.digest('hex')!==file.hash)throw Error('附件已更改');
  }};
}
function textPart(dir,file,offset,length){
  const fd=fs.openSync(rawPath(dir,file.id,'.raw'),'r');
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}),buf=Buffer.alloc(256*1024);
  let text='',n,pos=0;
  try{
    const index=JSON.parse(rawFile(dir,file.id,'.idx',65536));
    const point=index.findLast(row=>row[1]<=offset);
    if(point){pos=point[0];offset-=point[1]}
    while(text.length<length&&(n=fs.readSync(fd,buf,0,buf.length,pos))){
      pos+=n;
      const str=decoder.decode(buf.subarray(0,n),{stream:true});
      text+=str.slice(offset,offset+length-text.length);offset=Math.max(0,offset-str.length);
    }
    return text;
  }finally{fs.closeSync(fd)}

}
export function uploadedBytes(dir,file){
  const bytes=rawFile(dir,file.id,'.raw',sizeLimit(file.kind));
  if(bytes.length!==file.size||isMedia(file)&&digest(bytes)!==file.hash)throw Error('附件内容已发生变化');
  return bytes;
}
export function storeFiles(dir,files){
  check(Array.isArray(files)&&files.length<=uploadRules.count,'每次最多上传 8 个文件');
  const size=f=>staging.has(f)?f.size:f.bytes?.length||0;
  check(files.reduce((n,f)=>n+size(f),0)<=uploadRules.total,'每次最多上传 1 GiB');
  const kinds=files.map(parse);
  return files.map(({name,bytes},i)=>{
    const id=uid(),kind=kinds[i],file={id,kind,name,size:bytes.length};
    const incoming=files[i],temp=staging.get(incoming);
    if(temp){
      file.size=incoming.size;file.hash=incoming.hash;
      if(kind==='text'){file.length=incoming.length;fs.writeFileSync(path.join(folder(dir),id+'.idx'),JSON.stringify(incoming.index),{flag:'wx',mode:0o600})}
      if(kind==='image'){file.image=capture(dir,incoming.preview,name);file.original=true}
      fs.renameSync(temp,path.join(folder(dir),id+'.raw'));staging.delete(incoming);
      return file;
    }
    if(kind==='text')file.length=bytes.toString('utf8').length;
    if(isMedia(file))file.hash=digest(bytes);
    if(kind==='image')file.image=capture(dir,bytes,name);
    else fs.writeFileSync(path.join(folder(dir),id+'.raw'),bytes,{flag:'wx',mode:0o600});
    return file;
  });
}
export async function prepareFiles(job){
  const docs=job.attachments.filter(f=>!f.image&&!isMedia(f));
  const parts=[];
  for(const file of docs){
    if(job.cancel.signal.aborted)throw Error('已停止');
    if(file.kind==='text'&&file.size>16*mb){
      parts.push({id:file.id,name:file.name,length:file.length,content:textPart(job.dir,file,0,Math.floor(36000/docs.length))});
      continue;
    }
    const raw=uploadSource(job.dir,file);
    const text=file.kind==='text'?raw.toString('utf8'):await extractDocument(file.kind,raw,job.cancel.signal);
    if(file.kind!=='text')fs.writeFileSync(path.join(folder(job.dir),file.id+'.txt'),text,{flag:'wx',mode:0o600});
    file.length=text.length;
    file.truncated=file.kind!=='text'&&text.length>=500000;
    parts.push({id:file.id,name:file.name,length:text.length,extractionLimitReached:file.truncated,
      content:text.slice(0,Math.floor(36000/docs.length))});
  }
  return parts;
}
export function readAttachment(job,{id,offset}){
  const file=job.s.messages.flatMap(m=>m.attachments??[]).find(f=>f.id===id&&!f.image&&!isMedia(f));
  if(!file||!Number.isSafeInteger(offset)||offset<0)throw Error('本会话没有此文档或偏移量无效');
  if(file.kind==='text'&&file.size>16*mb)return {name:file.name,length:file.length,content:textPart(job.dir,file,offset,32000),extractionLimitReached:false};
  const text=rawFile(job.dir,id,file.kind==='text'?'.raw':'.txt').toString('utf8');
  return {name:file.name,length:text.length,content:text.slice(offset,offset+32000),extractionLimitReached:!!file.truncated};
}
