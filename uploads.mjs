import fs from 'node:fs';
import path from 'node:path';
import {isUtf8} from 'node:buffer';
import {digest,uid,validId} from './env.mjs';
import {attachmentArchive} from './files.mjs';
import {requireDirectory} from './spaces.mjs';
import {capture,identify} from './images.mjs';
import {extractDocument} from './runner.mjs';

const mb=1024*1024, formats=['docx','pptx','xlsx','pdf'];
// Shared with the paired browser. Keep every size in bytes, like File.size.
export const uploadRules={count:8,video:128*mb,audio:32*mb,ordinary:12*mb,ordinaryTotal:24*mb,total:192*mb};
export const uploadLimit=uploadRules.total+256*1024;
export const mediaKind=name=>/\.mp4$/i.test(name)?'video':/\.(mp3|m4a|wav)$/i.test(name)?'audio':null;
export const isMedia=file=>file.kind==='video'||file.kind==='audio';
const sizeLimit=kind=>kind==='video'?uploadRules.video:kind==='audio'?uploadRules.audio:uploadRules.ordinary;
export const mp4Header=bytes=>bytes.length>=16&&bytes.toString('latin1',4,8)==='ftyp'&&
  (bytes.readUInt32BE(0)===1||bytes.readUInt32BE(0)>=16&&bytes.readUInt32BE(0)<=bytes.length);
function check(ok,message){if(!ok)throw Object.assign(Error(message),{status:400})}
export async function unpack(bytes,contentType){
  let form,body;
  try{
    form=await new Response(bytes,{headers:{'content-type':contentType}}).formData();
    const meta=form.get('payload');
    if(typeof meta==='string'&&Buffer.byteLength(meta)<=100000)body=JSON.parse(meta);
  }catch(e){if(e.status)throw e}
  check(body&&typeof body==='object'&&!Array.isArray(body),'无法读取上传请求');
  const items=form.getAll('files');
  check(items.length>0&&items.length<=uploadRules.count,'每次最多上传 8 个文件');
  const files=[];
  for(const item of items){
    check(item instanceof File,'附件格式错误');
    check(item.size>0&&item.size<=sizeLimit(mediaKind(item.name)),'视频单个上限 128 MiB，音频 32 MiB，其他附件 12 MiB，文件不能为空');
    files.push({name:item.name,bytes:Buffer.from(await item.arrayBuffer())});
  }
  return {body,files};
}
function parse(file){
  const {name,bytes}=file;
  check(typeof name==='string'&&name.length>0&&name.length<=180&&!/[\\/:<>"|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/u.test(name),'文件名无效');
  const kind=mediaKind(name);
  check(Buffer.isBuffer(bytes)&&bytes.length&&bytes.length<=sizeLimit(kind),'视频单个上限 128 MiB，音频 32 MiB，其他附件 12 MiB，文件不能为空');
  const ext=path.extname(name).slice(1).toLowerCase();
  if(kind){
    const header=bytes.toString('latin1',0,4);
    check(ext==='mp3'?header.startsWith('ID3')||bytes[0]===255&&(bytes[1]&224)===224:
      ext==='wav'?header==='RIFF'&&bytes.toString('latin1',8,12)==='WAVE':mp4Header(bytes),
      '媒体文件与后缀不符，请选择有效的 MP4、MP3、M4A 或 WAV');
    return kind;
  }
  let image;
  try{image=identify(bytes)}catch{}
  if(image&&image!=='svg')return 'image';
  check(!['png','jpg','jpeg','webp','gif','heic','bmp','tiff','avif'].includes(ext),'图片格式无效，请使用 PNG、JPEG、WebP 或 GIF');
  if(formats.includes(ext)){
    check(ext==='pdf'?bytes.subarray(0,1024).includes('%PDF-'):bytes.length>=4&&bytes.readUInt16BE(0)===0x504b,'文档格式与后缀不符');
    return ext;
  }
  check(!bytes.includes(0)&&isUtf8(bytes),'不支持该格式，请上传 MP4、MP3、M4A、WAV、UTF-8 文本、图片、PDF 或 Office 文档');
  return 'text';
}
function folder(dir){
  const target=path.join(requireDirectory(dir),attachmentArchive);
  if(!fs.existsSync(target))fs.mkdirSync(target);
  return requireDirectory(target);
}
function rawFile(dir,id,suffix,limit=uploadRules.ordinary){
  if(!validId(id))throw Error('无效附件编号');
  const file=path.join(folder(dir),id+suffix),s=fs.lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>limit)throw Error('无法读取附件');
  return fs.readFileSync(file);
}
export function uploadedBytes(dir,file){
  const bytes=rawFile(dir,file.id,'.raw',sizeLimit(file.kind));
  if(bytes.length!==file.size||isMedia(file)&&digest(bytes)!==file.hash)throw Error('附件内容已发生变化');
  return bytes;
}
export function storeFiles(dir,files){
  check(Array.isArray(files)&&files.length<=uploadRules.count,'每次最多上传 8 个文件');
  const kinds=files.map(parse);
  const ordinary=files.filter((_,i)=>!['audio','video'].includes(kinds[i]));
  check(ordinary.reduce((n,f)=>n+f.bytes.length,0)<=uploadRules.ordinaryTotal,'图片和文档合计最多 24 MiB');
  check(files.reduce((n,f)=>n+f.bytes.length,0)<=uploadRules.total,'每次最多上传 192 MiB');
  return files.map(({name,bytes},i)=>{
    const id=uid(),kind=kinds[i],file={id,kind,name,size:bytes.length};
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
    const raw=rawFile(job.dir,file.id,'.raw');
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
  const text=rawFile(job.dir,id,file.kind==='text'?'.raw':'.txt').toString('utf8');
  return {name:file.name,length:text.length,content:text.slice(offset,offset+32000),extractionLimitReached:!!file.truncated};
}
