import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

export const home=process.env.STARBRIDGE_HOME||path.join(process.env.LOCALAPPDATA||path.join(os.homedir(),'.config'),'StarBridgeClient');
const valid=cookie=>/^__Host-starbridge=[a-f0-9]{64}$/.test(cookie);
function read(file){
  try{return fs.readFileSync(file,'utf8').trim()}
  catch(e){if(e.code!=='ENOENT')throw e}
}
export function clientSession(cert,dir=home){
  const key=createHash('sha256').update(cert.raw).digest('hex');
  const shared=path.join(dir,key+'.web-session'),legacy=path.join(dir,key+'.session');
  function save(cookie){
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const tmp=shared+'.'+randomUUID()+'.tmp';
    fs.writeFileSync(tmp,cookie,{flag:'wx',mode:0o600});
    try{fs.renameSync(tmp,shared)}
    finally{fs.rmSync(tmp,{force:true})}
  }
  return {
    alias:'sbl_'+key.slice(0,16),
    forMcp(){
      // An empty web slot records logout. Never fall back to a different account.
      const cookie=read(shared)??read(legacy);
      return valid(cookie)?cookie:'';
    },
    clear(cookie){
      if(valid(cookie)&&read(shared)===cookie)save('');
    },
    async bind(cookie,check){
      if(!valid(cookie))return false;
      const previous=read(shared);
      if(previous===cookie)return true;
      // Another browser profile must not switch the MCP account on every status poll.
      if(previous){
        if(!valid(previous)||await check(previous)!=='none'||read(shared)!==previous)return false;
      }
      save(cookie);
      return true;
    }
  };
}
