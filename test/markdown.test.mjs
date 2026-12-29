import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const context=vm.createContext({});
const bundle=new URL('./browser/markdown-it.umd.min.js',import.meta.resolve('markdown-it'));
vm.runInContext(fs.readFileSync(bundle,'utf8'),context);
const render=vm.runInContext(fs.readFileSync(new URL('../web/markdown.js',import.meta.url),'utf8')+'\ntext=>replyMarkdown.render(text)',context);
test('reply tables retain alignment, escaped pipes and emphasis',()=>{
 const html=render('| 项目 | 价格 |\n| :---: | ---: |\n| **A\\|B** | 12 |');
 assert.match(html,/<th class="align-center">项目/);
 assert.match(html,/<td class="align-right">12/);
 assert.match(html,/<strong>A\|B<\/strong>/);
 assert.doesNotMatch(html,/style=/);
});
test('reply blocks and unfinished streaming code',()=>{
 const html=render('## 结果\n\n> 引用\n\n1. 第一项\n\n~~~js\n<a>');
 for(const token of ['<h2>','<blockquote>','<ol>','<pre><code','&lt;a&gt;'])assert.ok(html.includes(token));
});
test('reply HTML, images and local links stay inert',()=>{
 const html=render('<svg onload=alert(1)> ![x](https://example.org/a) [x](/api/status) [y](javascript:alert(1)) [z](file:///a) [网站](https://example.org)');
 assert.doesNotMatch(html,/<svg|<img|href="(?!https:\/\/example.org)/);
 assert.match(html,/rel="noopener noreferrer"/);
});
