import fs from 'node:fs';
import path from 'node:path';
import {digest,validId} from './env.mjs';
import {requireDirectory} from './spaces.mjs';
import {fileArchive,readWorkspaceFile} from './files.mjs';
import {capture,readSnapshot} from './images.mjs';
import {uploadedBytes,uploadSource} from './uploads.mjs';
import {isUtf8} from 'node:buffer';
import {extractDocument,exportDocuments,videoWorker} from './runner.mjs';
import {allowed,analyze} from './video.mjs';

const max=16*1024*1024;
const types=new Map(Object.entries({
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf:'application/pdf',zip:'application/zip',csv:'text/csv',txt:'text/plain',md:'text/markdown',
  json:'application/json',rtf:'application/rtf',odt:'application/vnd.oasis.opendocument.text',
  ods:'application/vnd.oasis.opendocument.spreadsheet',odp:'application/vnd.oasis.opendocument.presentation'
}));
function check(ok,message='文件不可用'){if(!ok)throw Error(message)}
function validName(name){
  return typeof name==='string'&&name.length>0&&name.length<=180&&name.isWellFormed()&&
    !/[\\/:<>"|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]|[. ]$/u.test(name)&&
    !/^(?:\.{1,2}$|(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$))/i.test(name);
}
function archive(root,create){
  const dir=path.join(requireDirectory(root),fileArchive);
  if(create&&!fs.existsSync(dir))fs.mkdirSync(dir);
  return requireDirectory(dir);
}
function describe(name,bytes,media){
  check(validName(name)&&Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=(media?8*max:max),'文件名无效、文件为空或超过大小限制');
  const ext=path.extname(name).slice(1).toLowerCase();
  if(ext==='mp4'||media)check(ext==='mp4'&&media?.codec==='h264','MP4 必须由 create_video 渲染并验证');
  if(['zip','docx','xlsx','pptx'].includes(ext))check(bytes.subarray(0,4).equals(Buffer.from('504b0304','hex')),'文档格式与扩展名不一致');
  if(ext==='pdf')check(bytes.subarray(0,5).toString()==='%PDF-'&&bytes.subarray(-1024).includes('%%EOF'),'PDF 文件不完整');
  const id=digest(name+'\0'+digest(bytes)).slice(0,32);
  if(media)return {id,name,size:bytes.length,mime:'video/mp4',media};
  return {id,name,size:bytes.length,mime:types.get(ext)||'application/octet-stream'};
}
export function readArtifact(root,file){
  check(validId(file?.id));
  const full=path.join(archive(root,false),file.id);
  const st=fs.lstatSync(full);
  check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size===file.size&&st.size<=(file.media?8*max:max));
  const bytes=fs.readFileSync(full),meta=describe(file.name,bytes,file.media);
  check(meta.id===file.id&&meta.mime===file.mime);
  return bytes;
}
export async function readOutput(job,{id,offset}){
  const file=job.s.messages.flatMap(m=>m.files??[]).find(f=>f.id===id);
  check(file&&!file.media&&Number.isSafeInteger(offset)&&offset>=0,'本会话没有此文档或偏移量无效');
  const kind=path.extname(file.name).slice(1).toLowerCase();
  const bytes=readArtifact(job.dir,file);
  let text;
  if(['pdf','xlsx','pptx','docx'].includes(kind)){
    if(job.outputText?.id!==id)job.outputText={id,text:await extractDocument(kind,bytes,job.cancel.signal)};
    text=job.outputText.text;
  }else{
    check(!bytes.includes(0)&&isUtf8(bytes),'仅可读取 UTF-8 文本、PDF、DOCX、XLSX 和 PPTX');
    text=bytes.toString('utf8');
  }
  return {name:file.name,length:text.length,content:text.slice(offset,offset+32000),extractionLimitReached:text.length>=500000&&['pdf','xlsx','pptx','docx'].includes(kind)};
}
function store(root,items){
  const dir=archive(root,true);
  return items.map(({meta,bytes})=>{
    const dest=path.join(dir,meta.id);
    if(fs.existsSync(dest))readArtifact(root,meta);
    else fs.writeFileSync(dest,bytes,{flag:'wx',mode:0o600});
    return meta;
  });
}
export function captureWorkspace(root,relative){
  const bytes=readWorkspaceFile(root,relative,max);
  return store(root,[{meta:describe(path.win32.basename(relative),bytes),bytes}]);
}
// The subprocess is untrusted. Its output can name a download, never a host path.
export function captureResults(root,results){
  check(Array.isArray(results)&&results.length>0&&results.length<=8,'请生成 1 到 8 个文件');
  const names=new Set();
  let total=0;
  const items=results.map(item=>{
    check(Array.isArray(item)&&item.length===2);
    const [name,encoded]=item;
    check(validName(name)&&!names.has(name.toLowerCase()),'请使用不同的有效文件名');
    names.add(name.toLowerCase());
    check(typeof encoded==='string'&&encoded.length<=4*Math.ceil(max/3));
    const bytes=Buffer.from(encoded,'base64');
    check(bytes.toString('base64')===encoded,'文件编码无效');
    total+=bytes.length;
    check(total<=max*2,'文件合计不能超过 32 MiB');
    return {meta:describe(name,bytes),bytes};
  });
  return store(root,items);
}
function inputsFor(job,ids,video){
  const limit=video?48:8,mb=video?256:32;
  check(Array.isArray(ids)&&ids.length<=limit&&ids.every(validId),'请用本会话中的附件编号，最多 '+limit+' 个');
  const names=new Set();
  let total=0;
  return ids.map(id=>{
    let name,bytes,media;
    for(const message of job.s.messages){
      const saved=message.files?.find(f=>f.id===id),attachment=message.attachments?.find(f=>f.id===id);
      if(saved){name=saved.name;media=saved.media;bytes=readArtifact(job.dir,saved);break}
      if(attachment){
        name=attachment.name;media=attachment.media;
        check(attachment.image||total+attachment.size<=mb*1024*1024,'输入合计不能超过 '+mb+' MiB');
        bytes=attachment.image?readSnapshot(job.dir,attachment.image):video?uploadSource(job.dir,attachment):uploadedBytes(job.dir,attachment);
        break;
      }
      if(message.image?.id===id){name=message.image.name;bytes=readSnapshot(job.dir,message.image);break}
    }
    check(bytes&&validName(name)&&!names.has(name.toLowerCase()),'仅可引用本会话中名称不重复的文件');
    names.add(name.toLowerCase());
    total+=bytes.length;
    check(total<=mb*1024*1024,'输入合计不能超过 '+mb+' MiB');
    return {name,bytes,media};
  });
}
export function selectedInputs(job,ids){
  return inputsFor(job,ids,false).map(({name,bytes})=>[name,bytes.toString('base64')]);
}
export async function createFiles(job,args,authorized){
  check(typeof args?.code==='string'&&args.code.trim()&&Buffer.byteLength(args.code)<=96000,'生成代码须非空且不超过 96000 字节');
  check(job.isolated&&authorized()&&!job.cancel.signal.aborted,'任务未授权或已停止');
  const files=await exportDocuments(args.code,selectedInputs(job,args.inputs),job.cancel.signal);
  check(authorized()&&!job.cancel.signal.aborted,'任务未授权或已停止');
  return captureResults(job.dir,files);
}

export async function inspectVideo(job,{id,times},authorized){
  allowed(job,authorized);
  check(Array.isArray(times)&&times.length<=8&&times.every(x=>Number.isFinite(x)&&x>=0&&x<300),
    '每次可指定 0 到 8 个非负秒数，空列表查看全片概览');
  const [{name,bytes,media}]=inputsFor(job,[id],true);
  check(media?.width&&/\.mp4$/i.test(name),'请使用本会话中的有效视频编号');
  const result=await analyze(name,bytes,job.cancel.signal,'inspect',times);
  allowed(job,authorized);
  return result;
}

export async function createVideo(job,args,authorized,checking){
  allowed(job,authorized);
  check(typeof args?.code==='string'&&args.code.trim()&&Buffer.byteLength(args.code)<=96000,'视频代码须非空且不超过 96000 字节');
  const inputs=inputsFor(job,args.inputs,true).map(({name,bytes})=>[name,bytes]);
  const results=await videoWorker({mode:'render',code:args.code},inputs,job.cancel.signal);
  allowed(job,authorized);
  checking?.();
  const items=[],sheets=[],names=new Set();
  for(const [name,bytes] of results){
    check(validName(name)&&/\.mp4$/i.test(name)&&!names.has(name.toLowerCase()),'请使用不同的有效 MP4 文件名');
    names.add(name.toLowerCase());
    const {media,sheet,times,poster}=await analyze(name,bytes,job.cancel.signal,'verify');
    allowed(job,authorized);
    items.push({meta:describe(name,bytes,media),bytes,poster});
    sheets.push({sheet,times});
  }
  for(const {meta,poster} of items)if(poster)meta.poster=capture(job.dir,Buffer.from(poster,'base64'),meta.name);
  return {files:store(job.dir,items),sheets};
}
