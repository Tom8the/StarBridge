import fs from 'node:fs';
import path from 'node:path';
import {playground,validId} from './env.mjs';

export function requireDirectory(dir){
  const st=fs.lstatSync(dir);
  if(!st.isDirectory()||st.isSymbolicLink()||fs.realpathSync.native(dir).toLowerCase()!==dir.toLowerCase())
    throw Error('工作区路径无效');
  return dir;
}

// No client parameter can change the workspace root, including the legacy project whitelist.
export function space(id,base=playground,create=false){
  if(!validId(id))throw Error('账号无效');
  const parent=path.dirname(base);
  requireDirectory(parent);
  requireDirectory(base);
  const dir=path.join(base,id);
  if(create)fs.mkdirSync(dir);
  return requireDirectory(dir);
}
