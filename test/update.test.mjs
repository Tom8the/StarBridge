import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {files,hash,stage,installed,activate,newer} from '../client/update.mjs';

function setup(t){
  fs.mkdirSync(path.resolve("work"),{recursive:true});
  const root=fs.mkdtempSync(path.resolve('work','client-test-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  fs.writeFileSync(path.join(root,'version.txt'),'1.0.9');
  return root;
}
test('客户端只安装更高的数字版本，启动确认后才切换',async t=>{
  const root=setup(t);
  const version='1.0.10';
  const payload=JSON.stringify({version,files:Object.fromEntries(files.map(f=>[f,'export {};']))});
  const manifest=JSON.stringify({version,sha256:hash(payload)});
  const get=name=>name==='manifest'?manifest:payload;
  assert.equal(await stage(root,installed(root),get),version);
  assert.equal(installed(root),'1.0.9');
  assert.equal(await stage(root,installed(root),get),version);
  activate(root,version);
  assert.equal(installed(root),version);
  for(const v of [version,'1.0.8']){
    assert.equal(await stage(root,version,name=>{
      assert.equal(name,'manifest');
      return JSON.stringify({version:v});
    }),undefined);
  }
  assert.throws(()=>newer('../2.0.0',version));
});
test('损坏、缺文件、路径注入及中断均保留原客户端',async t=>{
  const root=setup(t);
  for(const payload of ['{}',JSON.stringify({version:'2.0.0',files:{'../bad':'x'}}),'corrupt',null]){
    await assert.rejects(stage(root,installed(root),name=>{
      if(name==='manifest')return JSON.stringify({version:'2.0.0',sha256:hash(payload==='corrupt'||!payload?'':payload)});
      if(!payload)throw Error('offline');
      return payload;
    }));
    assert.deepEqual(fs.readdirSync(root),['version.txt']);
  }
});
import {spawnSync} from 'node:child_process';
for(const success of [false,true]){
  test(success?'新版在独立进程就绪后生效':'新版进程启动失败时自动启动原版',t=>{
    const root=setup(t);
    const version='1.1.0';
    const filesMap=Object.fromEntries(files.map(f=>[f,'export {};']));
    filesMap['web.mjs']=success?"process.send('ready');console.log('new',process.argv[2]);":"process.exit(1);";
    const payload=JSON.stringify({version,files:filesMap});
    const manifest=JSON.stringify({version,sha256:hash(payload)});
    fs.mkdirSync(path.join(root,'app-1.0.9'));
    fs.writeFileSync(path.join(root,'app-1.0.9','web.mjs'),"console.log('old',process.argv[2]);");
    fs.copyFileSync(new URL('../client/launch-web.mjs',import.meta.url),path.join(root,'web.mjs'));
    fs.writeFileSync(path.join(root,'update.mjs'),[
      'export {installed,stage,activate} from '+JSON.stringify(new URL('../client/update.mjs',import.meta.url).href)+';',
      'export const source=()=>name=>name==="manifest"?'+JSON.stringify(manifest)+':'+JSON.stringify(payload)+';'
    ].join('\n'));
    const result=spawnSync(process.execPath,['web.mjs','--no-open'],{cwd:root,timeout:10000,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,success?/new --no-open/:/old --no-open/);
    assert.equal(installed(root),success?version:'1.0.9');
  });
}
