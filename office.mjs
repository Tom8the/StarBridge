// Recognize the container before handing a document to the offline reader.
// XML templates and macro-enabled documents use the same text parts as OOXML.
const xml={
  docx:['docx','docm','dotx','dotm'],
  xlsx:['xlsx','xlsm','xltx','xltm','xlam'],
  pptx:['pptx','pptm','potx','potm','ppsx','ppsm','sldx','sldm']
};
const binary={doc:['doc','dot'],xls:['xls','xlt','xla'],ppt:['ppt','pot','pps']};
const zipped=['xlsb','odt','ott','ods','ots','odp','otp','vsdx','vsdm','vstx','vstm'];
const extended=['pdf','rtf',...zipped];
export const documentExtensions=[...extended,...Object.values(xml).flat(),...Object.values(binary).flat()];
export const readerKinds=['office-html','office-csv',...extended,...Object.keys(xml),...Object.keys(binary)];
const ole=Buffer.from('d0cf11e0a1b11ae1','hex');
export function documentKind(ext,bytes){
  if(!documentExtensions.includes(ext))return null;
  const zip=bytes.length>=4&&bytes.readUInt32BE(0)===0x504b0304;
  const compound=bytes.subarray(0,8).equals(ole);
  const rtf=bytes.toString('latin1',0,6)==='{\\rtf1';
  if(ext==='pdf'&&bytes.subarray(0,1024).includes('%PDF-'))return 'pdf';
  if(rtf&&['rtf','doc','dot'].includes(ext))return 'rtf';
  for(const [kind,list] of Object.entries(binary)){
    if(!list.includes(ext))continue;
    if(compound)return kind;
    if(/^(?:<!doctype html|<html[\s>]|<table[\s>])/i.test(bytes.toString('utf8',0,512).trimStart()))return 'office-html';
    if(zip)return kind+'x';
  }
  if(zip){
    if(zipped.includes(ext))return ext;
    for(const [kind,list] of Object.entries(xml))if(list.includes(ext))return kind;
  }
  if(compound&&ext!=='pdf')throw Object.assign(Error('文档可能已加密或后缀错误，请解密后另存为正确格式。'),{status:400});
  throw Object.assign(Error('文档格式与后缀不符，请用 Office 另存为对应格式。'),{status:400});
}
