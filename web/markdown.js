const replyMarkdown=globalThis.markdownit({html:false,breaks:true,linkify:true}).disable('image');
replyMarkdown.validateLink=url=>/^https?:\/\//i.test(url);
replyMarkdown.renderer.rules.link_open=(tokens,i,options,env,renderer)=>{
 const token=tokens[i];
 token.attrSet('target','_blank');
 token.attrSet('rel','noopener noreferrer');
 return renderer.renderToken(tokens,i,options);
};
// The page CSP disallows inline styles, including markdown-it's column alignment.
for(const rule of ['th_open','td_open']){
 replyMarkdown.renderer.rules[rule]=(tokens,i,options,env,renderer)=>{
   const token=tokens[i],align=token.attrGet('style')?.split(':')[1];
   token.attrs=['left','right','center'].includes(align)?[['class','align-'+align]]:null;
   return renderer.renderToken(tokens,i,options);
 };
}

function format(n,text){
 try{
   n.innerHTML=replyMarkdown.render(text);
   for(const block of n.querySelectorAll('table,pre')){
     const table=block.tagName==='TABLE';
     const frame=el('div','reply-block'),bar=el('div','reply-bar');
     const lang=block.firstElementChild?.className.match(/language-([^ ]+)/)?.[1];
     const copy=el('button','',table?'复制表格':'复制代码');
     copy.type='button';
     copy.onclick=async()=>{
       const value=table?Array.from(block.rows,row=>Array.from(row.cells,
         cell=>cell.innerText.replace(/[\t\r\n]+/g,' ')).join('\t')).join('\n'):block.textContent;
       try{await navigator.clipboard.writeText(value);toast('已复制')}
       catch{toast('请选中内容后手动复制')}
     };
     bar.append(el('span','',table?'表格':lang||'代码'),copy);
     const scroll=el('div','reply-scroll');
     scroll.tabIndex=0;
     scroll.setAttribute('aria-label',table?'表格内容':'代码内容');
     block.replaceWith(frame);
     scroll.append(block);
     frame.append(bar,scroll);
   }
 }catch{
   n.replaceChildren(el('div','reply-plain',text));
 }
}
