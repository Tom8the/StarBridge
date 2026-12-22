import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {root,read,save} from '../env.mjs';
import {configureRenderer,ImageRenderer,rendererOutput,rendererInstructions,imageFailureInfo} from '../antigravity-image.mjs';
import {Antigravity,parseAction} from '../antigravity.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const toolId='fixture-tool',name='generate_image',ImageName='starbridge';
function setup(){
  const tests=path.join(root,'work','tests');
  fs.mkdirSync(tests,{recursive:true});
  const base=fs.mkdtempSync(path.join(tests,'renderer-')),cwd=path.join(base,'empty'),sessionId=randomUUID();
  const brain=path.join(base,'.gemini','antigravity-cli','brain',sessionId);
  fs.mkdirSync(brain,{recursive:true});fs.mkdirSync(path.join(cwd,'.agents'),{recursive:true});
  configureRenderer(base,cwd);
  const call=(hookEventName,args,extra={})=>JSON.parse(execFileSync(process.execPath,[path.join(base,'image-hook.cjs')],{
    input:JSON.stringify({hookEventName,conversationId:sessionId,rootConversationId:sessionId,
      toolCall:{id:toolId,name,args},...extra}),encoding:'utf8',windowsHide:true
  }));
  return {base,cwd,sessionId,brain,call};
}

test('原生生图仅接受本次工具回执，替换提示词和参考图，任意链接不能作为产物',async()=>{
  const {base,cwd,brain,sessionId,call}=setup(),renderer=new ImageRenderer();
  const text='请制作横幅 16：9，保留画面细节。';
  const action={tool:'native_image',arguments:{prompt:text,use_previous:true}};
  assert.deepEqual(parseAction('tag:'+JSON.stringify(action),'tag:'),action);
  assert.match(rendererInstructions,/tools: \[generate_image\]/);
  const request=async(method,params)=>{
    assert.equal(method,'session/prompt');assert.equal(params.sessionId,sessionId);
    assert.ok(!JSON.stringify(params).includes(text));
    const rawInput={ImageName,Prompt:'placeholder'};
    const start={sessionUpdate:'tool_call',name,rawInput,toolCallId:toolId,status:'in_progress'};
    assert.ok(renderer.update(start));
    assert.equal(call('PreToolUse',rawInput,{conversationId:randomUUID()}).decision,'deny');
    assert.equal(call('PreToolUse',{...rawInput,ImagePaths:['../file.png']}).decision,'deny');
    assert.equal(call('PreToolUse',{...rawInput,ImageName:'../x'}).decision,'deny');
    const result=call('PreToolUse',rawInput);
    assert.equal(result.decision,'allow');
    assert.equal(result.overwrite.Prompt,text);assert.equal(result.overwrite.AspectRatio,'16:9');
    assert.deepEqual(result.overwrite.ImagePaths,[path.join(cwd,'ref-0.png'),path.join(cwd,'ref-1.png')]);
    for(const file of result.overwrite.ImagePaths)assert.deepEqual(fs.readFileSync(file),png);
    assert.equal(call('PreToolUse',rawInput).decision,'deny');
    call('PostToolUse',result.overwrite);
    fs.writeFileSync(path.join(brain,'starbridge_1797858012955.png'),png);
    assert.ok(renderer.update({...start,sessionUpdate:'tool_call_update',status:'completed'}));
    return {stopReason:'end_turn',savedPath:'../bad.png'};
  };
  assert.deepEqual(await renderer.generate({cwd,sessionId,request},text,[png,png]),png);
  await assert.rejects(renderer.generate({cwd,sessionId,request},text,[]));
  assert.throws(()=>rendererOutput(base,'../other',toolId));
  assert.throws(()=>rendererOutput(base,sessionId,'different'));
  fs.writeFileSync(path.join(brain,'starbridge_1797858012956.png'),png);
  assert.throws(()=>rendererOutput(base,sessionId,toolId));
});

test('缺失或错误的原生回执、伪造图片、硬链接、额外工具及未完成的事件不予交付',()=>{
  const {base,cwd,brain,sessionId,call}=setup();
  const args={Prompt:'brief',ImageName,ImagePaths:[path.join(cwd,'ref-0.png')]};
  save(path.join(base,'request.json'),{sessionId,args});
  const target=path.join(brain,'starbridge_1797858012955.png');
  const output=()=>rendererOutput(base,sessionId,toolId);
  fs.writeFileSync(target,png);assert.throws(output);
  call('PreToolUse',{ImageName,Prompt:'placeholder'});
  call('PostToolUse',{...args,ImagePaths:[]});
  const receipt=path.join(base,'result.json');
  assert.equal(read(receipt).ok,false);assert.throws(output);
  save(receipt,{sessionId,id:toolId,ok:true});assert.deepEqual(output(),png);
  for(const bad of [Buffer.from('<svg></svg>'),png.subarray(0,20),Buffer.from('bogus')]){
    fs.writeFileSync(target,bad);assert.throws(output);
  }
  fs.writeFileSync(target,png);fs.linkSync(target,path.join(base,'link.png'));assert.throws(output);
  const r=new ImageRenderer(),event={sessionUpdate:'tool_call',name,toolCallId:toolId,status:'in_progress',rawInput:{ImageName}};
  assert.equal(r.update(event),false);r.started=true;
  assert.equal(r.update({...event,name:'run_command'}),false);
  assert.equal(r.update({...event,rawInput:{ImageName,ImagePaths:['x']}}),false);
  assert.ok(r.update(event));assert.equal(r.update(event),false);
  assert.equal(r.update({...event,sessionUpdate:'tool_call_update',toolCallId:'other',status:'completed'}),false);
  assert.equal(r.complete,false);
});

test('生图失败区分限额、服务错误和未授权请求，绝不回显上游返回的内容',()=>{
  const r=new ImageRenderer();
  r.started=true;
  const start={sessionUpdate:'tool_call',name,toolCallId:toolId,status:'in_progress',rawInput:{ImageName}};
  assert.ok(r.update(start));
  const failed={sessionUpdate:'tool_call_update',name,toolCallId:toolId,status:'failed'};
  for(const [change,reason] of [
    [{error:'RESOURCE_EXHAUSTED'},/额度/],[{rawOutput:{code:429}},/额度/],
    [{error:'IMAGE_SAFETY'},/内容限制/],[{rawOutput:'INVALID_ARGUMENT'},/参数/],
    [{error:'permission denied'},/权限/],[{content:'503 UNAVAILABLE'},/繁忙/],
    [{error:'DEADLINE_EXCEEDED'},/未自动重发/],[{error:'no image returned'},/没有返回图片/],
    [{},/生图失败/],[{toolCallId:'other'},/编号/],[{status:'other'},/校验/]
  ]){
    const event={...failed,content:'test-private-data',...change};
    assert.equal(r.update(event),false);
    assert.match(r.failure(event),reason);assert.doesNotMatch(r.failure(event),/private/);
  }
});

test('生图额度从工具的重置时长解析，忽略模型文字、普通错误和不可信的超长时间',()=>{
  const rawOutput='quota exceeded (429) RESOURCE_EXHAUSTED. Your quota will reset after 2h13m51s.';
  const info=imageFailureInfo({rawOutput},1000);
  assert.equal(info.resetAt,1000+(2*3600+13*60+51)*1000);
  assert.match(info.message,/生图额度已用完.*重置/);
  assert.doesNotMatch(info.message,/RESOURCE|429/);
  for(const event of [{content:rawOutput},{rawOutput:'reset after 1h'},{rawOutput:'429 RESOURCE_EXHAUSTED'},
    {rawOutput:rawOutput.replace('2h13m51s','8d')},{rawOutput:rawOutput.replace('429','503')}])
    assert.equal(imageFailureInfo(event).resetAt,undefined);
});

test('只有同轮实际参数和失败回执一致时才传递重置时间，工具只执行一次',async()=>{
  for(const valid of [true,false]){
    const {cwd,sessionId,call}=setup(),client=new Antigravity('test',true);
    Object.assign(client,{cwd,sessionId,effort:'medium'});
    const rawInput={ImageName,Prompt:'placeholder'},base={toolCallId:toolId,name};
    const emit=update=>client.receive({method:'session/update',params:{sessionId,update:{...base,...update}}});
    let calls=0;
    client.request=()=>new Promise((resolve,reject)=>{
      calls++;client.pending={resolve,reject};
      emit({sessionUpdate:'tool_call',status:'in_progress',rawInput});
      const {overwrite}=call('PreToolUse',rawInput);
      call('PostToolUse',valid?overwrite:rawInput,{error:'test-private-data'});
      emit({sessionUpdate:'tool_call_update',status:'failed',rawOutput:'429 RESOURCE_EXHAUSTED quota will reset after 45m30s. test-private-data'});
    });
    const start=Date.now(),wait=2730000;
    await assert.rejects(client.generate('brief',[png],new AbortController().signal,()=>true),err=>{
      assert.match(err.message,/额度/);assert.doesNotMatch(err.message,/private/);
      if(valid)assert.ok(err.imageResetAt>=start+wait&&err.imageResetAt<=Date.now()+wait);
      else assert.equal(err.imageResetAt,undefined);
      return true;
    });
    assert.equal(calls,1);assert.equal(client.closed,true);
  }
});
