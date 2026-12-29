// Shared by the browser and the local MCP client. No network or filesystem access.
export function parseSkill(bytes,filename){
  if(!/\.(md|markdown|txt)$/i.test(filename)||bytes.length>49152)throw Error('请选择 48 KiB 以内的 Markdown 或 TXT 技能。');
  let content;
  try{content=new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim()}
  catch{throw Error('请将技能另存为 UTF-8 文本。')}
  if(!content||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(content))throw Error('技能为空或包含非文本内容。');
  const header=content.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  const body=content.slice(header?.[0].length??0).trim();
  if(!body)throw Error('请在技能说明下方写入操作步骤。');
  const field=key=>header?.[1].match(new RegExp('^'+key+':[ \\t]*(.+)$','mi'))?.[1].trim().replace(/^(['"])(.*)\1$/,'$2');
  const name=field('name')||body.match(/^#\s+(.+)$/m)?.[1].trim()||filename.replace(/\.[^.]+$/,'');
  const description=field('description')||body.split(/\r?\n/).find(s=>s.trim()&&!s.startsWith('#'))||'';
  return {name:name.slice(0,80),description:description.slice(0,200),content};
}

export async function localSkills(binding,storage){
  if(!/^[0-9a-f]{64}$/.test(binding?.skillKey)||!/^[0-9a-f]{64}$/.test(binding?.skillScope))
    throw Error('本次配对不可用，请刷新后重试。');
  const slot='starbridge.skills.v1.'+binding.skillScope;
  const raw=Uint8Array.from(binding.skillKey.match(/../g),x=>parseInt(x,16));
  const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
  const data=storage.getItem(slot);
  let entries=[];
  if(data!==null){
    try{
      const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
      const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.slice(12));
      entries=JSON.parse(new TextDecoder().decode(plain));
      if(!Array.isArray(entries))throw Error();
    }catch{throw Error('本机技能库无法读取，请检查浏览器数据或重新导入备份。')}
  }
  async function save(list){
    const plain=new TextEncoder().encode(JSON.stringify(list));
    if(plain.length>2*1024*1024)throw Error('本机技能库最多 2 MiB，请先移除不用的技能。');
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,plain));
    let binary=String.fromCharCode(...iv);
    for(let i=0;i<cipher.length;i+=8192)binary+=String.fromCharCode(...cipher.subarray(i,i+8192));
    if(data!==storage.getItem(slot))throw Error('其他窗口已更新技能，请重新打开技能列表。');
    try{
      if(list.length)storage.setItem(slot,btoa(binary));
      else storage.removeItem(slot);
    }catch{throw Error('保存失败，请检查本机存储权限和剩余空间。')}
  }
  const find=name=>entries.find(v=>v.name===name);
  return {
    entries,find,
    async put(item,overwrite=false){
      if(!item.name.trim()||item.name.length>80||/[\x00-\x1f]/.test(item.name))throw Error('请填写 1 至 80 字的技能名称。');
      if(find(item.name)&&!overwrite)throw Error('已有同名技能，请换名或确认替换。');
      await save([{...item,id:crypto.randomUUID()},...entries.filter(v=>v.name!==item.name)]);
    },
    async remove(name){
      if(!find(name))throw Error('未找到此技能。');
      await save(entries.filter(v=>v.name!==name));
    },
    invocation(id){
      const entry=entries.find(v=>v.id===id);
      if(!entry)throw Error('所选技能已删除或更新，请重新选择。');
      return {scope:binding.skillScope,content:entry.content};
    }
  };
}
