import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {once} from 'node:events';
import {connectionProblem,probe,serverTLS} from '../client/connection.mjs';

test('星桥未监听时，客户端提示先启动服务器，不误报证书失效',async()=>{
  const server=net.createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const remote='https://127.0.0.1:'+server.address().port;
  await new Promise(resolve=>server.close(resolve));
  await assert.rejects(probe(remote,{}),error=>{
    assert.equal(error.code,'ECONNREFUSED');
    const message=connectionProblem(error,remote);
    assert.ok(message.includes(remote));
    assert.match(message,/启动星桥\.cmd/);
    assert.doesNotMatch(message,/证书|客户端包/);
    return true;
  });
});

test('诊断区分连接超时、路由、访问范围与证书问题，不显示原始错误内容',()=>{
  for(const [code,pattern] of [
    ['ETIMEDOUT',/超时/],['ENETUNREACH',/路由/],['HTTP_403',/允许的局域网/],
    ['HTTP_503',/HTTP 503/],['ECONNRESET',/中断/],['CERT_HAS_EXPIRED',/已过期/],
    ['CERT_NOT_YET_VALID',/尚未生效/],['ERR_TLS_CERT_ALTNAME_INVALID',/证书验证失败/],
    ['DEPTH_ZERO_SELF_SIGNED_CERT',/证书验证失败/],['CERT_MISMATCH',/证书验证失败/],
    ['EUNKNOWN',/安全连接/]
  ]){
    const msg=connectionProblem({code,message:'private error data'},'https://127.0.0.1:13443');
    assert.match(msg,pattern);
    assert.doesNotMatch(msg,/private error data/);
  }
});

test('客户端和启动检查要求可信证书、正确地址和相同的证书内容',()=>{
  const expected=Buffer.from([1,2,3]);
  const tls=serverTLS({raw:expected,toString:()=>'trusted'});
  assert.equal(tls.rejectUnauthorized,true);
  assert.equal(tls.ca,'trusted');
  const peer={subjectaltname:'IP Address:127.0.0.1',raw:Buffer.from(expected)};
  assert.equal(tls.checkServerIdentity('127.0.0.1',peer),undefined);
  assert.equal(tls.checkServerIdentity('127.0.0.2',peer).code,'ERR_TLS_CERT_ALTNAME_INVALID');
  for(const raw of [Buffer.from([1,1,1]),Buffer.from([1])])
    assert.equal(tls.checkServerIdentity('127.0.0.1',{...peer,raw}).code,'CERT_MISMATCH');
});
