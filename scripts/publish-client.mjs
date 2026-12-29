import fs from 'node:fs';
import {files,hash,newer} from '../client/update.mjs';

const root=new URL('../dist/StarBridgeClient/',import.meta.url);
const version=fs.readFileSync(new URL('version.txt',root),'utf8').trim();
if(!newer(version,'0.0.0'))throw Error('Invalid client version');
const payload=JSON.stringify({version,files:Object.fromEntries(files.map(name=>
  [name,fs.readFileSync(new URL('app-'+version+'/'+name,root),'utf8')]))});
if(Buffer.byteLength(payload)>4*1024*1024)throw Error('Client package too large');
for(const [name,data] of [['package',payload],['manifest',JSON.stringify({version,sha256:hash(payload)})]]){
  const file=new URL('../outputs/client-'+name+'.json',import.meta.url);
  const temp=new URL(file.href+'.tmp');
  fs.writeFileSync(temp,data);
  fs.renameSync(temp,file);
}
