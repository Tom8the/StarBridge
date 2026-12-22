import https from 'node:https';
import {timingSafeEqual} from 'node:crypto';
import {checkServerIdentity} from 'node:tls';

// Use the same server identity for the launcher, proxy, MCP and startup check.
export function serverTLS(cert){
  return {ca:cert.toString(),rejectUnauthorized:true,checkServerIdentity(name,peer){
    const error=checkServerIdentity(name,peer);
    if(error)return error;
    if(cert.raw.length!==peer.raw.length||!timingSafeEqual(cert.raw,peer.raw))
      return Object.assign(Error('服务器证书不匹配'),{code:'CERT_MISMATCH'});
  }};
}

export function connectionProblem(error,remote){
  const code=error?.code;
  if(code==='ECONNREFUSED')return remote+' 拒绝连接。请在服务器双击「启动星桥.cmd」，并确认服务正在运行。';
  if(code==='ETIMEDOUT')return '连接 '+remote+' 超时。请检查服务器是否在线、两台电脑是否在同一局域网，以及防火墙是否允许此端口。';
  if(['ENETUNREACH','EHOSTUNREACH','EHOSTDOWN','ENOTFOUND','EAI_AGAIN'].includes(code))
    return '无法到达 '+remote+'。请检查局域网、服务器地址和网络路由。';
  if(code==='ECONNRESET'||code==='EPIPE')return '与 '+remote+' 的连接已中断。请检查星桥服务和网络连接。';
  if(code==='CERT_HAS_EXPIRED'||code==='CERT_NOT_YET_VALID')
    return '服务器证书'+(code==='CERT_HAS_EXPIRED'?'已过期':'尚未生效')+'。请核对两台电脑的日期和时间，并联系管理员检查证书。';
  if(/CERT|SELF_SIGNED|UNABLE_TO_(GET_ISSUER|VERIFY_LEAF)/.test(code))
    return remote+' 的服务器证书验证失败。请向管理员核实地址和证书，使用服务器提供的最新客户端包。';
  if(code==='HTTP_403')return remote+' 拒绝访问。请确认客户端位于服务器允许的局域网内。';
  if(/^HTTP_\d{3}$/.test(code))return '星桥状态检查失败（HTTP '+code.slice(5)+'），请检查服务器。';
  return '无法与 '+remote+' 建立安全连接，请检查星桥服务、地址和网络。';
}

export function probe(remote,tls){
  return new Promise((resolve,reject)=>{
    const req=https.get(remote+'/api/status',{...tls,agent:false,timeout:10000},res=>{
      res.resume();
      if(res.statusCode!==200)return reject(Object.assign(Error('状态异常'),{code:'HTTP_'+res.statusCode}));
      resolve();
    });
    req.on('timeout',()=>req.destroy(Object.assign(Error('连接超时'),{code:'ETIMEDOUT'})));
    req.on('error',reject);
  });
}
