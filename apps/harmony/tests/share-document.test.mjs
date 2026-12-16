import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=name=>readFileSync(new URL('../entry/src/main/resources/rawfile/'+name,import.meta.url),'utf8');
function renderer() {
  const env={document:{}};
  env.window=env;
  for(const file of ['chat/markdown-it.min.js','chat/katex.min.js','chat/markdown-extensions.js',
    'conversation-share/math-layout.js','conversation-share/render.js']){
    runInNewContext(source(file),env);
  }
  return env;
}

test('sharing protects fenced math, lays out inline and display KaTeX, and escapes invalid formulas',()=>{
  const env=renderer();
  const html=runInNewContext('markdown.render(input)',Object.assign(env,{input:
    '$x$ and $$x^2+y^2$$\n\n`$code$`\n\n$\\unknown{<img>}$'}));
  assert.match(html,/class="math-source math-display"/);
  assert.match(html,/class="math-source math-inline"/);
  assert.match(html,/katex-mathml/);
  assert.match(html,/class="math-fallback math-inline"/);
  assert.match(html,/&lt;img&gt;/);
  assert.doesNotMatch(html,/<img>/);
  assert.match(html,/<code>\$code\$<\/code>/);
});

test('wide share tables keep the row label and every value exactly once',()=>{
  const env=renderer();
  for(const count of [4,5,7,8,13]){
    let groups;
    const table={rows:['header','data'].map(label=>({cells:Array.from({length:count},(_,i)=>({cloneNode:()=>label+i}))})),
      replaceWith:result=>{groups=result}};
    // Array append here models the DOM fragment and row append methods.
    env.document.createDocumentFragment=()=>Object.assign([],{append(node){this.push(node)}});
    env.document.createElement=()=>({rows:[],insertRow(){const row=[];row.append=value=>row.push(value);this.rows.push(row);return row;}});
    env.splitShareTable(table);
    if(count<=4){assert.equal(groups,undefined);continue;}
    for(const [i,label] of ['header','data'].entries()){
      assert.ok(groups.every(g=>g.rows[i][0]===label+'0' && g.rows[i].length<=4));
      assert.deepEqual(groups.flatMap(g=>g.rows[i].slice(1)),Array.from({length:count-1},(_,j)=>label+(j+1)));
    }
  }
});
