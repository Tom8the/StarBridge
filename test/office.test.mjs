import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root} from '../env.mjs';
import {documentKind,documentExtensions,readerKinds} from '../office.mjs';
import {exportDocuments} from '../runner.mjs';
import {unpack,storeFiles,prepareFiles,readAttachment,uploadedBytes} from '../uploads.mjs';

const ole=Buffer.from('d0cf11e0a1b11ae1','hex'),zip=Buffer.from('504b0304','hex');
test('Office 扩展名、容器签名、旧版模板和宏文件均有匹配的读取器',()=>{
  for(const ext of documentExtensions){
    const header=ext==='pdf'?Buffer.from('%PDF-'):ext==='rtf'?Buffer.from('{\\rtf1'):
      ['doc','dot','xls','xlt','xla','ppt','pps','pot'].includes(ext)?ole:zip;
    assert.ok(readerKinds.includes(documentKind(ext,header)),ext);
    assert.throws(()=>documentKind(ext,Buffer.from('invalid')),/后缀/);
  }
  assert.equal(documentKind('docm',zip),'docx');
  assert.equal(documentKind('xlsm',zip),'xlsx');
  assert.equal(documentKind('ppsm',zip),'pptx');
  assert.equal(documentKind('doc',Buffer.from('{\\rtf1 ')),'rtf');
  assert.equal(documentKind('xls',Buffer.from('<html>')),'office-html');
  assert.throws(()=>documentKind('docx',ole),/加密/);
  assert.equal(documentKind('exe',ole),null);
});

test('真实新旧 Word、Excel、PowerPoint 混合上传，断网提取中文并保留原件',{
  skip:process.env.STARBRIDGE_DOCKER!=='1',timeout:300000
},async t=>{
  const dir=fs.mkdtempSync(path.join(root,'work','office-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const modern=await exportDocuments([
    'from docx import Document',
    'from openpyxl import Workbook',
    'from pptx import Presentation',
    'd=Document();d.add_paragraph("合同编号9281");d.save("out/doc.docx")',
    'w=Workbook();w.active["A1"]="销量9281";w.save("out/xls.xlsx")',
    'p=Presentation();p.slides.add_slide(p.slide_layouts[0]).shapes.title.text="季度9281";p.save("out/ppt.pptx")'
  ].join('\n'),[]);
  // Generate actual Office 97-2003 binaries from synthetic files, without host mounts.
  const script=`import base64,json,sys,subprocess,pathlib
out=[]
for name,raw in json.load(sys.stdin):
    source=pathlib.Path('/tmp') / name
    source.write_bytes(base64.b64decode(raw))
    ext=source.stem
    subprocess.run(['soffice','--headless','-env:UserInstallation=file:///tmp/profile','--convert-to',ext,'--outdir','/tmp',str(source)],check=True,stdout=sys.stderr)
    out.append([ext+'.'+ext,base64.b64encode(source.with_suffix('.'+ext).read_bytes()).decode()])
print(json.dumps(out))`;
  const result=spawnSync('docker',['run','--rm','-i','--pull=never','--network','none','--read-only','--cap-drop','ALL',
    '--security-opt','no-new-privileges','--memory','1024m','--pids-limit','64','--user','1000:1000',
    '--tmpfs','/tmp:rw,nosuid,nodev,size=256m,mode=1777','-e','HOME=/tmp','starbridge-docs:1',
    'timeout','90','python','-I','-c',script],{windowsHide:true,input:JSON.stringify(modern),encoding:'utf8',timeout:105000});
  assert.equal(result.status,0,result.stderr);
  const samples=[...modern,...JSON.parse(result.stdout),['表格.csv',Buffer.from('\ufeff数据9281','utf16le').toString('base64')],
    ['网页表格.xls',Buffer.from('<html><table><tr><td>金额9281</td></tr></table></html>').toString('base64')]];
  const chunks=[Buffer.from('--office\r\nContent-Disposition: form-data; name="payload"\r\n\r\n{}\r\n')];
  for(const [name,content] of samples){
    chunks.push(Buffer.from('--office\r\nContent-Disposition: form-data; name="files"; filename="测试'+name.toUpperCase()+'"\r\nContent-Type: application/octet-stream\r\n\r\n'),
      Buffer.from(content,'base64'),Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from('--office--\r\n'));
  const {files}=await unpack(Buffer.concat(chunks),'multipart/form-data; boundary=office');
  const attachments=storeFiles(dir,files);
  const job={dir,attachments,cancel:new AbortController(),s:{messages:[{attachments}]}};
  const parts=await prepareFiles(job);
  assert.equal(parts.length,8);
  for(const [i,f] of attachments.entries()){
    assert.match(parts[i].content,/(合同编号|销量|季度|数据|金额)9281/,f.name);
    assert.match(readAttachment(job,{id:f.id,offset:1}).content,/9281/);
    assert.deepEqual(uploadedBytes(dir,f),Buffer.from(samples[i][1],'base64'));
  }
});


test('大 Word 跳过媒体并流式读取超 64 MiB 正文，拦截 DTD',{
  skip:process.env.STARBRIDGE_DOCKER!=='1',timeout:240000
},async t=>{
  const dir=fs.mkdtempSync(path.join(root,'work','word-stream-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const fixture=String.raw`
import zipfile
with zipfile.ZipFile('large.docx','w') as z:
    with z.open('word/media/large.bin','w') as media:
        for _ in range(66):
            media.write(b'x'*1024**2)
    for i in range(4100):
        z.writestr('word/media/%s.bin'%i,b'x')
    doc=zipfile.ZipInfo('word/document.xml')
    doc.compress_type=zipfile.ZIP_DEFLATED
    with z.open(doc,'w') as xml:
        xml.write(b'<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>BEGIN</w:t></w:r></w:p>')
        for _ in range(66):
            xml.write(b' '*1024**2)
        xml.write(b'<w:p><w:r><w:t>END</w:t></w:r></w:p></w:body></w:document>')
    z.writestr('word/header1.xml','<p><t>HEADER</t></p>')
with zipfile.ZipFile('unsafe.docx','w') as z:
    z.writestr('word/document.xml','<!DOCTYPE p [<!ENTITY example "unsafe">]><p><t>&example;</t></p>'.encode('utf-16'))
`;
  const result=spawnSync('python',['-c',fixture],{cwd:dir,windowsHide:true,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  async function* form(){
    yield Buffer.from('--office\r\nContent-Disposition: form-data; name="payload"\r\n\r\n{}\r\n--office\r\nContent-Disposition: form-data; name="files"; filename="大文档.docx"\r\n\r\n');
    yield* fs.createReadStream(path.join(dir,'large.docx'));
    yield Buffer.from('\r\n--office--\r\n');
  }
  const {files}=await unpack(form(),'multipart/form-data; boundary=office');
  const attachments=storeFiles(dir,files);
  assert.ok(attachments[0].size>64*1024**2);
  const job={dir,attachments,cancel:new AbortController(),s:{messages:[{attachments}]}};
  assert.equal((await prepareFiles(job))[0].content,'BEGIN\nEND\nHEADER\n');
  assert.equal(readAttachment(job,{id:attachments[0].id,offset:6}).content,'END\nHEADER\n');
  job.attachments=storeFiles(dir,[{name:'unsafe.docx',bytes:fs.readFileSync(path.join(dir,'unsafe.docx'))}]);
  await assert.rejects(prepareFiles(job),/XML 文档类型/);
});
