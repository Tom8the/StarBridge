import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import {root,uid,now} from '../env.mjs';
import {access} from '../access.mjs';
import {Bridge} from '../bridge.mjs';
import {createAdmin,createAdminLaunch,adminUrl} from '../admin.mjs';
import {captureResults} from '../artifacts.mjs';
import {capture} from '../images.mjs';
import {storeFiles} from '../uploads.mjs';

async function start(t){
 fs.mkdirSync(path.join(root,'work','tests'),{recursive:true});
 const dir=fs.mkdtempSync(path.join(root,'work','tests','admin-'));
 for(const n of ['pending','devices','lab','sessions'])fs.mkdirSync(path.join(dir,n));
 const auth=access(dir,path.join(dir,'lab')),bridge=new Bridge(path.join(dir,'sessions'),'none',auth);
 const create=name=>{
   const d=auth.request('127.0.0.1',name);
   const owner=auth.approve(d.item.id),s={owner,id:uid(),format:2,title:name+'的会话',updated:now(),status:'done',messages:[],requests:[]};
   bridge.sessions.set(s.id,s);
   return {d,owner,s,work:auth.resolve(owner)};
 };
 const a=create('甲'),b=create('乙');b.s.status='running';
 const server=createAdmin({bridge,auth,base:dir,connected:()=>new Set([b.d.item.id])});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.close();server.closeAllConnections()});
 const origin='http://127.0.0.1:'+server.address().port;
 const api=(route,token,body,headers={})=>fetch(origin+route,{method:body?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...headers},body:body?JSON.stringify(body):undefined});
 const launch=async()=>{
   const link=new URL(await createAdminLaunch(dir,origin+'/'));
   assert(link.origin===origin&&link.pathname==='/'&&!link.search);
   return new URLSearchParams(link.hash.slice(1)).get('launch');
 };
 const login=async(ticket)=>{
   ticket??=await launch();
   const {token}=await (await api('/launch',null,{ticket})).json();
   assert(token&&token!==ticket);
   assert.equal((await api('/verify',token)).status,200);
   return token;
 };
 return {dir,a,b,bridge,origin,api,login,launch,auth};
}
test('后台仅接受本机同源请求，管理窗口一键授权、不可复用、退出立即失效',async t=>{
 const {dir,api,origin,a,login,launch}=await start(t);
 const status=await new Promise((resolve,reject)=>http.get(origin,{headers:{Host:'wrong.invalid'}},r=>{r.resume();resolve(r.statusCode)}).on('error',reject));
 assert.equal(status,403);
 assert.equal((await api('/request',null,{}, {Origin:'https://example.invalid'})).status,403);
 assert.equal((await api('/index',a.d.token,{q:''})).status,401);
 assert.equal((await api('/index',null,{q:''},{Cookie:'sbLocal='+a.d.token})).status,401);
 const {ticket:unapproved}=await (await api('/request',null,{})).json();
 assert(unapproved);
 assert.equal((await api('/launch',null,{ticket:unapproved})).status,401);
 assert.equal((await api('/launch',null,{ticket:'../bad'})).status,401);
 const ticket=await launch();
 assert.equal((await api('/verify',ticket)).status,401);
 assert.equal((await api('/launch',null,{ticket},{Origin:'https://example.invalid'})).status,403);
 const token=await login(ticket);
 assert.equal((await api('/launch',null,{ticket})).status,401);
 assert.equal((await api('/index',ticket,{q:''})).status,401);
 const v=await (await api('/verify',token)).json();assert(v.expires>now());
 for(const route of ['/api/send','/approve','/api/stop','/sessions/'+a.s.id+'/delete'])
   assert.equal((await api(route,token,{})).status,404);
 assert.equal((await api('/logout',token,{})).status,200);
 assert.equal((await api('/verify',token)).status,401);
 assert.equal((await api('/index',token,{q:''})).status,401);
 const audit=fs.readFileSync(path.join(dir,'admin-audit.jsonl'),'utf8');
 assert(!audit.includes(token)&&!audit.includes(ticket));assert.match(audit,/logout/);
});
test('后台跨账号查看历史和实时进度，全文搜索，下载只认会话关联文件，普通客户端仍然隔离',async t=>{
 const {dir,api,login,a,b,bridge}=await start(t);
 const token=await login(),data=Buffer.from('sample');
 const files=captureResults(a.work,[['月报.csv',data.toString('base64')]]);
 const image=capture(a.work,Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),'图.svg');
 const attachments=storeFiles(a.work,[{name:'参考.txt',bytes:data}]);
 a.s.messages.push({type:'user',text:'测试记录',attachments},{type:'export',files},{type:'image',image});
 const index=async(q='',tag)=>await (await api('/index',token,{q,tag})).json();
 const result=await index();
 assert.equal(result.accounts.length,2);assert.equal(result.sessions[0].id,b.s.id);
 assert(result.accounts.find(u=>u.id===b.owner).online);
 assert.equal((await index('',result.tag)).sessions,undefined);
 assert.equal((await index('测试记录')).sessions.length,1);
 assert.equal((await index('月报.csv')).sessions[0].id,a.s.id);
 assert(!JSON.stringify(result).includes(a.d.item.id));
 const item=s=>'/sessions/'+s.id;
 const before=JSON.stringify(a.s);
 const history=await (await api(item(a.s),token)).json();assert.equal(history.messages.length,3);
 assert.equal(JSON.stringify(a.s),before);assert.equal(history.requests,undefined);
 const prev=await (await api(item(b.s),token)).json();assert.equal(prev.messages.length,0);
 b.s.messages.push({type:'assistant',text:'正在回答'});b.s.updated+=500;
 assert.notEqual((await index('',result.tag)).tag,result.tag);
 const live=await (await api(item(b.s),token)).json();assert.equal(live.messages[0].text,'正在回答');
 for(const [kind,file] of [['files',files[0]],['uploads',attachments[0]],['images',image]]){
   const suffix='/'+kind+'/'+file.id;
   const download=await api(item(a.s)+suffix+'/download',token);
   assert.equal(download.status,200);
   assert.match(download.headers.get('content-disposition'),/^attachment/);
   if(kind!=='images')assert.equal(await download.text(),'sample');
   assert.equal((await api(item(a.s)+suffix,token)).status,kind==='images'?200:404);
   assert.notEqual((await api(item(b.s)+suffix+'/download',token)).status,200);
   assert.equal((await api(item(a.s)+suffix+'/download')).status,401);
 }
 assert.throws(()=>bridge.download(a.s.id,files[0].id,b.owner));
 const audit=fs.readFileSync(path.join(dir,'admin-audit.jsonl'),'utf8');
 assert.match(audit,/download/);assert.match(audit,/preview/);assert.match(audit,/view/);
 assert.doesNotMatch(audit,/测试记录|正在回答|月报/);
});
test('仅本机独立管理员可设置服务开关，输入限定、变更留痕且不允许客户端身份',async t=>{
 const {dir,api,login,bridge,a}=await start(t);
 const token=await login(),change={id:'codex',enabled:false};
 const before=await (await api('/index',token,{q:''})).json();
 assert.equal(before.providers.length,3);
 assert.equal((await api('/providers',a.d.token,change)).status,401);
 assert.equal((await api('/providers',token,change,{Origin:'https://example.invalid'})).status,403);
 for(const body of [{id:'other',enabled:true},{...change,enabled:1},{...change,owner:a.owner},{id:'muse',enabled:true}]){
   assert.equal((await api('/providers',token,body)).status,400);
 }
 assert.equal((await api('/providers',token,change)).status,200);
 assert.deepEqual(bridge.clientProviders(),[]);
 const after=await (await api('/index',token,{q:'',tag:before.tag})).json();
 assert.notEqual(before.tag,after.tag);assert.equal(after.providers[0].enabled,false);
 assert.equal((await api('/providers',token,{...change,enabled:true})).status,200);
 assert.equal(bridge.clientProviders()[0].id,'codex');
 const audit=fs.readFileSync(path.join(dir,'admin-audit.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(audit.filter(r=>r.action==='provider').map(r=>[r.provider,r.enabled]),[['codex',false],['codex',true]]);
 assert.ok(!JSON.stringify(audit).includes(token));
});
test('生图引擎切换仅限本机管理员，只接受已配置引擎，持久保存并审计',async t=>{
 const {api,login,bridge,dir,a}=await start(t);
 const token=await login(),route='/image-engine',change={engine:'flow'};
 bridge.antigravity={};
 assert.equal((await api(route,a.d.token,change)).status,401);
 assert.equal((await api(route,token,change,{Origin:'https://example.invalid'})).status,403);
 assert.equal((await api(route,token,change)).status,400);
 bridge.flow={available:true};
 for(const bad of [{engine:'external'},{...change,profile:'x'},{engine:['flow']},{}])
   assert.equal((await api(route,token,bad)).status,400);
 assert.equal((await api(route,token,change)).status,200);
 const after=await (await api('/index',token,{q:''})).json();
 assert.deepEqual(after.imageUsage,{flow:0,native:0});
 assert.equal(after.providers.find(p=>p.id==='antigravity').imageEngine,'flow');
 assert.equal((await api(route,token,{engine:'native'})).status,200);
 const audit=fs.readFileSync(path.join(dir,'admin-audit.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(audit.filter(e=>e.action==='image-engine').map(e=>e.engine),['flow','native']);
});
test('Flow 方式默认 Chrome，切换保留引擎和服务开关，拒绝客户端和多余参数',async t=>{
 const {api,login,bridge,dir,a,auth}=await start(t);
 const token=await login(),route='/flow-mode',change={mode:'auto'};
 bridge.antigravity={};bridge.flow={available:true};
 assert.equal(bridge.flowMode,'chrome');
 assert.equal((await api(route,a.d.token,change)).status,401);
 assert.equal((await api(route,token,change,{Origin:'https://example.invalid'})).status,403);
 for(const bad of [{mode:'other'},{...change,transport:'x'},{mode:['chrome']},{}])
   assert.equal((await api(route,token,bad)).status,400);
 bridge.setImageEngine('flow');bridge.setProvider('codex',false);
 assert.equal((await api(route,token,change)).status,200);
 bridge.setImageEngine('native');bridge.setProvider('muse',false);
 const reload=()=>new Bridge(path.join(dir,'sessions'),'test',auth,undefined,undefined,{},undefined,bridge.flow);
 const after=reload();
 assert.equal(after.flowMode,'auto');assert.equal(after.imageEngine,'native');
 assert.deepEqual(after.enabled,{codex:false,antigravity:true,muse:false});
 assert.equal((await api(route,token,{mode:'chrome'})).status,200);
 assert.equal(reload().flowMode,'chrome');
 const audit=fs.readFileSync(path.join(dir,'admin-audit.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(audit.filter(e=>e.action==='flow-mode').map(e=>e.mode),['auto','chrome']);
});
test('待审批申请只由本机管理会话处理，拒绝、过期、重复审批和越权关联均不授权',async t=>{
 const {api,login,auth,dir,a}=await start(t);
 const token=await login(),second=await login(),route='/pairing';
 const one=auth.request('127.0.0.1','测试设备'),two=auth.request('127.0.0.1','测试设备','mcp');
 assert.equal(one.item.code,undefined);
 const data=await (await api('/index',token,{q:''})).json();
 const pick=kind=>data.pairings.find(p=>p.kind===kind).request;
 assert.equal(data.pairings.length,2);
 for(const secret of [one.token,one.item.id,two.item.id])assert.ok(!JSON.stringify(data).includes(secret));
 const approval={request:pick('browser'),action:'approve'};
 assert.equal((await api(route,one.token,approval)).status,401);
 assert.equal((await api(route,second,approval)).status,409);
 assert.equal((await api(route,token,approval,{Origin:'https://example.invalid'})).status,403);
 for(const bad of [{...approval,owner:a.owner},{...approval,action:'other'},{request:one.item.id,action:'approve'}])
   assert.equal((await api(route,token,bad)).status,400);
 assert.equal((await api(route,token,{request:pick('mcp'),action:'decline'})).status,200);
 assert.throws(()=>auth.approve(two.item.id));
 assert.equal((await api(route,token,approval)).status,200);
 assert.equal((await api(route,token,approval)).status,409);
 assert.notEqual(auth.get('devices',one.item.id).account,a.owner);
 assert.equal(auth.list('pending').length,0);
 const old=auth.request('127.0.0.1','过期');
 const [row]=(await (await api('/index',token,{q:''})).json()).pairings;
 fs.writeFileSync(path.join(dir,'pending',old.item.id+'.json'),JSON.stringify({...old.item,expires:0}));
 assert.equal((await api(route,token,{request:row.request,action:'approve'})).status,409);
 assert.equal(auth.accounts().length,3);
 const audit=fs.readFileSync(path.join(dir,'admin-audit.jsonl'),'utf8');
 assert.match(audit,/pair-approve/);assert.match(audit,/pair-decline/);
 assert.ok(!audit.includes(one.token)&&!audit.includes(one.item.id));
});
test('在线独立后台拒绝客户端身份',{skip:process.env.STARBRIDGE_LIVE!=='1'},async()=>{
 assert.equal((await fetch(adminUrl+'image-engine',{method:'POST',headers:{Origin:adminUrl.slice(0,-1),'Content-Type':'application/json'},body:'{}'})).status,401);
 assert.equal((await fetch(adminUrl)).status,200);
 assert.equal((await fetch(adminUrl+'verify')).status,401);
 assert.equal((await fetch(adminUrl+'providers',{method:'POST',headers:{Origin:adminUrl.slice(0,-1),'Content-Type':'application/json'},body:'{}'})).status,401);
 assert.equal((await fetch(adminUrl+'index',{method:'POST',headers:{Origin:adminUrl.slice(0,-1),'Content-Type':'application/json'},body:'{}'})).status,401);
});

import {snapshot,verify} from '../scripts/backup.mjs';
test('管理员独立授权、账号限额和模型隔离',async t=>{
 const {api,login,a,b,bridge}=await start(t);
 const rule={owner:a.owner,max:1,disabled:['codex']};
 assert.equal((await api('/limits',null,rule)).status,401);
 const admin=await login();
 assert.equal((await api('/limits',admin,rule)).status,200);
 assert.equal(bridge.clientProviders(a.owner).length,0);
 assert.ok(bridge.clientProviders(b.owner).some(p=>p.id==='codex'));
 assert.notEqual((await api('/limits',admin,{...rule,max:5})).status,200);
});
test('离线快照校验并检测文件损坏',()=>{
 fs.mkdirSync(path.join(root,'work','tests'),{recursive:true});
 const dir=fs.mkdtempSync(path.join(root,'work','tests','backup-'));
 for(const n of ['runtime','workspaces'])fs.mkdirSync(path.join(dir,n));
 for(const n of ['StarBridge.cer','local.json','runtime/index','workspaces/file'])fs.writeFileSync(path.join(dir,n),'test');
 const copy=snapshot(dir);verify(copy);
 fs.writeFileSync(path.join(copy,'workspaces/file'),'invalid');
 assert.throws(()=>verify(copy));
});
