import {spawn} from 'node:child_process';
import {Readable} from 'node:stream';
import path from 'node:path';
import {uid} from './env.mjs';

const docker=process.platform==='win32'?path.join(process.env.ProgramFiles,'Docker','Docker','resources','bin','docker.exe'):'docker';
const runtimes={
  node:['node:24-bookworm-slim','node','-e',String.raw`
const fs=require('node:fs'),p=require('node:path');
const {files,command}=JSON.parse(fs.readFileSync(0,'utf8'));
fs.mkdirSync('/tmp/task');process.chdir('/tmp/task');
for(const [name,data] of files){
  fs.mkdirSync(p.dirname(name),{recursive:true});
  fs.writeFileSync(name,Buffer.from(data,'base64'));
}
const r=require('node:child_process').spawnSync('/bin/sh',['-c',command],{stdio:['ignore','inherit','inherit']});
process.exit(r.status??1);`],
  python:['python:3.13-slim','python','-I','-c',String.raw`
import os, json, sys, base64, pathlib
args=json.load(sys.stdin)
os.mkdir('/tmp/task')
os.chdir('/tmp/task')
for name,data in args['files']:
    p=pathlib.Path(name)
    p.parent.mkdir(exist_ok=True,parents=True)
    p.write_bytes(base64.b64decode(data))
os.execl('/bin/sh','sh','-c',args['command'])`]
};

// Only a bounded snapshot and command travel over stdin. No bind mounts, environment forwarding or host shell.
export function runCheck(payload,signal){
  return isolatedRun(runtimes[payload.runtime],JSON.stringify(payload),signal,'test');
}
export async function extractDocument(kind,bytes,signal){
  if(!['pdf','docx','pptx','xlsx'].includes(kind))throw Error('不支持该文档类型');
  const result=await isolatedRun(['starbridge-docs:1','python','-I','/extract.py',kind],bytes,signal,'read');
  if(result.exit||!result.output.trim())throw Error('无法提取文字，请确认文件未加密。扫描件请上传页面图片。');
  return result.output;
}
export async function exportDocuments(code,inputs,signal){
  const result=await isolatedRun(['starbridge-export:1','python','-I','/export.py'],JSON.stringify({code,inputs}),signal,'export');
  let reply;
  if(!result.exit&&!result.truncated)try{reply=JSON.parse(result.output)}catch{}
  if(!reply)throw Error('文档生成容器没有返回可读取的结果，请检查文件大小及运行环境。');
  if(typeof reply.error==='string')throw Error(reply.error.slice(-1500));
  return reply.files;
}
// Media is binary, preceded by one length manifest. Avoid JSON/base64 copies of large clips.
export async function videoWorker(spec,inputs,signal){
  const header=Buffer.from(JSON.stringify({...spec,inputs:inputs.map(([name,data])=>[name,data.length])})+'\n');
  const {exit,output}=await isolatedRun(['starbridge-video:1','python','-I','/video.py'],
    [header,...inputs.map(([,data])=>data)],signal,spec.mode==='render'?'render':'probe');
  const split=output.indexOf(10);
  let result;
  if(!exit&&split>0&&split<=6*1024*1024)try{result=JSON.parse(output.toString('utf8',0,split))}catch{}
  if(!result)throw Error('视频容器没有返回有效数据，请检查素材、大小和渲染环境。');
  if(typeof result.error==='string')throw Error(result.error.slice(-1500));
  if(spec.mode!=='render')return result;
  let offset=split+1;
  if(!Array.isArray(result.files)||!result.files.length||result.files.length>2)throw Error('视频数量无效。');
  const files=result.files.map(([name,size])=>{
    if(!Number.isSafeInteger(size)||size<1||size>128*1024*1024)throw Error('视频文件大小无效。');
    const data=output.subarray(offset,offset+size);
    offset+=size;
    return [name,data];
  });
  if(offset!==output.length||offset-split-1>192*1024*1024)throw Error('视频文件不完整或总量超限。');
  return files;
}
function isolatedRun(runtime,input,signal,mode){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(Error('已停止'));
    const exporting=mode==='export',render=mode==='render',media=render||mode==='probe';
    const memory=render?'2560m':media?'1536m':exporting?'640m':'384m';
    const seconds=render?330:media?100:exporting?45:30;
    const name='starbridge-check-'+uid();
    const opts={windowsHide:true,stdio:['pipe','pipe','pipe']};
    const args=['run','--rm','-i','--name',name,'--pull=never','--network','none','--read-only',
      '--cap-drop','ALL','--security-opt','no-new-privileges','--user','1000:1000','--pids-limit',render?'160':'64',
      '--cpus',media?'3':'1','--memory',memory,'--memory-swap',memory,'--log-driver','none',
      '--tmpfs','/tmp:rw,nosuid,nodev,size='+(media?'768m':exporting?'160m':'64m')+',mode=1777','--env','HOME=/tmp',
      runtime[0],'timeout','-k','2',String(seconds),...runtime.slice(1)];
    const child=spawn(docker,args,opts);
    const limit=exporting?46*1024*1024:mode==='read'?500000:24000;
    let output='',stopped=false;
    function stop(){
      if(stopped)return;
      stopped=true;
      const clean=spawn(docker,['rm','-f',name],{windowsHide:true,stdio:'ignore',timeout:10000});
      clean.on('error',()=>{});
      child.kill();
    }
    const timer=setTimeout(stop,(seconds+15)*1000);
    signal?.addEventListener('abort',stop,{once:true});
    const chunks=[];
    let bytes=0;
    for(const pipe of [child.stdout,child.stderr]){
      if(media){
        if(pipe===child.stderr)pipe.resume();
        else pipe.on('data',chunk=>{
          bytes+=chunk.length;
          if(bytes>(render?193:6)*1024*1024)stop();
          else chunks.push(chunk);
        });
        continue;
      }
      pipe.setEncoding('utf8');
      pipe.on('data',chunk=>{if(output.length<limit&&(mode==='test'||pipe===child.stdout))output+=chunk.slice(0,limit-output.length)});
    }
    child.stdin.on('error',()=>{});
    child.on('error',()=>reject(Error('本机未安装可用的 Docker 测试环境')));
    child.on('close',code=>{
      clearTimeout(timer);signal?.removeEventListener('abort',stop);
      if(stopped||code===124)return reject(Error('容器任务已停止或超时'));
      if(code==null||code===125||code===126||code===127&&output.includes('docker:'))
        return reject(Error(media?'视频容器不可用，请检查 Docker 和 starbridge-video 镜像。':exporting?'文档生成容器不可用，请检查 Docker 和 starbridge-export 镜像。':mode==='read'?'文档读取容器不可用，请检查 Docker 和文档镜像。':'测试容器不可用，请检查 Docker 和本机镜像'));
      if(media)return resolve({exit:code,output:Buffer.concat(chunks,bytes)});
      resolve({exit:code,output,truncated:output.length>=limit});
    });
    if(media)Readable.from(input).pipe(child.stdin);
    else child.stdin.end(input);
  });
}
