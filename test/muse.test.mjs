import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setImmediate as tick} from 'node:timers/promises';
import {Muse} from '../muse.mjs';
import {MuseTab} from '../muse-tab.mjs';

function fixture(hook=()=>{}){
  const calls=[],thread=randomUUID(),anchor=randomUUID(),bindings=[];
  class FakeTab {
    async open(id){calls.push(['open',id]);await hook('open')}
    async upload(input,images,guard){guard();calls.push(['upload',input.refs,images]);return {uploaded:true}}
    async perform(action,input,guard){
      calls.push([action,{...input}]);
      guard?.();
      const result=await hook(action,input);
      if(result)return result;
      if(action==='openImage')return {opened:true};
      if(action==='closeImage')return {closed:true};
      if(action==='read')return {thread:input.thread||thread,anchor,answer:'完成'};
      return {ready:true,filled:true,clicked:true};
    }
    async close(){calls.push(['close'])}
  }
  const client=new Muse(FakeTab,{poll:1,settle:0,replyTimeout:1500});
  const controller=new AbortController();
  const run=options=>client.run({text:'测试\n文字',authorize:()=>true,signal:controller.signal,
    onSending:()=>calls.push(['persist']),onBound:b=>bindings.push(b),...options});
  return {calls,thread,anchor,bindings,controller,run,client};
}

test('Muse 上传本轮参考图，等待图片卡片稳定并只读取一次原图',async()=>{
  const bytes=Buffer.from('GIF89aImage');
  const f=fixture(action=>{
    const page={thread:f.thread,anchor:f.anchor,card:'new-card',answer:'',streaming:false};
    if(action==='read')return {...page,cards:[page.card]};
    if(action==='original')return {...page,base64:bytes.toString('base64'),size:bytes.length,width:1200,height:800};
  });
  const images=[Buffer.from('GIF89aReference')];
  const result=await f.run({generate:true,images});
  assert.deepEqual(result,{image:bytes,width:1200,height:800});
  assert.deepEqual(f.bindings,[{thread:f.thread,anchor:f.anchor}]);
  assert.deepEqual(f.calls.filter(([a])=>['upload','attached','fill','send','openImage','original','close'].includes(a))
    .map(([a])=>a),['upload','attached','fill','send','openImage','original','close']);
  const [,refs,files]=f.calls.find(([a])=>a==='upload');
  assert.deepEqual(files,images);
  assert.match(refs[0],/^ref-[a-f0-9]{32}\.gif$/);
  const expected=f.calls.find(([a])=>a==='original')[1];
  assert.equal(expected.verified,f.anchor);assert.equal(expected.card,'new-card');
});

test('Muse 同一条回复中三张图按顺序核验和交付，卡片增加时重新等待稳定',async()=>{
  for(const generate of [false,true]){
    const cards=['same:0','same:1','same:2'],progress=[];
    let reads=0;
    const f=fixture((action,input)=>{
      const page={thread:f.thread,anchor:f.anchor};
      if(action==='read')return {...page,cards:cards.slice(0,++reads)};
      if(action==='original'){
        const bytes=Buffer.from('GIF89a'+input.card);
        return {...page,card:input.card,size:bytes.length,base64:bytes.toString('base64'),width:1000,height:1400};
      }
    });
    const result=await f.run({generate,text:'生成三张不同的图片',onProgress:p=>progress.push(p)});
    assert.deepEqual(result.images.map(item=>item.image.toString()),cards.map(key=>'GIF89a'+key));
    assert.deepEqual(f.calls.filter(([k])=>k==='openImage').map(([,p])=>p.card),cards);
    assert.deepEqual(progress,['读取原图 1/3','读取原图 2/3','读取原图 3/3']);
    assert.equal(f.calls.filter(([k])=>k==='closeImage').length,2);
    assert.equal(f.calls.filter(([k])=>k==='send').length,1);
    assert.equal(f.bindings.length,1);
  }
});

test('Muse 多图拒绝旧卡片、重复位图和错轮原图，不补发用户请求',async()=>{
  for(const fault of ['stale','duplicate','changed']){
    const f=fixture((action,input)=>{
      const page={thread:f.thread,anchor:f.anchor};
      if(action==='read')return {...page,cards:['one','two']};
      if(action==='original'){
        const bytes=Buffer.from('GIF89a'+(fault==='duplicate'?'same':input.card));
        return {...page,card:fault==='stale'?'one':input.card,
          anchor:fault==='changed'&&input.card==='two'?randomUUID():f.anchor,
          size:bytes.length,base64:bytes.toString('base64'),width:1200,height:800};
      }
    });
    await assert.rejects(f.run({generate:true}),/未自动重发/);
    assert.equal(f.calls.filter(([a])=>a==='send').length,1);
    assert.equal(f.bindings.length,0);
  }
});

test('Muse 生图只回说明时保留核实过的最终回复和侧聊，绝不重发',async()=>{
  let reads=0;
  const f=fixture(action=>{
    if(action==='read'){
      const streaming=++reads===1;
      return {thread:f.thread,anchor:f.anchor,streaming,answer:streaming?'正在处理':'请说明要修改的颜色。'};
    }
  });
  f.client.imageTextGrace=5;
  assert.equal(await f.run({generate:true,images:[Buffer.from('GIF89aReference')]}),'请说明要修改的颜色。');
  assert.deepEqual(f.bindings,[{thread:f.thread,anchor:f.anchor}]);
  assert.equal(f.calls.filter(([a])=>a==='send').length,1);
  assert.ok(!f.calls.some(([a])=>a==='openImage'));
  assert.equal(f.calls.at(-1)[0],'close');
});

test('Muse 生图先显示提示再出现卡片时交付图片，未收到结果时区分超时和原图核验失败',async()=>{
  let reads=0;
  const bytes=Buffer.from('GIF89aAfterText');
  const f=fixture(action=>{
    const page={thread:f.thread,anchor:f.anchor,answer:'正在生成。'};
    if(action==='read')return {...page,cards:++reads>=4?['current']:[]};
    if(action==='original')return {...page,card:'current',size:bytes.length,base64:bytes.toString('base64'),width:900,height:900};
  });
  assert.deepEqual((await f.run({generate:true})).image,bytes);
  const timeout=fixture(action=>action==='read'?{wait:true}:null);
  timeout.client.replyTimeout=10;
  await assert.rejects(timeout.run({generate:true}),/生图超时.*未自动重发/);
  assert.equal(timeout.bindings.length,0);
  const invalid=fixture(action=>{
    if(action==='read')return {thread:invalid.thread,anchor:invalid.anchor,cards:['current']};
    if(action==='original')return {error:'original'};
  });
  await assert.rejects(invalid.run({generate:true}),/生成卡片.*原图.*未自动重发/);
  assert.equal(invalid.bindings.length,0);
});

test('Muse 未选生图时按文字侧聊发送，仍能接收本轮实际返回的原图',async()=>{
  const bytes=Buffer.from('GIF89aImage');
  const f=fixture(action=>{
    const page={thread:f.thread,anchor:f.anchor,card:'new',answer:'已生成'};
    if(action==='read')return {...page,cards:[page.card]};
    if(action==='original')return {...page,base64:bytes.toString('base64'),size:bytes.length,width:1200,height:800};
  });
  const result=await f.run({text:'请生成一张图片'});
  assert.match(f.calls.find(([action])=>action==='send')[1].text,/^星桥文字侧聊/);
  assert.deepEqual(result.image,bytes);
  assert.equal(await fixture().run({text:'请生成一张图片'}),'完成');
});

test('Muse 不接收其他侧聊、其他轮次、错误卡片、超限或非位图原图，失败也不重发',async()=>{
  const bytes=Buffer.from('GIF89aImage');
  for(const extra of [{thread:randomUUID()},{anchor:randomUUID()},{card:'old'},{size:bytes.length+1},
    {width:0},{height:999999},{base64:Buffer.from('<svg/>').toString('base64'),size:6}]){
    const f=fixture(action=>{
      const page={thread:f.thread,anchor:f.anchor,card:'new'};
      if(action==='read')return {...page,cards:[page.card]};
      if(action==='original')return {...page,base64:bytes.toString('base64'),size:bytes.length,width:1000,height:1000,...extra};
    });
    await assert.rejects(f.run({generate:true}),/未自动重发/);
    assert.equal(f.bindings.length,0);
    assert.equal(f.calls.filter(([a])=>a==='send').length,1);
  }
});

test('Muse 只发送一次，等待本轮稳定回复，丢弃临时消息编号，续聊复用原侧聊',async()=>{
  let i=0;
  const f=fixture(action=>{
    if(action!=='read')return;
    if(++i===1)return {wait:true};
    if(i===2)return {thread:f.thread,anchor:randomUUID(),answer:'半句',streaming:true};
    if(i===3)return {thread:f.thread,anchor:f.anchor,answer:'未完成'};
  });
  assert.equal(await f.run(),'完成');
  assert.deepEqual(f.bindings,[{thread:f.thread,anchor:f.anchor}]);
  assert.equal(f.calls.filter(([k])=>k==='send').length,1);
  assert.deepEqual(f.calls.slice(0,6).map(([k])=>k),['open','ready','fill','prepared','persist','send']);
  assert.equal(f.calls.at(-1)[0],'close');
  const second=fixture();
  await second.run({previous:f.bindings[0],text:'下一条'});
  assert.deepEqual(second.calls[0],['open',f.thread]);
  const outgoing=second.calls.find(([k])=>k==='send')[1];
  assert.equal(outgoing.anchor,f.anchor);assert.ok(outgoing.text.endsWith('下一条'));
  assert.ok(!outgoing.text.includes('测试\n文字'));
});

test('Muse 不接受非法地址、未知提交、旧标识、登录失效及跨侧聊的结果',async()=>{
  const previous={thread:randomUUID(),anchor:randomUUID()};
  for(const bad of [{...previous,thread:'../../main'},{...previous,anchor:''},{...previous,pending:true}]){
    const f=fixture();
    await assert.rejects(f.run({previous:bad}),/不一致/);
    assert.equal(f.calls.length,0);
  }
  await assert.rejects(new MuseTab().open('https://example.org'),/invalid/);
  for(const page of [{...previous,answer:'旧的'},{thread:randomUUID(),anchor:randomUUID(),answer:'另一个会话'},
    {error:'approval'},{error:'changed'}]){
    const f=fixture(action=>action==='read'?page:null);
    await assert.rejects(f.run({previous}),/未自动重发/);
    assert.equal(f.calls.filter(([k])=>k==='send').length,1);
    assert.equal(f.bindings.length,0);assert.equal(f.calls.at(-1)[0],'close');
  }
  for(const error of ['login','draft','route','busy']){
    const f=fixture(()=>({error}));
    await assert.rejects(f.run(),/本轮未发送/);
    assert.ok(!f.calls.some(([k])=>k==='send'));
  }
});

test('Muse 断线和超时不泄露浏览器错误，不重复提交',async()=>{
  const f=fixture(action=>{if(action==='send')throw Error('private browser data')});
  await assert.rejects(f.run(),err=>!err.message.includes('private')&&err.message.includes('未自动重发'));
  assert.equal(f.calls.filter(([k])=>k==='send').length,1);
  const stalled=fixture(action=>action==='read'?{wait:true}:null);
  stalled.client.replyTimeout=5;
  await assert.rejects(stalled.run(),/未自动重发/);
  assert.equal(stalled.bindings.length,0);
});

test('共用 Muse 登录串行执行，排队中撤销授权不会再打开网页',async()=>{
  let release,allowed=true;
  const gate=new Promise(resolve=>{release=resolve});
  const f=fixture(async action=>{if(action==='ready')await gate});
  const first=f.run(),cancelled=f.run({authorize:()=>allowed}),last=f.run();
  await tick();
  assert.equal(f.calls.filter(([k])=>k==='open').length,1);
  allowed=false;release();
  await first;await assert.rejects(cancelled,/授权/);await last;
  assert.deepEqual(f.calls.map(([k])=>k).filter(k=>['open','close'].includes(k)),['open','close','open','close']);
});

test('Muse 取消后只尝试停止本轮已核实的侧聊，拒收迟到结果',async()=>{
  let i=0;
  const f=fixture(action=>{if(action==='read'&&++i===2)f.controller.abort()});
  await assert.rejects(f.run(),/停止/);
  assert.equal(f.bindings.length,0);
  assert.equal(f.calls.find(([k])=>k==='stop')[1].verified,f.anchor);
  assert.equal(f.calls.at(-1)[0],'close');
});
