import fs from 'node:fs';
import path from 'node:path';
import {root} from './env.mjs';
import {requireDirectory} from './spaces.mjs';

// A turn owns one background tab. Never enumerate the user's tabs or attach
// to a pre-existing page. The browser connection is local to the server.
const endpoint='ws://127.0.0.1:9223/devtools/browser';
const origin='https://muse.ai';
export const isUuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);

class Connection {
  pending=new Map();
  sequence=0;
  async open(){
    const ws=this.ws=new WebSocket(endpoint);
    const fail=()=>{for(const p of this.pending.values())p.reject(Error('disconnected'))};
    ws.addEventListener('close',fail);
    ws.addEventListener('error',fail);
    ws.addEventListener('message',({data})=>{
      let msg;
      try{msg=JSON.parse(data)}catch{return}
      if(!this.pending.has(msg.id))return;
      const p=this.pending.get(msg.id);
      if(msg.error||msg.sessionId!==p.sessionId)p.reject(Error('browser command failed'));
      else p.resolve(msg.result);
    });
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('connect timeout')),6000);
      ws.addEventListener('open',()=>{clearTimeout(timer);resolve()},{once:true});
      ws.addEventListener('error',()=>{clearTimeout(timer);reject(Error('connect failed'))},{once:true});
    });
  }
  async call(method,params,sessionId){
    const id=++this.sequence;
    let timer;
    try{
      return await new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(Error('browser timeout')),8000);
        this.pending.set(id,{resolve,reject,sessionId});
        this.ws.send(JSON.stringify({id,method,params,sessionId}));
      });
    }finally{clearTimeout(timer);this.pending.delete(id)}
  }
}

// Executed only in the top document of our own side chat. All input, including
// the user's message, is passed as data, never inserted into JavaScript.
async function sideChat({action,thread,anchor,text,verified,refs=[],card,cards:expected,restoreRefs}){
  if(location.origin!=='https://muse.ai')return {error:'login'};
  const route=location.pathname.match(/^\/thread\/([^/]+)$/)?.[1];
  const reading=['read','stop','openImage','original','closeImage'].includes(action);
  if(!route||thread&&route!==thread||!thread&&!reading&&route!=='new')return {error:'route'};
  const visible=el=>el.getClientRects().length>0;
  const find=selector=>[...document.querySelectorAll(selector)].filter(visible);
  const button=pattern=>find('button[aria-label]').filter(b=>pattern.test(b.getAttribute('aria-label')));
  const boxes=find('textarea[aria-label="Message"],textarea[aria-label="消息"]');
  const logs=find('[role="log"]');
  if(!boxes.length&&button(/^(Log in|Sign in|登录)$/i).length)return {error:'login'};
  if(boxes.length!==1||logs.length!==1)return {wait:true};
  const box=boxes[0],log=logs[0];
  const items=[...log.querySelectorAll('[data-message-item]')];
  const role=e=>e.getAttribute('data-message-role');
  const id=e=>e?.getAttribute('data-message-id');
  const last=items.findLastIndex(e=>role(e)==='user');
  const user=items[last],lastId=id(user);
  const stop=button(/^(Stop|Stop generating|停止|停止生成)$/i);
  const pending=find('[role="dialog"]').some(n=>!['original','closeImage','openImage'].includes(action)||!n.hasAttribute('data-hatch-media-lightbox'))||[...log.querySelectorAll('button')].some(b=>
    visible(b)&&/^(Allow once|Always allow|Approve|Deny|允许一次|始终允许|批准|拒绝)$/i.test(b.innerText.trim()));
  if(pending)return {error:'approval'};
  if(!reading){
    if(thread&&!user)return {wait:true};
    if(thread?lastId!==anchor:items.length!==0)return {error:'changed'};
    if(stop.length)return {error:'busy'};
    if(box.disabled||box.readOnly)return {wait:true};
    const composer=box.parentElement.parentElement.parentElement;
    const remove=button(/^(Remove attachment|移除附件|删除附件)$/i);
    if(action==='ready'||action==='upload'){
      if(box.value||remove.length)return {error:'draft'};
      if(action==='ready')return {ready:true};
      const inputs=composer.querySelectorAll('input[type=file]');
      return inputs.length===1&&inputs[0].multiple?inputs[0]:null;
    }
    if(remove.length!==refs.length)return {wait:true};
    for(const name of refs){
      const img=[...composer.querySelectorAll('img')].find(n=>n.alt===name);
      if(!img?.complete||!img.naturalWidth)return {wait:true};
    }
    if(action==='attached')return {ready:true};
    if(action==='fill'){
      if(box.value)return {error:'draft'};
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,text);
      box.dispatchEvent(new Event('input',{bubbles:true}));
      return {filled:true};
    }
    if(box.value!==text)return {error:'draft'};
    const send=button(/^(Send|发送)$/i);
    if(send.length!==1||send[0].disabled||send[0].getAttribute('aria-disabled')==='true')return {wait:true};
    if(action==='send'){send[0].click();return {clicked:true}}
    return {ready:true};
  }
  if(route==='new'||!user||lastId===anchor)return {wait:true};
  const question=user.querySelector('.hatch-chat-groupable-bubble p');
  if(!question)return {wait:true};
  if(question.textContent.trim()!==text&&question.innerText.trim()!==text)return {error:'changed'};
  if(refs.length){
    const attached=[...user.querySelectorAll('img')].map(n=>n.alt);
    if(!refs.every(name=>attached.includes(name)))return {wait:true};
  }
  const prior=items.slice(0,last).findLast(e=>role(e)==='user');
  if(prior&&id(prior)!==anchor)return {error:'changed'};
  if(restoreRefs){
    // A pending legacy turn did not keep the random names of its uploads.
    // Require its exact predecessor and the expected StarBridge attachment types.
    if(!anchor||!prior)return {wait:true};
    const observed=[...user.querySelectorAll('img')].map(img=>img.alt)
      .filter(name=>/^ref-[a-f0-9]{32}\.(png|jpg|gif|webp)$/.test(name)).map(name=>name.split('.').pop());
    if(JSON.stringify(observed)!==JSON.stringify(restoreRefs))return {wait:true};
  }
  if(action==='stop'){
    if(lastId===verified&&stop.length===1)stop[0].click();
    return {};
  }
  const replies=items.slice(last+1).filter(e=>role(e)==='assistant');
  const bodies=replies.flatMap(e=>[...e.querySelectorAll('[data-hatch-assistant-message-body]')]);
  const streaming=stop.length>0||replies.some(e=>e.querySelector('[data-hatch-markdown-streaming="true"]'));
  const answer=bodies.map(n=>n.innerText.trim()).filter(Boolean).join('\n\n');
  // Only an actual generated-media card after this user echo is eligible.
  // Never interpret links, file paths, avatars or ordinary inline images.
  const media=replies.flatMap(e=>[...e.querySelectorAll('button[data-hatch-thread-media]')].filter(b=>
    /^(Open generated image\b|打开生成的图片|打开生成的图像)/i.test(b.getAttribute('aria-label')||'')));
  // A single assistant message can contain several cards with the same title.
  // Bind the ordered set and each position, never just the parent message ID.
  const cards=media.map((tile,i)=>{
    const owner=id(tile.closest('[data-message-item]'));
    return owner&&JSON.stringify([owner,i,tile.getAttribute('aria-label')]);
  });
  if(cards.some(key=>!key))return {wait:true};
  if(action==='read')return {thread:route,anchor:lastId,streaming,answer:answer.slice(0,120001),cards};
  const tile=media[cards.indexOf(card)];
  if(!tile||lastId!==verified||streaming||JSON.stringify(cards)!==JSON.stringify(expected))return {error:'changed'};
  const dialogs=find('[role="dialog"][data-hatch-media-lightbox]');
  if(action==='closeImage'){
    if(!dialogs.length)return {closed:true};
    if(dialogs.length!==1)return {error:'changed'};
    const close=[...dialogs[0].querySelectorAll('button[aria-label]')].filter(b=>
      visible(b)&&/^(Close\b|关闭)/i.test(b.getAttribute('aria-label')));
    if(close.length!==1)return {error:'original'};
    close[0].click();return {closed:true};
  }
  if(action==='openImage'&&dialogs.length)return {wait:true};
  const thumb=tile.querySelector('img');
  if(tile.getAttribute('aria-busy')==='true'||!thumb?.complete||!thumb.naturalWidth)return {wait:true};
  if(action==='openImage'){tile.click();return {opened:true}}
  if(dialogs.length!==1)return {wait:true};
  const dialog=dialogs[0];
  const selected=dialog.querySelector('button[data-hatch-filmstrip-index][aria-current="true"] img');
  const candidates=dialog.querySelectorAll('[role="group"] img:not([data-hatch-media-loading-preview] img)');
  const img=candidates[0];
  if(candidates.length!==1||!img.complete||!img.naturalWidth)return {wait:true};
  if(!tile.title||img.alt!==tile.title||selected&&selected.src!==thumb.src)return {error:'changed'};
  const src=img.src;
  if(src===thumb.src||img.naturalWidth<=thumb.naturalWidth&&img.naturalHeight<=thumb.naturalHeight)return {wait:true};
  if(!/^blob:https:\/\/muse\.ai\/[a-f0-9-]{36}$/i.test(src))return {error:'original'};
  // The viewer loads the original as a local Blob. Preserve bytes, including
  // the original encoding and metadata. No network URL or canvas fallback.
  const res=await fetch(src,{credentials:'omit',redirect:'error'});
  if(!res.ok)return {error:'original'};
  const blob=await res.blob();
  if(!blob.size||blob.size>16*1024*1024)return {error:'size'};
  await img.decode();
  const base64=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=reject;
    reader.readAsDataURL(blob);
  });
  if(!img.isConnected||img.src!==src||!tile.isConnected||!user.isConnected||
     location.pathname!=='/thread/'+thread||id(user)!==verified)return {error:'changed'};
  return {base64,size:blob.size,width:img.naturalWidth,height:img.naturalHeight,thread,anchor:lastId,card};
}

export class MuseTab {
  connection=new Connection();
  async open(thread){
    if(thread!==undefined&&!isUuid(thread))throw Error('invalid side chat');
    const c=this.connection;
    await c.open();
    const {targetId}=await c.call('Target.createTarget',{url:origin+'/thread/'+(thread??'new'),background:true});
    if(!targetId)throw Error('no tab');
    this.targetId=targetId;
    const {sessionId}=await c.call('Target.attachToTarget',{targetId,flatten:true});
    if(!sessionId)throw Error('no tab session');
    this.sessionId=sessionId;
    // Muse defers UI initialization for hidden tabs. Let only this tab render
    // as focused without activating Chrome or switching the desktop user's tab.
    await c.call('Emulation.setFocusEmulationEnabled',{enabled:true},sessionId);
  }
  async perform(action,data,beforeAction){
    const c=this.connection,sid=this.sessionId;
    if(!sid)throw Error('not connected');
    const {result}=await c.call('Runtime.evaluate',{
      expression:"location.origin==='https://muse.ai' ? document : location.href==='about:blank' ? 'opening' : 'away'",
      objectGroup:'starbridge'
    },sid);
    if(result?.value==='opening')return {wait:true};
    if(!result?.objectId)return {error:'login'};
    try{
      beforeAction?.();
      const upload=action==='upload';
      const r=await c.call('Runtime.callFunctionOn',{
        objectId:result.objectId,functionDeclaration:sideChat.toString(),
        arguments:[{value:{...data,action}}],returnByValue:!upload,awaitPromise:true,objectGroup:'starbridge'
      },sid);
      if(upload){
        if(r.exceptionDetails||r.result?.subtype!=='node'||r.result?.className!=='HTMLInputElement')return {error:'upload'};
        beforeAction?.();
        await c.call('DOM.setFileInputFiles',{objectId:r.result.objectId,files:this.files},sid);
        return {uploaded:true};
      }
      if(r.exceptionDetails||!r.result?.value)throw Error('page unavailable');
      return r.result.value;
    }finally{
      await c.call('Runtime.releaseObjectGroup',{objectGroup:'starbridge'},sid).catch(()=>{});
    }
  }
  async upload(data,images,guard){
    guard();
    const base=path.join(root,'work');
    fs.mkdirSync(base,{recursive:true});
    this.dir=requireDirectory(fs.mkdtempSync(path.join(requireDirectory(base),'muse-refs-')));
    this.files=[];
    for(const [i,bytes] of images.entries()){
      const name=data.refs[i];
      if(!/^ref-[a-f0-9]{32}\.(png|jpg|webp|gif)$/.test(name))throw Error('invalid reference');
      const file=path.join(this.dir,name);
      fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});this.files.push(file);
    }
    return this.perform('upload',data,guard);
  }
  async close(){
    const c=this.connection;
    if(this.targetId)await c.call('Target.closeTarget',{targetId:this.targetId}).catch(()=>{});
    c.ws?.close();
    if(this.dir){
      requireDirectory(this.dir);
      for(const file of this.files)fs.rmSync(file,{force:true});
      fs.rmdirSync(this.dir);
    }
  }
}
