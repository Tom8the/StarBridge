import {setTimeout as delay} from 'node:timers/promises';
import {MuseTab,isUuid} from './muse-tab.mjs';
import {identify} from './images.mjs';
import {uid} from './env.mjs';

export const museInfo={id:'muse',name:'Muse.ai',model:'网页版',images:true};
const issues={
  login:'请在服务器的 Chrome 中确认 Muse.ai 已登录。',
  route:'Muse 没有进入指定侧聊。请检查网页登录和原侧聊，不会改发到主聊天。',
  changed:'Muse 侧聊与星桥记录不一致，请检查原侧聊或新建会话。',
  busy:'Muse 上一轮还在运行，请稍后再试。',
  draft:'Muse 输入框中有未发送或被修改的内容，请检查侧聊。',
  approval:'Muse 需要人工确认，请在 Muse 中核实。星桥不会代为批准。',
  unavailable:'无法连接 Muse 网页，请检查服务器 Chrome 和本机浏览器连接。',
  loading:'Muse 侧聊未就绪，请检查登录、网络和原会话。',
  missing:'Muse 尚未返回可核验的文字回复，请在原侧聊检查进度。',
  upload:'Muse 参考图未上传完成，请检查图片后重试。',
  imageTimeout:'等待 Muse 生图超时，尚未确认本轮结果，请先在原侧聊核对。',
  original:'已看到本轮 Muse 生成卡片，但未能读取或核验原图，请检查侧聊。不会用缩略图代替。',
  size:'Muse 原图为空或超过 16 MiB。',
  expired:'授权已失效或任务已停止。',
  long:'Muse 回复过长，请在原侧聊查看。'
};
class MuseError extends Error {}
const fail=key=>{throw new MuseError(issues[key]??issues.unavailable)};
const instruction='星桥文字侧聊。仅根据本侧聊和通用知识回答，不引用其他会话或个人记忆，不写入长期记忆，不调用关联应用或执行外部操作。';
const draw='星桥图片侧聊。只使用 Muse 内置图片生成或编辑功能，按要求在本侧聊直接返回图片，未指定数量时生成一张。不使用其他会话、个人记忆或外部应用，不写入长期记忆。';

export function musePrompt(text,generate,count){
  const prefix=generate?draw+(count?'请严格基于本轮上传的 '+count+' 张参考图完成以下修改。':'请按以下描述创作新图。'):instruction;
  return prefix+'\n\n'+text.trim().replace(/\r\n?/g,'\n');
}

export function originalBytes(result,binding,card){
  const {base64,size,width,height}=result;
  if(!card||result.thread!==binding.thread||result.anchor!==binding.anchor||result.card!==card||
    !Number.isInteger(size)||size<1||size>16*1024*1024||typeof base64!=='string'||
    base64.length!==4*Math.ceil(size/3)||!Number.isInteger(width)||!Number.isInteger(height)||
    width<1||height<1||width*height>100000000)fail('original');
  const bytes=Buffer.from(base64,'base64');
  if(bytes.length!==size)fail('original');
  try{if(identify(bytes)!=='svg')return bytes}catch{}
  fail('original');
}

export async function readMuseImages(binding,cards,waitFor,onProgress){
  if(!cards.length||new Set(cards).size!==cards.length||cards.some(c=>typeof c!=='string'||!c))fail('changed');
  const images=[];
  for(const [i,card] of cards.entries()){
    const expected={verified:binding.anchor,card,cards};
    onProgress('读取原图'+(cards.length>1?' '+(i+1)+'/'+cards.length:''));
    await waitFor('openImage','opened','original',expected);
    const original=await waitFor('original','base64','original',expected);
    const image=originalBytes(original,binding,card);
    if(images.some(item=>item.image.equals(image)))fail('changed');
    images.push({image,width:original.width,height:original.height});
    if(i+1<cards.length)await waitFor('closeImage','closed','original',expected);
  }
  return images;
}

// One shared web login. Queue all accounts and recheck the job's authorization
// after waiting, immediately before submission and before accepting any answer.
export class Muse {
  queue=Promise.resolve();
  constructor(Tab=MuseTab,{poll=500,settle=2200,loadTimeout=35000,replyTimeout=180000,imageTextGrace=15000}={}){
    Object.assign(this,{Tab,poll,settle,loadTimeout,replyTimeout,imageTextGrace});
  }
  run(job){
    const result=this.queue.then(()=>this.turn(job));
    this.queue=result.catch(()=>{});
    return result;
  }
  async turn({text,previous,signal,authorize,onSending,onBound,generate=false,images=[],onProgress=()=>{}}){
    const guard=()=>{if(signal.aborted||!authorize())fail('expired')};
    guard();
    if(previous&&(!isUuid(previous.thread)||!isUuid(previous.anchor)||previous.pending))fail('changed');
    const tab=new this.Tab();
    const input={thread:previous?.thread,anchor:previous?.anchor,refs:images.map(bytes=>'ref-'+uid()+'.'+identify(bytes)),
      text:musePrompt(text,generate,images.length)};
    let sent=false,bound,stable='',since=0;
    const read=async (action,extra)=>{
      guard();
      const page=await tab.perform(action,extra?{...input,...extra}:input,guard);
      guard();
      if(page.error)fail(page.error);
      return page;
    };
    const pause=()=>delay(this.poll,undefined,{signal});
    const waitFor=async (action,key,problem,extra)=>{
      // A full-resolution image often starts loading only after the viewer opens.
      const until=Date.now()+(action==='original'?Math.max(this.loadTimeout,60000):this.loadTimeout);
      for(;;){
        const page=await read(action,extra);
        if(page[key])return page;
        if(Date.now()>=until)fail(problem);
        await pause();
      }
    };
    try{
      await tab.open(input.thread);
      await waitFor('ready','ready','loading');
      if(images.length){
        guard();onProgress('上传参考图');
        if(!(await tab.upload(input,images,guard)).uploaded)fail('upload');
        await waitFor('attached','ready','upload');
      }
      if(!(await read('fill')).filled)fail('draft');
      await waitFor('prepared','ready','loading');
      // Persist this before clicking. Never retry a click after timeout, crash,
      // disconnection or revocation. Only a verified result can clear pending.
      guard();onSending();sent=true;
      if(!(await read('send')).clicked)fail('missing');
      const end=Date.now()+this.replyTimeout;
      while(Date.now()<end){
        await pause();
        const page=await read('read');
        if(page.wait){stable='';continue}
        const {thread,anchor,answer='',streaming,cards=[]}=page;
        if(!isUuid(thread)||!isUuid(anchor)||anchor===previous?.anchor||
          input.thread&&thread!==input.thread)fail('changed');
        // The optimistic local echo may be replaced by the server message ID.
        // The page also checks the exact text and preceding user message.
        if(bound?.anchor!==anchor){
          bound={thread,anchor};input.thread=thread;stable='';
        }
        if(streaming||!cards.length&&!answer.trim()){stable='';continue}
        if(answer.length>120000)fail('long');
        const key=JSON.stringify([answer,cards]);
        if(key!==stable){stable=key;since=Date.now();continue}
        if(Date.now()-since<this.settle)continue;
        if(cards.length){
          const originals=await readMuseImages(bound,cards,waitFor,onProgress);
          guard();onBound(bound);
          return originals.length===1?originals[0]:{images:originals};
        }
        // A generation card can arrive after text. Preserve a verified text-only
        // reply (for example a clarification or refusal) when no card follows.
        if(generate&&Date.now()-since<this.imageTextGrace)continue;
        guard();onBound(bound);return answer;
      }
      fail(generate?'imageTimeout':'missing');
    }catch(e){
      if(sent&&signal.aborted&&bound)await tab.perform('stop',{...input,verified:bound.anchor}).catch(()=>{});
      const message=e instanceof MuseError?e.message:issues.unavailable;
      throw new MuseError(message+(sent?' 可能已经发送，未自动重发。':' 本轮未发送。'));
    }finally{await tab.close().catch(()=>{})}
  }
}
