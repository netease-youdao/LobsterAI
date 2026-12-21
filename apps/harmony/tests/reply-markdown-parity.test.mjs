import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import test from 'node:test';

const chat = new URL('../entry/src/main/resources/rawfile/chat/', import.meta.url);
const context = createContext({document:{querySelector:()=>({addEventListener(){}})}});
context.Prism = runInNewContext(readFileSync(new URL('prism-reader.min.js',chat),'utf8')+';Prism');
context.window = context;
for (const name of ['markdown-it.min.js','katex.min.js','code-tokens.js','markdown-extensions.js','reply.js']) {
  runInContext(readFileSync(new URL(name,chat),'utf8'),context);
}
function render(source, fileNames = []) {
  context.source = source;
  context.fileNames = fileNames;
  return runInContext('md.render(source,{fileNames})',context);
}

test('Android disclosures parse inline, nested and boolean-open forms and flatten titles',()=>{
  const html = render('before<details title="open" onclick="bad()"><summary style="color:red">**Title** &amp; `code`</summary>'+
    '<details open="false"><summary>Inner</summary>**body**</details></details>after');
  assert.match(html,/<p>before<\/p>/);
  assert.match(html,/<details><summary>Title &amp; code<\/summary><details open><summary>Inner<\/summary>/);
  assert.match(html,/<strong>body<\/strong>/);
  assert.match(html,/<p>after<\/p>/);
  assert.doesNotMatch(html,/onclick|color:red/);
});

test('disclosures do not consume incomplete streaming content, comments, indented or fenced code',()=>{
  for (const source of ['<details><summary>Title</summary>streaming body',
    '<!-- <details><summary>hidden</summary></details> -->',
    '    <details>example</details>',
    '`<details>example</details>`',
    '> ~~~html\n> <details>example</details>\n> ~~~',
    '- ~~~html\n  <details>example</details>\n  ~~~']) {
    assert.doesNotMatch(render(source), /<details(?: open)?>/);
  }
  const html = render('~~~html\n<details>example</details>\n~~~~\n<details open>body</details>');
  assert.equal(html.match(/<details(?: open)?>/g).length,1);
  assert.match(html,/<summary>详细内容<\/summary>/);
  assert.equal(render('<details>'.repeat(20)+'body'+'</details>'.repeat(20)).match(/<details>/g).length,16);
});

test('fence language omits metadata and disclosures keep table reader source offsets',()=>{
  const table = '| A | B |\n|---|---|\n| **左** | 右 |';
  const html = render('before\n<details title="a > b"><summary>Title</summary>\n~~~python linenums\nprint(1)\n~~~\n\n'+table+'\n</details>');
  assert.match(html,/<span>python<\/span>/);
  assert.ok(html.includes('data-markdown="'+table+'"'));
  assert.doesNotMatch(html,/<span>python linenums/);
});

test('local and external links use Android routing with unique decoded filenames only',()=>{
  const source = '[local](sandbox:/dir/%E6%8A%A5%E5%91%8A.pdf) [desktop](http://localhost:3000) [web](https://example.test) [blocked](ftp://example.test) [fragment](#id)';
  const html = render(source,['报告.pdf']);
  assert.match(html,/class="attachment ready"/);
  assert.match(html,/class="attachment computer"/);
  assert.match(html,/data-destination="https:\/\/example.test"/);
  assert.doesNotMatch(html,/data-destination="(?:ftp:|#)/);
  assert.match(html,/<span>blocked<\/span>/);
  assert.match(render(source,['报告.pdf','报告.pdf']),/class="attachment file"/);
});

test('prices stay literal in the grid and a genuine inline expression still renders',()=>{
  const source = '| 产品 | 入门 | 团队 |\n|---|---|---|\n| Notion | 年付 $10 / 席 / 月，月付 $12 | 年付$20，月付$24 |\n| 公式 | $2x+1$ | $0 |';
  const html = render(source).split('<tbody>')[1];
  assert.match(html,/<td>年付 \$10 \/ 席 \/ 月，月付 \$12<\/td>/);
  assert.match(html,/<td>年付\$20，月付\$24<\/td>/);
  assert.equal(html.match(/class="katex"/g).length,1);
  assert.match(html,/<td>\$0<\/td>/);
});

test('table layout conserves fitting pixels, distributes surplus and scrolls wide minimums',()=>{
  const widths = (preferred,available,minimum)=>Array.from(runInContext('tableWidths('+[preferred,available,minimum].map(v=>JSON.stringify(v)).join(',')+')',context));
  assert.deepEqual(widths([100,100,100],320,[60,60,60]),[107,107,106]);
  assert.deepEqual(widths([200,140],240,[60,80]),[130,110]);
  assert.deepEqual(widths([150,180,180],300,[116,102,102]),[116,102,102]);
});
