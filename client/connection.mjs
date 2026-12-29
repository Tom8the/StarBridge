import https from 'node:https';
import {timingSafeEqual} from 'node:crypto';
import {checkServerIdentity} from 'node:tls';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';

// Used only after a loopback bind conflict. Verify the port owner, not a saved PID.
// Keep the script static; neither filenames nor process arguments are evaluated.
const replaceProxy=String.raw`
$ErrorActionPreference = 'Stop'
function Get-ProxyListener {
  Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort 13445 -ErrorAction SilentlyContinue
}
$listener = @(Get-ProxyListener)
if (!$listener.Count) { exit 0 }
if ($listener.Count -ne 1) { exit 2 }
$oldId = $listener[0].OwningProcess
$old = Get-Process -Id $oldId
$null = $old.Handle
$self = Get-Process -Id ([int]$env:STARBRIDGE_NEW_PID)
if ($old.ProcessName -ne 'node' -or $old.SessionId -ne $self.SessionId -or $old.StartTime -ge $self.StartTime) { exit 2 }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function Get-OwnProcess([int]$processId) {
  $item = Get-CimInstance Win32_Process -Filter "ProcessId=$processId"
  if ($item -and (Invoke-CimMethod -InputObject $item -MethodName GetOwnerSid).Sid -eq $sid) { return $item }
}
$item = Get-OwnProcess $oldId
if (!$item -or !$item.ExecutablePath) { exit 2 }
$bin = Split-Path -Parent $item.ExecutablePath
$root = Split-Path -Parent $bin
if ((Split-Path -Leaf $bin) -ne 'bin' -or (Split-Path -Leaf $item.ExecutablePath) -ne 'node.exe') { exit 2 }
$entry = [regex]::Escape((Join-Path $root 'web.mjs'))
$exe = [regex]::Escape($item.ExecutablePath)
$pattern = '^"?' + $exe + '"?\s+"?' + $entry + '"?(?:\s+--(?:tray|no-open))*\s*$'
if ($item.CommandLine -notmatch $pattern) { exit 2 }
foreach ($name in 'web.mjs','starbridge.mjs','server.json','StarBridge.cer') {
  if (!(Test-Path -LiteralPath (Join-Path $root $name) -PathType Leaf)) { exit 2 }
}
$cert = [IO.File]::ReadAllBytes((Join-Path $root 'StarBridge.cer'))
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash($cert)
if ([BitConverter]::ToString($hash).Replace('-','') -ne $env:STARBRIDGE_CERT_HASH) { exit 2 }

# Older tray scripts show an error dialog on any child exit. Close only the
# dedicated tray host (possibly above the updater) so its stdin pipe closes.
$tray = $null
if ($item.CommandLine -match '\s--tray\b') {
  $parent = Get-OwnProcess $item.ParentProcessId
  if ($parent -and $parent.CommandLine -match $pattern) { $parent = Get-OwnProcess $parent.ParentProcessId }
  $script = [regex]::Escape((Join-Path $root 'tray.ps1'))
  if ($parent -and $parent.Name -eq 'powershell.exe' -and $parent.CommandLine -match ('\s-NoProfile\s+-STA\s+-WindowStyle\s+Hidden\s+-File\s+"?' + $script + '"?\s*$')) {
    $tray = Get-Process -Id $parent.ProcessId
    $null = $tray.Handle
    if ($tray.StartTime -gt $old.StartTime -or $tray.SessionId -ne $self.SessionId) { $tray = $null }
  }
}
if ($old.HasExited -or (Get-ProxyListener).OwningProcess -ne $oldId) { exit 0 }
if ($tray -and !$tray.HasExited) {
  $tray.Kill()
  if ($old.WaitForExit(1500)) { exit 0 }
}
if (!$old.HasExited) {
  # Zero exit status lets the previous cmd launcher close without a pause.
  $result = Invoke-CimMethod -InputObject $item -MethodName Terminate -Arguments @{Reason=[uint32]0}
  if (!$old.WaitForExit(3000)) { exit 3 }
}
`;

export async function stopPreviousProxy(certHash){
  if(process.platform!=='win32')throw Error('Windows only');
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  await promisify(execFile)(powershell,['-NoProfile','-NonInteractive','-Command',replaceProxy],{
    windowsHide:true,timeout:15000,
    env:{...process.env,STARBRIDGE_NEW_PID:String(process.pid),STARBRIDGE_CERT_HASH:certHash}
  });
}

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

export function probe(remote,tls,cookie){
  return new Promise((resolve,reject)=>{
    const req=https.get(remote+'/api/status',{...tls,agent:false,timeout:10000,headers:cookie?{cookie}:{}},res=>{
      res.resume();
      if(res.statusCode!==200)return reject(Object.assign(Error('状态异常'),{code:'HTTP_'+res.statusCode}));
      resolve(res.headers['x-starbridge-pairing']);
    });
    req.on('timeout',()=>req.destroy(Object.assign(Error('连接超时'),{code:'ETIMEDOUT'})));
    req.on('error',reject);
  });
}
