const $=id=>document.getElementById(id);
const node=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e};
const button=(label,click,cls)=>{const b=node('button',cls,label);b.onclick=click;return b};
const empty=text=>node('p','empty',text);
const day=t=>new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const state={waiting:'排队中',starting:'正在连接',running:'进行中',stopping:'正在停止',done:'已完成',failed:'失败',stopped:'已停止'};
const store='starbridge.admin';
let key=sessionStorage.getItem(store),timer,epoch=0,until,tag='',owner='',selected='',scope='all',tab='chat';
let accounts=[],sessions=[],current,opening=false;
let models=[],changing=false;
const blobs=new Map();
function release(){
 $('preview').close();$('large').removeAttribute('src');
 for(const src of blobs.values())URL.revokeObjectURL(src);
 blobs.clear();
}
function lock(message){
 clearTimeout(timer);epoch++;release();key=null;sessionStorage.removeItem(store);
 $('settings').close();$('switches').replaceChildren();models=[];$('models').disabled=true;
 $('pairings').close();$('applicants').replaceChildren();$('requests').disabled=true;
 $('pairResult').textContent='';pairings=[];pairingBusy=false;
 accounts=[];sessions=[];current=null;owner=selected=tag='';scope='all';tab='chat';
 for(const id of ['people','threads','feed','stats','devices','title','subtitle','summary','filename'])$(id).replaceChildren();
 $('filter').value=$('query').value='';
 $('desk').hidden=true;$('gate').hidden=false;
 $('progress').textContent=message;
}
async function api(url,payload,open=false){
 const headers={};
 if(key)headers.Authorization='Bearer '+key;
 if(open)headers['X-View']='open';
 const opts={headers,cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(10000)};
 if(payload){opts.method='POST';headers['Content-Type']='application/json';opts.body=JSON.stringify(payload)}
 const before=key;
 const r=await fetch(url,opts);
 if(before!==key)throw Error();
 if(r.status===401)lock('本次授权已失效。');
 if(!r.ok)throw Error();
 return r;
}
async function login(){
 const ticket=new URLSearchParams(location.hash.slice(1)).get('launch');
 if(location.hash)history.replaceState(null,'',location.pathname);
 try{
   if(!ticket&&!key)return lock('当前页面尚未授权。');
   if(ticket){key=null;sessionStorage.removeItem(store)}
   const response=ticket?await api('/launch',{ticket}):await api('/verify');
   const r=await response.json();
   if(ticket)key=r.token;
   sessionStorage.setItem(store,key);until=r.expires;
   $('expires').textContent='授权至 '+day(until);
   $('desk').hidden=false;$('gate').hidden=true;
   $('detail').hidden=true;$('overview').hidden=false;
   refresh();
 }catch{lock('打开失败，链接已失效或星桥服务不可用。')}
}
$('lock').onclick=async()=>{try{await api('/logout',{})}catch{}finally{lock('已退出管理后台。')}};
let pairings=[],pairingBusy=false;
$('requests').onclick=()=>{$('pairResult').textContent='';$('pairings').showModal();refresh()};
$('closeRequests').onclick=()=>$('pairings').close();
function renderRequests(items){
 pairings=items;$('requests').disabled=false;
 $('pendingCount').textContent=String(items.length);
 $('requests').classList.toggle('waiting',items.length>0);
 const list=$('applicants');
 list.replaceChildren(...items.map(p=>{
   const row=node('div','applicant'),summary=node('section');
   const time=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
   summary.append(node('strong','',p.name),node('small','',(p.kind==='mcp'?'MCP':'网页')+' · '+p.ip),
     node('small','',time(p.created)+' 申请 · '+time(p.expires)+' 到期'));
   const deny=button('拒绝',()=>decide(p,'decline'),'deny'),allow=button('通过',()=>decide(p,'approve'),'allow');
   deny.disabled=allow.disabled=pairingBusy;
   row.append(summary,deny,allow);return row;
 }));
 if(!items.length)list.append(empty('暂无待处理申请'));
}
async function decide(p,action){
 if(!key||pairingBusy||!pairings.includes(p))return;
 pairingBusy=true;renderRequests(pairings);const result=$('pairResult');
 result.textContent='正在处理…';
 try{
   await api('/pairing',{request:p.request,action});
   result.textContent=(action==='approve'?'已通过并新建独立账号 · ':'已拒绝 · ')+p.name;
   pairings=pairings.filter(x=>x.request!==p.request);
 }catch{result.textContent='无法确认结果，请核对申请是否已过期或处理。'}
 finally{pairingBusy=false;if(key){renderRequests(pairings);tag='';refresh()}}
}
$('models').onclick=()=>{settingsStatus();$('settings').showModal()};
$('dismiss').onclick=()=>$('settings').close();
function settingsStatus(text='',error=false){
 const none=!models.some(p=>p.available&&p.enabled);
 $('settingResult').textContent=text||(none?'未开启任何可用模型，客户端目前仅能查看历史。':'设置自动保存，服务重启后仍然有效。');
 $('settingResult').classList.toggle('off',error||none);
}
function renderModels(list){
 models=list;$('models').disabled=false;
 const neon=models.find(m=>m.id==='antigravity'),engine=$('engine');
 engine.value=neon.imageEngine;engine.disabled=changing||!neon.available;
 engine.options[0].disabled=!neon.flowAvailable;
 $('flowMode').value=neon.flowMode;
 $('flowMode').disabled=changing||!neon.flowAvailable||neon.imageEngine!=='flow';
 $('modeInfo').textContent=neon.imageEngine!=='flow'?'选择 Google Flow 后可更改调用方式。':
    neon.flowMode==='chrome'?'通过服务器 Chrome 操作 Flow 网页生图，可能会打开浏览器窗口。':'由 gflow 按任务自动选择直接请求或网页操作。';
 $('engineInfo').textContent=!neon.flowAvailable?'Flow 未就绪，请检查服务器配置。':
   neon.flowPausedUntil>Date.now()?'Flow 已暂停提交至 '+day(neon.flowPausedUntil)+'，不会自动重发。':
   'Flow 使用服务器已绑定的 Google 账号，共用生图额度。切换仅对新请求生效，失败时不会自动换引擎。';
 for(const p of list){
   let row=$('setting-'+p.id);
   if(!row){
     row=node('div','setting');row.id='setting-'+p.id;
     const toggle=button('',()=>changeModel(p.id));
     toggle.setAttribute('role','switch');toggle.setAttribute('aria-label',p.name);
     row.append(node('strong'),node('span'),toggle);$('switches').append(row);
   }
   const [label,status,toggle]=row.children,on=p.available&&p.enabled;
   label.replaceChildren(p.name,node('small','',p.id==='muse'?'网页版 · 共用服务器的 Muse 登录':p.model||'服务器指定模型'));
   status.textContent=!p.available?'未接入':on?'已开启':'已关闭';
   status.className=on?'live':'';
   toggle.setAttribute('aria-checked',String(on));toggle.disabled=changing||!p.available;
 }
}
$('engine').onchange=()=>changeImageSetting('/image-engine',{engine:$('engine').value});
$('flowMode').onchange=()=>changeImageSetting('/flow-mode',{mode:$('flowMode').value});
async function changeImageSetting(route,payload){
 if(changing||!key)return;
 changing=true;$('engine').disabled=$('flowMode').disabled=true;settingsStatus('正在保存…');
 try{
   models=(await (await api(route,payload)).json()).providers;
   settingsStatus('已切换，仅对新收到的生图请求生效。');
 }catch{settingsStatus('无法确认保存结果，请核对生图设置。',true)}
 finally{changing=false;if(key){renderModels(models);tag='';refresh()}}
};
async function changeModel(id){
 const p=models.find(item=>item.id===id);
 if(changing||!p?.available||!key)return;
 changing=true;renderModels(models);settingsStatus('正在保存…');
 try{
   const data=await (await api('/providers',{id,enabled:!p.enabled})).json();
   models=data.providers;
   settingsStatus(models.some(m=>m.enabled&&m.available)?p.name+(p.enabled?' 已关闭。':' 已开启。'):'');
 }catch{settingsStatus('无法确认保存结果，请检查连接和最新开关状态。',true)}
 finally{changing=false;if(key){renderModels(models);tag='';refresh()}}
}
function account(id){return accounts.find(a=>a.id===id)}
function rebuild(nav,items){
 const scroll=nav.scrollTop;
 nav.replaceChildren(...items);nav.scrollTop=scroll;
}
function people(){
 const filter=$('filter').value.toLowerCase().trim();
 const items=[];
 for(const a of [{id:'',name:'全部账号',count:accounts.reduce((n,x)=>n+x.count,0)},...accounts]){
   if(a.id&&filter&&![a.name,a.id,...a.devices.map(d=>d.name)].some(v=>v.toLowerCase().includes(filter)))continue;
   const b=button('',()=>{owner=a.id;select('')});
   b.setAttribute('aria-pressed',owner===a.id);
   const row=node('div','line');
   if(a.id)row.append(node('i','dot'+(a.online?' live':'')));
   row.append(node('strong','',a.name),node('span',a.active?'live':'',a.active?a.active+' 进行中':a.count+' 会话'));
   b.append(row);
   if(a.id)b.append(node('small','',a.id.slice(0,10)+' · '+a.devices.length+' 台设备'));
   items.push(b);
 }
 $('accountCount').textContent=accounts.filter(a=>a.online).length+' 在线 / '+accounts.length;
 rebuild($('people'),items);
}
function threads(){
 const list=sessions.filter(s=>(!owner||s.owner===owner)&&(scope==='all'||(scope==='active'?s.active:s.files)));
 $('sessionCount').textContent=list.length+' 条';
 for(const b of $('filters').children)b.setAttribute('aria-pressed',b.dataset.scope===scope);
 const items=list.map(s=>{
   const b=button('',()=>select(s.id));b.title=s.title;b.setAttribute('aria-pressed',s.id===selected);
   const row=node('div','line');
   row.append(node('strong','',s.title),node('span',s.active?'live':'',state[s.status]||''));
   b.append(row,node('small','',account(s.owner).name+' · '+day(s.updated)+(s.files?' · '+s.files+' 个成品':'')));
   return b;
 });
 rebuild($('threads'),items.length?items:[empty('没有符合条件的会话')]);
 if(!selected)overview();
}
function overview(){
 const a=account(owner),list=a?[a]:accounts;
 $('summary').textContent=a?a.name+' · '+a.id.slice(0,10):'全部账号 · 在线状态按已连接的网页统计';
 const sum=key=>list.reduce((n,v)=>n+v[key],0);
 $('stats').replaceChildren(...[['全部会话',sum('count')],['正在进行',sum('active')],['生成的图片',sum('images')],['其他成品文件',sum('files')-sum('images')]].map(([name,n])=>{
   const box=node('div','stat');box.append(node('p','',name),node('strong','',n));return box;
 }));
 $('devices').replaceChildren();
 if(a){
   $('devices').append(node('p','', '累计提交 '+(a.runs||0)+' 轮 · 最近状态失败 '+(a.failed||0)+' 个会话 · 素材与成品 '+((a.bytes||0)/1048576).toFixed(1)+' MiB'));
   const cap=node('select'),checks=[];
   for(let i=1;i<=3;i++)cap.add(new Option('并发 '+i,i,false,i===a.limit.max));
   $('devices').append(cap);
   for(const id of ['codex','antigravity','muse']){
     const box=node('input'),label=node('label');box.type='checkbox';box.checked=!a.limit.disabled.includes(id);
     label.append(box,id);checks.push([id,box]);$('devices').append(label);
   }
   const apply=node('button','','保存账号权限');
   apply.onclick=async()=>{try{await api('/limits',{owner:a.id,max:Number(cap.value),disabled:checks.filter(x=>!x[1].checked).map(x=>x[0])});apply.textContent='已保存'}catch{apply.textContent='保存失败'}};
   $('devices').append(apply,node('h2','','已关联设备'));
   if(!a.devices.length)$('devices').append(empty('没有已授权设备'));
   for(const d of a.devices)$('devices').append(node('p','',d.name+' · '+(d.kind==='mcp'?'MCP':d.online?'网页在线':'网页离线')));
 }
}
function select(id){
 selected=id;current=null;tab='chat';opening=!!id;release();
 $('detail').hidden=!id;$('overview').hidden=!!id;
 $('title').textContent='正在读取…';$('subtitle').textContent='';$('feed').replaceChildren();
 people();threads();refresh();
}
function notify(text){$('toast').textContent=text;$('toast').hidden=false;setTimeout(()=>$('toast').hidden=true,3500)}
async function asset(url){
 const ticket=key,id=selected;
 if(blobs.has(url))return blobs.get(url);
 const blob=await (await api(url)).blob();
 if(!key||ticket!==key||id!==selected)throw Error();
 if(!blobs.has(url))blobs.set(url,URL.createObjectURL(blob));
 return blobs.get(url);
}
function card(file,kind){
 const url='/sessions/'+selected+'/'+kind+'/'+file.id,box=node('div','asset');
 if(kind==='images'){
   const img=node('img');img.alt=file.name;
   const zoom=button('',()=>{$('filename').textContent=file.name;$('large').src=img.src;$('preview').showModal()},'thumb');
   zoom.disabled=true;zoom.append(img);box.append(zoom);
   asset(url).then(src=>{img.src=src;zoom.disabled=false}).catch(()=>{zoom.textContent='预览失败'});
 }
 const meta=node('div'),size=file.size>1048576?(file.size/1048576).toFixed(1)+' MB':Math.max(1,Math.round(file.size/1024))+' KB';
 meta.append(node('strong','',file.name),node('small','',size));meta.title=file.name;
 const b=button('下载',async()=>{
   b.disabled=true;
   try{
     const token=key,blob=await (await api(url+'/download')).blob();
     if(token!==key||!key)return;
     const link=node('a');link.href=URL.createObjectURL(blob);link.download=file.name;link.click();
     setTimeout(()=>URL.revokeObjectURL(link.href),30000);
   }catch{notify('文件无法下载，请检查授权或文件是否仍存在。')}
   finally{b.disabled=false}
 },'download');
 b.setAttribute('aria-label','下载 '+file.name);box.append(meta,b);return box;
}
function render(reset=false){
 if(!current)return;
 const feed=$('feed'),follow=reset||feed.scrollHeight-feed.clientHeight-feed.scrollTop<100;
 const session=sessions.find(s=>s.id===current.id);
 $('title').textContent=current.title;$('title').title=current.title;
 $('subtitle').textContent=[account(session?.owner)?.name,state[current.status],current.model,day(current.updated)].filter(Boolean).join(' · ');
 const nodes=[];let files=0,uploads=0;
 for(const m of current.messages){
   const group=node('div','entry '+m.type),when=m.at?' · '+day(m.at):'';
   const results=[...(m.image?[m.image]:[]),...(m.files??[])];
   files+=results.length;uploads+=m.attachments?.length||0;
   if(tab==='chat'){
     if(['assistant','user'].includes(m.type)){
       const provider=current.provider==='muse'?'Muse.ai':current.provider==='antigravity'?'Antigravity':'Codex';
       group.append(node('small','',m.type==='user'?'用户'+when:[provider,m.model,({medium:'中',high:'高',xhigh:'极高'})[m.effort]].filter(Boolean).join(' · ')+when),node('div','body',m.text));
     }else if(m.status!=='completed'||!results.length){
       group.append(node('div','step',m.status==='interrupted'?'已停止':m.text||'正在生成图片…'));
     }
     if(m.error)group.append(node('p','error',m.error));
   }else if(tab==='files'&&results.length||tab==='uploads'&&m.attachments?.length)group.append(node('small','',day(m.at)));
   if(tab!=='files')for(const f of m.attachments??[])group.append(card(f.image||f,f.image?'images':'uploads'));
   if(tab!=='uploads')for(const f of results)group.append(card(f,f===m.image?'images':'files'));
   if(group.childNodes.length)nodes.push(group);
 }
 if(tab==='chat'&&current.problem)nodes.push(node('p','error',current.problem));
 if(tab==='chat'&&['starting','running','stopping'].includes(current.status))nodes.push(empty('● '+state[current.status]+' · 自动更新中'));
 $('files').textContent='生成的文件 '+files;$('uploads').textContent='上传的附件 '+uploads;
 for(const id of ['chat','files','uploads'])$(id).setAttribute('aria-pressed',tab===id);
 const y=feed.scrollTop;
 feed.replaceChildren(...(nodes.length?nodes:[empty('此处暂无内容')]));
 feed.scrollTop=follow?(tab==='chat'?feed.scrollHeight:0):y;scrollState();
}
function scrollState(){const f=$('feed');$('bottom').hidden=tab!=='chat'||f.scrollHeight-f.clientHeight-f.scrollTop<100}
$('feed').onscroll=scrollState;
$('bottom').onclick=()=>{$('feed').scrollTop=$('feed').scrollHeight};
$('close').onclick=()=>$('preview').close();
for(const id of ['chat','files','uploads'])$(id).onclick=()=>{tab=id;render(true)};
$('filters').onclick=e=>{if(e.target.dataset.scope){scope=e.target.dataset.scope;threads()}};
$('filter').oninput=people;
$('query').oninput=()=>{clearTimeout(timer);epoch++;timer=setTimeout(refresh,250)};
async function refresh(){
 const seq=++epoch;clearTimeout(timer);
 if(Date.now()>=until)return lock('本次授权已到期。');
 try{
   const data=await (await api('/index',{tag,q:$('query').value})).json();
   if(seq!==epoch)return;
   if(data.accounts){
     tag=data.tag;accounts=data.accounts;
     $('stats').title=JSON.stringify(data.health);
     if(!$('health')){const h=node('p');h.id='health';$('stats').after(h)}
     $('health').textContent=Object.entries(data.health||{}).map(([k,v])=>k+(v?' ✓':' 不可用')).join(' · ');sessions=data.sessions;
     if(!pairingBusy&&($('requests').disabled||JSON.stringify(pairings)!==JSON.stringify(data.pairings)))renderRequests(data.pairings);
     $('usage').textContent='星桥今日已交付（服务器时间） · Flow '+data.imageUsage.flow+' 张 · 原生 '+data.imageUsage.native+' 张';
     if(!changing)renderModels(data.providers);
     if(owner&&!account(owner))owner='';
     if(selected&&!sessions.some(s=>s.id===selected))return select('');
     people();threads();
   }
   const s=sessions.find(v=>v.id===selected);
   if(s&&(!current||s.updated!==current.updated||s.status!==current.status)){
     const result=await (await api('/sessions/'+s.id,null,opening)).json();
     if(seq!==epoch)return;
     current=result;render(opening);opening=false;
   }
   $('sync').textContent='● 实时更新';$('sync').className='';
 }catch{
   if(seq===epoch){$('sync').textContent='连接中断，正在重试';$('sync').className='off'}
 }finally{if(seq===epoch&&key)timer=setTimeout(refresh,1500)}
}
window.addEventListener('pagehide',()=>{clearTimeout(timer);epoch++;release();$('desk').hidden=true});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
window.addEventListener('hashchange',()=>{if(location.hash.startsWith('#launch='))location.reload()});
login();
