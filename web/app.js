const $=id=>document.getElementById(id);
const iconPaths={
 movie:'M3 5h18v14H3zM3 9h18M7 5l3 4m3-4 3 4m-6 3 4 2-4 2z',
 play:'M8 5v14l11-7z',
 clip:'M21 11.5 12 20.4a6 6 0 0 1-8.5-8.5l10-10a4 4 0 0 1 5.7 5.7L9.1 17.7a2 2 0 0 1-2.8-2.8l9.1-9.1',
 picture:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM3 17l5-5 4 4 4-4 5 5M15 8a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0',
 arrow:'M4 12h16m-6-6 6 6-6 6',plus:'M5 12h14M12 5v14',search:'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0m-2 6 6 6',
 laptop:'M4 17V5h16v12M2 19h20',exit:'M10 3H4v18h6m0-9h12m-5-5 5 5-5 5',menu:'M3 5h18M3 12h18M3 19h18',
 folder:'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z',
 layers:'m2 8 10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',review:'M8 5 2 12l6 7m8-14 6 7-6 7m-2-16-4 18',
 plan:'M10 6h11m-11 6h11m-11 6h11M2 5l2 2 3-4M2 11l2 2 3-4M2 18h4',
 close:'M6 6l12 12M6 18L18 6',download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',up:'M12 20V4m-7 7 7-7 7 7',
 stop:'M6 6h12v12H6z',copy:'M9 9h12v12H9zM5 15H3V3h12v2'};
function icon(node,key){
 node.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" fill="'+(key==='stop'?'currentColor':'none')+'" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+iconPaths[key]+'"/></svg>';
}
document.querySelectorAll('[data-icon]').forEach(b=>icon(b,b.dataset.icon));
for(let i=0;i<26;i++){
 const l=document.createElementNS('http://www.w3.org/2000/svg','path');
 l.setAttribute('d','M-35 '+(492+i*6)+' Q193 '+(72+i*5)+' 543 '+(415-i*5));l.setAttribute('opacity',.68-i*.02);
 $('arcs').append(l)
}
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n};
let toastTimer;
function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,3800)}
let desktopPairing='';
async function api(url,payload,files=[]){
 let options={};
 if(files.length){
   const form=new FormData();form.append('payload',JSON.stringify(payload));
   for(const file of files)form.append('files',file);
   return new Promise((resolve,reject)=>{
     const xhr=new XMLHttpRequest(),bar=$('transfer');
     xhr.open('POST','/api/'+url);xhr.responseType='json';
     bar.hidden=false;bar.firstElementChild.value=0;bar.lastElementChild.textContent='正在上传…';
     xhr.upload.onprogress=e=>{
       if(!e.lengthComputable)return;
       const percent=Math.floor(100*e.loaded/e.total);
       bar.firstElementChild.value=percent;
       bar.lastElementChild.textContent=percent<100?'正在上传 '+percent+'%':'正在接收附件…';
     };
     xhr.onload=()=>xhr.status===200&&xhr.response?.id?resolve(xhr.response):reject(Error(xhr.response?.error||'上传未成功，请检查连接后重试。'));
     xhr.onabort=xhr.onerror=()=>reject(Error('上传已中断，请检查连接后重试。'));
     xhr.onloadend=()=>bar.hidden=true;
     xhr.send(form);
   });
 }else if(payload)options={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)};
 const res=await fetch('/api/'+url,options);
 const r=await res.json();
 if(!res.ok)throw Error(r.error||'连接失败');
 if(url==='status'){
   const mode=res.headers.get('X-StarBridge-Desktop')||'';
   const version=res.headers.get('X-StarBridge-Client-Version');
   r.clientLabel=mode?(/^\d+\.\d+\.\d+$/.test(version)?'客户端 v'+version:'客户端 · 请重启更新'):
     (r.release?'网页版 v'+r.release:'网页版');
   for(const node of document.querySelectorAll('.client-version'))node.textContent=r.clientLabel;
   if(mode!==desktopPairing){
     desktopPairing=mode;
     if(mode==='conflict')toast('本机 MCP 已绑定其他浏览器的配对，请先核对原授权。');
     if(mode==='error')toast('网页可用，MCP 授权同步失败，请检查客户端窗口。');
   }
   $('pairNote').textContent=mode?'网页与本机 MCP 共用一次审批 · 授权有效期 30 天':'仅限个人可信设备 · 授权有效期 30 天';
 }
 return r;
}
const labels={waiting:'等待执行',running:'正在处理',starting:'正在连接',stopping:'正在停止',failed:'运行异常',stopped:'已停止',done:'已完成'};
const active=s=>['waiting','starting','running','stopping'].includes(s?.status);
let info={},selected=location.hash.slice(1),current=null,events,refreshTimer,epoch=0,loading=false,failedRequest;
const drafts=new Map();
const effortNames={medium:'中',high:'高',xhigh:'极高'};
const choices=new Map(),cards=new Map();
let newProvider='codex';
const providerId=()=>current?.provider??(selected?'codex':newProvider);
const isNeon=()=>providerId()==='antigravity';
const isMuse=()=>providerId()==='muse';
const hasVideoButton=()=>providerId()==='codex';
const providerName=id=>id==='muse'?'Muse.ai':id==='antigravity'?'Gemini Neon':'Codex';
const assistant=()=>providerName(providerId());
const neonProvider=()=>isNeon()&&info.providers?.find(p=>p.id==='antigravity');
const usingFlow=()=>neonProvider()?.imageEngine==='flow';
const imageService=m=>(m?m.imageEngine==='flow':usingFlow())?'Google Flow':isNeon()?'Antigravity':assistant();
const flowDrafts=new Map();
function configureFlow(){
 const data=neonProvider()?.flow,settings=$('flowSettings');
 settings.hidden=!data||!generating.has(selected);
 if(settings.hidden)return;
 const key=JSON.stringify(data);
 if(settings.dataset.key!==key){
   $('flowModel').replaceChildren(...Object.entries(data.models).map(([id,name])=>new Option(name,id)));
   $('flowAspect').replaceChildren(...data.aspects.map(a=>new Option(a==='auto'?'自动':a,a)));
   $('flowCount').replaceChildren(...Array.from({length:data.maxCount},(_,i)=>new Option((i+1)+' 张',i+1)));
   settings.dataset.key=key;
 }
 const {model,aspect,count}=flowDrafts.get(selected)??{};
 $('flowModel').value=model??Object.keys(data.models)[0];
 $('flowAspect').value=aspect??'auto';$('flowCount').value=count??1;
 for(const box of settings.querySelectorAll('select'))box.disabled=loading;
}
const flowInput=()=>({model:$('flowModel').value,aspect:$('flowAspect').value,count:Number($('flowCount').value)});
$('flowSettings').onchange=()=>flowDrafts.set(selected,flowInput());
const enabled=()=>info.providers?.some(p=>p.id===providerId())??true;
const isPicture=f=>/\.(png|jpe?g|webp|gif)$/i.test(f.name)||/^image\/(?:jpeg|png|gif|webp)$/i.test(f.type);
function paintProvider(){
 const menu=$('provider'),providers=info.providers??[{id:'codex',name:'Codex',version:info.version,model:info.model}];
 // Never silently route an existing draft or its files to a different service.
 if(!selected&&!providers.some(p=>p.id===newProvider)&&providers.length&&!$('text').value&&!picked().length&&!generating.has('')&&!videos.has('')){
   newProvider=providers[0].id;
 }
 const available=providers.find(p=>p.id===providerId());
 const label=p=>[p.name,p.model].filter(Boolean).join(' · ');
 const choose=!selected&&!available&&providers.length>0;
 const key=JSON.stringify([providers,choose]);
 if(menu.dataset.key!==key){
   menu.replaceChildren(...providers.map(p=>new Option(label(p),p.id)));menu.dataset.key=key;
   if(choose){const prompt=new Option('请选择可用模型','');prompt.disabled=true;menu.prepend(prompt)}
 }
 menu.value=choose?'':providerId();
 menu.hidden=!!selected||providers.length<2&&!choose;
 menu.disabled=loading||!!selected;
 $('model').hidden=!menu.hidden;
 $('model').textContent=available?label(available):!selected&&!providers.length?'暂无可用模型':assistant()+' 暂不可用';
 $('version').textContent=available?[available.name,available.version].filter(Boolean).join(' '):'服务不可用';
 $('welcomeTitle').textContent=available?'让 '+assistant()+' 帮你做点什么？':choose?'请选择可用模型':'暂无可用模型';
 const muse=isMuse();
 paintSkills(!!available&&!muse&&!!info.skillScope);
 $('welcomeText').textContent=!available?'历史会话仍可查看，已保存的图片和文件仍可下载。':
   muse?'直接发送消息开始对话，或点「生图」描述画面。上传参考图，还能继续改图。':
   '上传图片、参考视频或文档，分析内容，制作短片和可下载的文件。';
 $('effort').hidden=muse||!available;
 $('composer').classList.toggle('muse',muse);
 $('attach').hidden=$('generate').hidden=$('ideas').hidden=!available;
 for(const idea of $('ideas').children)idea.hidden=muse&&idea.id!=='makeArt';
 $('videoMode').hidden=$('makeVideo').hidden=!available||!hasVideoButton();
 $('files').accept=muse?'image/png,image/jpeg,image/webp,image/gif':'';
 $('attach').title=muse?'上传 PNG、JPEG、WebP 或 GIF 参考图。处理文档请新建 Codex 或 Neon 会话。':'上传 Word、Excel、PowerPoint、PDF、图片或音视频，也可拖放文件';
 $('attach').setAttribute('aria-label',muse?'上传参考图':'上传文件或参考视频');
 $('unavailable').hidden=!!available||active(current);
 $('unavailable').textContent=selected?'此模型已关闭或未接入。可查看历史、下载成品，重新开启后可继续对话。':
   choose?'原模型已关闭。草稿已保留，请选择其他模型再发送。':'管理员暂未开启可用模型。';
 $('generate').title='使用 '+imageService()+' 生图';
}
$('provider').onchange=()=>{
 if(loading||selected)return;
 if($('provider').value==='muse'){
   if(skillDrafts.has(selected)){paintProvider();return toast('请先移除本轮技能，Muse 共享侧聊不支持私人技能。')}
   if(picked().some(p=>!isPicture(p.file))){paintProvider();return toast('请先移除非图片附件。')}
 }
 newProvider=$('provider').value;saveDraft();
 if(!hasVideoButton())videos.delete(selected);
 render(false);$('text').focus();
};
const pendingFiles=new Map(),generating=new Set(),videos=new Set();
const isMovie=f=>/\.mp4$/i.test(f.name),isAudio=f=>/\.(mp3|m4a|wav)$/i.test(f.name);
const isMedia=f=>isMovie(f)||isAudio(f);
const picked=()=>pendingFiles.get(selected)||[];
const fileSize=size=>!size?'0 B':size>=1073741824?(size/1073741824).toFixed(2)+' GiB':size>=1048576?(size/1048576).toFixed(1)+' MiB':Math.max(1,Math.round(size/1024))+' KiB';
function chip(name,size,src,video=false,detail=''){
 const n=el('div','chip'),label=el('div');
 if(src){const i=el('img');i.src=src;i.alt=name;n.append(i)}
 else{const b=el('b');icon(b,video?'movie':'clip');n.append(b)}
 label.append(el('strong','',name),el('small','',detail||fileSize(size)));n.title=name;n.append(label);return n;
}
function mode(){
 const on=generating.has(selected),video=videos.has(selected),media=picked().some(p=>isMedia(p.file));
 configureFlow();
 const neon=neonProvider(),flow=usingFlow(),resetAt=flow?neon.flowPausedUntil:neon?.imageResetAt;
 const unavailable=flow&&!neon.flowAvailable,limited=unavailable||resetAt>Date.now(),busy=active(current);
 $('imageLimit').hidden=!limited;
 if(limited){
   const time=new Date(resetAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
   $('imageLimit').textContent=(unavailable?'Flow 未就绪，请联系管理员。':flow?'Flow 检测到异常活动，星桥暂停提交至本地时间 '+time+'。':
     'Gemini 生图额度已用完，预计本地时间 '+time+' 重置。')+(on?'可先编辑，恢复后手动发送。':'普通对话仍可使用。');
 }
 $('submit').disabled=loading||!info.account||!!selected&&!current||current?.status==='stopping'||!busy&&(!enabled()||on&&limited);
 $('videoMode').setAttribute('aria-pressed',String(video));
 $('videoHint').hidden=!hasVideoButton()||!video&&!media;
 $('videoHint').textContent=video?'制作 MP4 · 可用本会话素材，参考视频每个最多 1 GiB、5 分钟':
   '已添加音视频 · 直接发送可分析，点「视频」可制作 MP4';
 $('generate').setAttribute('aria-pressed',String(on));$('imageHint').hidden=!on;
 const refs=picked().filter(p=>p.url&&!isMedia(p.file)).length;
 $('imageHint').textContent=imageService()+(refs?' 图生图 · 已选择 '+refs+' 张参考图':' 文生图 · 添加图片即可用作参考');
 $('text').placeholder=!enabled()?'模型暂不可用':active(current)?'正在运行，可先写下下一条消息，或新建会话处理其他任务…':on?'描述要生成的图像或希望修改的部分…':
   video?'例如，按参考片的节奏剪辑产品图，保持圆弧构图，导出带字幕和无字幕两版…':
   media?'例如，分析这条视频的镜头切点和构图…':current?'继续对话…':isMuse()?'给 Muse.ai 发送消息…':'给 '+assistant()+' 发送任务…';
}
function paintFiles(){
 const tray=$('attachments');tray.replaceChildren();tray.hidden=!picked().length;
 for(const item of picked()){
   const movie=isMovie(item.file);
   const n=chip(item.file.name,item.file.size,movie?null:item.url,movie),b=el('button');
   if(movie){
     const play=el('button','local-play','预览');play.type='button';
     play.onclick=()=>playMovie(item.file,item.url);n.append(play);
   }
   b.type='button';b.setAttribute('aria-label','移除 '+item.file.name);icon(b,'close');
   b.onclick=()=>{
     if(loading)return;
     pendingFiles.set(selected,picked().filter(p=>p!==item));
     if(item.url)URL.revokeObjectURL(item.url);paintFiles();
   };
   if(picked().indexOf(item)>0){
     const left=el('button','','←');left.type='button';left.title='向前移动附件';
     left.onclick=()=>{
       const list=picked(),i=list.indexOf(item);
       if(!loading&&i>0){[list[i-1],list[i]]=[list[i],list[i-1]];paintFiles()}
     };
     n.append(left);
   }
   n.append(b);tray.append(n);
 }
 mode();
}
function addFiles(list){
 if(loading)return false;
 if(!enabled()){toast('请先选择可用模型。');return false}
 if(isMuse()&&[...list].some(f=>!isPicture(f))){toast('Muse.ai 只接收图片。上传 Office 文档请新建 Codex 或 Neon 会话。');return false}
 const all=[...picked().map(p=>p.file),...list];
 const limits=info.uploadRules,total=files=>files.reduce((n,f)=>n+f.size,0);
 if(!limits){toast('请刷新后重新添加附件。');return false}
 if(all.length>limits.count||all.some(f=>!f.size)){toast('每次最多 '+limits.count+' 个非空文件。');return false}
 for(const f of all){
   const maxBytes=isMovie(f)?limits.video:isAudio(f)?limits.audio:limits.ordinary;
   if(f.size>maxBytes){toast(f.name+' 单个文件上限为 '+fileSize(maxBytes)+'。');return false}
 }
 if(total(all)>limits.total||total(all.filter(f=>!isMedia(f)))>limits.ordinaryTotal){
   toast('每次附件合计最多 1 GiB。');return false;
 }
 if(all.some(isMedia))generating.delete(selected);
 const added=[...list].map(file=>({file,key:crypto.randomUUID(),url:isMovie(file)||/^image\/(png|jpeg|gif|webp)$/.test(file.type)?URL.createObjectURL(file):null}));
 pendingFiles.set(selected,[...picked(),...added]);paintFiles();return true;
}
$('attach').onclick=()=>$('files').click();
$('files').onchange=()=>{addFiles($('files').files);$('files').value='';$('text').focus()};
function selectMode(target,toggle){
 if(loading||target===videos&&!hasVideoButton())return;
 if(target===generating&&picked().some(p=>isMedia(p.file)))return toast('请先移除音视频附件，再使用生图。');
 const off=toggle&&target.has(selected);
 generating.delete(selected);videos.delete(selected);
 if(!off)target.add(selected);
 mode();$('text').focus();
}
$('generate').onclick=()=>selectMode(generating,true);
$('makeArt').onclick=()=>selectMode(generating);
$('videoMode').onclick=()=>selectMode(videos,true);
$('makeVideo').onclick=()=>selectMode(videos);
$('text').onpaste=e=>{if(e.clipboardData.files.length){e.preventDefault();addFiles(e.clipboardData.files)}};
$('desk').ondragover=e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();$('composer').classList.add('drag')}};
$('desk').ondragleave=e=>{if(!$('desk').contains(e.relatedTarget))$('composer').classList.remove('drag')};
$('desk').ondrop=e=>{e.preventDefault();$('composer').classList.remove('drag');addFiles(e.dataTransfer.files);$('text').focus()};
$('effort').onchange=()=>choices.set(selected,$('composer').elements.effort.value);
function online(yes){$('online').classList.toggle('offline',!yes);$('online').lastElementChild.textContent=yes?'已连接':'重新连接中'}
function showPair(s){
 if($('skillDialog').open)$('skillDialog').close();
 $('desk').hidden=true;$('connect').hidden=false;
 $('pending').hidden=!s.pending;$('pairForm').hidden=!!s.pending;
 $('pairDevice').textContent=s.name||'';
 $('expires').textContent=s.expires?'有效期至 '+new Date(s.expires).toLocaleTimeString('zh-CN')+' · 确认后自动进入':'';
}
$('pairForm').onsubmit=async e=>{
 e.preventDefault();$('pairBtn').disabled=true;
 try{showPair(await api('pair',{name:$('device').value}));schedule(1500)}catch(e){toast(e.message)}finally{$('pairBtn').disabled=false}
};
$('again').onclick=async()=>{
 clearTimeout(refreshTimer);epoch++;
 try{await api('pair/cancel',{});showPair({})}catch{schedule()}
};
$('logout').onclick=async()=>{
 const scope=desktopPairing==='shared'?'网页和本机 MCP 的共用':'';
 if(confirm('解除'+scope+'配对并停止本设备的任务？个人文件和会话会保留。')){
   await api('logout',{});location.replace('/');location.reload();
 }
};
function schedule(ms=90){clearTimeout(refreshTimer);refreshTimer=setTimeout(refresh,ms)}
let refreshing=false,refreshPending=false;
function watch(){
 if(events)return;
 events=new EventSource('/api/events');
 // Coalesce parallel streams without postponing refresh on every token.
 events.onmessage=e=>{
   if(e.data==='workspace')api('workspace').then(x=>{space=x;sidebar()}).catch(()=>{});
   online(true);
   if(refreshPending)return;
   refreshPending=true;
   if(!refreshing)schedule();
 };
 events.onerror=()=>{online(false);schedule(1400)};
}
async function refresh(){
 const n=++epoch;
 refreshing=true;refreshPending=false;
 try{
  const s=await api('status');if(n!==epoch)return;
  if(!s.paired){
    events?.close();events=null;
    const ended=!$('pending').hidden&&!s.pending;
    showPair(s);
    if(s.pending)schedule(2000);
    else if(info.paired)location.reload();
    else if(ended){toast('申请未通过或已过期，请核实后重新申请。');schedule(1500)}
    return;
  }
  if(info.paired&&(info.account!==s.account||info.skillScope!==s.skillScope)){location.replace('/');location.reload();return}
  $('desk').hidden=false;$('connect').hidden=true;online(true);
  const previousBoot=info.boot;syncDesk(s);info=s;watch();
  $('machine').textContent=s.name;
  $('projectLabel').textContent='我的工作区';
  if(selected&&!s.sessions.some(i=>i.id===selected)){selected='';history.replaceState(null,'',location.pathname)}
  const before=current;
  let data=null;
  if(selected){
    if(before?.id!==selected)data=await api('sessions/'+selected);
    else if(before.updated===s.sessions.find(x=>x.id===selected)?.updated)data=before;
    else{
      data=await api('tail',{id:selected,start:before.messages.findLastIndex(m=>m.type==='user'),boot:previousBoot});
      if(data.offset)data.messages=before.messages.slice(0,data.offset).concat(data.messages);
    }
  }
  if(n!==epoch)return;
  const changed=current?.id!==data?.id;
  if(changed){cards.clear();visibleMessages=80}
  current=data;sidebar();render(changed);schedule(12000);
 }catch(e){if(n===epoch){online(false);schedule(3000);if(!info.paired)toast('暂时无法连接星桥，正在重试。')}}
 finally{if(n===epoch){refreshing=false;if(refreshPending)schedule()}}
}
function sidebar(){
 const nav=$('recent');nav.replaceChildren();
 for(const src of [...info.sessions].sort((a,b)=>Number(!!space.sessions[b.id]?.pin)-Number(!!space.sessions[a.id]?.pin))){
  const meta=space.sessions[src.id]||{};
  if(meta.archive&&!$('query').value&&!active(src))continue;
  const s={...src,title:(meta.pin?'★ ':'')+(meta.title||src.title)};
  if(!s.title.toLowerCase().includes($('query').value.toLowerCase()))continue;
  const b=el('button',s.id===selected?'current':'');
  const stamp=new Date(s.updated).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'});
  const detail=el('small','',providerName(s.provider)+' · '+(active(s)?labels[s.status]:stamp));
  if(active(s))detail.prepend(el('em'));
  b.append(el('strong','',s.title),detail);b.title=s.title;b.onclick=()=>openSession(s.id);nav.append(b)
 }
 if(!nav.children.length)nav.append(el('p','',info.sessions.length?'未找到相关会话':'还没有历史会话'));
}
function openSession(id){
 if($('skillDialog').open)$('skillDialog').close();
 if($('contextDialog').open)$('contextDialog').close();
 if($('preview').open)$('preview').close();
 if($('player').open)$('player').close();
 cards.clear();
 saveDraft();selected=id;current=null;
 paintSkills(false);
 paintFiles();
 $('desk').classList.remove('open');$('text').value=readDraft(id);resize();
 history.replaceState(null,'',location.pathname+(id?'#'+id:''));
 $('submit').disabled=true;refresh();
}
$('fresh').onclick=()=>{openSession('');$('text').focus()};
$('query').oninput=sidebar;
$('menu').onclick=()=>$('desk').classList.add('open');
$('shade').onclick=()=>$('desk').classList.remove('open');
const preview=$('preview');
$('previewClose').onclick=()=>preview.close();
preview.onclick=e=>{if(e.target===preview)preview.close()};
preview.onclose=()=>{$('fullImage').removeAttribute('src');$('previewDownload').removeAttribute('href')};
async function downloadPng(img,name){
 try{
   await img.decode();
   const canvas=el('canvas');
   const scale=Math.min(1,4096/Math.max(img.naturalWidth,img.naturalHeight));
   canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
   canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
   canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
   const a=el('a');a.href=URL.createObjectURL(blob);a.download=name.replace(/\.svg$/i,'.png');
   a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
 }catch{toast('无法转换为 PNG，请下载原图。')}
}
async function referenceFile(session,{id,name,mime,size}){
 const res=await fetch('/api/sessions/'+session+'/images/'+id);
 if(!res.ok)throw Error();
 const blob=await res.blob();
 if(blob.size!==size||blob.type!==mime)throw Error();
 return new File([blob],name,{type:mime});
}
function restoreImageDraft(s){
 const request=s.messages.at(-2),failure=s.messages.at(-1);
 if(!isNeon()||!enabled()||s.status!=='failed'||failure?.type!=='image'||!failure.imageError||
    request?.type!=='user'||!request.generate||request.usePrevious||!request.attachments?.every(f=>f.image))return;
 const button=el('button','png',request.attachments.length?'恢复描述和参考图到输入框':'恢复描述到输入框');
 button.type='button';
 button.onclick=async()=>{
   const clear=()=>!loading&&!$('text').value&&!picked().length&&!videos.has(selected);
   if(!clear())return toast('请先保留或清空当前草稿和附件。');
   button.disabled=true;
   try{
     const files=await Promise.all(request.attachments.map(f=>referenceFile(s.id,f.image)));
     if(current?.id!==s.id||selected!==s.id||current.messages.at(-1)?.key!==failure.key||!clear()||!enabled())return;
     if(files.length&&!addFiles(files))return;
     if(usingFlow()&&request.flow)flowDrafts.set(s.id,request.flow);
     $('text').value=request.text;resize();selectMode(generating);
     toast('已恢复到输入框，请核对后手动发送。');
   }catch{toast('无法恢复参考图，请刷新后重试。')}
   finally{button.disabled=false}
 };
 return button;
}
function imageCard(m){
 if(cards.has(m.key))return cards.get(m.key);
 const {id,name,mime,size}=m.image;
 const src='/api/sessions/'+current.id+'/images/'+id;
 const card=el('figure','picture'),zoom=el('button','zoom'),img=el('img');
 const caption=el('figcaption'),meta=el('div'),download=el('a','download'),symbol=el('b');
 const detail=(m.image.width&&m.image.height?m.image.width+'×'+m.image.height+' · ':'')+fileSize(size);
 const service=imageService(m)+(m.flow?' · '+(neonProvider()?.flow?.models[m.flow.model]||m.flow.model):'');
 meta.append(el('strong','',name),el('small','',(m.nativeImage?service+(m.referenceCount?' 图生图 · ':' 文生图 · '):m.recovered?'从工作区恢复 · ':'')+detail));
 download.href=src+'/download';download.download=name;icon(symbol,'download');download.append(symbol,'下载原图');
 caption.append(meta);
 if(mime==='image/svg+xml'){
   const png=el('button','png','下载 PNG');
   png.onclick=()=>downloadPng(img,name);caption.append(png);
 }else{
   const ref=el('button','png reference','用作参考图');
   ref.onclick=async()=>{
     const session=selected;
     try{
       const file=await referenceFile(session,m.image);
       if(selected===session&&addFiles([file])&&!videos.has(selected)&&!picked().some(p=>isMedia(p.file)))selectMode(generating);
     }catch{toast('无法读取参考图，请刷新后重试。')}
   };
   caption.append(ref);
 }
 if(m.nativeImage){
   const reuse=el('button','png','复用提示词');
   reuse.onclick=()=>{
     const i=current.messages.findIndex(x=>x.image?.id===m.image.id);
     const req=current.messages.slice(0,i).findLast(x=>x.type==='user');
     if(!req||loading||active(current)||!enabled())return toast('请在空闲的原会话中使用');
     if($('text').value||picked().length)return toast('请先处理现有草稿或附件');
     if(req.flow&&usingFlow())flowDrafts.set(selected,req.flow);
     $('text').value=req.text;resize();saveDraft();selectMode(generating);
     toast('已填入原提示词，请核对当前引擎和参考图后发送');
   };
   caption.append(reuse);
 }
 caption.append(download);
 zoom.setAttribute('aria-label','放大查看 '+name);
 zoom.onclick=()=>{
   $('fullImage').src=src;$('fullImage').alt=name;$('previewName').textContent=name;
   $('previewDownload').href=download.href;$('previewDownload').download=name;preview.showModal();
 };
 img.alt=name;img.loading='lazy';
 img.onerror=()=>{zoom.replaceChildren(el('span','notice','无法预览图片，请检查连接或下载原图。'));zoom.disabled=true};
 img.src=src;zoom.append(img);card.append(zoom,caption);
 cards.set(m.key,card);return card;
}
const player=$('player'),movie=$('fullVideo');
$('playerClose').onclick=()=>player.close();
player.onclick=e=>{if(e.target===player)player.close()};
player.onclose=()=>{movie.pause();movie.removeAttribute('src');movie.load();$('videoDownload').removeAttribute('href')};
movie.onerror=()=>{if(movie.hasAttribute('src'))$('videoError').hidden=false};
function playMovie(file,src){
 $('videoName').textContent=file.name;
 $('videoDownload').hidden=src.startsWith('blob:');
 $('videoDownload').href=src+'/download';$('videoDownload').download=file.name;
 $('videoError').hidden=true;movie.src=src;
 player.showModal();movie.play().catch(()=>{});
}
function videoCard(file,reference=false){
 const src='/api/sessions/'+current.id+'/videos/'+file.id;
 const {duration,width,height,fps,audio}=file.media;
 const row=el('div','movie-card'),watch=el('button','watch'),thumb=el('span','movie-thumb'),play=el('b'),meta=el('div','file-detail');
 if(height>width)thumb.classList.add('portrait');
 watch.setAttribute('aria-label','播放 '+file.name);watch.onclick=()=>playMovie(file,src);
 if(file.poster){
   const poster=el('img');poster.alt='';poster.loading='lazy';poster.src='/api/sessions/'+current.id+'/images/'+file.poster.id;
   thumb.append(poster);
 }
 icon(play,'play');thumb.append(play);
 meta.append(el('strong','',file.name),el('small','',duration.toFixed(2)+' 秒 · '+width+'×'+height+' · '+fileSize(file.size)));
 if(!reference)meta.append(el('small','',Number(fps.toFixed(2))+' fps · H.264 · '+(audio?'AAC':'无声')));
 watch.append(thumb,meta);row.append(watch);
 if(!reference){
   const link=el('a','download'),symbol=el('b');
   link.href=src+'/download';link.download=file.name;icon(symbol,'download');link.append(symbol,'下载 MP4');
   row.append(link);
 }
 return row;
}
function downloadCard(file,recovered){
 if(file.mime==='video/mp4'&&file.media)return videoCard(file);
 const ext=(file.name.includes('.')?file.name.split('.').pop():'').toLowerCase();
 const formats=new Map([['docx',['Word 文档','W','word']],['xlsx',['Excel 工作簿','X','excel']],
   ['pptx',['PowerPoint 演示文稿','P','slides']],['pdf',['PDF 文档','PDF','pdf']]]);
 const [kind,mark,theme]=formats.get(ext)||[(ext.slice(0,10).toUpperCase()+' 文件').trim(),'↓','other'];
 const link=el('a','file-card '+theme);
 link.href='/api/sessions/'+current.id+'/files/'+file.id+'/download';
 link.download=file.name;link.title=file.name;link.setAttribute('aria-label','下载 '+file.name);
 const detail=el('div','file-detail');
 detail.append(el('strong','',file.name),el('small','',(recovered?'从工作区恢复 · ':'')+kind+' · '+fileSize(file.size)));
 const button=el('span','download'),symbol=el('b');icon(symbol,'download');button.append(symbol,'下载');
 link.append(el('b','file-icon',mark),detail,button);
 return link;
}
function showMessage(m){
 if(m.type==='user'){
   const n=el('div','user');
   if(m.attachments?.length){
     const tray=el('div','attachments');
     for(const f of m.attachments){
       if(f.kind==='video'&&f.media){tray.append(videoCard(f,true));continue}
       const src=f.image?'/api/sessions/'+current.id+'/images/'+f.image.id:null;
       const tag=chip(f.name,f.size,src,f.kind==='video',f.media?f.media.duration.toFixed(2)+' 秒 · '+fileSize(f.size):'');
       if(src){
         const link=el('button','thumb');link.setAttribute('aria-label','查看附件 '+f.name);
         link.onclick=()=>{
           $('fullImage').src=src;$('fullImage').alt=f.name;$('previewName').textContent=f.name;
           $('previewDownload').href=src+'/download';$('previewDownload').download=f.image.name;preview.showModal();
         };
         link.append(tag);tray.append(link);
       }else tray.append(tag);
       if(f.truncated)tray.append(el('small','','文档仅提取前 50 万字符'));
     }
     n.append(tray);
   }
   n.append(m.text);return n;
 }
 if(m.type==='assistant'){
   const n=el('section'),head=el('div','bubble-head'),img=el('img'),b=el('button'),v=el('div','answer');
   img.src='/mark.svg';img.alt='';icon(b,'copy');b.title='复制回复';b.setAttribute('aria-label',b.title);
   b.onclick=async()=>{try{await navigator.clipboard.writeText(m.text);toast('已复制')}catch{toast('请选中内容后手动复制')}};
   const label=[isNeon()?'Gemini Neon':m.model||current.model,m.effort&&('思考 '+effortNames[m.effort])].filter(Boolean).join(' · ');
   head.append(img,isNeon()?'Antigravity':assistant(),el('small','',label),b);format(v,m.text);
   n.append(head,v);return n;
 }
 if(m.type==='export'){
   if(m.status==='failed')return el('div','notice err',m.text);
   return el('div','notice run',m.status==='interrupted'?'已停止生成文件':m.text);
 }
 if(['files','command'].includes(m.type)){
   const d=el('details','action');
   d.dataset.key=m.key;d.append(el('summary','',(m.type==='files'?'文件变更':'临时副本测试')+' · '+({completed:'已完成',failed:'失败',inProgress:'执行中',interrupted:'已停止'}[m.status]||m.status)),el('pre','',m.text));
   return d;
 }
 if(m.type==='image')return el('div','notice run',m.status==='inProgress'?(m.progress?m.progress+'…':m.nativeImage?imageService(m)+(m.referenceCount?' 正在根据参考图生成图片…':' 正在生成图片…'):'正在读取图片…'):'已停止');
 return el('div','notice',m.text);
}
const contextDialog=$('contextDialog');
$('contextClose').onclick=()=>contextDialog.close();
contextDialog.onclose=()=>{
 $('contextRows').replaceChildren();
 $('contextFind').oninput=null;
};
$('contextButton').onclick=async()=>{
 const s=current;
 if(!s)return;
 let data;
 try{data=await api('sessions/'+s.id+'/context')}
 catch(e){toast(e.message);return}
 if(s.id!==current?.id||contextDialog.open)return;
 const status=$('contextStatus'),u=s.context;
 status.replaceChildren(el('strong','',s.messages.length+' 条记录 · '+data.assets.length+' 份素材'));
 if(u?.native||s.provider==='muse')status.append(el('p','','Muse 使用原侧聊。可引用本会话位图，不会自动转发历史原文。'));
 else if(u?.limit){
   const meter=el('progress');meter.max=u.limit;meter.value=u.chars;meter.setAttribute('aria-label','最近原文字符用量');
   status.append(meter,el('p','','最近一次组装包含 '+u.recent+' 条原文（'+u.chars.toLocaleString()+' / '+u.limit.toLocaleString()+' 字符），另选入 '+u.summaries+' 条早期摘录、'+u.included+' 份素材索引。'));
 }else status.append(el('p','',u?.direct?'本次直接生图，未使用历史对话。':'续聊时自动整理本会话记录。'));
 if(!data.persistent)status.append(el('p','err','索引暂不可写，已从原始记录重建。'));
 const search=$('contextFind'),rows=$('contextRows');
 const kinds={image:'图片',video:'视频',audio:'音频',document:'文档'};
 const captions=new Map(data.assets.filter(a=>a.picture).map(a=>[a.id,'图'+a.picture]));
 const entries=[...data.assets,...data.summary.slice().reverse()];
 const paint=()=>{
   const q=search.value.toLowerCase().trim();
   rows.replaceChildren();
   const matched=entries.filter(a=>!q||[a.name,a.description,a.abstract,a.request,a.brief,a.picture?'图'+a.picture:'',a.role?s.messages[a.n-1]?.text:''].some(t=>t?.toLowerCase().includes(q)));
   if(!matched.length)rows.append(el('p','notice','暂无匹配记录'));
   let pos=0;
   function page(){
     const end=Math.min(pos+40,matched.length);
     for(;pos<end;pos++){
       const a=matched[pos],m=s.messages[a.n-1],row=el('div','context-row'),body=el('div');
       if(a.role){
         const detail=el('details');
         detail.append(el('summary','',a.n+' · '+({user:'你',assistant:'助手'}[a.role]||'文件')+' · '+a.summary),el('pre','',m.text));
         row.append(detail);rows.append(row);continue;
       }
       if(a.picture){
         const img=el('img'),id=m.attachments?.find(f=>f.id===a.id)?.image?.id||a.id;
         img.loading='lazy';img.alt='图'+a.picture;img.src='/api/sessions/'+s.id+'/images/'+id;
         row.append(img);
       }
       const label=a.picture?'图'+a.picture:kinds[a.kind];
       body.append(el('strong','',label+' · '+a.name),el('small','','第 '+a.turn+' 轮 · '+(a.source==='upload'?'上传':'生成')+(a.media?.duration?' · '+Math.round(a.media.duration*10)/10+' 秒':'')));
       if(a.references?.length)body.append(el('small','','参考自 '+a.references.map(id=>captions.get(id)).filter(Boolean).join('、')));
       if(a.description||a.brief||a.abstract||a.request)body.append(el('p','',(a.description?'画面描述 · ':a.brief?'生成要求 · ':a.abstract?'文档摘录 · ':'当时要求 · ')+(a.description||a.brief||a.abstract||a.request)));
       row.append(body);
       if(a.bitmap||!isMuse()&&!a.picture){
         const ref=el('button','','引用');
         ref.onclick=()=>{
           if(current?.id!==s.id)return;
           const field=$('text'),mark=a.bitmap?'@图'+a.picture:'第'+a.turn+'轮的《'+a.name+'》';
           if(field.value.length+mark.length+2>field.maxLength)return;
           field.setRangeText(' '+mark+' ',field.selectionStart,field.selectionEnd,'end');
           contextDialog.close();resize();field.focus();
         };
         row.append(ref);
       }
       rows.append(row);
     }
     if(pos<matched.length){
       const more=el('button','','加载更多');more.onclick=()=>{more.remove();page()};rows.append(more);
     }
   }
   page();rows.scrollTop=0;
 };
 search.value='';search.oninput=paint;paint();contextDialog.showModal();
};
let visibleMessages=80;
function render(changed){
 const s=current,feed=$('feed'),n=$('messages');
 const follow=changed||feed.scrollHeight-feed.clientHeight-feed.scrollTop<90;
 $('welcome').hidden=!!s;n.hidden=!s;
 $('contextButton').hidden=!s;
 $('plan').hidden=!plans.has(selected);
 $('plan').textContent='工作流 · 后续 '+(plans.get(selected)?.length||0)+' 步 ×';
 $('heading').textContent=s?s.title:'新会话';
 const busy=active(s),count=info.sessions.filter(x=>active(x)&&x.status!=='waiting').length,limit=info.accountTaskLimit;
 const full=count>=limit;
 paintProvider();
 $('taskCount').textContent=limit?'进行中 '+count+'/'+limit:'';
 $('capacity').hidden=busy||!full||!enabled();
 $('capacity').textContent=full?'本账号已有 '+limit+' 个任务在运行。新任务将自动排队。':'';
 $('text').disabled=!busy&&!enabled()&&!$('text').value;
 $('effort').disabled=busy||loading||isMuse();
 $('composer').elements.effort.value=(!busy&&choices.get(selected))||s?.effort||'medium';
 $('submit').title=busy?'停止执行':'发送';$('submit').setAttribute('aria-label',$('submit').title);
 $('submit').classList.toggle('stop',busy);icon($('submit').firstElementChild,busy?'stop':'up');
 $('attach').disabled=$('generate').disabled=$('videoMode').disabled=loading;mode();
 if(s){
   const open=new Set([...n.querySelectorAll('details[open]')].map(x=>x.dataset.key));
   const nodes=[];
   if(s.messages.length>visibleMessages){
     const more=el('button','','加载更早的消息');
     more.onclick=()=>{const h=feed.scrollHeight;visibleMessages+=80;render(false);feed.scrollTop+=feed.scrollHeight-h};
     nodes.push(more);
   }
   for(const m of s.messages.slice(-visibleMessages)){
     if(m.type==='image'?['inProgress','interrupted'].includes(m.status):m.type!=='export'||m.status!=='completed')nodes.push(showMessage(m));
     if(m.files?.length){
       const group=el('div','file-list');
       for(const file of m.files)group.append(downloadCard(file,m.recovered));
       nodes.push(group);
     }
     if(m.fileError)nodes.push(el('div','notice err',m.fileError));
     if(m.image){
       const card=imageCard(m);
       const ref=card.querySelector('.reference');
       if(ref)ref.hidden=!enabled();
       nodes.push(card);
     }
     if(m.imageError)nodes.push(el('div','notice err',m.imageError));
   }
   n.replaceChildren(...nodes);
   n.querySelectorAll('details').forEach(d=>d.open=open.has(d.dataset.key));
   if(s.problem&&s.messages.at(-1)?.imageError!==s.problem)n.append(el('p','notice err',s.problem));
   const restore=restoreImageDraft(s);
   if(restore)n.append(restore);
   const attachments=s.messages.at(-1)?.attachments;
   if(isMuse()&&busy)n.append(el('p','notice run',s.museProgress?'Muse.ai · 正在'+s.museProgress+'…':'正在排队或打开 Muse 侧聊…'));
   else if((busy&&!s.messages.some(m=>['image','export'].includes(m.type)&&m.status==='inProgress'))||s.status==='stopped')n.append(el('p','notice '+(busy?'run':''),s.status==='starting'&&attachments?.length?
     attachments.some(f=>f.kind==='video')?'正在提取参考画面和镜头切点…':'正在读取附件…':s.status==='starting'?'正在连接 '+assistant()+'…':labels[s.status]));
   if(follow)feed.scrollTop=feed.scrollHeight;
 }else n.replaceChildren();
}
const resize=()=>{$('text').rows=Math.min(7,Math.max(2,$('text').value.split('\n').length))};
$('text').oninput=()=>{resize();saveDraft()};
document.querySelectorAll('[data-prompt]').forEach(b=>b.onclick=()=>{$('text').value=b.dataset.prompt;$('text').focus();resize()});
$('text').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();if(!active(current))$('composer').requestSubmit()}};
$('composer').onsubmit=async e=>{
 e.preventDefault();if(loading||$('submit').disabled)return;
 const id=selected;
 loading=true;$('submit').disabled=true;$('effort').disabled=true;$('provider').disabled=true;
 try{
   if(active(current))await api('stop',{id});
   else{
    const files=picked(),generate=generating.has(id),video=hasVideoButton()&&videos.has(id);
    const text=$('text').value.trim()||(!video&&!generate&&files.length?
      files.some(p=>isMovie(p.file))?'请分析参考视频的构图、镜头切点与节奏，说明如何用新素材制作类似短片。':'请阅读并分析所附文件。':'');
    if(!text){if(video||generate)toast(video?'请描述希望制作的视频。':'请描述希望生成或修改的图片。');$('text').focus();return}
    if(info.health&&((video||files.some(p=>isMedia(p.file)))&&!info.health.视频||
      files.some(p=>info.uploadRules.documentExtensions?.includes(p.file.name.split('.').pop().toLowerCase()))&&!info.health.文档读取)){
      throw Error('所需容器未就绪，请查看任务中心，并联系管理员检查 Docker。');
    }
    const original=$('text').value;
    saveDraft();
    const args={id,text,queue:true,account:info.account,provider:providerId(),generate};
    if(generate&&usingFlow())args.flow=flowInput();
    if(!isMuse())Object.assign(args,{video,effort:$('composer').elements.effort.value});
    const next=plans.get(id);
    if(next)args.steps=next;
    const choice=skillDrafts.get(id);
    const fingerprint=JSON.stringify([args,files.map(p=>p.key),choice?.id]);
    if(choice){
      if(isMuse())throw Error('共享侧聊不支持私人技能');
      args.skill=(await localSkills(info,localStorage)).invocation(choice.id);
      if(selected!==id||skillDrafts.get(id)!==choice)throw Error('已切换会话或技能，请重新发送。');
    }
    const slot=deskKey('receipt'+id),stamp=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(fingerprint)))).join('.');
    const pending=cacheRead(slot);
    if(pending){
      const receipt=await api('receipt',{key:pending.key});
      if(receipt.id){
        cacheWrite(slot,null);
        if(pending.stamp===stamp&&selected===id&&$('text').value===original){
          $('text').value='';saveDraft();plans.delete(id);skillDrafts.delete(id);
          for(const p of files)if(p.url)URL.revokeObjectURL(p.url);
          pendingFiles.delete(id);generating.delete(id);videos.delete(id);flowDrafts.delete(id);
        }
        toast('已找到上次提交，未重复发送');if(selected===id)openSession(receipt.id);return;
      }
    }
    failedRequest=pending?.stamp===stamp?pending:{stamp,key:crypto.randomUUID().replaceAll('-','')};
    cacheWrite(slot,failedRequest);
    const result=await api('send',{...args,requestId:failedRequest.key},files.map(p=>p.file));
    for(const p of files)if(p.url)URL.revokeObjectURL(p.url);
    pendingFiles.delete(id);generating.delete(id);videos.delete(id);flowDrafts.delete(id);
    skillDrafts.delete(id);
    failedRequest=null;cacheWrite(slot,null);plans.delete(id);choices.delete(id);
    if((selected===id?$('text').value:readDraft(id))===original){
      drafts.delete(id);cacheWrite(deskKey('draft'+id),null);
      if(selected===id)$('text').value='';
    }
    if(!id&&!readDraft(''))newProvider='codex';
    if(selected===id){resize();openSession(result.id)}
   }
 }catch(e){toast(e.message)}
 finally{loading=false;refresh()}
};
initSkills();
