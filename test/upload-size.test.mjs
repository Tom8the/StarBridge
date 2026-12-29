import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {root} from '../env.mjs';
import {unpack,storeFiles,readAttachment,prepareFiles,discardUploads} from '../uploads.mjs';
const type='multipart/form-data; boundary=starbridge-test';
async function* parts(size){
  yield Buffer.from('--starbridge-test\r\nContent-Disposition: form-data; name="payload"\r\n\r\n{}\r\n--starbridge-test\r\nContent-Disposition: form-data; name="files"; filename="大文件.txt"\r\nContent-Type: text/plain\r\n\r\n');
  const block=Buffer.alloc(1024**2,65);
  for(let left=size-4;left>0;left-=block.length)yield block.subarray(0,Math.min(left,block.length));
  yield Buffer.from('END!\r\n--starbridge-test--\r\n');
}
test('流式上传、保存、分段读取和超限清理',{timeout:240000},async t=>{
 const size=process.env.STARBRIDGE_GIB==='1'?1024**3:17*1024**2;
 const dir=fs.mkdtempSync(path.join(root,'work','size-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const {files}=await unpack(parts(size),type);t.after(()=>discardUploads(files));
 assert.equal(files[0].size,size);
 assert.ok(files[0].bytes.length<=1024);
 const attachments=storeFiles(dir,files),[f]=attachments;
 assert.equal(f.name,'大文件.txt');
 assert.equal(f.size,size);
 assert.equal(f.length,size);
 const job={dir,attachments,cancel:new AbortController(),s:{messages:[{attachments}]}};
 assert.equal((await prepareFiles(job))[0].content.length,36000);
 assert.equal(readAttachment(job,{id:f.id,offset:size-4}).content,'END!');
 if(size===1024**3)await assert.rejects(unpack(parts(size+1),type),/1 GiB/);
});
test('中断上传不会返回部分附件',async()=>{
 async function* interrupted(){for await(const chunk of parts(65536)){yield chunk;throw Error('cancel')}}
 await assert.rejects(unpack(interrupted(),type));
});
