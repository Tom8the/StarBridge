import test from 'node:test';
import assert from 'node:assert/strict';
import {Antigravity,parseAction,verifyNeon} from '../antigravity.mjs';

const config=(model='gemini-4-neon',effort='medium',mode='default')=>[
  {id:'model',currentValue:model},{id:'thought_level',currentValue:effort},{id:'mode',currentValue:mode}
];
test('Neon 必须确认指定模型、思考档位和执行模式，不能用其他 Gemini 或自动调度替代',()=>{
  for(const effort of ['medium','high','xhigh'])assert.equal(verifyNeon(config(undefined,effort),effort),'gemini-4-neon-'+effort);
  for(const [options,effort] of [[[],'medium'],[config('gemini-pro-orchestrator-neon'),'medium'],
    [config('gemini-4-hydrogen'),'medium'],[config(),'high'],[config(undefined,'low'),'low'],
    [config(undefined,'medium','auto'),'medium']])assert.throws(()=>verifyNeon(options,effort));
});

test('只识别本轮独立操作，普通回复、其他轮标记和变形的参数不会触发工具',()=>{
  const tag='SB_TOOL_12345678:',op={tool:'workspace_list',arguments:{path:'.'}};
  const action=tag+JSON.stringify(op);
  assert.deepEqual(parseAction(action,tag),op);
  for(const text of ['示例\n'+action,'    前言 '+action,'SB_TOOL_87654321:'+JSON.stringify(op)])
    assert.equal(parseAction(text,tag),undefined);
  for(const bad of ['null','[]','{}',JSON.stringify(op)+'\n'+action,
    ...['native_image','run_command','constructor','mcp'].map(tool=>JSON.stringify({...op,tool})),
    JSON.stringify({...op,arguments:{}}),JSON.stringify({...op,arguments:{path:'.',cwd:'..'}}),
    JSON.stringify({...op,arguments:{path:{}}}),JSON.stringify({tool:'create_files',arguments:{code:'',inputs:[{}]}}),
    JSON.stringify({tool:'workspace_check',arguments:{runtime:'powershell',command:'invalid'}})])
    assert.throws(()=>parseAction(tag+bad,tag));
});

test('ACP 传递内联图片，合并分片工具请求，使用同一临时会话送回结果，只推送最终正文',async()=>{
  const c=new Antigravity('test'),messages=[],calls=[],prompts=[];
  c.sessionId='fresh';
  const update=(sessionId,sessionUpdate,text)=>c.receive({method:'session/update',params:{sessionId,update:{sessionUpdate,content:{type:'text',text}}}});
  c.request=async(method,{sessionId,prompt})=>{
    assert.equal(method,'session/prompt');assert.equal(sessionId,c.sessionId);prompts.push(prompt);
    update('old','agent_message_chunk','过期');
    update('fresh','agent_thought_chunk','内部内容');
    for(const part of prompts.length===1?['\nSB_',c.tag.slice(3),'{"tool":"inspect_video","arguments":{"id":"sample","times":[]}}']:['结','果'])
      update('fresh','agent_message_chunk',part);
    return {stopReason:'end_turn'};
  };
  await c.run([{type:'image',url:'data:image/png;base64,YWJj'},{type:'text',text:'/test'}],{
    authorize:()=>true,delta:t=>messages.push(t),call:async action=>{
      calls.push(action.tool);
      return {success:true,contentItems:[{type:'inputText',text:'metadata'},{type:'inputImage',imageUrl:'data:image/jpeg;base64,bmVvbg=='}]};
    }
  });
  assert.deepEqual(calls,['inspect_video']);assert.deepEqual(messages,['结','果']);
  assert.deepEqual(prompts[0][1],{type:'image',mimeType:'image/png',data:'YWJj'});
  assert.equal(prompts[1][1].text,'metadata');assert.equal(prompts[1][2].mimeType,'image/jpeg');
  await assert.rejects(c.run([{type:'image',url:'file:///example'}],{authorize:()=>true}),/附件/);
});

test('ACP 客户端拒绝工具、提权、切换模型和异常结束，绝不执行截断的请求',async()=>{
  for(const event of [{method:'session/request_permission',id:4},{method:'fs/read_text_file',id:2},
    {method:'terminal/create',id:8},...['tool_call','config_option_update'].map(sessionUpdate=>({
      method:'session/update',params:{sessionId:'test',update:{sessionUpdate,configOptions:config('other')}}}))]){
    const c=new Antigravity('test');
    c.sessionId='test';c.effort='medium';
    c.receive(event);assert.equal(c.closed,true);
  }
  const c=new Antigravity('test');
  c.request=async()=>{c.chunk(c.tag+'{"tool":"workspace_list","arguments":{"path":"."}}');return {stopReason:'max_tokens'}};
  await assert.rejects(c.run([],{authorize:()=>true,delta:assert.fail,call:assert.fail}),/未完成/);
  await assert.rejects(c.run([],{authorize:()=>false,delta:assert.fail,call:assert.fail}),/授权/);
});
