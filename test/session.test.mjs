import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {root,digest,uid} from '../env.mjs';
import {clientSession} from '../client/session.mjs';

function setup(t){
  const base=path.join(root,'work','tests');
  fs.mkdirSync(base,{recursive:true});
  const dir=fs.mkdtempSync(path.join(base,'desktop-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cert={raw:Buffer.from(uid())};
  const open=()=>clientSession(cert,dir);
  return {open,dir,legacy:path.join(dir,digest(cert.raw)+'.session')};
}
const grant=()=>'__Host-starbridge='+uid()+uid();

test('网页授权跨进程复用，按证书隔离，解除后不恢复旧 MCP 身份',async t=>{
  const {open,dir,legacy}=setup(t),web=open(),mcp=open(),cookie=grant();
  assert.ok(!mcp.forMcp());
  fs.writeFileSync(legacy,grant());
  assert.ok(mcp.forMcp()===fs.readFileSync(legacy,'utf8'));
  assert.ok(await web.bind(cookie));
  assert.ok(await web.bind(cookie));
  assert.ok(mcp.forMcp()===cookie);
  assert.ok(!clientSession({raw:Buffer.from(uid())},dir).forMcp());
  web.clear(grant());
  assert.ok(mcp.forMcp()===cookie);
  web.clear(cookie);
  assert.ok(!open().forMcp());
  assert.ok(fs.existsSync(legacy));
});

test('其他浏览器不覆盖有效配对，原授权已撤销才可替换',async t=>{
  const {open}=setup(t),web=open(),a=grant(),b=grant();
  assert.ok(!await web.bind('bad'));
  await web.bind(a);
  for(const state of ['browser','pending',undefined]){
    assert.ok(!await web.bind(b,async()=>state));
    assert.ok(open().forMcp()===a);
  }
  await assert.rejects(web.bind(b,async()=>{throw Error('offline')}));
  assert.ok(open().forMcp()===a);
  assert.ok(await web.bind(b,async()=>'none'));
  web.clear(a);
  assert.ok(open().forMcp()===b);
});
