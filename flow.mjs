import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {root,runtime,digest,mask,read,save} from './env.mjs';
import {identify} from './images.mjs';
import {requireDirectory} from './spaces.mjs';

const python=path.join(runtime,'flow-env','Scripts','python.exe');
const worker=path.join(root,'scripts','flow-image.py');
const submissionInterval=90_000;
export const flowOptions={
  models:{nano3:'Nano Banana 3',nano21:'Nano Banana 2.1','nano2-lite':'Nano Banana 2 Lite'},
  aspects:['auto','1:1','16:9','9:16','4:3','3:4','3:2','2:3','5:4','4:5','21:9','8:1','4:1','1:8','1:4'],
  maxCount:4
};
export function flowChoices(options={}){
  const {model='nano3',aspect='auto',count=1}=options??{};
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!['model','aspect','count'].includes(k))||
     typeof model!=='string'||!Object.hasOwn(flowOptions.models,model)||!flowOptions.aspects.includes(aspect)||
     !Number.isInteger(count)||count<1||count>flowOptions.maxCount)
    throw Object.assign(Error('Flow 模型、比例或张数无效。'),{status:400});
  return {model,aspect,count};
}
function ratio(prompt,refs){
  const explicit=prompt.match(/(?:^|[^\d])(\d{1,2})\s*[:：]\s*(\d{1,2})(?!\d)/);
  const value=explicit&&explicit[1]+':'+explicit[2];
  if(flowOptions.aspects.includes(value))return value;
  if(/正方形|方图|\bsquare\b/i.test(prompt))return '1:1';
  if(/横屏|横版/.test(prompt))return '16:9';
  if(/竖屏|竖版/.test(prompt))return '9:16';
  return refs?'auto':'1:1';
}
const errors={
  auth:'请在服务器确认已绑定的 Google Flow 账号仍可用。',
  busy:'Google Flow 账号仍被其他任务使用，请稍后再试。',
  pause:'Google Flow 需要人工核实，请在服务器检查账号状态，暂缓提交。',
  terms:'Google Flow 要求账号持有人确认上传条款，请联系管理员。',
  quota:'Google Flow 当前模型额度不足或请求过于频繁，请稍后再试。',
  safety:'Google Flow 未接受图片内容，请核对描述和参考图。',
  project:'Google Flow 未能创建独立项目，已停止，未使用其他项目。',
  binding:'无法确认此客户端的专属 Flow 项目，请联系管理员核对绑定。未改用其他项目。',
  browser:'服务器的 Google Flow 浏览器不可用，请联系管理员。',
  input:'请检查图片描述及参考图数量，Flow 不支持引用账号内的其他素材。',
  receipt:'Google Flow 原图或本次回执校验未通过，请先核对项目。',
  timeout:'等待 Google Flow 超时，请先核对项目。',
  failed:'Google Flow 未返回可核验的原图，请先核对项目。'
};
const stop=()=>{throw Error('任务已停止或授权失效。')};
function fail(code){
  const err=Error((Object.hasOwn(errors,code)?errors[code]:errors.failed)+' 星桥未自动重发。');
  if(code==='pause')err.pauseFlow=true;
  throw err;
}
export function readFlowOutputs(work,reply,count,refs){
  if(!Array.isArray(reply?.images)||!reply.images.length||reply.images.length>count)fail('receipt');
  const dir=requireDirectory(path.join(work,'output')),seen=new Set(refs.map(digest));
  return reply.images.map(({width,height,digest:hash},i)=>{
    const file=path.join(dir,'result-'+(i+1)),st=fs.lstatSync(file);
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>16*1024*1024||!Number.isInteger(width)||
       !Number.isInteger(height)||width<1||height<1||width*height>40000000)fail('receipt');
    const image=fs.readFileSync(file);
    if(seen.has(hash)||digest(image)!==hash||!['png','jpg','webp'].includes(identify(image)))fail('receipt');
    seen.add(hash);return {image,width,height};
  });
}

function invoke(cwd,request,authorized,onSubmit,signal){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>
    /^(SystemRoot|SystemDrive|Windir|Path|ProgramData|ProgramFiles(?:\(x86\))?|USERPROFILE|LOCALAPPDATA|APPDATA|https?_proxy|no_proxy)$/i.test(k)));
  Object.assign(env,{TEMP:cwd,TMP:cwd});
  return new Promise((resolve,reject)=>{
    const proc=spawn(python,['-I','-X','utf8',worker],{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
    let preparing=false,submitted=false,reply,timeout=false;
    const cancel=()=>{
      if(!preparing)proc.kill();
      else if(!submitted)proc.stdin.end();
    };
    signal.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(()=>{timeout=true;proc.kill()},600000);
    proc.on('error',()=>{});proc.stdin.on('error',()=>{});
    createInterface({input:proc.stdout,crlfDelay:Infinity}).on('line',line=>{
      try{
        const data=JSON.parse(line);
        if(data.ready&&!preparing&&!reply&&authorized()){
          preparing=true;proc.stdin.write(JSON.stringify(request)+'\n');
        }else if(data.prepared&&preparing&&!submitted&&!reply&&authorized()){
          onSubmit();submitted=true;proc.stdin.end('go\n');
        }else if(!data.ready&&!reply&&(submitted||data.error))reply=data;
        else proc.kill();
      }catch{proc.kill()}
    });
    proc.once('close',code=>{
      clearTimeout(timer);signal.removeEventListener('abort',cancel);
      try{
        if(reply?.error==='pause')fail('pause');
        if(!authorized())stop();
        if(timeout)fail('timeout');
        if(code!==0||!submitted||reply?.error||!reply)fail(reply?.error);
        resolve(reply);
      }catch(e){reject(e)}
    });
  });
}
export class Flow {
  queue=Promise.resolve();
  constructor(dir=runtime){
    this.pauseFile=path.join(dir,'flow-pause.json');
    this.rateFile=path.join(dir,'flow-next.json');
    if(fs.existsSync(this.pauseFile)){
      const state=read(this.pauseFile);
      if(Number.isSafeInteger(state.until)&&[30,60,120].includes(state.minutes))this.pause=state;
    }
  }
  get pausedUntil(){if(this.pause?.until>Date.now())return this.pause.until}
  pauseSubmissions(at=Date.now()){
    if(this.pausedUntil)return;
    const minutes=this.pause&&at-this.pause.until<3600000?Math.min(120,this.pause.minutes*2):30;
    this.pause={minutes,until:at+minutes*60000};
    save(this.pauseFile,this.pause);
  }
  check(){
    if(this.pausedUntil){
      const until=new Date(this.pausedUntil);
      const zone=new Intl.DateTimeFormat('en',{timeZoneName:'shortOffset'}).formatToParts(until)
        .find(p=>p.type==='timeZoneName').value;
      throw Object.assign(Error('Google Flow 检测到异常活动。星桥已暂停提交至 '+
        until.toLocaleString('zh-CN')+'（'+zone+'），届时不自动重发。'),{status:429});
    }
  }
  get available(){return [worker,python,path.join(runtime,'flow-profile.sha256')].every(f=>fs.existsSync(f))}
  reserve(){
    save(this.rateFile,{until:Date.now()+submissionInterval});
  }
  async waitForSlot({signal,authorize,onWait}){
    if(signal.aborted||!authorize())stop();
    if(!fs.existsSync(this.rateFile))return;
    const {until}=read(this.rateFile);
    if(!Number.isSafeInteger(until))throw Error('请检查星桥 Flow 排队时间设置。');
    const delay=Math.min(until-Date.now(),submissionInterval);
    if(delay<=0)return;
    onWait?.(Date.now()+delay);
    try{await sleep(delay,undefined,{signal})}catch(e){if(signal.aborted)stop();throw e}
  }
  run(job){
    const pending=this.queue.then(async()=>{
      this.check();
      // Wait before starting Python. Neither a Chrome process nor a profile
      // lease is held while another client or an external app may be working.
      await this.waitForSlot(job);
      if(job.signal.aborted||!job.authorize())stop();
      this.check();
      try{
        return await this.turn({...job,onSubmit:()=>{
          this.reserve();
          job.onSubmit();
        }});
      }catch(error){
        if(error.pauseFlow){this.pauseSubmissions();this.check()}
        throw error;
      }
    });
    this.queue=pending.catch(()=>{});
    return pending;
  }
  async turn({options,mode='chrome',prompt,images,authorize,signal,onSubmit,clientKey}){
    const authorized=()=>!signal.aborted&&authorize();
    if(!authorized())stop();
    if(!/^[a-f0-9]{64}$/.test(clientKey)||!['chrome','auto'].includes(mode))fail('binding');
    const choice=flowChoices(options);
    if(mask(prompt)!==prompt||images.length>(choice.model==='nano2-lite'?3:8))fail('input');
    if(choice.aspect==='auto')choice.aspect=ratio(prompt,images.length);
    const base=requireDirectory(path.join(root,'work')),dir=fs.mkdtempSync(path.join(base,'flow-'));
    try{
      const refs=images.map((bytes,i)=>{
        const ext=identify(bytes);
        if(!['jpg','png','webp','gif'].includes(ext))fail('input');
        fs.writeFileSync(path.join(dir,'ref-'+i+'.'+ext),bytes,{flag:'wx',mode:0o600});
        return ext;
      });
      const data=await invoke(dir,{...choice,prompt,refs,clientKey,mode},authorized,onSubmit,signal);
      return readFlowOutputs(dir,data,choice.count,images);
    }finally{
      if(path.dirname(dir)===base&&/^flow-[A-Za-z0-9]{6}$/.test(path.basename(dir)))
        await fs.promises.rm(requireDirectory(dir),{recursive:true,maxRetries:5,retryDelay:250}).catch(()=>console.warn('Flow 临时目录待清理。'));
    }
  }
}
