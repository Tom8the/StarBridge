import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {root,runtime,digest} from '../env.mjs';
import {Flow,readFlowOutputs,flowChoices} from '../flow.mjs';

function setup(){
  const base=path.join(root,'work','tests');
  fs.mkdirSync(base,{recursive:true});
  return fs.mkdtempSync(path.join(base,'images-'));
}
const python=path.join(runtime,'flow-env','Scripts','python.exe');
test('独立 gflow 工作进程处理真实 CLI 格式的模拟回执，核对项目、命令、附件及授权',{skip:!fs.existsSync(python)},()=>{
  const stdout=execFileSync(python,['-I','-X','utf8',path.join(root,'test','flow-worker.py')],{
    cwd:setup(),windowsHide:true,encoding:'utf8',timeout:30000
  });
  assert.equal(stdout.trim(),'OK');
});
test('只读取本轮受控路径下的原图，拒绝参考图、伪造回执、重复图片和硬链接',()=>{
  const work=setup(),out=path.join(work,'output');
  fs.mkdirSync(out);
  const pic=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const file=path.join(out,'result-1'),meta={width:1,height:1,digest:digest(pic)};
  fs.writeFileSync(file,pic);fs.writeFileSync(path.join(out,'result-2'),pic);
  const check=(images,refs=[])=>readFlowOutputs(work,{images},2,refs);
  assert.deepEqual(check([meta])[0].image,pic);
  for(const invalid of [[],[meta,meta],[{...meta,digest:'other'}],[{...meta,width:0}],[{local_path:file}]])
    assert.throws(()=>check(invalid));
  assert.throws(()=>check([meta],[pic]));
  fs.linkSync(file,path.join(work,'link'));
  assert.throws(()=>check([meta]));
});
test('共用 Flow 登录串行排队，异常活动后阻断后续任务，重启保留冷却，到期不自动重试',async()=>{
  const dir=setup(),client=new Flow(dir);
  let started=0;
  client.turn=async()=>{started++;throw Object.assign(Error('blocked'),{pauseFlow:true})};
  const job={signal:new AbortController().signal,authorize:()=>true};
  for(const r of await Promise.allSettled([client.run(job),client.run(job)]))assert.equal(r.reason.status,429);
  assert.equal(started,1);
  const restart=new Flow(dir);
  assert.equal(restart.pausedUntil,client.pausedUntil);
  restart.pause.until=Date.now()-1;
  restart.check();assert.equal(started,1);
  restart.pauseSubmissions();assert.equal(restart.pause.minutes,60);
  assert.deepEqual(flowChoices(),{model:'nano3',aspect:'auto',count:1});
});
test('不同客户端共享提交间隔，重启保留等待，等待时撤销或停止不启动工作进程',async()=>{
  const dir=setup(),started=[],waits=[];
  function make(){
    const flow=new Flow(dir);
    flow.turn=async job=>{job.onSubmit();started.push(job.clientKey)};
    return flow;
  }
  const controller=new AbortController();
  const job={clientKey:'a',signal:controller.signal,authorize:()=>true,onSubmit:()=>{}};
  const first=make(),before=Date.now();
  await first.run(job);
  const file=path.join(dir,'flow-next.json');
  const due=JSON.parse(fs.readFileSync(file)).until;
  assert.ok(due>=before+90000&&due<=Date.now()+90000);
  const restart=make();
  await assert.rejects(restart.run({...job,clientKey:'b',onWait:until=>{
    waits.push(until);controller.abort();
  }}),/停止/);
  assert.equal(waits.length,1);assert.deepEqual(started,['a']);
  const next={...job,clientKey:'b',signal:new AbortController().signal};
  await assert.rejects(restart.run({...next,authorize:()=>false}),/授权/);
  assert.equal(JSON.parse(fs.readFileSync(file)).until,due);
  fs.writeFileSync(file,JSON.stringify({until:Date.now()+60}));
  const start=Date.now();
  await restart.run(next);
  assert.ok(Date.now()-start>=45);
  assert.deepEqual(started,['a','b']);
});
