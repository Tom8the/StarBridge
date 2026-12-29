import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {root,configFile,read} from '../env.mjs';

test('重复启动替换旧代理，自检不接管，不关闭无关监听器',{
  skip:process.platform!=='win32'||process.env.STARBRIDGE_LIVE!=='1',timeout:65000
},async t=>{
  // Use an ephemeral port and a separate client directory, never the real desktop port.
  const other=net.createServer(socket=>socket.destroy());
  other.listen(0,'127.0.0.1');
  await once(other,'listening');
  const {port}=other.address();
  const dir=fs.mkdtempSync(path.join(root,'work','重复启动 '));
  const children=new Set();
  t.after(async()=>{
    if(other.listening)other.close();
    for(const p of children){
      if(p.exitCode===null&&p.signalCode===null){p.kill();await once(p,'exit')}
    }
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  });
  const node=path.join(dir,'bin','node.exe');
  fs.mkdirSync(path.dirname(node));
  fs.copyFileSync(process.execPath,node);
  const {ip,port:remotePort}=read(configFile);
  fs.writeFileSync(path.join(dir,'server.json'),JSON.stringify({ip,port:remotePort}));
  fs.copyFileSync(path.join(root,'StarBridge.cer'),path.join(dir,'StarBridge.cer'));
  for(const name of ['connection.mjs','web.mjs','session.mjs','starbridge.mjs','version.txt']){
    const code=fs.readFileSync(path.join(root,'client',name),'utf8');
    fs.writeFileSync(path.join(dir,name),code.replaceAll('13445',String(port)));
  }
  function launch(...args){
    const p=spawn(node,[path.join(dir,'web.mjs'),...args],{windowsHide:true,cwd:dir,
      env:{...process.env,STARBRIDGE_HOME:path.join(dir,'home'),NODE_OPTIONS:'',NODE_PATH:''}});
    children.add(p);
    p.done=once(p,'exit').then(([code])=>code);
    return p;
  }
  const blocked=launch('--no-open');
  assert.equal(await blocked.done,1);
  assert.ok(other.listening);
  await new Promise(resolve=>other.close(resolve));
  const old=launch('--no-open');
  await once(old.stdout,'data');
  assert.equal(await launch('--check').done,0);
  assert.equal(old.exitCode,null);
  const next=launch('--tray','--no-open');
  const [exitCode]=await Promise.all([old.done,once(next.stdout,'data')]);
  assert.equal(exitCode,0);
  const response=await fetch('http://127.0.0.1:'+port+'/api/status');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('x-starbridge-desktop'),'shared');
  await response.text();
  next.stdin.end();
  assert.equal(await next.done,0);
});
