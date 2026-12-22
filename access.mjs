import fs from 'node:fs';
import path from 'node:path';
import {digest,uid,read,save,now,runtime,playground,validId} from './env.mjs';
import {space} from './spaces.mjs';

export const TTL=30*86400000;
export function access(base=runtime,lab=playground) {
  const accountsDir=path.join(base,'accounts');
  fs.mkdirSync(accountsDir,{recursive:true});
  const accountFile=id=>{
    if(!validId(id))throw Error('账号无效');
    return path.join(accountsDir,id+'.json');
  };
  function accounts(){
    return fs.readdirSync(accountsDir).filter(f=>/^[a-f0-9]{32}\.json$/.test(f))
      .map(f=>read(path.join(accountsDir,f))).sort((a,b)=>b.created-a.created);
  }
  function createAccount(name){
    const id=uid();
    space(id,lab,true);
    save(accountFile(id),{id,name,created:now()});
    return id;
  }
  function resolve(id){
    if(read(accountFile(id)).id!==id)throw Error('账号无效');
    return space(id,lab);
  }
  const file=(type,id)=>{
    if(!/^[0-9a-f]{64}$/.test(id)||!['pending','devices'].includes(type))throw Error('无效设备');
    return path.join(base,type,id+'.json');
  };
  function get(type,id){
    const name=file(type,id);
    let data;
    try{data=read(name)}catch(e){if(e.code==='ENOENT')return;throw e}
    if(data.id!==id)return;
    if(data.expires<=now()){fs.rmSync(name,{force:true});return}
    return data;
  }
  function list(type){
    return fs.readdirSync(path.join(base,type)).filter(n=>/^[0-9a-f]{64}\.json$/.test(n))
      .map(n=>get(type,n.slice(0,64))).filter(Boolean).sort((a,b)=>b.created-a.created);
  }
  function request(ip,name,kind='browser') {
    const token=uid()+uid(),id=digest(token);
    const item={id,ip,name,kind,created:now(),expires:now()+300000};
    save(file('pending',id),item);
    return {token,item};
  }
  function claimPending(id){
    if(!get('pending',id))return false;
    try{fs.unlinkSync(file('pending',id));return true}
    catch(e){if(e.code==='ENOENT')return false;throw e}
  }
  function approve(id,existing){
    const p=get('pending',id);
    if(!p) throw Error('配对请求已失效');
    if(existing!==undefined)resolve(existing);
    // Claim the pending request before granting access. Never infer identity from name or IP.
    if(!claimPending(id))throw Error('配对请求已失效');
    const account=existing??createAccount(p.name);
    save(file('devices',id),{...p,account,created:now(),expires:now()+TTL});
    return account;
  }
  function migrate(){
    for(const d of list('devices')){
      if(Object.hasOwn(d,'account'))continue;
      save(file('devices',d.id),{...d,account:createAccount(d.name)});
    }
  }
  function revoke(id){fs.rmSync(file('devices',id),{force:true})}
  return {request,get,list,approve,decline:claimPending,revoke,migrate,accounts,resolve};
}
