import {fork} from 'node:child_process';
import {installed,stage,source,activate} from './update.mjs';

const root=import.meta.dirname;
const args=process.argv.slice(2);
const current=installed(root);
let next;
if(process.send&&/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(process.env.STARBRIDGE_CANDIDATE)){
  // Only the candidate process runs this branch. Never loop on a bad release.
  process.once('disconnect',()=>process.exit());
  process.channel.unref();
  await import('./app-'+process.env.STARBRIDGE_CANDIDATE+'/web.mjs');
}else{
  if(!args.includes('--check')){
    try{next=await stage(root,current,source(root))}
    catch{console.warn('无法检查或安装更新，继续使用客户端 '+current+'。')}
  }
  if(next){
    console.log('正在重启至星桥客户端 '+next+' …');
    const child=fork(process.argv[1],args,{windowsHide:true,env:{...process.env,STARBRIDGE_CANDIDATE:next}});
    let ready=false;
    const timer=setTimeout(()=>child.kill(),45000);
    child.once('message',message=>{
      if(message!=='ready')return;
      clearTimeout(timer);
      ready=true;
      try{activate(root,next)}
      catch{console.warn('无法保存版本，下次启动将重新检查。')}
    });
    const code=await new Promise(resolve=>{
      child.once('error',()=>resolve(1));
      child.once('exit',resolve);
    });
    clearTimeout(timer);
    if(ready)process.exit(code??1);
    console.warn('新版未能启动，恢复客户端 '+current+'。');
  }
  await import('./app-'+current+'/web.mjs');
}
