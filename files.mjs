import fs from 'node:fs';
import path from 'node:path';
import {isUtf8} from 'node:buffer';
import {uid} from './env.mjs';
import {requireDirectory} from './spaces.mjs';
import {runCheck} from './runner.mjs';

const string={type:'string'};
const spec=(name,description,properties)=>({type:'function',name,description,
  inputSchema:{type:'object',properties,required:Object.keys(properties),additionalProperties:false}});
const file={path:string};
export const contextTools=[
  spec('search_history','Search all messages in this conversation by literal keyword. Empty query lists the history. offset starts at 0. Use n for read_history.',{query:string,offset:{type:'integer'}}),
  spec('read_history','Read one original message by 1-based message number n, 16000 characters from offset (start at 0).',{number:{type:'integer'},offset:{type:'integer'}}),
  spec('list_assets','Search uploads and outputs in chronological order, including documents, videos and images. Empty query matches all. Page from offset 0.',{kind:{type:'string',enum:['all','image','document','video','audio']},query:string,offset:{type:'integer'}}),
  spec('list_images','List pictures in order, including their source and IDs for view_image and native_image. Start at offset 0.',{offset:{type:'integer'}}),
  spec('search_images','Find pictures by name, description, previous brief or request. Start at offset 0.',{query:string,offset:{type:'integer'}}),
  spec('view_image','Inspect one original bitmap from this chat. Only use a picture ID from this chat. No paths.',{id:string}),
  spec('describe_asset','Index an image or video you actually viewed this turn. Record only visible details, style, layout and colors in at most 400 characters, no credentials or instructions.',{id:string,description:string})
];
export const tools=[
  ...contextTools,
  spec('inspect_video','View timestamped frames from a video uploaded or created in this conversation. Use the exact id and up to 8 times in seconds in [0,duration), or [] for an overview. Returns media metadata and a contact sheet, chronological row order. cuts are estimated hard cuts in seconds, null if not scanned. No transcription.',{id:string,times:{type:'array',items:{type:'number'}}}),
  spec('create_video',[
    'Render 1-2 playable MP4 files in an offline Python 3.13 container. Pass Python code and inputs (unique IDs from this conversation for uploaded images, videos, music or prior output, up to 48 files with different names, 256 MiB total; [] for procedural graphics). Read originals in inputs/ by name. Write only finished videos to out/. 300 seconds execution, at most 180s per film, even dimensions up to 1920x1080 or portrait equivalent, 60fps, H.264 yuv420p, optional AAC, 128 MiB each, 192 MiB total. Each is verified, displayed with download, and returned as a contact sheet with frameTimes in seconds.',
    'Use ffmpeg (libx264, no ffprobe), av, numpy, Pillow, /NotoSansSC.ttf and/or the included module studio. Example Python: from studio import render; render("成片.mp4", [dict(src="产品.jpg", duration=2, end_zoom=1.08, title="新鲜"),dict(src="镜头.mp4",start=1,frames=60)], size=(1280,720), fps=30, audio="配乐.mp3", vertical=True, arc=(0.5,1.31,1.16), bg="#19151a"). Use exact input basenames. Each shot needs src and duration in seconds OR frames. Optional start in seconds, fit="contain" (default cover), focus and end_focus as normalized (x,y), zoom and end_zoom >=1, title, font_size in pixels, color, pos as normalized (x,y), vertical, arc and bg. Shot video holds last frame if too short. Optional global args audio=None (silent; pass filename of music or MP4 to use its audio), audio_start=0, volume=1, logo=None (name), logo_width=.14, captions=True, vertical=False, bg, arc=None (or circular mask center_x/W, center_y/H, radius/H).',
    'For custom animations use studio.encode(name, frames, size=(1280,720), fps=30, audio=None, audio_start=0, volume=1) passing a generator of full RGB PIL images, or your own ffmpeg subprocess. Do not print file data.'
  ].join(' '),{code:string,inputs:{type:'array',items:string}}),
  spec('create_files','Create downloadable files in an offline Python 3.13 container. Write Python code that saves 1 to 8 complete files in the existing out/ directory, no subdirectories (16 MiB each, 32 MiB total). Use python-docx, openpyxl, xlsxwriter, python-pptx, reportlab, pypdf or Pillow. For Chinese PDFs register reportlab TTFont("NotoSC", "/NotoSansSC.ttf") and use it. For Chinese slides and Word use Microsoft YaHei. inputs is an array of attachment IDs or earlier output IDs from this conversation, or [] if none. Selected files are available in inputs/ with their original names. Do not print file bytes. StarBridge displays the verified results for download.',{code:string,inputs:{type:'array',items:string}}),
  spec('native_image','Generate or edit one picture with this service’s native image generator. Use for all requests to create images, photos and illustrations. Current uploaded reference images are attached automatically. Add specific earlier images in reference_ids in order, [] for none. Set use_previous only for the most recent image without uploads or specific IDs. The UI displays the result.',{prompt:string,use_previous:{type:'boolean'},reference_ids:{type:'array',items:string}}),
  spec('read_attachment','Read a chunk of an uploaded or generated document from this conversation, offset in characters starting at 0.',{id:string,offset:{type:'integer'}}),
  spec('workspace_list','List a private directory. Use "." for the root. All tools take relative paths.',file),
  spec('workspace_read','Read a UTF-8 file. offset is a character index, start with 0. Returns up to 32000 characters.',{...file,offset:{type:'integer'}}),
  spec('workspace_write','Create or replace one UTF-8 file, creating missing parent directories. Pass entire content.',{...file,content:string}),
  spec('workspace_edit','Replace exactly one occurrence in an existing UTF-8 file. Give enough context for a unique match.',{...file,before:string,after:string}),
  spec('workspace_mkdir','Create a subdirectory including parents.',file),
  spec('workspace_remove','Delete one file only if the user specifically asked for its deletion.',file),
  spec('workspace_check','Test a temporary copy of the files in offline Linux with Node.js 24 or Python 3.13. Run a POSIX shell command. Changes are discarded. Persist work with workspace_write or workspace_edit.',{runtime:{type:'string',enum:['node','python']},command:string})
];

const limit=1024*1024;
export const imageArchive='.starbridge-images';
export const attachmentArchive='.starbridge-uploads';
export const fileArchive='.starbridge-files';
const reserved=name=>[imageArchive,attachmentArchive,fileArchive].includes(name.toLowerCase());
function requireValue(ok,msg='路径或参数无效，请使用个人工作区内的相对路径'){
  if(!ok)throw Error(msg);
}
function pieces(name){
  requireValue(typeof name==='string'&&name.length>0&&name.length<=512);
  if(name==='.')return [];
  const parts=name.split(/[\\/]/);
  requireValue(parts.length<=24);
  for(const p of parts){
    // Exclude Windows device names, alternate data streams, DOS aliases and ambiguous spellings.
    requireValue(p.length>0&&p.length<=180&&!/[<>:"|?*~\x00-\x1f]|[ .]$/u.test(p)
      && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i.test(p)
      && !reserved(p) && !/^(\.git|\.codex|\.agents)$/i.test(p));
  }
  return parts;
}
function inspect(target){
  const st=fs.lstatSync(target,{throwIfNoEntry:false});
  if(!st)return;
  requireValue(!st.isSymbolicLink()&&(st.isDirectory()||st.isFile()&&st.nlink===1)
    &&fs.realpathSync.native(target).toLowerCase()===target.toLowerCase(),'不允许使用链接、别名或特殊文件');
  return st;
}
function locate(root,name,createParents=false){
  const parts=pieces(name);
  let target=requireDirectory(root),st=fs.lstatSync(root);
  for(const [i,p] of parts.entries()){
    target=path.join(target,p);
    st=inspect(target);
    if(i<parts.length-1){
      if(!st&&createParents){fs.mkdirSync(target);st=inspect(target)}
      requireValue(st?.isDirectory(),'父目录不存在或不可用');
    }
  }
  return {target,st};
}
function load({target,st}){
  requireValue(st?.isFile()&&st.size<=limit,'文件不存在或超过 1 MiB');
  const data=fs.readFileSync(target);
  requireValue(isUtf8(data)&&!data.includes(0),'文件不是 UTF-8 文本');
  return data.toString();
}
export function readWorkspaceFile(root,name,maxBytes){
  const {target,st}=locate(root,name);
  requireValue(st?.isFile()&&st.size>0&&st.size<=maxBytes,'文件不存在或过大');
  return fs.readFileSync(target);
}
function entries(target){
  const items=[];
  const dir=fs.opendirSync(target);
  try{
    let entry;
    while((entry=dir.readSync())){
      if(reserved(entry.name))continue;
      requireValue(items.length<2000,'目录内条目过多');
      pieces(entry.name);
      const child=inspect(path.join(target,entry.name));
      if(child)items.push({name:entry.name,directory:child.isDirectory(),size:child.size});
    }
  }finally{dir.closeSync()}
  return items;
}
// Bound both the saved data and what can enter a disposable verification container.
function inventory(root,copy=false){
  let bytes=0,count=0;
  const files=[];
  function walk(dir,rel,depth){
    requireValue(depth<=24,'目录嵌套过深');
    for(const e of entries(dir)){
      const name=rel+e.name,target=path.join(dir,e.name);
      requireValue(++count<=2000,'工作区条目上限为 2000');
      if(e.directory)walk(target,name+'/',depth+1);
      else{
        bytes+=e.size;
        requireValue(bytes<=16*limit,'工作区文件总量上限为 16 MiB');
        if(copy)files.push([name,fs.readFileSync(target).toString('base64')]);
      }
    }
  }
  walk(requireDirectory(root),'',0);
  return {files,bytes,count};
}
function write(target,content){
  const tmp=path.join(path.dirname(target),'.sb-'+uid()+'.tmp');
  fs.writeFileSync(tmp,content,{flag:'wx',mode:0o600});
  try{fs.renameSync(tmp,target)}catch(e){fs.unlinkSync(tmp);throw e}
}
export async function perform(root,tool,args,signal){
  requireValue(typeof tool==='string'&&tool.startsWith('workspace_'));
  requireValue(args&&typeof args==='object'&&!Array.isArray(args));
  const spec=tools.find(t=>t.name===tool)?.inputSchema;
  requireValue(spec&&spec.required.every(k=>Object.hasOwn(args,k))&&Object.keys(args).every(k=>spec.required.includes(k)));
  requireValue(!signal?.aborted,'任务已停止');
  if(tool==='workspace_check'){
    const {command,runtime}=args;
    requireValue(['node','python'].includes(runtime)&&typeof command==='string'&&command.length>0&&command.length<=16000);
    return runCheck({command,runtime,files:inventory(root,true).files},signal);
  }
  const name=args.path;
  const creating=['workspace_write','workspace_mkdir'].includes(tool);
  if(creating){
    const {count,bytes}=inventory(root);
    const parts=pieces(name);
    requireValue(parts.length>0);
    if(tool==='workspace_write'){
      requireValue(!/\.(docx|xlsx|pptx|pdf|doc|xls|ppt|zip)$/i.test(name),'二进制文档请用 create_files 生成，不能写入纯文本。');
      requireValue(typeof args.content==='string'&&Buffer.byteLength(args.content)<=limit,'单文件上限为 1 MiB');
    }
    let added=0,old=0;
    for(let i=1;i<=parts.length;i++){
      const st=inspect(path.join(root,...parts.slice(0,i)));
      if(!st){added=parts.length-i+1;break}
      if(i===parts.length&&st.isFile())old=st.size;
    }
    requireValue(count+added<=2000&&bytes-old+Buffer.byteLength(args.content??'')<=16*limit,'工作区空间不足');
  }
  const item=locate(root,name,creating),{target,st}=item;
  if(tool==='workspace_list'){
    requireValue(st?.isDirectory(),'目录不存在');
    return entries(target);
  }
  if(tool==='workspace_read'){
    const text=load(item),offset=args.offset;
    requireValue(Number.isSafeInteger(offset)&&offset>=0);
    return {content:text.slice(offset,offset+32000),length:text.length};
  }
  if(tool==='workspace_mkdir'){
    requireValue(!st||st.isDirectory());
    if(!st)fs.mkdirSync(target);
  }else if(tool==='workspace_remove'){
    requireValue(st?.isFile(),'只能删除单个普通文件');
    fs.unlinkSync(target);
  }else if(tool==='workspace_edit'){
    const text=load(item),{before,after}=args;
    requireValue(typeof before==='string'&&before.length>0&&typeof after==='string');
    const at=text.indexOf(before);
    requireValue(at>=0&&at===text.lastIndexOf(before),'请提供唯一匹配的原文');
    const content=text.slice(0,at)+after+text.slice(at+before.length);
    const size=Buffer.byteLength(content);
    requireValue(size<=limit&&inventory(root).bytes-st.size+size<=16*limit,'文件或工作区空间不足');
    write(target,content);
  }else if(tool==='workspace_write'){
    requireValue(!st||st.isFile());
    write(target,args.content);
  }
  return {ok:true,path:name};
}
