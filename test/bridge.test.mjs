import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import path from 'node:path';
import fs from 'node:fs';
import {crc32} from 'node:zlib';
import {Bridge,skillBinding} from '../bridge.mjs';
import {localSkills,parseSkill} from '../client/skills.mjs';
import {access} from '../access.mjs';
import {root,uid,digest,mask,save,read} from '../env.mjs';
import {assertIsolated,codexImageLimit} from '../codex.mjs';
import {capture} from '../images.mjs';
import {perform} from '../files.mjs';
import {unpack,storeFiles,readAttachment,uploadRules} from '../uploads.mjs';
import {checkRenderer} from '../native-image.mjs';
import {captureResults,readArtifact,selectedInputs,createFiles,createVideo,inspectVideo} from '../artifacts.mjs';
import {videoWorker} from '../runner.mjs';
import {byteRange} from '../video.mjs';

class Mock{
  constructor(exe,notify,end){this.notify=notify;this.end=end;this.sent=[]}
  async init(){}
  async thread(effort){this.effort=effort;return {isolatedDynamicTools:true,thread:{id:'native',ephemeral:true},model:'test',reasoningEffort:effort}}
  async request(method,params){
    if(method==='turn/start'){this.params=params;return {turn:{id:'turn'}}}
    if(method==='turn/interrupt')this.emit('turn/completed',{turn:{status:'interrupted'}});
  }
  send(m){this.sent.push(m)}
  emit(method,params,id){this.notify({method,params:{threadId:'native',turnId:'turn',...params},id})}
  close(){this.end()}
}
function setup(t,Client=Mock){
  const base=path.join(root,'work','tests');
  fs.mkdirSync(base,{recursive:true});
  const dir=fs.mkdtempSync(path.join(base,'private-'));
  for(const n of ['lab','pending','devices','sessions'])fs.mkdirSync(path.join(dir,n));
  const lab=path.join(dir,'lab'),auth=access(dir,lab),events=[];
  const make=()=>new Bridge(path.join(dir,'sessions'),'test',auth,(id,owner)=>events.push({id,owner}),Client);
  function pair(kind='browser',existing){
    const p=auth.request('127.0.0.1','同名设备',kind),id=digest(p.token);
    assert.equal(auth.get('devices',id),undefined);
    auth.approve(id,existing);
    assert.equal(auth.get('pending',id),undefined);
    return auth.get('devices',id);
  }
  const a=pair(),b=pair(),bridge=make();
  const req={requestId:uid(),text:'中文测试'};
  t.after(()=>{for(const j of bridge.active.values())j.client.close()});
  return {dir,lab,bridge,auth,pair,a,b,make,events,req};
}
test('技能库只保存在客户端，同账号不同配对看不到、不能复用或重放技能',async t=>{
 const {a,b,pair,bridge,req,dir}=setup(t),other=pair('mcp',a.account);
 const storage=new Map();
 const adapter={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 const open=device=>localSkills(skillBinding(device),adapter);
 const item=parseSkill(Buffer.from('---\r\nname: "标点"\r\ndescription: 示例\r\n---\r\n只用感叹号结束。'),'SKILL.md');
 assert.equal(item.name,'标点');assert.equal(item.description,'示例');
 await (await open(a)).put(item);
 assert(!JSON.stringify([...storage]).includes('标点'));
 const mine=await open(a),id=mine.find('标点').id,skill=mine.invocation(id);
 for(const d of [b,other]){
   const vault=await open(d);
   assert.equal(vault.entries.length,0);assert.throws(()=>vault.invocation(id));
   assert.throws(()=>bridge.submit({...req,skill},d),/配对不符/);
 }
 assert.throws(()=>bridge.submit({...req,skill,provider:'muse'},a),/共享侧聊/);
 for(const content of [null,{},'','x'.repeat(49153),'a\0b','password=example']){
   assert.throws(()=>bridge.submit({...req,skill:{...skill,content}},a),/技能/);
 }
 assert.throws(()=>bridge.submit({...req,skill:{...skill,path:'not-allowed'}},a),/技能/);
 const sid=bridge.submit({...req,skill},a);await tick();
 const client=bridge.active.get(sid).client;
 assert.ok(client.params.input.some(i=>i.text?.includes('只用感叹号结束')));
 assert.equal(client.params.input.at(-1).text,req.text);
 client.emit('turn/completed',{turn:{status:'completed'}});
 for(const data of [bridge.view(sid,other.account),bridge.contextView(sid,a.account),read(path.join(dir,'sessions',sid+'.json'))]){
   for(const secret of ['标点','只用感叹号结束',skill.scope,skillBinding(a).skillKey])assert(!JSON.stringify(data).includes(secret));
 }
 bridge.submit({...req,id:sid,requestId:uid()},other);await tick();
 assert.ok(!JSON.stringify(bridge.active.get(sid).client.params).includes('只用感叹号结束'));
 await assert.rejects(mine.put(item),/同名/);
 await mine.put({...item,content:'新版'},true);
 const updated=await open(a);
 assert.throws(()=>updated.invocation(id),/更新/);
 assert.equal(updated.find(item.name).content,'新版');
 await updated.remove(item.name);assert.equal(storage.size,0);
});
test('客户端拒绝脚本、无正文、非 UTF-8、超长技能及错配密文',async()=>{
 for(const bytes of [Buffer.alloc(0),Buffer.alloc(49153,65),Buffer.from([255]),Buffer.from('---\nname: demo\n---'),Buffer.from('abc\0')])
   assert.throws(()=>parseSkill(bytes,'SKILL.md'));
 assert.throws(()=>parseSkill(Buffer.from('anything'),'script.ps1'));
 const data=new Map(),adapter={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
 const a=skillBinding({account:uid(),id:uid()}),b=skillBinding({account:uid(),id:uid()});
 await (await localSkills(a,adapter)).put(parseSkill(Buffer.from('# 纲要\n先说结论'),'test.txt'));
 await assert.rejects(localSkills({...b,skillScope:a.skillScope},adapter),/无法读取/);
});
test('Neon 携带技能的生图请求先处理指令，不直接跳过技能',async t=>{
 const {a,bridge,req}=setup(t);
 const seen=[];
 class Neon{
   constructor(file,direct){seen.push(direct)}
   async open(){return 'gemini-4-neon-medium'}
   async run(input,{call}){
     seen.push(input.some(i=>i.text?.includes('本轮专属示例')));
     await call({tool:'native_image',arguments:{prompt:'蓝天'}});
   }
   async generate(){return Buffer.from('GIF89aFixture')}
   close(){}
 }
 bridge.antigravity={Client:Neon};
 const skill={scope:skillBinding(a).skillScope,content:'本轮专属示例'};
 const id=bridge.submit({...req,generate:true,provider:'antigravity',skill},a);await tick();
 assert.deepEqual(seen,[false,true]);
 const view=bridge.view(id,a.account);
 assert.equal(view.status,'done');assert(!JSON.stringify(view).includes(skill.content));
});
test('同 IP 同名设备分别建目录，续期和跨入口关联需要管理员明确指定',t=>{
 const {auth,pair,a,b,lab}=setup(t);
 assert.notEqual(a.account,b.account);
 assert.equal(path.dirname(auth.resolve(a.account)),lab);
 assert.notEqual(auth.resolve(a.account),auth.resolve(b.account));
 const m=pair('mcp',a.account);assert.equal(m.account,a.account);
 auth.revoke(a.id);assert.equal(auth.get('devices',a.id),undefined);
 assert.ok(fs.existsSync(auth.resolve(m.account)));
 assert.equal(auth.accounts().length,2);
 const bad=auth.request('127.0.0.1','同名设备').item.id;
 assert.throws(()=>auth.approve(bad,'../lab'));
});
test('旧授权迁移一次，旧文件和未分配历史不向账号开放',t=>{
 const {auth,dir,lab,make}=setup(t);
 const d=auth.request('127.0.0.1','旧设备').item;
 const db=path.join(dir,'devices',d.id+'.json'),id=uid();
 save(db,d);fs.writeFileSync(path.join(lab,'old.txt'),'private');
 save(path.join(dir,'sessions',id+'.json'),{id,status:'done',project:'lab',owner:null,write:true});
 auth.migrate();const v=read(db);auth.migrate();
 assert.deepEqual(read(db),v);assert.equal(v.expires,d.expires);
 assert.deepEqual(fs.readdirSync(auth.resolve(v.account)),[]);
 assert.deepEqual(make().list(v.account),[]);assert.throws(()=>make().view(id,v.account));
 save(db,{...v,expires:0});assert.equal(auth.get('devices',v.id),undefined);
});
test('客户端不能指定目录、权限、外部项目或他人账号',t=>{
 const {bridge,req,a,b}=setup(t);
 for(const override of [{project:'C:\\'},{path:'..'},{dir:'C:\\'},{write:true},{write:false},{owner:b.account},{account:b.account}]){
   assert.throws(()=>bridge.submit({...req,...override},a));
 }
 assert.throws(()=>bridge.submit(req));assert.throws(()=>bridge.list());assert.equal(bridge.active.size,0);
});
test('Muse 按账号和会话绑定，重启续聊不转发历史或暴露侧聊标识',async t=>{
 const {bridge,a,b,req,make}=setup(t),calls=[];
 const start={...req,provider:'muse'};
 assert.throws(()=>bridge.submit(start,a),/未启用/);
 const muse={async run(job){
   calls.push(job);
   job.onSending();
   job.onBound({thread:job.previous?.thread||uid(),anchor:uid()});
   return '文字回复';
 }};
 bridge.muse=muse;
 for(const extra of [{video:true},{effort:'medium'},{museBinding:{}},{thread:'x'},{url:'x'}])
   assert.throws(()=>bridge.submit({...start,...extra},a));
 assert.throws(()=>bridge.submit(start,a,[{name:'01.txt',bytes:Buffer.from('x')}]),/仅支持 PNG/);
 const id=bridge.submit(start,a);
 assert.equal(bridge.submit(start,a),id);
 await tick();
 assert.equal(calls.length,1);
 const view=bridge.view(id,a.account);
 assert.equal(view.status,'done');assert.equal(view.model,'网页版');assert.equal(view.effort,undefined);
 assert.equal(view.messages.at(-1).text,'文字回复');
 assert.ok(!Object.hasOwn(view,'museBinding'));
 const saved=bridge.sessions.get(id).museBinding;
 assert.ok(!JSON.stringify(view).includes(saved.thread));
 assert.throws(()=>bridge.view(id,b.account));
 assert.throws(()=>bridge.submit({...start,id,requestId:uid()},b));
 assert.throws(()=>bridge.submit({...start,id,provider:'codex',requestId:uid()},a),/新建会话/);
 const next=make();next.muse=muse;
 next.submit({id,text:'下一句',requestId:uid()},a);await tick();
 assert.deepEqual(calls.at(-1).previous,saved);
 assert.equal(calls.at(-1).text,'下一句');
 assert.equal(next.view(id,a.account).messages.length,4);
 const other=next.submit({...start,requestId:uid()},b);await tick();
 assert.equal(calls.at(-1).previous,undefined);
 assert.notEqual(next.sessions.get(other).museBinding.thread,saved.thread);
});
test('Muse 生图按账号归档，重启后沿用上一张或上传新图，拒绝回传参考图和纯文字冒充成品',async t=>{
 const {bridge,a,b,req,make}=setup(t);
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const second=Buffer.from('GIF89aTest');
 const seen=[];
 let image=png;
 const muse={async run(job){
   seen.push(job.images);job.onSending();job.onProgress('读取原图');
   job.onBound({thread:job.previous?.thread||uid(),anchor:uid()});
   return image?{image,width:1,height:1}:'已经生成';
 }};
 bridge.muse=muse;
 const start={...req,provider:'muse',generate:true};
 for(const bytes of [Buffer.from('blob:https://muse.ai/xxx'),Buffer.from('<svg/>')])
   assert.throws(()=>bridge.submit(start,a,[{name:'image.png',bytes}]));
 const id=bridge.submit(start,a);await tick();
 const picture=bridge.view(id,a.account).messages.at(-1);
 assert.equal(picture.referenceCount,0);assert.equal(picture.nativeImage,true);
 assert.deepEqual(bridge.image(id,picture.image.id,a.account).bytes,png);
 const next=make();next.muse=muse;
 const send=async(args,files=[])=>{
   next.submit({...start,id,requestId:uid(),...args},a,files);await tick();
   return next.view(id,a.account);
 };
 image=second;
 const edit=await send({usePrevious:true});
 assert.equal(edit.status,'done');assert.equal(edit.messages.at(-1).referenceCount,1);
 assert.equal(edit.museProgress,undefined);
 assert.deepEqual(seen[1],[png]);
 assert.throws(()=>next.image(id,picture.image.id,b.account));
 assert.deepEqual(next.image(id,picture.image.id,a.account).bytes,png);
 assert.equal((await send({},[{name:'ref.png',bytes:png}])).status,'done');
 assert.deepEqual(seen[2],[png]);
 assert.equal((await send({usePrevious:true})).status,'failed');
 image=null;
 assert.equal((await send({})).status,'failed');
});
test('Muse 同轮多图逐张归档，重启可读、重放不重发，沿用末张且整组拒绝无效结果',async t=>{
 const {bridge,a,b,req,make}=setup(t);
 const originals=['red','green','blue'].map(color=>({image:Buffer.from('GIF89a'+color),width:13,height:17}));
 const seen=[];
 const muse={async run(job){
   seen.push(job.images);job.onSending();job.onBound({thread:job.previous?.thread||uid(),anchor:uid()});
   return {images:originals};
 }};
 bridge.muse=muse;
 const start={...req,provider:'muse'};
 const id=bridge.submit(start,a);await tick();
 const next=make();next.muse=muse;
 const view=next.view(id,a.account),pictures=view.messages.slice(1);
 assert.equal(view.status,'done');assert.equal(view.museBinding,undefined);
 assert.equal(pictures.length,3);assert.equal(new Set(pictures.map(m=>m.key)).size,3);
 assert.equal(new Set(pictures.map(m=>m.image.id)).size,3);
 for(const [i,m] of pictures.entries()){
   assert.deepEqual([m.type,m.status,m.image.width,m.image.height],['image','completed',13,17]);
   assert.deepEqual(next.image(id,m.image.id,a.account).bytes,originals[i].image);
   assert.throws(()=>next.image(id,m.image.id,b.account));
 }
 assert.equal(next.submit(start,a),id);assert.equal(seen.length,1);
 next.submit({...req,id,requestId:uid(),generate:true,usePrevious:true},a);await tick();
 assert.deepEqual(seen[1],[originals.at(-1).image]);
 const failed=next.view(id,a.account);
 assert.equal(failed.status,'failed');
 assert.equal(failed.messages.filter(m=>m.image).length,3);
});
test('Muse 未出图时展示本轮文字，标记失败且不伪造成品，原账号可在重启后继续追问',async t=>{
 const {bridge,a,b,req,make}=setup(t);
 const binding={thread:uid(),anchor:uid()};
 let calls=0;
 const muse={async run(job){
   calls++;job.onSending();job.onProgress('生成图片');
   if(calls===1){job.onBound(binding);return '没有生成图片，请确认要求。\npassword: private'}
   assert.deepEqual(job.previous,binding);
   job.onBound({...binding,anchor:uid()});return '收到';
 }};
 bridge.muse=muse;
 const start={...req,provider:'muse',generate:true};
 const id=bridge.submit(start,a,[{name:'ref.gif',bytes:Buffer.from('GIF89aReference')}]);
 await tick();
 const view=bridge.view(id,a.account);
 assert.equal(view.status,'failed');
 assert.match(view.problem,/只返回了文字/);
 assert.doesNotMatch(view.problem,/未自动重发|可能已经发送|原图/);
 assert.equal(view.messages.length,2);
 assert.equal(view.messages[1].type,'assistant');
 assert.match(view.messages[1].text,/没有生成图片，请确认要求/);
 assert.doesNotMatch(view.messages[1].text,/private/);
 assert.ok(!view.messages[1].image&&!view.museBinding&&!view.museProgress);
 const next=make();next.muse=muse;
 assert.throws(()=>next.view(id,b.account));
 assert.equal(next.view(id,a.account).messages[1].text,view.messages[1].text);
 assert.equal(next.submit(start,a),id);
 assert.equal(calls,1);
 next.submit({id,text:'下一轮',requestId:uid()},a);await tick();
 assert.equal(next.view(id,a.account).status,'done');
 assert.equal(next.view(id,a.account).messages.at(-1).text,'收到');
 assert.equal(calls,2);
});
test('禁用服务阻止新建和续聊，允许停止正在运行的任务，重启保留设置且不切换服务',async t=>{
 const {bridge,make,req,a}=setup(t);
 bridge.antigravity={};bridge.muse={};
 assert.equal(bridge.clientProviders().length,3);
 const id=bridge.submit(req,a);await tick();
 for(const p of ['codex','antigravity','muse'])bridge.setProvider(p,false);
 assert.equal(bridge.view(id,a.account).status,'running');
 assert.deepEqual(bridge.clientProviders(),[]);
 assert.equal(bridge.submit(req,a),id);
 bridge.stop(id,a.account);await tick();
 const next=make();next.antigravity={};next.muse={};
 assert.deepEqual(next.clientProviders(),[]);
 for(const provider of [undefined,'codex','antigravity','muse'])
   assert.throws(()=>next.submit({...req,requestId:uid(),provider},a),/关闭/);
 assert.throws(()=>next.submit({...req,id,requestId:uid()},a),/关闭/);
 assert.equal(next.view(id,a.account).status,'stopped');
 next.setProvider('codex',true);
 assert.deepEqual(next.clientProviders().map(p=>p.id),['codex']);
 next.submit({...req,id,requestId:uid()},a);await tick();next.stop(id,a.account);
});
test('Muse 撤销和意外中断保留未知提交状态，重启和请求重放不重复发送',async t=>{
 const {bridge,a,auth,req,make}=setup(t);
 let calls=0,finish;
 const muse={async run(job){
   calls++;job.onSending();
   return new Promise(resolve=>{finish=()=>resolve('不得保存')});
 }};
 bridge.muse=muse;
 const start={...req,provider:'muse'},id=bridge.submit(start,a);
 const next=make();next.muse=muse;
 assert.equal(next.view(id,a.account).status,'failed');
 assert.equal(next.submit(start,a),id);
 assert.throws(()=>next.submit({...req,id,requestId:uid()},a),/核对 Muse/);
 auth.revoke(a.id);bridge.expire();finish();await tick();
 assert.equal(bridge.view(id,a.account).status,'stopped');
 assert.equal(bridge.view(id,a.account).messages.length,1);assert.equal(calls,1);
});
test('Neon 路由固定，续聊独立建连，保存的文件、历史、消息档位和下载归本账号',async t=>{
 const {bridge,a,b,req,make,dir}=setup(t);
 const runs=[];
 class Neon{
   async open(effort){this.effort=effort;return 'gemini-4-neon-'+effort}
   async run(input,{call,delta}){
     runs.push({input,client:this});
     const data=await call({tool:'workspace_write',arguments:{path:'hello.txt',content:'星桥'}});
     assert.ok(data.success);
     const deny=await call({tool:'workspace_read',arguments:{path:'../other',offset:0}});
     assert.equal(deny.success,false);
     delta('保存');delta('完成');
   }
   close(){this.closed=true}
 }
 const start={...req,provider:'antigravity',effort:'high'};
 for(const provider of ['antigravity','gemini-4-neon',null,[],0])assert.throws(()=>bridge.submit({...req,provider},a));
 bridge.antigravity={Client:Neon};bridge.model='server-codex';
 assert.throws(()=>bridge.submit({...start,model:'x'},a));
 assert.throws(()=>bridge.submit({...start,generate:true,usePrevious:true},a),/原会话/);
 const id=bridge.submit(start,a);
 assert.equal(bridge.submit(start,a),id);await tick();
 assert.throws(()=>bridge.submit({...start,provider:'codex'},a),/请求编号/);
 assert.equal(bridge.view(id,a.account).status,'done');assert.equal(bridge.model,'server-codex');
 assert.equal(bridge.list(a.account)[0].provider,'antigravity');
 assert.equal(bridge.view(id,a.account).messages.at(-1).text,'保存完成');
 const file=bridge.view(id,a.account).messages.find(m=>m.files).files[0];
 assert.equal(bridge.download(id,file.id,a.account).bytes.toString(),'星桥');
 assert.throws(()=>bridge.download(id,file.id,b.account));
 assert.throws(()=>bridge.submit({...req,id,requestId:uid()},b));
 const next=make();
 assert.throws(()=>next.submit({...req,id,requestId:uid()},a),/未启用/);
 next.antigravity={Client:Neon};
 assert.throws(()=>next.submit({...req,id,provider:'codex',requestId:uid()},a),/新建会话/);
 for(const effort of [undefined,'xhigh']){
   next.submit({...req,id,requestId:uid(),effort},a);await tick();
 }
 assert.equal(new Set(runs.map(r=>r.client)).size,3);
 assert.ok(runs.every(r=>r.client.closed));
 assert.ok(runs[1].input[0].text.includes('保存完成'));
 const s=next.view(id,a.account);
 assert.deepEqual(s.messages.filter(m=>m.type==='assistant').map(m=>m.model),['gemini-4-neon-high','gemini-4-neon-high','gemini-4-neon-xhigh']);
 const old=next.submit({...req,requestId:uid()},a);await tick();
 next.stop(old,a.account);
 const filename=path.join(dir,'sessions',old+'.json'),legacy=read(filename);
 delete legacy.provider;save(filename,legacy);
 const restored=make();restored.antigravity={Client:Neon};
 assert.equal(restored.view(old,a.account).provider,'codex');
 assert.throws(()=>restored.submit({...start,id:old,requestId:uid()},a),/新建会话/);
});
test('Neon 文生图、沿用上张和上传改图走原生工具，聊天可引用历史，图片按账号和会话隔离',async t=>{
 const {a,b,bridge,req,make}=setup(t),calls=[];
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const other=Buffer.from('GIF89aFixture');
 class NeonImage{
   constructor(file,renderOnly){this.renderOnly=renderOnly}
   async open(effort){return 'gemini-4-neon-'+effort}
   async generate(prompt,images,signal,authorize){
     calls.push({prompt,images,direct:this.renderOnly,live:!signal.aborted&&authorize()});
     return images.length?other:png;
   }
   async run(input,{call,delta}){
     assert.match(input[0].text,/本会话历史数据/);
     assert.ok(input[0].text.includes('中文测试'));
     const result=await call({tool:'native_image',arguments:{prompt:'改蓝色',use_previous:true}});
     if(!result.success)throw Error('工具调用失败');
     delta('已生成');
   }
   close(){}
 }
 bridge.antigravity={Client:NeonImage};
 const start={...req,provider:'antigravity',generate:true};
 for(const extra of [{usePrevious:'true'},{usePrevious:true},{path:'../file'},{reference:'file:///a'}])
   assert.throws(()=>bridge.submit({...start,...extra},a));
 const id=bridge.submit(start,a);await tick();
 const s=bridge.view(id,a.account),pic=s.messages.at(-1);
 assert.equal(s.status,'done');assert.equal(pic.referenceCount,0);assert.equal(pic.nativeImage,true);
 assert.deepEqual(bridge.image(id,pic.image.id,a.account).bytes,png);
 assert.throws(()=>bridge.image(id,pic.image.id,b.account));
 const next=make();next.antigravity=bridge.antigravity;
 const send=payload=>({...req,id,requestId:uid(),generate:true,...payload});
 next.submit(send({usePrevious:true}),a);await tick();
 next.submit(send({}),a,[{name:'照片.png',bytes:png},{name:'照片2.gif',bytes:other}]);await tick();
 next.submit(send({generate:false}),a);await tick();
 assert.deepEqual(calls.map(v=>v.images),[[],[png],[png,other],[other]]);
 // Only a fresh generation bypasses the context-aware chat planner.
 assert.deepEqual(calls.map(v=>v.direct),[true,false,false,false]);
 assert.ok(calls.every(v=>v.live));
 assert.deepEqual(next.view(id,a.account).messages.filter(m=>m.nativeImage).map(m=>m.referenceCount),[0,1,2,1]);
 const different=next.submit({...req,provider:'antigravity',requestId:uid()},a);await tick();
 assert.throws(()=>next.image(different,pic.image.id,a.account));
 assert.equal(calls.length,4);
});
test('Flow 直接出多张图，任务锁定引擎，重启后沿用末张，普通对话及原生切换相互隔离',async t=>{
 const {a,b,auth,dir,req}=setup(t);
 const calls=[],native=[],tools=[];
 const pic=color=>Buffer.from('GIF89a'+color);
 class Neon{
   async open(e){return 'gemini-4-neon-'+e}
   async generate(prompt,refs){native.push(refs);return pic('native')}
   async run(input,{call}){tools.push(await call({tool:'native_image',arguments:{prompt:'chat',use_previous:true}}))}
   close(){}
 }
 const flow={available:true,async run(job){
   assert.ok(job.authorize());job.onSubmit();calls.push(job);
   return Array.from({length:job.options.count},(_,i)=>({image:pic(calls.length+'-'+i),width:16,height:9}));
 }};
 const make=()=>new Bridge(path.join(dir,'sessions'),'test',auth,()=>{},Mock,{Client:Neon},undefined,flow);
 const bridge=make(),start={...req,provider:'antigravity',generate:true,flow:{model:'nano3',count:3,aspect:'16:9'}};
 assert.equal(bridge.imageEngine,'flow');
 bridge.recordNeonLimit(Date.now()+300000);
 for(const invalid of [null,[],{count:'3'},{count:5},{count:0},{model:'unknown'},{model:'constructor'},{aspect:'x'},{profile:'name'},{project:'existing'}])
   assert.throws(()=>bridge.submit({...start,flow:invalid},a));
 for(const invalid of [{provider:'codex'},{imageEngine:'native'},{generate:false},{flowMode:'auto'},{flow:{mode:'auto'}}])
   assert.throws(()=>bridge.submit({...start,...invalid},a));
 const id=bridge.submit(start,a,[{name:'ref.gif',bytes:pic('ref')}]);
 bridge.setFlowMode('auto');bridge.setImageEngine('native');bridge.setProvider('codex',false);
 await tick();
 assert.equal(bridge.submit(start,a),id);
 assert.equal(calls.length,1);assert.deepEqual(calls[0].images,[pic('ref')]);
 assert.deepEqual(calls[0].options,start.flow);
 assert.equal(calls[0].mode,'chrome');
 const next=make();
 assert.equal(next.imageEngine,'native');
 assert.equal(next.enabled.codex,false);
 assert.throws(()=>next.submit({...start,id,requestId:uid()},a),/已变更/);
 const send=(options={})=>next.submit({...req,id,requestId:uid(),generate:true,...options},a);
 assert.throws(()=>send(),/额度/);
 const group=next.view(id,a.account).messages.slice(1);
 assert.equal(group.length,3);assert.equal(new Set(group.map(m=>m.key)).size,3);
 for(const [i,m] of group.entries()){
   assert.equal(m.imageEngine,'flow');assert.equal(m.referenceCount,1);
   assert.deepEqual(next.image(id,m.image.id,a.account).bytes,pic('1-'+i));
   assert.throws(()=>next.image(id,m.image.id,b.account));
 }
 next.setImageEngine('flow');
 send({generate:false});await tick();
 assert.equal(tools[0].success,true);assert.deepEqual(calls[1].images,[pic('1-2')]);
 assert.equal(calls[1].mode,'auto');
 next.imageResetAt=0;next.setImageEngine('native');
 send({usePrevious:true});await tick();
 assert.deepEqual(native,[[pic('2-0')]]);
 assert.deepEqual(next.imageUsage(),{flow:4,native:1});
});
test('Flow 只从服务端配对确定客户端，同一设备跨会话复用，关联同一账号的设备分别隔离',async t=>{
 const {bridge,a,pair,req}=setup(t);
 const other=pair('mcp',a.account),keys=[];
 bridge.antigravity={Client:class{
   async open(){return 'gemini-4-neon-medium'}
   close(){}
 }};
 bridge.flow={available:true,async run(job){
   keys.push(job.clientKey);
   job.onWait(Date.now()+90000);job.onSubmit();
   return [{image:Buffer.from('GIF89aSample'),width:1,height:1}];
 }};
 bridge.setImageEngine('flow');
 const start={...req,provider:'antigravity',generate:true};
 for(const invalid of [{clientKey:'x'},{flow:{clientKey:'x'}},{flow:{project_id:'x'}}])
   assert.throws(()=>bridge.submit({...start,...invalid},a));
 for(const device of [a,a,other]){
   const id=bridge.submit({...start,requestId:uid()},device);
   await tick();
   const view=bridge.view(id,a.account);
   assert.equal(view.status,'done');
   assert.ok(!JSON.stringify(view).includes(keys.at(-1)));
 }
 assert.match(keys[0],/^[a-f0-9]{64}$/);
 assert.equal(keys[0],keys[1]);assert.notEqual(keys[0],keys[2]);
 assert.notEqual(keys[0],a.id);
});
test('Flow 拒绝后不切换或重发，停止后不接受迟到的图片',async t=>{
 const {bridge,a,req}=setup(t);
 let resolve,calls=0,original=0;
 bridge.antigravity={Client:class{
   async open(){return 'gemini-4-neon-medium'}
   async generate(){original++}
   close(){}
 }};
 bridge.flow={available:true,async run(job){
   job.onSubmit();calls++;
   if(calls===1)throw Error('Flow 暂停提交');
   return new Promise(r=>{resolve=r});
 }};
 bridge.setImageEngine('flow');
 const start={...req,provider:'antigravity',generate:true};
 const id=bridge.submit(start,a);await tick();
 assert.match(bridge.view(id,a.account).problem,/暂停提交/);
 assert.equal(bridge.view(id,a.account).messages.at(-1).progress,undefined);
 assert.equal(bridge.submit(start,a),id);assert.equal(calls,1);
 bridge.submit({...start,id,requestId:uid()},a);await tick();
 bridge.stop(id,a.account);resolve([{image:Buffer.from('GIF89aLate'),width:1,height:1}]);await tick();
 const view=bridge.view(id,a.account);
 assert.equal(view.status,'stopped');assert.equal(view.messages.some(m=>m.image),false);
 assert.equal(view.messages.at(-1).progress,undefined);
 assert.equal(calls,2);assert.equal(original,0);
});
test('Neon 已知生图额度时保留失败请求，跨账号和重启阻止重复消耗，文字可用，到期自动放行',async t=>{
 const {a,b,bridge,req,make}=setup(t),until=Date.now()+300000,bytes=Buffer.from('GIF89aSample');
 let calls=0;
 class Limited{
   async open(){return 'gemini-4-neon-medium'}
   async generate(){
     if(++calls===1)throw Object.assign(Error('生图额度已用完'),{imageResetAt:until});
     return Buffer.from('GIF89aResult');
   }
   async run(input,{delta,call}){
     if(this.image)await call({tool:'native_image',arguments:{prompt:'draw',use_previous:false}});
     else delta('正常文字');
   }
   close(){}
 }
 bridge.antigravity={Client:Limited};
 const start={...req,provider:'antigravity',generate:true};
 const id=bridge.submit(start,a,[{name:'sample.gif',bytes}]);await tick();
 const next=make();next.antigravity=bridge.antigravity;
 const view=next.view(id,a.account);
 assert.equal(view.status,'failed');assert.equal(view.messages.at(-1).imageError,'生图额度已用完');
 assert.deepEqual(next.image(id,view.messages[0].attachments[0].image.id,a.account).bytes,bytes);
 assert.equal(next.clientProviders().find(p=>p.id==='antigravity').imageResetAt,until);
 assert.equal(next.submit(start,a),id);
 for(const device of [a,b]){
   assert.throws(()=>next.submit({...start,requestId:uid()},device),e=>e.status===429&&/重置/.test(e.message));
 }
 assert.equal(next.list(b.account).length,0);assert.equal(next.active.size,0);assert.equal(calls,1);
 const chat=next.submit({...req,requestId:uid(),provider:'antigravity'},b);await tick();
 assert.equal(next.view(chat,b.account).messages.at(-1).text,'正常文字');
 Limited.prototype.image=true;
 next.submit({...req,id:chat,requestId:uid()},b);await tick();
 assert.match(next.view(chat,b.account).problem,/生图额度/);assert.equal(calls,1);
 next.imageResetAt=Date.now()-1;
 assert.equal(next.clientProviders().find(p=>p.id==='antigravity').imageResetAt,undefined);
 next.submit({...start,requestId:uid(),id},a);await tick();
 assert.equal(next.view(id,a.account).status,'done');assert.equal(calls,2);
});
test('Neon 生图撤销后不保留迟到结果，工具无有效图片不能冒充成功',async t=>{
 const {a,bridge,auth,req}=setup(t);
 let finish;
 class WaitingImage{
   async open(){return 'gemini-4-neon-high'}
   async generate(){return new Promise(resolve=>{finish=resolve})}
   async run(input,{call,delta}){
     await call({tool:'native_image',arguments:{prompt:'请画一朵花',use_previous:false}});
     delta('已完成');
   }
   close(){}
 }
 bridge.antigravity={Client:WaitingImage};
 const send=()=>bridge.submit({...req,provider:'antigravity',generate:true,requestId:uid()},a);
 const invalid=send();await tick();
 finish(Buffer.from('<svg></svg>'));await tick();
 assert.equal(bridge.view(invalid,a.account).status,'failed');
 const chat=bridge.submit({...req,provider:'antigravity',requestId:uid()},a);await tick();
 finish(Buffer.from('broken'));await tick();
 assert.equal(bridge.view(chat,a.account).status,'failed');
 const id=send();await tick();
 auth.revoke(a.id);bridge.expire();finish(Buffer.from('GIF89aFixture'));await tick();
 assert.equal(bridge.view(id,a.account).status,'stopped');
 assert.deepEqual(fs.readdirSync(auth.resolve(a.account)),[]);
});
test('Neon 运行中停止和设备撤销均会断开进程并拒绝迟到的工具调用',async t=>{
 const {bridge,a,b,req,auth}=setup(t);
 class Waiting{
   async open(){return 'gemini-4-neon-medium'}
   async run(input,handlers){this.handlers=handlers;return new Promise(resolve=>{this.end=resolve})}
   close(){this.closed=true;this.end()}
 }
 bridge.antigravity={Client:Waiting};
 for(const device of [a,b]){
   const id=bridge.submit({...req,provider:'antigravity',requestId:uid()},device);await tick();
   const client=bridge.active.get(id).client;
   if(device===a)bridge.stop(id,a.account);
   else{auth.revoke(b.id);bridge.expire()}
   assert.equal(client.closed,true);assert.equal(client.handlers.authorize(),false);
   await assert.rejects(client.handlers.call({tool:'workspace_write',arguments:{path:'late',content:'no'}}));
   assert.equal(bridge.view(id,device.account).status,'stopped');
   assert.deepEqual(fs.readdirSync(auth.resolve(device.account)),[]);
 }
});
test('重复请求、会话列表、详情、继续、通知、停止和并发均按账号隔离',async t=>{
 const {bridge,req,a,b,events}=setup(t);
 const id=bridge.submit(req,a);await tick();
 assert.ok(events.every(v=>v.owner===a.account));
 assert.equal(bridge.submit(req,a),id);
 assert.throws(()=>bridge.submit({...req,id,requestId:uid()},a),/此会话正在运行/);
 assert.throws(()=>bridge.submit({...req,id},b));assert.throws(()=>bridge.stop(id,b.account));
 assert.throws(()=>bridge.view(id));assert.throws(()=>bridge.view(id,b.account));
 assert.deepEqual(bridge.list(b.account),[]);
 const id2=bridge.submit(req,b);await tick();
 assert.notEqual(id,id2);assert.equal(bridge.active.size,2);
 assert.deepEqual(bridge.list(b.account).map(v=>v.id),[id2]);
 assert.equal(bridge.view(id,a.account).owner,undefined);
 assert.equal(bridge.view(id,a.account).dir,undefined);
 bridge.stop(id,a.account);
 assert.equal(bridge.view(id,a.account).status,'stopped');
 assert.equal(bridge.view(id2,b.account).status,'running');
});
test('同账号最多并行三个会话，网页和 MCP 共用名额，重试、停止、完成和撤销各自独立',async t=>{
 const {bridge,req,a,b,pair,auth}=setup(t);
 const m=pair('mcp',a.account),next=()=>({...req,requestId:uid()});
 const first=bridge.submit(req,a),second=bridge.submit(next(),a),third=bridge.submit(next(),m);
 assert.equal(bridge.active.size,3);
 assert.ok(bridge.list(a.account).every(s=>s.status==='starting'));
 const fourth=next();
 assert.throws(()=>bridge.submit(fourth,a),/本账号已有 3 个/);
 assert.throws(()=>bridge.submit(fourth,m),/本账号已有 3 个/);
 assert.throws(()=>bridge.submit(fourth,b),/服务器任务已满/);
 assert.equal(bridge.submit(req,m),first);
 assert.equal(bridge.list(a.account).length,3);
 await tick();
 assert.ok(bridge.list(a.account).every(s=>s.status==='running'));
 const client=bridge.active.get(second).client;
 client.request=async()=>{};
 bridge.stop(second,a.account);
 assert.equal(bridge.view(second,a.account).status,'stopping');
 assert.throws(()=>bridge.submit(fourth,a),/本账号已有 3 个/);
 client.emit('turn/completed',{turn:{status:'interrupted'}});
 const replacement=bridge.submit(fourth,a);await tick();
 assert.equal(bridge.view(second,a.account).status,'stopped');
 assert.equal(bridge.view(first,a.account).status,'running');
 bridge.active.get(first).client.emit('turn/completed',{turn:{status:'completed'}});
 assert.equal(bridge.submit({...next(),id:first},m),first);await tick();
 auth.revoke(m.id);bridge.expire();
 assert.equal(bridge.view(first,a.account).status,'stopped');
 assert.equal(bridge.view(third,a.account).status,'stopped');
 assert.deepEqual([...bridge.active.keys()],[replacement]);
});
test('并行会话保护正在写入的同名工作文件，其他账号、其他路径和历史快照互不影响',async t=>{
 const {bridge,req,a,b}=setup(t);
 const start=d=>bridge.submit({...req,requestId:uid()},d);
 const x=start(a),y=start(a),z=start(b);await tick();
 const write=(id,path,content)=>bridge.tool(bridge.active.get(id),{tool:'workspace_write',arguments:{path,content}});
 const name='docs/hello.txt';
 const [first,conflict]=await Promise.all([write(x,name,'甲'),write(y,'DOCS\\Hello.txt','乙')]);
 assert.ok(first.success);assert.equal(conflict.success,false);
 assert.match(conflict.contentItems[0].text,/另一个任务/);
 assert.ok((await write(z,name,'其他账号')).success);
 assert.ok((await write(y,'docs/other.txt','其他文件')).success);
 assert.ok((await write(x,name,'甲更新')).success);
 for(const tool of ['workspace_edit','workspace_remove']){
   const result=await bridge.tool(bridge.active.get(y),{tool,arguments:{path:name}});
   assert.match(result.contentItems[0].text,/另一个任务/);
 }
 bridge.stop(x,a.account);
 assert.ok((await write(y,name,'乙')).success);
 const files=bridge.view(x,a.account).messages.flatMap(msg=>msg.files??[]);
 assert.deepEqual(files.map(f=>bridge.download(x,f.id,a.account).bytes.toString()),['甲','甲更新']);
 assert.throws(()=>bridge.download(y,files[0].id,a.account));
});
test('匿名线程续聊仅注入本会话的历史，不复用旧线程',async t=>{
 const {bridge,req,make,a,b}=setup(t);const id=bridge.submit(req,a);await tick();
 const otherId=bridge.submit({...req,text:'other-account'},b);await tick();
 const c=bridge.active.get(id).client;
 for(const delta of ['星','桥'])c.emit('item/agentMessage/delta',{itemId:'a',delta});
 assert.equal(bridge.view(id,a.account).messages.at(-1).text,'星桥');
 c.emit('item/completed',{item:{id:'a',type:'agentMessage',text:'星桥完成'}});
 c.emit('turn/completed',{turn:{status:'completed'}});
 bridge.stop(otherId,b.account);
 const other=make();assert.equal(other.view(id,a.account).messages.length,2);
 other.submit({...req,id,requestId:uid()},a);await tick();
 const p=other.active.get(id).client.params;
 assert.deepEqual(p.environments,[]);assert.match(p.input[0].text,/星桥完成/);
 assert.doesNotMatch(JSON.stringify(p),/other-account/);other.stop(id,a.account);
});
test('网页和 MCP 均可写自己的同名文件，链接和越界路径拒绝读写',async t=>{
 const {auth,pair,a}=setup(t);const m=pair('mcp'),da=auth.resolve(a.account),dm=auth.resolve(m.account);
 const write=(dir,path,content)=>perform(dir,'workspace_write',{path,content});
 const readText=(dir,path)=>perform(dir,'workspace_read',{path,offset:0});
 await write(da,'同名.txt','A');await write(dm,'同名.txt','M');
 for(const name of ['../'+m.account+'/同名.txt','..\\'+m.account+'\\同名.txt','a/../../other','/absolute','C:\\test','C:foo',
  '\\\\server\\share','\\\\?\\C:\\temp','file.txt:ads','nul.txt','a./b','foo /x','.codex/config.toml']){
  await assert.rejects(readText(da,name));await assert.rejects(write(da,name,'X'));
 }
 assert.deepEqual(fs.readdirSync(da),['同名.txt']);
 const link=path.join(da,'junction');
 fs.symlinkSync(dm,link,'junction');
 fs.linkSync(path.join(dm,'同名.txt'),path.join(da,'hard.txt'));
 for(const name of ['junction/同名.txt','hard.txt']){
  await assert.rejects(readText(da,name));await assert.rejects(write(da,name,'X'));
 }
 await assert.rejects(perform(da,'workspace_list',{path:'..'}));
 await assert.rejects(perform(da,'workspace_check',{command:'exit 1',runtime:'node'}));
 assert.equal(fs.readFileSync(path.join(dm,'同名.txt'),'utf8'),'M');
 assert.equal((await readText(da,'同名.txt')).content,'A');
});
test('管理员明确关联后的 MCP 与网页可以续聊，其他设备仍不可见',async t=>{
 const {bridge,req,pair,a,b}=setup(t);
 const m=pair('mcp',a.account),id=bridge.submit(req,a);await tick();
 assert.equal(bridge.list(m.account)[0].id,id);
 bridge.stop(id,m.account);
 assert.equal(bridge.submit({...req,id,requestId:uid()},m),id);await tick();
 assert.equal(bridge.view(id,a.account).messages.length,2);
 assert.throws(()=>bridge.view(id,b.account));
});
test('工作区根目录被换成目录联接后停止访问',t=>{
 const {auth,a,b}=setup(t);const da=auth.resolve(a.account),db=auth.resolve(b.account);
 fs.rmdirSync(da);fs.symlinkSync(db,da,'junction');
 assert.throws(()=>auth.resolve(a.account));
});
test('新建目录、编辑、读取和删除只作用于个人普通文件',async t=>{
 const {auth,a}=setup(t),dir=auth.resolve(a.account);
 const p={path:'src/test.txt'};
 await perform(dir,'workspace_write',{...p,content:'star'});
 await perform(dir,'workspace_edit',{...p,before:'star',after:'bridge'});
 assert.equal((await perform(dir,'workspace_read',{...p,offset:0})).content,'bridge');
 await assert.rejects(perform(dir,'workspace_remove',{path:'src'}));
 await perform(dir,'workspace_remove',p);
 assert.deepEqual(await perform(dir,'workspace_list',{path:'src'}),[]);
});
test('授权撤销后停止已有任务，不再执行工具。禁止宿主机审批提权',async t=>{
 const {bridge,req,auth,a}=setup(t);
 const id=bridge.submit(req,a);await tick();const c=bridge.active.get(id).client;
 c.emit('item/commandExecution/requestApproval',{command:'demo'},2);
 assert.equal(c.sent.at(-1).result.decision,'decline');
 c.emit('item/permissions/requestApproval',{},3);assert.deepEqual(c.sent.at(-1).result.permissions,{});
 c.emit('item/tool/call',{tool:'workspace_write',arguments:{path:'ok.txt',content:'test'}},4);
 await tick();assert.equal(c.sent.at(-1).result.success,true);
 auth.revoke(a.id);
 c.emit('item/tool/call',{tool:'workspace_write',arguments:{path:'no.txt',content:'bad'}},5);
 await tick();assert.ok(c.sent.at(-1).error);
 assert.deepEqual(fs.readdirSync(auth.resolve(a.account)).sort(),['.starbridge-files','ok.txt']);
 assert.deepEqual((await perform(auth.resolve(a.account),'workspace_list',{path:'.'})).map(f=>f.name),['ok.txt']);
 bridge.expire();assert.equal(bridge.active.size,0);
});
test('CLI 未确认隔离时禁止发送用户指令',()=>{
 const ok={isolatedDynamicTools:true,thread:{ephemeral:true},approvalPolicy:'never',sandbox:{type:'readOnly'},instructionSources:[]};
 assertIsolated(ok);
 for(const change of [{isolatedDynamicTools:undefined},{thread:{}},{sandbox:{type:'workspaceWrite'}},{approvalPolicy:'on-request'},{instructionSources:['test']}]){
   assert.throws(()=>assertIsolated({...ok,...change}));
 }
});
test('意外重启不自动重做任务',async t=>{
 const {bridge,req,make,a}=setup(t);const id=bridge.submit(req,a);await tick();
 const other=make();assert.equal(other.view(id,a.account).status,'failed');assert.equal(other.active.size,0);
});
test('三档思考级别按轮传递，默认中，续聊保留上次选择和每次回复信息',async t=>{
 const {bridge,req,a,make}=setup(t);
 for(const effort of [null,0,'low','max','ultra','XHIGH',['high']])assert.throws(()=>bridge.submit({...req,effort},a));
 assert.throws(()=>bridge.submit({...req,model:'other'},a));
 let id;
 for(const [effort,expected] of [[undefined,'medium'],['high','high'],['xhigh','xhigh'],[undefined,'xhigh']]){
   id=bridge.submit({...req,id,requestId:uid(),effort},a);await tick();
   const c=bridge.active.get(id).client;
   assert.equal(c.effort,expected);assert.equal(c.params.effort,expected);
   assert.equal(c.params.model,undefined);
   c.emit('item/completed',{item:{id:uid(),type:'agentMessage',text:'成功'}});
   c.emit('turn/completed',{turn:{status:'completed'}});
 }
 const s=make().view(id,a.account);
 assert.equal(s.model,'test');assert.equal(s.effort,'xhigh');
 assert.deepEqual(s.messages.filter(m=>m.type==='assistant').map(m=>m.effort),['medium','high','xhigh','xhigh']);
});
const svg=color=>'<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="16" fill="'+color+'"/></svg>';
test('工作区图片按消息保留快照，覆盖、重启后仍可按原账号访问',async t=>{
 const {bridge,req,a,b,auth,make}=setup(t);
 const id=bridge.submit(req,a);await tick();
 const c=bridge.active.get(id).client;
 for(const color of ['red','blue']){
   c.emit('item/tool/call',{tool:'workspace_write',arguments:{path:'子目录/猫.svg',content:svg(color)}},1);
   await tick();
 }
 c.emit('turn/completed',{turn:{status:'completed'}});
 const again=make();
 const images=again.view(id,a.account).messages.filter(m=>m.image).map(m=>m.image);
 assert.equal(images.length,2);assert.notEqual(images[0].id,images[1].id);
 assert.equal(images[0].name,'猫.svg');assert.equal(images[0].mime,'image/svg+xml');
 assert.equal(again.image(id,images[0].id,a.account).bytes.toString(),svg('red'));
 assert.equal(again.image(id,images[1].id,a.account).bytes.toString(),svg('blue'));
 assert.throws(()=>again.image(id,images[0].id,b.account));
 assert.throws(()=>again.image(id,'../anything',a.account));
 const dir=auth.resolve(a.account);
 assert.deepEqual((await perform(dir,'workspace_list',{path:'.'})).map(x=>x.name),['子目录']);
 await assert.rejects(perform(dir,'workspace_read',{path:'.starbridge-images/'+images[0].id,offset:0}));
});
test('仅恢复本人历史中已成功写入的图片，拒绝越界路径及非图片伪装',async t=>{
 const {auth,a,b,dir,make}=setup(t),id=uid();
 const paths=['旧图.svg','../'+b.account+'/旧图.svg','坏图.png','不存在.svg'];
 fs.writeFileSync(path.join(auth.resolve(a.account),paths[0]),svg('green'));
 fs.writeFileSync(path.join(auth.resolve(b.account),paths[0]),svg('black'));
 fs.writeFileSync(path.join(auth.resolve(a.account),paths[2]),'<html>not a png</html>');
 const messages=paths.map(p=>({type:'files',key:uid(),text:'保存 '+p,status:'completed'}));
 save(path.join(dir,'sessions',id+'.json'),{id,format:2,owner:a.account,status:'done',messages,requests:[]});
 const bridge=make();assert.throws(()=>bridge.view(id,b.account));
 const v=bridge.view(id,a.account);
 assert.ok(v.messages[0].recovered);
 assert.equal(v.messages.filter(x=>x.image).length,1);
 assert.equal(bridge.image(id,v.messages[0].image.id,a.account).bytes.toString(),svg('green'));
 assert.equal(make().view(id,a.account).messages[0].image.id,v.messages[0].image.id);
});
const testPixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const pictureCall=(prompt,use_previous=false)=>({tool:'native_image',arguments:{prompt,use_previous,reference_ids:[]}});
test('Codex 生图首轮可按顺序交付多张，并发调用可引用本轮前图，重新打开可分别下载',async t=>{
 const {bridge,req,a,b,make}=setup(t),id=bridge.submit({...req,generate:true,text:'生成两张独立的图'},a);
 await tick();
 const j=bridge.active.get(id),c=j.client,log=[];
 assert.match(c.params.input.at(-1).text,/每张独立图片调用一次/);
 bridge.renderCodexImage=async(job,prompt,refs)=>{
   log.push([prompt,refs.map(r=>r.id)]);await tick();
   return capture(job.dir,Buffer.concat([testPixel,Buffer.from(prompt)]));
 };
 c.emit('item/tool/call',pictureCall('first'),1);
 c.emit('item/tool/call',pictureCall('second',true),2);
 await j.imageQueue;await tick();
 assert.deepEqual(c.sent.map(v=>v.result.success),[true,true]);
 const [one,two]=c.sent.map(v=>JSON.parse(v.result.contentItems[0].text));
 assert.deepEqual(log,[['first',[]],['second',[one.id]]]);
 assert.equal(two.completedThisTurn,2);assert.notEqual(one.id,two.id);
 c.emit('turn/completed',{turn:{status:'completed'}});
 const next=make();assert.equal(next.view(id,a.account).status,'done');
 for(const pic of [one,two]){
   assert.equal(digest(next.image(id,pic.id,a.account).bytes).slice(0,32),pic.id);
   assert.throws(()=>next.image(id,pic.id,b.account));
 }
});
test('Codex 普通聊天第二张失败时保留首图、阻止排队和重复调用，下一轮可继续',async t=>{
 const {bridge,req,a}=setup(t),id=bridge.submit(req,a);await tick();
 const j=bridge.active.get(id),calls=[];
 bridge.renderCodexImage=async(job,prompt)=>{
   calls.push(prompt);if(prompt==='2')throw Error('上游失败');
   return capture(job.dir,testPixel);
 };
 const result=await Promise.all(['1','2','3'].map(p=>bridge.tool(j,pictureCall(p))));
 assert.deepEqual(result.map(r=>r.success),[true,false,false]);
 assert.equal((await bridge.tool(j,pictureCall('2'))).success,false);
 assert.deepEqual(calls,['1','2']);
 j.client.emit('turn/completed',{turn:{status:'completed'}});
 const view=bridge.view(id,a.account);
 assert.equal(view.status,'failed');assert.match(view.problem,/已保留前 1 张.*第 2 张失败.*上游失败/);
 assert.deepEqual(bridge.image(id,view.messages[1].image.id,a.account).bytes,testPixel);
 bridge.submit({...req,id,requestId:uid()},a);await tick();
 assert.equal((await bridge.tool(bridge.active.get(id),pictureCall('4'))).success,true);
});
test('Codex 每轮张数上限单独说明，停止后排队图片不再启动',async t=>{
 const {bridge,req,a}=setup(t),id=bridge.submit(req,a);await tick();
 const j=bridge.active.get(id);let calls=0;
 bridge.renderCodexImage=async job=>{calls++;return capture(job.dir,testPixel)};
 for(let i=0;i<codexImageLimit;i++)assert.equal((await bridge.tool(j,pictureCall(String(i)))).success,true);
 const extra=await bridge.tool(j,pictureCall('extra'));
 assert.equal(extra.success,false);assert.match(extra.contentItems[0].text,/星桥每轮最多/);
 assert.equal(calls,codexImageLimit);
 j.client.emit('turn/completed',{turn:{status:'completed'}});
 bridge.submit({...req,id,requestId:uid()},a);await tick();
 const next=bridge.active.get(id);
 const gate=Promise.withResolvers();
 bridge.renderCodexImage=async job=>{calls++;await gate.promise;return capture(job.dir,testPixel)};
 const queue=['1','2'].map(p=>bridge.tool(next,pictureCall(p)));
 await tick();bridge.stop(id,a.account);gate.resolve();await Promise.all(queue);
 assert.equal(calls,codexImageLimit+1);assert.equal(bridge.view(id,a.account).status,'stopped');
});
test('Codex 原生图片支持内联结果和附件，异步读取完成前不关闭线程',async t=>{
 const {bridge,req,a}=setup(t),id=bridge.submit(req,a);await tick();
 const c=bridge.active.get(id).client;
 const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
 let release;
 c.request=(method,params)=>{
   assert.equal(method,'thread/images/read');
   assert.deepEqual(params,{turnId:'turn',threadId:'native',itemId:'second',index:0});
   return new Promise(resolve=>{release=resolve});
 };
 for(const item of [{id:'first',result:png},{id:'second',fileId:'file'},{id:'second',fileId:'file'}])
   c.emit('item/completed',{item:{...item,type:'imageGeneration',status:'completed'}});
 c.emit('turn/completed',{turn:{status:'completed'}});
 assert.equal(bridge.active.size,1);
 release({result:'data:image/png;base64,'+png});await tick();
 const s=bridge.view(id,a.account);assert.equal(s.status,'done');
 const images=s.messages.filter(m=>m.type==='image');assert.equal(images.length,2);
 for(const {image} of images){
   assert.equal(image.mime,'image/png');
   assert.deepEqual(bridge.image(id,image.id,a.account).bytes,Buffer.from(png,'base64'));
 }
 assert.ok(!JSON.stringify(s).includes(png));
});
test('下载保留同名文件的历史版本，只允许原账号和原会话，重启后仍可用',async t=>{
 const {bridge,req,make,a,b,auth}=setup(t),id=bridge.submit(req,a);await tick();
 const j=bridge.active.get(id),c=j.client;
 for(const content of ['版本一','版本二']){
   c.emit('item/tool/call',{tool:'workspace_write',arguments:{path:'资料/报告.md',content}},1);
   await tick();
 }
 const [v1,v2]=j.s.messages.flatMap(m=>m.files??[]);
 assert.equal(v1.name,'报告.md');assert.notEqual(v1.id,v2.id);
 assert.equal(v1.mime,'text/markdown');
 assert.deepEqual(selectedInputs(j,[v1.id]),[['报告.md',Buffer.from('版本一').toString('base64')]]);
 assert.throws(()=>selectedInputs(j,[v1.id,v2.id]));
 await assert.rejects(perform(j.dir,'workspace_read',{path:'.starbridge-files/'+v1.id,offset:0}));
 await assert.rejects(perform(j.dir,'workspace_write',{path:'fake.docx',content:'no'}));
 await perform(j.dir,'workspace_remove',{path:'资料/报告.md'});
 c.emit('turn/completed',{turn:{status:'completed'}});
 const next=make();
 assert.equal(next.download(id,v1.id,a.account).bytes.toString(),'版本一');
 assert.equal(next.download(id,v2.id,a.account).bytes.toString(),'版本二');
 assert.throws(()=>next.download(id,v1.id,b.account));
 assert.throws(()=>next.download(id,'../'+v1.id,a.account));
 const other=next.submit({...req,requestId:uid()},a);await tick();
 assert.throws(()=>next.download(other,v1.id,a.account));
 assert.throws(()=>selectedInputs(next.active.get(other),[v1.id]));
 next.stop(other,a.account);
 fs.writeFileSync(path.join(auth.resolve(a.account),'.starbridge-files',v1.id),'版本三');
 assert.throws(()=>next.download(id,v1.id,a.account));
});
test('无效导出、伪造格式和路径均被拒绝，不允许使用主机路径返回文件',async t=>{
 const {bridge,req,a,auth}=setup(t),dir=auth.resolve(a.account),data=Buffer.from('test').toString('base64');
 for(const name of ['../a','X:/file.txt','..\\other.txt','name:stream','NUL.txt','x\r\n','bad.pdf','bad.xlsx']){
   assert.throws(()=>captureResults(dir,[['ok.txt',data],[name,data]]));
 }
 for(const files of [[],[['a','*']],Array(9).fill(['a',data]),[['a',data],['A',data]]])
   assert.throws(()=>captureResults(dir,files));
 assert.deepEqual(fs.readdirSync(dir),[]);
 const id=bridge.submit(req,a);await tick();
 const j=bridge.active.get(id);
 await assert.rejects(createFiles({...j,isolated:false},{code:'print(1)',inputs:[]},()=>true),/未授权/);
 assert.throws(()=>readArtifact(dir,{id:'../anything'}));
 j.client.emit('item/completed',{item:{id:'x',type:'agentMessage',text:'[下载](C:/report.docx)'}});
 assert.deepEqual(j.s.messages.flatMap(m=>m.files??[]),[]);
});
test('真实断网环境中生成四种文档并按会话交付，失败时没有伪下载',{skip:process.env.STARBRIDGE_DOCKER!=='1',timeout:125000},async t=>{
 const {bridge,req,a,b}=setup(t);
 const id=bridge.submit(req,a,[{name:'数据.txt',bytes:Buffer.from('星桥测试')}]);await tick();
 const j=bridge.active.get(id);
 const code=[
   'from pathlib import Path',
   'from docx import Document',
   'from pptx import Presentation',
   'from openpyxl import Workbook',
   'from reportlab.pdfgen.canvas import Canvas',
   'from reportlab.pdfbase import pdfmetrics',
   'from reportlab.pdfbase.ttfonts import TTFont',
   's=Path("inputs/数据.txt").read_text()',
   'assert s=="星桥测试" and not Path("/var/run/docker.sock").exists()',
   'd=Document();d.add_heading(s);d.save("out/摘要.docx")',
   'w=Workbook();w.active["A1"]=s;w.save("out/统计.xlsx")',
   'p=Presentation();p.slides.add_slide(p.slide_layouts[0]).shapes.title.text=s;p.save("out/简报.pptx")',
   'pdfmetrics.registerFont(TTFont("CN","/NotoSansSC.ttf"))',
   'c=Canvas("out/摘要.pdf");c.setFont("CN",16);c.drawString(60,600,s);c.save()'
 ].join('\n');
 const call=code=>bridge.call(j,{id:3,params:{tool:'create_files',arguments:{code,inputs:[j.attachments[0].id]}}});
 await call(code);
 const last=j.s.messages.at(-1);
 assert.equal(last.status,'completed',j.client.sent.at(-1).result.contentItems[0].text);
 assert.equal(last.files.length,4);
 const generated=await bridge.tool(j,{tool:'read_attachment',arguments:{id:last.files.find(f=>f.name.endsWith('.docx')).id,offset:0}});
 assert.equal(generated.success,true);
 assert.match(generated.contentItems[0].text,/星桥测试/);
 for(const f of last.files){
   assert.ok(f.size>1000);assert.notEqual(f.mime,'application/octet-stream');
   assert.equal(bridge.download(id,f.id,a.account).bytes.length,f.size);
   assert.throws(()=>bridge.download(id,f.id,b.account));
 }
 assert.doesNotMatch(JSON.stringify(last),/reportlab|UEsDB|JVBER/);
 await call('open("out/bad.docx","w").write("invalid")');
 assert.equal(j.s.messages.at(-1).status,'failed');assert.equal(j.s.messages.at(-1).files,undefined);
});
test('常见敏感字段不会回显',()=>assert.equal(mask('password=example'),'password=[已隐藏]'));
test('播放支持拖动、尾部和空范围，拒绝越界或多段请求',()=>{
 assert.deepEqual(byteRange(undefined,100),{start:0,end:99,status:200});
 for(const [header,start,end] of [['bytes=0-0',0,0],['bytes=20-200',20,99],['bytes=-15',85,99],['bytes=10-',10,99]])
   assert.deepEqual(byteRange(header,100),{start,end,status:206});
 for(const invalid of ['bytes=1-5,8-9','bytes=100-','bytes=-0','bytes=80-12','bytes=-','abc'])assert.equal(byteRange(invalid,100),null);
});
test('附件限制以字节下发，混合上传超过 12 MiB 的 MP4 与普通文件',async t=>{
 const {auth,a}=setup(t);
 const bytes=Buffer.alloc(13*1024*1024);bytes.writeUInt32BE(24);bytes.write('ftypisom',4);
 const form=new FormData();
 form.append('payload',JSON.stringify({requestId:uid()}));
 form.append('files',new File([bytes],'参考.MP4',{type:'video/mp4'}));
 form.append('files',new File(['测试'],'说明.txt'));
 const r=new Response(form);
 const {files}=await unpack(r.body,r.headers.get('content-type'));
 for(const key of ['video','audio','ordinary','ordinaryTotal','total'])assert.equal(uploadRules[key],1024**3);
 assert(files[0].bytes.length>12*1024*1024&&files[0].bytes.length<=uploadRules.video);
 assert.deepEqual(storeFiles(auth.resolve(a.account),files).map(f=>f.kind),['video','text']);
});
test('视频限制独立生效，伪造的 MP4、无隔离的渲染、绕过视频检查的下载均被拒绝',async t=>{
 const {bridge,req,auth,a}=setup(t),dir=auth.resolve(a.account);
 const bad={name:'demo.mp4',bytes:Buffer.from('invalid')};
 for(const file of [bad,{...bad,name:'曲.wav'},{...bad,name:'曲.m4a'},{...bad,name:'曲.mp3'}])
   assert.throws(()=>storeFiles(dir,[file]));
 assert.throws(()=>bridge.submit({...req,video:1},a));
 assert.throws(()=>bridge.submit({...req,video:true,generate:true},a));
 assert.throws(()=>bridge.submit({...req,generate:true},a,[bad]));
 assert.throws(()=>captureResults(dir,[[bad.name,bad.bytes.toString('base64')]]));
 assert.deepEqual(fs.readdirSync(dir),[]);
 const bytes=Buffer.alloc(13*1024*1024);bytes.writeUInt32BE(24);bytes.write('ftypisom',4);
 const [file]=storeFiles(dir,[{name:'参考.MP4',bytes}]);
 assert.equal(file.kind,'video');assert.equal(file.size,bytes.length);
 assert.throws(()=>storeFiles(dir,[{name:'doc.txt',bytes}]));
 const id=bridge.submit({...req,video:true},a);await tick();
 const j=bridge.active.get(id);
 await assert.rejects(createVideo({...j,isolated:false},{code:'pass',inputs:[]},()=>true),/未授权/);
 await assert.rejects(inspectVideo({...j,isolated:false},{id:file.id,times:[]},()=>true),/未授权/);
 j.client.emit('turn/completed',{turn:{status:'completed'}});
 assert.equal(bridge.view(id,a.account).status,'failed');
});
test('断网 MP4 抽帧、切点、圆弧双版本、成片回看与会话隔离',{skip:process.env.STARBRIDGE_DOCKER!=='1',timeout:240000},async t=>{
 const {bridge,a,b,make,req}=setup(t);
 const [[,bytes]]=await videoWorker({mode:'render',code:[
   'import subprocess',
   'subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=red:s=320x180:r=24:d=1",',
   ' "-f","lavfi","-i","color=blue:s=320x180:r=24:d=1","-f","lavfi","-i","sine=d=2",',
   ' "-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0[v]","-map","[v]","-map","2:a",',
   ' "-c:v","libx264","-c:a","aac","out/ref.mp4"],check=True)'
 ].join('\n')},[]);
 const id=bridge.submit({...req,video:true},a,[{name:'参考.MP4',bytes}]);
 const j=bridge.active.get(id),s=j.s,ref=j.attachments[0];
 for(let i=0;i<1000&&!j.sent&&!j.ended;i++)await new Promise(r=>setTimeout(r,100));
 assert.equal(s.status,'running',s.problem);
 assert.equal(ref.media.frames,48);assert.deepEqual(ref.media.cuts,[1]);assert.equal(ref.media.audio,'aac');
 assert(j.client.params.input.some(x=>x.type==='image'&&x.url.startsWith('data:image/jpeg;base64,')));
 assert(j.client.params.input.some(x=>x.text?.includes(ref.id)));
 assert.throws(()=>readAttachment(j,{id:ref.id,offset:0}));
 assert.throws(()=>bridge.video(id,ref.id,b.account));
 assert.deepEqual(bridge.video(id,ref.id,a.account).bytes,bytes);
 assert.equal(bridge.image(id,ref.poster.id,a.account).image.mime,'image/jpeg');
 assert.throws(()=>bridge.image(id,ref.poster.id,b.account));
 const call=(tool,args)=>bridge.call(j,{id:5,params:{tool,arguments:args}});
 await call('inspect_video',{id:ref.id,times:[.2,1.5]});
 assert.equal(j.client.sent.at(-1).result.contentItems[1]?.type,'inputImage');
 await call('create_video',{inputs:[ref.id],code:[
   'from studio import render',
   'shots=[dict(src="参考.MP4",duration=1,title="测试",end_zoom=1.05),dict(src="参考.MP4",start=1,frames=24)]',
   'for captions in [True,False]:',
   '    render(str(captions)+".mp4",shots,size=(320,180),fps=24,arc=(.5,1.3,1.1),vertical=True,audio="参考.MP4",captions=captions)'
 ].join('\n')});
 const entry=s.messages.at(-1);
 assert.equal(entry.status,'completed',j.client.sent.at(-1).result.contentItems[0].text);
 assert.equal(j.client.sent.at(-1).result.contentItems.length,3);
 assert.equal(entry.files.length,2);assert.notEqual(entry.files[0].id,entry.files[1].id);
 const [file]=entry.files;
 assert.equal(file.mime,'video/mp4');assert.equal(file.media.duration,2);assert.equal(file.media.audio,'aac');
 assert.equal(file.media.frames,48);assert.equal(file.media.codec,'h264');
 assert(!JSON.stringify(s).includes('base64'));
 const saved=bridge.video(id,file.id,a.account).bytes;
 assert.notDeepEqual(saved,bytes);
 assert.throws(()=>bridge.download(id,file.id,b.account));
 assert.throws(()=>bridge.video(id,file.id,b.account));
 await assert.rejects(inspectVideo(j,{id:ref.id,times:[-1]},()=>true));
 await assert.rejects(createVideo(j,{code:'pass',inputs:[ref.id]},()=>false),/未授权/);
 await call('create_video',{inputs:[],code:'open("out/invalid.mp4","wb").write(b"broken")'});
 assert.equal(s.messages.at(-1).status,'failed');assert.equal(s.messages.at(-1).files,undefined);
 j.client.emit('turn/completed',{turn:{status:'completed'}});
 assert.equal(s.status,'done');
 const restart=make();
 assert.deepEqual(restart.video(id,file.id,a.account).bytes,saved);
 const videos=restart.contextView(id,a.account).assets.filter(x=>x.kind==='video');
 assert.equal(videos.length,3);assert.equal(videos[0].media.duration,2);
 restart.submit({id,text:'查看历史视频',requestId:uid()},a);await tick();
 const later=restart.active.get(id);
 const replay=await restart.tool(later,{tool:'inspect_video',arguments:{id:file.id,times:[0.5]}});
 assert.equal(replay.contentItems[1].type,'inputImage');
 restart.stop(id,a.account);
 const another=bridge.submit({...req,requestId:uid()},a);await tick();
 assert.throws(()=>bridge.video(another,file.id,a.account));
 await assert.rejects(inspectVideo(bridge.active.get(another),{id:ref.id,times:[]},()=>true));
 const dest=path.join(j.dir,'.starbridge-uploads',ref.id+'.raw');
 fs.writeFileSync(dest,Buffer.alloc(bytes.length));
 assert.throws(()=>restart.video(id,ref.id,a.account));
});
test('上传多文件后把图片和文档交给 Codex，按账号和会话隔离，续聊可分段读取',async t=>{
 const {bridge,a,b,req,make}=setup(t);
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
 const form=new FormData();
 form.append('payload',JSON.stringify(req));
 form.append('files',new File([png],'原图.png'));
 form.append('files',new File(['测试数据,'+'a'.repeat(37000)+'尾部标识'],'附件.csv'));
 const r=new Response(form);
 const {body,files}=await unpack(Buffer.from(await r.arrayBuffer()),r.headers.get('content-type'));
 const id=bridge.submit(body,a,files);await tick();
 assert.equal(bridge.submit(body,a,files),id);
 const job=bridge.active.get(id),c=job.client,input=c.params.input;
 assert.equal(input.find(x=>x.type==='image').url,'data:image/png;base64,'+png.toString('base64'));
 assert.match(input[0].text,/测试数据/);assert.doesNotMatch(input[0].text,/尾部标识/);
 const [pic,doc]=bridge.view(id,a.account).messages[0].attachments;
 assert.equal(pic.name,'原图.png');assert.equal(doc.name,'附件.csv');
 assert.doesNotMatch(JSON.stringify(bridge.view(id,a.account)),/测试数据|iVBOR/);
 assert.deepEqual(bridge.image(id,pic.image.id,a.account).bytes,png);
 assert.throws(()=>bridge.image(id,pic.image.id,b.account));
 assert.deepEqual(await perform(job.dir,'workspace_list',{path:'.'}),[]);
 await assert.rejects(perform(job.dir,'workspace_read',{path:'.starbridge-uploads/'+doc.id+'.raw',offset:0}));
 assert.throws(()=>readAttachment(job,{id:doc.id,offset:-1}));
 c.emit('turn/completed',{turn:{status:'completed'}});
 const next=make();
 next.submit({...req,requestId:uid(),id},a);await tick();
 const chat=next.active.get(id).client;
 chat.emit('item/tool/call',{tool:'read_attachment',arguments:{id:doc.id,offset:37000}},3);await tick();
 assert.match(chat.sent.at(-1).result.contentItems[0].text,/尾部标识/);
 next.stop(id,a.account);
 for(const device of [a,b]){
   const other=next.submit({...req,requestId:uid()},device);await tick();
   assert.throws(()=>readAttachment(next.active.get(other),{id:doc.id,offset:0}));
   next.stop(other,device.account);
 }
});
test('上传验证拒绝伪造的位图、二进制、越界文件名和超限请求，不保存部分文件',async t=>{
 const {bridge,req,a,auth}=setup(t),dir=auth.resolve(a.account);
 const f={name:'a.txt',bytes:Buffer.from('abc')};
 for(const file of [{name:'a.png'},{name:'a.pdf'},{name:'a.docx'},{name:'..\\a'},{name:'a/test'},
  {bytes:Buffer.from([0,1])},{bytes:Buffer.alloc(0)},{bytes:Buffer.alloc(12*1024*1024+1)}]){
   assert.throws(()=>storeFiles(dir,[f,{...f,...file}]));
 }
 assert.throws(()=>storeFiles(dir,Array(9).fill(f)));
 assert.throws(()=>storeFiles(dir,Array(8).fill({...f,bytes:Buffer.alloc(128*1024*1024+1)})),/1 GiB/);
 assert.throws(()=>bridge.submit({...req,generate:'true'},a));
 await assert.rejects(unpack(Buffer.from('bad data'),'multipart/form-data; boundary=broken'));
 assert.deepEqual(fs.readdirSync(dir),[]);
});
test('未确认主会话隔离时无法启动原生生图，专用进程拒绝宿主工具、环境及持久化线程',async t=>{
 class Unverified extends Mock{
   async thread(effort){return {...await super.thread(effort),isolatedDynamicTools:false}}
 }
 const {bridge,req,a}=setup(t,Unverified);
 const id=bridge.submit({...req,generate:true},a);await tick();
 assert.equal(bridge.view(id,a.account).status,'failed');
 assert.match(bridge.view(id,a.account).problem,/隔离/);
 const r={thread:{id:'render',ephemeral:true,path:null,environments:[]},sandbox:{type:'readOnly'},approvalPolicy:'never'};
 const off=['shell_tool','view_image','computer_use','browser_use','apps','plugins','hooks','multi_agent','multi_agent_v2',
   'memories','code_mode','js_repl','unified_exec','host_skills_read','browser_use_external','in_app_browser','shell_snapshot'];
 const cfg={web_search:'disabled',features:{...Object.fromEntries(off.map(k=>[k,false])),image_generation:true,skip_host_skill_discovery:true}};
 const servers={data:[]};
 checkRenderer(r,cfg,servers);
 for(const extra of [{path:'session.json'},{ephemeral:false},{environments:[{}]}])
   assert.throws(()=>checkRenderer({...r,thread:{...r.thread,...extra}},cfg,servers));
 for(const feature of off)assert.throws(()=>checkRenderer(r,{...cfg,features:{...cfg.features,[feature]:true}},servers));
 assert.throws(()=>checkRenderer(r,{...cfg,features:{...cfg.features,code_mode_host:false}},servers));
 assert.throws(()=>checkRenderer(r,{...cfg,features:{...cfg.features,image_generation:false}},servers));
 assert.throws(()=>checkRenderer({...r,instructionSources:['project/AGENTS.md']},cfg,servers));
 assert.throws(()=>checkRenderer(r,{...cfg,mcp_servers:{test:{enabled:true}}},servers));
 assert.throws(()=>checkRenderer(r,cfg,{data:[{tools:{run:{}}}]}));
});
test('断网容器提取 Word 正文，续聊可分段读取且不暴露附件目录',{skip:process.env.STARBRIDGE_DOCKER!=='1',timeout:60000},async t=>{
 // A single uncompressed entry keeps the OOXML fixture local and dependency-free.
 const name=Buffer.from('word/document.xml');
 const data=Buffer.from('<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>编号 9281</w:t></w:r></w:p></w:body></w:document>');
 const local=Buffer.alloc(30),record=Buffer.alloc(46),end=Buffer.alloc(22);
 local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);
 local.writeUInt32LE(crc32(data),14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);
 local.writeUInt16LE(name.length,26);record.writeUInt32LE(0x02014b50);local.copy(record,6,4,30);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);
 end.writeUInt32LE(record.length+name.length,12);end.writeUInt32LE(local.length+name.length+data.length,16);
 const bytes=Buffer.concat([local,name,data,record,name,end]);
 const {bridge,a,req}=setup(t);
 const id=bridge.submit(req,a,[{name:'样品.docx',bytes}]);
 const j=bridge.active.get(id);
 await new Promise(resolve=>{
   const timer=setInterval(()=>{if(j.ended||j.client?.params){clearInterval(timer);resolve()}},40);
 });
 assert.equal(j.s.status,'running',j.s.problem);
 assert.match(j.client.params.input[0].text,/编号 9281/);
 const file=j.attachments[0];j.client.emit('turn/completed',{turn:{status:'completed'}});
 bridge.submit({...req,id,requestId:uid()},a);await tick();
 const next=bridge.active.get(id);
 assert.match(readAttachment(next,{id:file.id,offset:3}).content,/9281/);
 assert.deepEqual(await perform(next.dir,'workspace_list',{path:'.'}),[]);
 bridge.stop(id,a.account);
});
test('离线容器仅测试本人文件副本，运行后文件不回写',{skip:process.env.STARBRIDGE_DOCKER!=='1',timeout:100000},async t=>{
 const {bridge,req,auth,a,b}=setup(t);
 const id=bridge.submit(req,a);await tick();
 const j=bridge.active.get(id),da=auth.resolve(a.account);
 fs.writeFileSync(path.join(da,'example.txt'),'mine');
 fs.writeFileSync(path.join(auth.resolve(b.account),'other.txt'),'other');
 for(const runtime of ['node','python']){
   const command='test ! -e other.txt && test ! -e /var/run/docker.sock && cat example.txt && echo edited > example.txt';
   await bridge.call(j,{id:3,params:{tool:'workspace_check',arguments:{runtime,command}}});
   const reply=j.client.sent.at(-1).result;
   assert.ok(reply.success);const result=JSON.parse(reply.contentItems[0].text);
   assert.equal(result.exit,0);assert.equal(result.output,'mine');
   assert.equal(fs.readFileSync(path.join(da,'example.txt'),'utf8'),'mine');
 }
});

test('上下文新旧记录、事实、全文检索与素材只限本会话，SQLite 可重建',async t=>{
 const {bridge,make,req,a,b,dir}=setup(t);
 const file={name:'底稿.txt',bytes:Buffer.from('正文中的段落')};
 const picture={name:'样品.gif',bytes:Buffer.from('GIF89aSampleOne')};
 const id=bridge.submit({...req,text:'必须保留品牌名称星桥。'+'甲'.repeat(9000)+'查找我'+'乙'.repeat(1000)},a,[file,picture]);
 await tick();
 const first=bridge.active.get(id);
 const [doc,img]=first.attachments;
 const tell=(tool,args)=>bridge.tool(first,{tool,arguments:args});
 assert.equal((await tell('describe_asset',{id:img.id,description:'红色丝带'})).success,true);
 assert.equal((await tell('describe_asset',{id:doc.id,description:'假图片'})).success,false);
 first.client.emit('item/completed',{item:{id:uid(),type:'agentMessage',text:'早期回复'}});
 first.client.emit('turn/completed',{turn:{status:'completed'}});
 for(let i=0;i<3;i++)first.s.messages.push({type:'user',text:'追加'.repeat(10500)});
 bridge.commit(first.s);bridge.contextStore.close();
 assert.ok(fs.existsSync(path.join(dir,'context','memory.sqlite')));
 const next=make();
 next.submit({id,requestId:uid(),text:'品牌名称？ @图1'},a);await tick();
 const j=next.active.get(id),input=j.client.params.input;
 assert.ok(j.s.context.earlier>0&&j.s.context.summaries>0&&j.s.context.persistent);
 assert.match(input[0].text,/必须保留品牌名称星桥/);
 assert.match(input[0].text,/红色丝带/);
 assert.match(input[0].text,/正文中的段落/);
 assert.ok(!input[0].text.includes('查找我'));
 assert.ok(input.some(p=>p.type==='image'&&p.url.endsWith(picture.bytes.toString('base64'))));
 const call=(tool,args)=>next.tool(j,{tool,arguments:args});
 const result=async(tool,args)=>JSON.parse((await call(tool,args)).contentItems[0].text);
 const hits=await result('search_history',{query:'查找我',offset:0});
 assert.equal(hits.total,1);assert.equal(hits.results[0].n,1);
 assert.match((await result('read_history',{number:1,offset:hits.results[0].offset})).text,/查找我/);
 assert.equal((await result('list_images',{offset:0})).results[0].picture,1);
 assert.equal((await result('search_images',{query:'丝带',offset:0})).results[0].id,img.id);
 assert.equal((await result('list_assets',{kind:'document',query:'底稿',offset:0})).results[0].id,doc.id);
 assert.equal((await result('read_attachment',{id:doc.id,offset:0})).content,'正文中的段落');
 assert.equal((await call('view_image',{id:img.id})).contentItems[1].imageUrl,'data:image/gif;base64,'+picture.bytes.toString('base64'));
 assert.equal((await call('view_image',{id:'../../local.json'})).success,false);
 assert.equal((await call('read_history',{number:0,offset:-1})).success,false);
 assert.throws(()=>next.contextView(id,b.account));
 assert.equal(next.contextView(id,a.account).assets.length,2);
 assert.equal(next.view(id,a.account).abstracts,undefined);
 assert.equal(next.view(id,a.account).descriptions,undefined);
 j.client.emit('turn/completed',{turn:{status:'completed'}});
 for(const device of [b,a]){
   const other=next.submit({...req,requestId:uid()},device);await tick();
   const job=next.active.get(other);
   const privateRead=(tool,args)=>next.tool(job,{tool,arguments:args});
   assert.equal((await privateRead('view_image',{id:img.id})).success,false);
   assert.equal((await privateRead('read_attachment',{id:doc.id,offset:0})).success,false);
   assert.equal(JSON.parse((await privateRead('search_history',{query:'查找我',offset:0})).contentItems[0].text).total,0);
   assert.equal((await privateRead('native_image',{prompt:'跨会话',reference_ids:[img.id]})).success,false);
   next.stop(other,device.account);
 }
 next.contextStore.close();
 const fallback=make();
 fallback.contextStore.open=()=>{throw Error('unavailable')};
 const local=fallback.contextView(id,a.account);
 assert.equal(local.persistent,false);assert.equal(local.assets[1].description,'红色丝带');
 assert.equal(local.summary[0].n,1);
});
test('续聊生图使用所选多张原图，参考关系、画面描述和版本可重查',async t=>{
 const {a,req,bridge}=setup(t);
 const pictures=['甲','乙','丙'].map(name=>({name:name+'.gif',bytes:Buffer.from('GIF89a'+name)}));
 const calls=[];
 let ids;
 bridge.antigravity={Client:class{
   async open(){return 'gemini-4-neon-medium'}
   async run(input,{call,delta}){
     if(!ids){delta('记住了');return}
     assert.match(input[0].text,/星桥人物设定/);
     assert.equal((await call({tool:'workspace_write',arguments:{path:'unexpected',content:'no'}})).success,false);
     const res=await call({tool:'native_image',arguments:{prompt:'保留蓝色发型与西装',reference_ids:[ids[0],ids[2]],use_previous:false}});
     assert.ok(res.success);
   }
   async generate(prompt,refs){calls.push({prompt,refs});return Buffer.from('GIF89aresult')}
   close(){}
 }};
 const id=bridge.submit({...req,provider:'antigravity',text:'星桥人物设定'},a,pictures);await tick();
 ids=bridge.view(id,a.account).messages[0].attachments.map(f=>f.id);
 bridge.submit({id,requestId:uid(),generate:true,text:'@图2 和另外两张融合'},a);await tick();
 assert.equal(bridge.view(id,a.account).status,'done');
 assert.deepEqual(calls[0].refs,[pictures[1].bytes,pictures[0].bytes,pictures[2].bytes]);
 const output=bridge.contextView(id,a.account).assets.at(-1);
 assert.equal(output.picture,4);assert.equal(output.brief,'保留蓝色发型与西装');
 assert.deepEqual(output.references,[ids[1],ids[0],ids[2]]);
 bridge.submit({id,requestId:uid(),text:'引用 @图99'},a);await tick();
 assert.equal(bridge.view(id,a.account).status,'failed');assert.equal(calls.length,1);
});
test('生成的文本文档可按版本分段读取，跨会话禁止读取',async t=>{
 const {bridge,req,a}=setup(t);
 const id=bridge.submit(req,a);await tick();
 const j=bridge.active.get(id);
 const files=captureResults(j.dir,[['稿件.md',Buffer.from('星'.repeat(32000)+'尾页').toString('base64')]]);
 j.s.messages.push({type:'export',status:'completed',files});
 j.client.emit('turn/completed',{turn:{status:'completed'}});
 const read=job=>bridge.tool(job,{tool:'read_attachment',arguments:{id:files[0].id,offset:32000}});
 bridge.submit({id,requestId:uid(),text:'查尾页'},a);await tick();
 assert.equal(JSON.parse((await read(bridge.active.get(id))).contentItems[0].text).content,'尾页');
 const other=bridge.submit({...req,requestId:uid()},a);await tick();
 assert.equal((await read(bridge.active.get(other))).success,false);
});
test('Muse 只向原侧聊提供本轮明确指定的历史图片，不回放文字',async t=>{
 const {a,bridge,req}=setup(t),calls=[];
 bridge.muse={async run(j){calls.push(j);j.onSending();j.onBound({thread:j.previous?.thread||uid(),anchor:uid()});return '收到'}};
 const pic={name:'旧图.gif',bytes:Buffer.from('GIF89ahistory')};
 const id=bridge.submit({...req,provider:'muse'},a,[pic]);await tick();
 bridge.submit({id,requestId:uid(),text:'比较 @图1'},a);await tick();
 assert.equal(calls[1].text,'比较 @图1');assert.deepEqual(calls[1].images,[pic.bytes]);
 assert.equal(bridge.view(id,a.account).context.native,true);
});

test('任务中心按账号排队，取消后不启动，权限持久化',async t=>{
 const {bridge,a,b,req,make}=setup(t);
 bridge.configure(a.account,1,['muse']);
 assert.equal(make().limit(a.account).max,1);
 const first=bridge.submit(req,a);
 const send=()=>bridge.submit({...req,queue:true,requestId:uid()},a);
 const next=send(),last=send();
 assert.equal(bridge.view(next,a.account).status,'waiting');
 assert.throws(()=>bridge.stop(last,b.account));
 bridge.stop(last,a.account);assert.equal(bridge.queue.size,1);
 await tick();bridge.stop(first,a.account);await tick();
 assert.ok(bridge.active.has(next));assert.equal(bridge.queue.size,0);
 bridge.configure(a.account,1,['codex']);
 assert.throws(send,/关闭/);
 bridge.stop(next,a.account);
});
test('排队设备撤销后不执行，工作流只在成功后推进',async t=>{
 const {bridge,a,b,req,auth}=setup(t);
 bridge.configure(a.account,1,[]);
 const id=bridge.submit({...req,steps:['二','三']},a);
 const second=bridge.submit({...req,queue:true,requestId:uid()},a);
 await tick();bridge.stop(second,a.account);
 bridge.active.get(id).client.emit('turn/completed',{turn:{status:'completed'}});await tick();
 assert.equal(bridge.view(id,a.account).messages.at(-1).text,'二');
 assert.equal(bridge.search(b.account,'二').length,0);
 assert.equal(bridge.search(a.account,'二').length,1);
 const pending=bridge.submit({...req,queue:true,requestId:uid()},a);
 auth.revoke(a.id);bridge.expire();await tick();
 assert.equal(bridge.queue.size,0);assert.ok(!bridge.active.has(pending));
 assert.equal(bridge.view(id,a.account).messages.filter(x=>x.type==='user').length,2);
});
test('作品库和原件按账号隔离',async t=>{
 const {bridge,a,b,req}=setup(t);
 const id=bridge.submit(req,a,[{name:'example.txt',bytes:Buffer.from('sample')}]);
 const [f]=bridge.library(a.account);
 assert.equal(bridge.upload(id,f.id,a.account).bytes.toString(),'sample');
 assert.throws(()=>bridge.upload(id,f.id,b.account));
 assert.deepEqual(bridge.library(b.account),[]);
 await tick();bridge.stop(id,a.account);
});


import {workspace,bundle} from '../workspace.mjs';
test('项目元数据与 ZIP 原件按账号隔离，不修改历史消息',async t=>{
 const {bridge,a,b,req}=setup(t);
 const id=bridge.submit(req,a,[{name:'测试.txt',bytes:Buffer.from('sample')}]);
 const [f]=bridge.library(a.account);
 const p=workspace(bridge,a.account,{action:'project',title:'A',note:'note'}).projects[0];
 workspace(bridge,a.account,{action:'move',project:p.id,id});
 assert.throws(()=>workspace(bridge,b.account,{action:'move',project:p.id,id}));
 assert.equal(workspace(bridge,b.account).projects.length,0);
 assert.throws(()=>bundle(bridge,b.account,[f.id]));
 const zip=bundle(bridge,a.account,[f.id]);
 assert.equal(zip.readUInt32LE(),0x04034b50);
 assert.ok(zip.includes(Buffer.from('sample')));
 assert.equal(zip.readUInt32LE(zip.length-22),0x06054b50);
 assert.equal(workspace(bridge,a.account,{action:'remove',id:p.id}).sessions[id].project,undefined);
 await tick();bridge.stop(id,a.account);
});

test('媒体工作流只推进一次，失败不重发、不继续视频',async t=>{
 const {bridge,a,req}=setup(t);
 const payload={...req,steps:['【生图】蓝色纸船','【视频】制作短片']};
 assert.throws(()=>bridge.submit({...req,steps:['【视频】']},a));
 const id=bridge.submit(payload,a);await tick();
 bridge.active.get(id).client.emit('turn/completed',{turn:{status:'completed'}});await tick();
 assert.equal(bridge.submit(payload,a),id);
 const s=bridge.view(id,a.account);
 assert.equal(s.messages.at(-1).text,'蓝色纸船');
 assert.equal(s.messages.at(-1).generate,true);
 bridge.active.get(id).client.emit('turn/completed',{turn:{status:'failed'}});await tick();
 assert.equal(bridge.view(id,a.account).status,'failed');
 assert.equal(bridge.active.size,0);
 assert.equal(bridge.view(id,a.account).messages.filter(m=>m.type==='user').length,2);
});
test('等待中的工作在重启后标记中断，不重新调用',async t=>{
 const {bridge,a,req,make}=setup(t);
 bridge.configure(a.account,1,[]);
 const first=bridge.submit(req,a);
 const id=bridge.submit({...req,requestId:uid(),queue:true},a);
 const reopened=make();
 assert.equal(reopened.active.size,0);assert.equal(reopened.queue.size,0);
 assert.equal(reopened.view(id,a.account).status,'failed');
 assert.match(reopened.view(id,a.account).problem,/没有自动重试/);
 bridge.stop(id,a.account);await tick();bridge.stop(first,a.account);
});
