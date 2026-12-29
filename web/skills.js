// Drafts only hold local IDs. Load the selected revision again just before sending.
const skillDrafts=new Map();
function paintSkills(visible){
  const chosen=skillDrafts.get(selected);
  $('skills').hidden=!visible;
  $('skills').disabled=loading;
  $('skills').setAttribute('aria-pressed',String(!!chosen));
  $('skillChoice').hidden=!visible||!chosen;
  $('skillChoice').textContent=visible&&chosen?'本轮技能 · '+chosen.name+'　×':'';
}
function initSkills(){
  const dialog=$('skillDialog'),rows=$('skillRows'),review=$('skillReview'),library=$('skillLibrary');
  let vault,pending,revision=0;
  function error(message=''){
    $('skillError').hidden=!message;
    $('skillError').textContent=message;
  }
  function resetReview(){
    pending=null;
    $('skillContent').textContent=$('skillName').value='';
    review.hidden=true;library.hidden=false;error();
  }
  function forget(id){
    for(const [session,item] of skillDrafts)if(item.id===id)skillDrafts.delete(session);
    paintProvider();
  }
  function show(){
    rows.replaceChildren();
    const query=$('skillQuery').value.trim().toLowerCase();
    $('skillSearch').hidden=!vault?.entries.length;
    if(!vault)return;
    for(const item of vault.entries){
      if(![item.name,item.description].join(' ').toLowerCase().includes(query))continue;
      const row=el('div','context-row'),details=el('details'),summary=el('summary','',item.name);
      const chosen=skillDrafts.get(selected)?.id===item.id;
      const use=el('button','',chosen?'取消选择':'本轮使用'),remove=el('button','skillDelete','删除');
      details.append(summary,el('p','',item.description),el('pre','',item.content));
      use.onclick=()=>{
        if(chosen)skillDrafts.delete(selected);
        else skillDrafts.set(selected,{id:item.id,name:item.name});
        dialog.close();paintProvider();$('text').focus();
      };
      remove.onclick=async()=>{
        if(!confirm('从本机删除技能「'+item.name+'」？'))return;
        try{await vault.remove(item.name);forget(item.id);await reload()}
        catch(e){error(e.message)}
      };
      row.append(details,use,remove);rows.append(row);
    }
    if(!rows.children.length)rows.append(el('p','skillEmpty',query?'没有匹配的技能':'还没有技能。导入后，点击「本轮使用」即可调用。'));
  }
  async function reload(){
    const rev=++revision;
    resetReview();vault=null;show();
    try{
      const next=await localSkills(info,localStorage);
      if(rev!==revision||!dialog.open)return;
      vault=next;show();
    }catch(e){error(e.message)}
  }
  $('skills').onclick=()=>{
    if(loading||isMuse())return;
    $('skillQuery').value='';dialog.showModal();reload();
  };
  $('skillChoice').onclick=()=>{if(!loading){skillDrafts.delete(selected);paintProvider()}};
  $('skillClose').onclick=()=>dialog.close();
  dialog.onclose=()=>{revision++;vault=null;rows.replaceChildren();resetReview()};
  $('skillQuery').oninput=show;
  $('skillImport').onclick=()=>$('skillFile').click();
  $('skillFile').onchange=async()=>{
    const file=$('skillFile').files[0],rev=revision;
    $('skillFile').value='';
    if(!file||!vault)return;
    try{
      if(file.size>49152)throw Error('技能文件最大 48 KiB。');
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(!dialog.open||rev!==revision)return;
      pending=parseSkill(bytes,file.name);
      error();library.hidden=true;review.hidden=false;
      $('skillContent').textContent=pending.content;
      $('skillName').value=pending.name;$('skillName').focus();
    }catch(e){error(e.message)}
  };
  $('skillBack').onclick=resetReview;
  $('skillSave').onclick=async()=>{
    if(!pending||!vault)return;
    const name=$('skillName').value.trim(),old=vault.find(name);
    if(old&&!confirm('替换本机的同名技能「'+name+'」？'))return;
    $('skillSave').disabled=true;
    try{
      await vault.put({...pending,name},!!old);
      if(old)forget(old.id);
      $('skillQuery').value='';
      await reload();
    }catch(e){error(e.message)}
    finally{$('skillSave').disabled=false}
  };
}
