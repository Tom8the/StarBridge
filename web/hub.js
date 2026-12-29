let space={projects:[],sessions:{},stars:[]};
const plans=new Map(),hub=$('hub'),bodyPanel=$('hubBody');
function cacheRead(k){try{return JSON.parse(sessionStorage.getItem(k))}catch{return null}}
function cacheWrite(k,v){try{if(v===null)sessionStorage.removeItem(k);else sessionStorage.setItem(k,JSON.stringify(v))}catch{toast('当前窗口无法暂存草稿')}}
const deskKey=k=>'sb.'+info.skillScope+'.'+k;
function saveDraft(){
 if(!info.paired)return;
 const v=$('text').value;
 drafts.set(selected,v);cacheWrite(deskKey('draft'+selected),v||null);
 if(!selected)cacheWrite(deskKey('provider'),newProvider);
}
function readDraft(id){return drafts.get(id)??cacheRead(deskKey('draft'+id))??''}
function syncDesk(s){
 if(!info.paired){
   api('workspace').then(x=>{space=x;sidebar()}).catch(()=>{});
   info=s;
   if(selected&&!s.sessions.some(x=>x.id===selected))selected='';
   document.body.classList.toggle('night',!!cacheRead(deskKey('night')));
   newProvider=cacheRead(deskKey('provider'))||'codex';
   $('text').value=readDraft(selected);resize();
   if(cacheRead(deskKey('receipt'+selected)))toast('上次提交状态未知，请先检查任务中心。');
 }
 for(const x of info.sessions.filter(active)){
   const y=s.sessions.find(t=>t.id===x.id);
   if(y&&!active(y)){
     const msg=providerName(y.provider)+' · '+labels[y.status];toast(msg);
     if(document.hidden&&globalThis.Notification?.permission==='granted')try{new Notification('星桥',{body:msg})}catch{}
   }
 }
 if(hub.open&&$('hubTitle').textContent==='任务')tasks(s);
}
function action(label,fn){
 const b=el('button','',label);
 b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){toast(e.message);$('hubError').textContent=e.message}finally{b.disabled=false}};
 return b;
}
function card(title,sub,...buttons){
 const row=el('section','tile'),div=el('div');
 div.append(el('strong','',title),el('small','',sub));row.append(div,...buttons);return row;
}
const jump=id=>{hub.close();openSession(id)};
function tasks(s){
 bodyPanel.replaceChildren(el('p','', s.clientLabel+' · 服务端 v'+s.release+' · '+Object.entries(s.health||{}).map(([k,v])=>k+(v?' ✓':' 未就绪')).join('  ')));
 bodyPanel.append(action('切换明暗外观',()=>{
   document.body.classList.toggle('night');cacheWrite(deskKey('night'),document.body.classList.contains('night'));
 }));
 if(globalThis.Notification&&Notification.permission==='default')bodyPanel.append(action('允许完成通知',()=>Notification.requestPermission()));
 const rows=[...s.sessions].sort((a,b)=>Number(active(b))-Number(active(a))||b.updated-a.updated);
 if(!rows.length)bodyPanel.append(el('p','','还没有任务。发送第一条消息后，可在这里查看各会话最新进度。'));
 for(const x of rows){
   const row=card(x.title,providerName(x.provider)+' · '+labels[x.status]+(x.position?' · 队列第 '+x.position+' 位':'')+' · '+new Date(x.updated).toLocaleString(),action('查看',()=>jump(x.id)));
   if(active(x))row.append(action(x.status==='waiting'?'取消':'停止',async()=>{await api('stop',{id:x.id});refresh()}));
   bodyPanel.append(row);
 }
}
async function library(){
 const chosen=new Set(),items=await api('library'),list=el('div','gallery'),q=el('input'),type=el('select');
 q.placeholder='查找文件或会话';
 for(const [k,v] of Object.entries({all:'全部',stars:'收藏',images:'图片',files:'成品',videos:'视频',uploads:'附件'}))type.add(new Option(v,k));
 bodyPanel.replaceChildren(q,type,el('small','',items.length+' 项 · '+fileSize(items.reduce((a,x)=>a+(x.size||0),0))),list);
 bodyPanel.insertBefore(action('下载选中项 ZIP',async()=>{
   if(!chosen.size)throw Error('请先勾选文件');
   const r=await fetch('/api/bundle',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:[...chosen]})});
   if(!r.ok)throw Error('每次最多 32 项，共 128 MiB，请检查原件');
   const a=el('a');a.href=URL.createObjectURL(await r.blob());a.download='StarBridge.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
 }),list);
 function draw(){
   list.replaceChildren();
   for(const f of items.filter(x=>(type.value==='all'||type.value==='stars'&&space.stars.includes(x.id)||x.kind===type.value)&&(x.name+' '+x.title).toLowerCase().includes(q.value.toLowerCase()))){
     const url='/api/sessions/'+f.session+'/'+f.kind+'/'+f.id;
     const row=card(f.name,fileSize(f.size)+' · '+f.title,action('来源',()=>jump(f.session)));
     const a=el('a','','下载');a.href=url+'/download';a.download=f.name;row.append(a);
     if(f.kind==='images'||f.kind==='videos'){
       const preview=el(f.kind==='images'?'img':'video');preview.loading='lazy';preview.controls=true;preview.preload='none';preview.src=url;row.prepend(preview);
     }
     row.append(action('添加到输入框',async()=>{
       const target=selected;
       if(f.kind==='images'&&f.session!==selected&&isMuse())throw Error('Muse 只可引用当前会话图片');
       const r=await fetch(url+'/download');if(!r.ok)throw Error('无法读取原件');
       const file=new File([await r.blob()],f.name,{type:f.mime||''});
       if(target===selected&&addFiles([file]))hub.close();
     }));
     const box=el('input');box.type='checkbox';box.checked=chosen.has(f.id);
     box.onchange=()=>box.checked?chosen.add(f.id):chosen.delete(f.id);
     row.append(box,action(space.stars.includes(f.id)?'取消收藏':'收藏',async()=>{space=await api('workspace',{action:'star',id:f.id});draw()}));
     list.append(row);
   }
   if(!list.children.length)list.append(el('p','','没有匹配的文件'));
 }
 q.oninput=type.onchange=draw;draw();
}
async function presets(kind){
 const vault=await localSkills(info,{
   getItem:k=>localStorage.getItem(kind+k),
   setItem:(k,v)=>localStorage.setItem(kind+k,v),
   removeItem:k=>localStorage.removeItem(kind+k)
 });
 const name=el('input'),content=el('textarea'),model=el('select'),level=el('select'),flow=kind==='工作流',agent=kind==='助手';
 name.placeholder=kind+'名称';content.rows=6;
 content.placeholder=flow?'每行一个步骤，最多七步，发送前可以编辑首步':agent?'助手职责、输出格式与要求':'项目背景、偏好或知识。使用时将内容放入草稿供你核对。';
 for(const p of info.providers.filter(x=>x.id!=='muse'))model.add(new Option(p.name,p.id));
 for(const [id,label] of Object.entries(effortNames))level.add(new Option(label,id));
 bodyPanel.replaceChildren(el('p','','仅保存在此浏览器的当前配对中。应用后请核对草稿，发送的内容会进入会话。'),name,content);
 const skills=agent?(await localSkills(info,localStorage)).entries:[],binding=el('select');
 binding.add(new Option('不绑定技能',''));
 for(const x of skills)binding.add(new Option(x.name,x.id));
 if(agent)bodyPanel.append(model,level,binding);
 function apply(item){
   if(loading||active(current)||isMuse())throw Error('请先打开空闲的 Codex 或 Neon 会话');
   if(agent){
     if(!info.providers.some(p=>p.id===item.model)||selected&&providerId()!==item.model)throw Error('请新建会话并确认模型可用');
     const chosen=skills.find(x=>x.id===item.skill);
     if(item.skill&&!chosen)throw Error('已绑定技能被更新或移除，请重新编辑助手');
     if(chosen)skillDrafts.set(selected,{id:chosen.id,name:chosen.name});
     else skillDrafts.delete(selected);
     newProvider=item.model;choices.set(selected,item.level);
   }
   const steps=item.content.split(/\r?\n/).filter(x=>x.trim());
   if(flow){
     if(!confirm('将按顺序自动执行。后续行的【生图】和【视频】会启动对应引擎，可能消耗额度，Flow 使用共享账号。\n'+item.content))return;
     plans.set(selected,steps.slice(1));
   }
   $('text').value=(flow?steps[0]:item.content)+'\n'+$('text').value;
   saveDraft();resize();hub.close();render(false);$('text').focus();
 }
 bodyPanel.append(action('保存'+kind,async()=>{
   const n=name.value.trim(),c=content.value.trim();
   if(!n||!c||c.length>16000)throw Error('请输入名称和 16000 字以内的内容');
   if(flow&&(c.split('\n').length>7||c.split('\n').some(x=>!x.trim()||x.length>4000)))throw Error('每步 1 至 4000 字，最多 7 行');
   if(vault.find(n)&&!confirm('覆盖同名条目？'))return;
   await vault.put({name:n,content:c,model:model.value,level:level.value,skill:binding.value},true);await presets(kind);
 }));
 const samples=flow?[{name:'短片分镜与制作',content:'请为下列主题写一份三镜头竖屏脚本。\n【生图】根据脚本绘制一张竖版主视觉，不加文字。\n【视频】使用上一轮生成的图片和脚本制作带字幕的竖屏短片，导出 MP4。'},{name:'报告审校',content:'请根据下列材料起草报告。\n核查报告中的事实、数字与缺失信息，标明不确定项。\n依据审校结果输出最终报告。'}]:[];
 for(const item of [...vault.entries,...samples]){
   const row=card(item.name,(agent?providerName(item.model)+' · ':'')+item.content.slice(0,80),action('应用',()=>apply(item)),action('编辑',()=>{name.value=item.name;content.value=item.content;model.value=item.model;level.value=item.level;binding.value=item.skill||'';name.focus()}));
   if(item.id)row.append(action('移除',async()=>{if(confirm('移除此条本机记录？')){await vault.remove(item.name);await presets(kind)}}));
   bodyPanel.append(row);
 }
}
function searchDesk(){
 const q=el('input'),list=el('div');q.placeholder='全文检索当前账号';
 const search=action('搜索',async()=>{
   const hits=await api('search',{q:q.value});
   list.replaceChildren(el('p','',hits.length+' 条会话，最多显示 100 条'));
   for(const hit of hits)list.append(card(hit.title,hit.excerpt,action('查看',()=>jump(hit.id))));
 });
 q.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)search.click()};
 bodyPanel.append(q,search,list);
 if(current){
   const choice=el('select'),text=el('textarea');text.rows=6;
   for(const m of current.messages.filter(m=>['assistant','user'].includes(m.type)&&m.text).reverse()){
     choice.add(new Option(m.text.slice(0,50),m.text));
   }
   text.value=choice.value;choice.onchange=()=>text.value=choice.value;
   bodyPanel.append(el('h3','','从当前会话创建分支'),el('p','','只复制下面选中的文字到新草稿，发送前可切换服务。'),choice,text,action('创建分支',()=>{
     if(readDraft('')||pendingFiles.get('')?.length)throw Error('请先处理新会话草稿');
     newProvider='codex';jump('');$('text').value=text.value;resize();saveDraft();
   }));
 }
}
$('plan').onclick=()=>{plans.delete(selected);$('plan').hidden=true};
$('hubClose').onclick=()=>hub.close();
const hubError=el('p','notice err');hubError.id='hubError';bodyPanel.before(hubError);
for(const b of $('hubLinks').children)b.onclick=async()=>{
 const kind=b.textContent;
 $('hubTitle').textContent=kind;bodyPanel.replaceChildren();hubError.textContent='';hub.showModal();
 try{
   space=await api('workspace');
   if(kind==='项目')return projects();
   if(kind==='任务')tasks(info);
   else if(kind==='作品库')await library();
   else if(kind==='检索'){searchDesk();if(info.providers.length>1)compareDesk()}
   else await presets(kind);
 }catch(e){hubError.textContent=e.message}
};
refresh();

function projects(){
 const title=el('input'),note=el('textarea'),list=el('div');
 let editing='';
 title.placeholder='新项目名称';note.placeholder='项目记忆 · 账号内共享，只有点击引用并发送后才会进入模型上下文';note.rows=4;
 async function change(data){
   space=await api('workspace',data);sidebar();projects();
 }
 bodyPanel.replaceChildren(el('p','','项目用于整理会话和记忆。同一账号的项目共用工作区。'),title,note,action('保存项目',()=>change({action:'project',id:editing,title:title.value,note:note.value})),list);
 if(current){
   const id=current.id,m=space.sessions[id]||{};
   list.append(card(m.title||current.title,'当前会话',
     action(m.pin?'取消置顶':'置顶',()=>change({action:'pin',id})),
     action(m.archive?'恢复':'归档',()=>change({action:'archive',id})),
     action('改名',()=>{const title=prompt('会话显示名称',m.title||current.title);if(title)return change({action:'rename',id,title})})));
 }
 for(const p of [...space.projects,{id:'',title:'未分类'}]){
   const rows=info.sessions.filter(s=>(space.sessions[s.id]?.project||'')===p.id);
   const group=card(p.title,rows.length+' 个会话 · '+(p.note||'').slice(0,80));
   if(current)group.append(action('移入当前会话',()=>change({action:'move',id:current.id,project:p.id})));
   if(p.id)group.append(action('编辑',()=>{editing=p.id;title.value=p.title;note.value=p.note;title.focus()}),
     action('引用记忆',()=>{
       if(isMuse()||loading)throw Error('请先选择 Codex 或 Neon');
       $('text').value='项目资料（'+p.title+'）\n'+p.note+'\n'+$('text').value;resize();saveDraft();hub.close();
     }),action('删除',()=>{if(confirm('删除项目记忆？会话将保留。'))return change({action:'remove',id:p.id})}));
   list.append(group);
   for(const s of rows){
     const m=space.sessions[s.id]||{};
     list.append(action((m.archive?'已归档 · ':'')+(m.title||s.title),()=>jump(s.id)));
   }
 }
}

function compareDesk(){
 const q=el('textarea'),grid=el('div','gallery'),choices=[];
 q.placeholder='同时发送给所选模型的同一个问题（仅文字）';q.rows=4;
 bodyPanel.append(el('h3','','多模型对比'),q);
 for(const p of info.providers){
   const label=el('label'),box=el('input');box.type='checkbox';
   label.append(box,p.name+(p.id==='muse'?'（共享远端账号）':''));choices.push([box,p]);bodyPanel.append(label);
 }
 const run=action('新建并对比',async()=>{
   const targets=choices.filter(([b])=>b.checked).map(([,p])=>p);
   if(targets.length<2||!q.value.trim())throw Error('请填写问题并选择至少两项服务');
   if(!confirm('将问题分别提交至 '+targets.map(p=>p.name).join('、')+'。每个模型独立执行，可能消耗额度。'))return;
   const text=q.value;grid.replaceChildren();
   await Promise.all(targets.map(async p=>{
     const box=el('div'),answer=el('p','','正在提交…');box.append(el('strong','',p.name),answer);grid.append(box);
     try{
       const {id}=await api('send',{text,account:info.account,requestId:crypto.randomUUID().replaceAll('-',''),provider:p.id,queue:true});
       box.append(action('继续此会话',()=>jump(id)));
       while(hub.open&&box.isConnected){
         const s=await api('sessions/'+id);
         answer.textContent=s.problem||s.messages.findLast(m=>m.type==='assistant')?.text||labels[s.status];
         if(!active(s))break;
         await new Promise(resolve=>setTimeout(resolve,2200));
       }
     }catch{answer.textContent='提交或读取未确认，请先核对任务中心，勿重复发送。'}
   }));
 });
 bodyPanel.append(run,grid);
}
