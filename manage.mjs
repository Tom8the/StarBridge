import {createInterface} from 'node:readline/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {access} from './access.mjs';
import {createAdminLaunch} from './admin.mjs';
import {read,configFile} from './env.mjs';

const auth=access();
const windowMode=process.argv.includes('--window');
const term=createInterface({input:process.stdin,output:process.stdout,terminal:windowMode?false:undefined});
const responses=windowMode?term[Symbol.asyncIterator]():null;
const closed=Symbol('window closed');
const menu=['批准设备配对','查看或撤销设备','查看账号和个人目录','打开会话管理后台和模型设置（本机）'];
let notice='',url='';
function tell(message){
  if(windowMode)notice=message;
  else console.log(message);
}
async function ask(prompt,items=[],home=false){
  if(windowMode){
    process.stdout.write(JSON.stringify({url,home,notice,prompt,items})+'\n');
    notice='';
    const input=await responses.next();
    if(input.done)throw closed;
    return JSON.parse(input.value)?.trim() ?? null;
  }
  if(home)console.log('\n  星桥  StarBridge     '+url+'\n');
  items.forEach((name,i)=>console.log((i+1)+'  '+name));
  if(home)console.log('0  退出');
  return (await term.question(prompt+' > ')).trim();
}
const accountLabel=a=>a.name+'  ·  '+a.id.slice(0,10)+'  ·  '+new Date(a.created).toLocaleDateString('zh-CN');
const deviceLabel=d=>d.name+'    '+d.ip+'    '+(d.kind==='mcp'?'MCP':'网页')+(d.account?'    账号 '+d.account.slice(0,10):'    申请于 '+new Date(d.created).toLocaleTimeString('zh-CN'));
async function approve(v){
  tell(deviceLabel(v)+'\n配对后可在个人目录内读写文件，使用服务器启用的 AI 服务。'+
    (read(configFile).muse===true?'\n所有已配对账号共用服务器的 Muse 登录及其记忆，请只批准可信设备。':''));
  const accounts=auth.accounts();
  const options=['通过并新建独立账号','拒绝申请'];
  if(accounts.length)options.push('关联已有账号（仅限本人其他设备或续期）');
  const op=await ask('请核对设备名、IP、类型和申请时间',options);
  if(op==='2')return tell(auth.decline(v.id)?'已拒绝申请。':'申请已过期或已处理。');
  let existing;
  if(op==='3'&&accounts.length){
      const chosen=accounts[Number(await ask('请选择本人原有的账号',accounts.map(accountLabel)))-1];
      if(!chosen)return;
      tell(deviceLabel(v)+'\n将获得 '+accountLabel(chosen)+' 的全部会话和文件读写权限。');
      if(await ask('仅在确认是同一人后关联',['确认关联并通过','取消'])!=='1')return;
      existing=chosen.id;
  }else if(op!=='1')return;
  let id;
  try{id=auth.approve(v.id,existing)}catch{ return tell('未能确认授权，请检查申请是否已处理或过期。') }
  tell('已批准，有效期 30 天。\n个人目录  '+auth.resolve(id));
}
async function main(){
  while(true){
    const cfg=read(configFile);
    url='https://'+cfg.ip+':'+cfg.port;
    const op=await ask('请选择',menu,true);
    if(op==='0')break;
    if(op==='1'||op==='2'){
      const a=auth.list(op==='1'?'pending':'devices');
      if(!a.length){tell(op==='1'?'没有请求。请先在客户端申请配对。':'没有配对设备。');continue}
      const pick=await ask(op==='1'?'选择待配对设备':'选择要撤销的设备',a.map(deviceLabel));
      const v=a[Number(pick)-1];
      if(!v)continue;
      if(op==='1')await approve(v);
      else{
        tell(deviceLabel(v));
        if(await ask('撤销该设备并停止它的任务？文件和历史会话会保留。输入 Y 确认')==='Y'){
          auth.revoke(v.id);tell('已撤销。个人目录和会话已保留。');
        }
      }
    }else if(op==='3'){
      const accounts=auth.accounts(),devices=auth.list('devices');
      if(!accounts.length){tell('尚无账号。批准设备配对后将创建个人目录。');continue}
      const pick=await ask('选择账号查看目录位置和关联设备',accounts.map(accountLabel));
      const a=accounts[Number(pick)-1];
      if(!a)continue;
      const linked=devices.filter(d=>d.account===a.id).map(deviceLabel);
      tell([accountLabel(a),auth.resolve(a.id),...(linked.length?linked:['暂无已授权设备'])].join('\n'));
    }else if(op==='4'){
      try{
        const link=await createAdminLaunch();
        const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
        // Keep the one-time link off the menu output and PowerShell command line.
        execFileSync(shell,['-NoLogo','-NoProfile','-NonInteractive','-Command',
          "$ErrorActionPreference='Stop'; $info=[Diagnostics.ProcessStartInfo]::new([Console]::ReadLine()); $info.UseShellExecute=$true; [void][Diagnostics.Process]::Start($info)"],
          {input:link+'\r\n',windowsHide:true,timeout:10000,stdio:['pipe','ignore','ignore']});
        tell('已在默认浏览器打开本机管理后台，可查看会话、设置模型可用性。');
      }catch{tell('无法打开管理后台，请检查星桥服务和默认浏览器，然后再点第 4 项。')}
    }
  }
}
try{await main()}catch(error){
  if(error!==closed){console.error('操作失败，请刷新后再试。');process.exitCode=1}
}finally{term.close()}
