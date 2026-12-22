import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
export const root = path.dirname(fileURLToPath(import.meta.url));
export const runtime = path.join(root, 'runtime');
export const configFile = path.join(root,'local.json');
export const uid = () => randomBytes(16).toString('hex');
export const digest = text => createHash('sha256').update(text).digest('hex');
export const read = file => JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
export function save(file, data) {
  const tmp = file + '.' + uid() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp,file);
}
export const playground=path.join(root,'workspaces','playground');
export const validId=s=>typeof s==='string'&&/^[0-9a-f]{32}$/.test(s);
export const now=()=>Date.now();
export const mask = s=>String(s??'')
  .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{15,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g,'[已隐藏]')
  .replace(/((?:authorization|password|cookie|api[_-]?key|access[_-]?token|refresh[_-]?token|secret)["']?\s*[:=]\s*)[^\r\n]+/gi,'$1[已隐藏]')
  .replace(/\bBearer\s+[\w.-]+/gi,'Bearer [已隐藏]');
