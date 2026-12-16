import test from 'node:test';
import assert from 'node:assert/strict';
import { callDetail, displayMessageBlocks, blockContentKey, timelineParts, toolFileDiff, toolDiffHeight } from '../entry/src/main/ets/model/ToolCalls.ts';

const call = (toolName, value) => ({
  active:false, input:{type:'tool_input',toolName,text:typeof value==='string' ? value : JSON.stringify(value)}
});
const edit = (oldText, newText) => toolFileDiff(call('Edit',{oldText,newText}));
const stats = diff => diff && [diff.added,diff.removed];

test('Edit and MultiEdit batches retain their order, empty sides and full path', () => {
  const payload = {path:'/tmp/resume.html',edits:[
    {oldText:'delete',newText:''},{oldText:'old font',newText:'new font'},{oldText:'',newText:'insert'}
  ]};
  for (const name of ['edit','Edit','edit_file','MultiEdit',' Edit File ']) {
    const item=call(name,payload);
    const diff=toolFileDiff(item);
    assert.deepEqual(diff.changes,[
      {before:'delete',after:''},{before:'old font',after:'new font'},{before:'',after:'insert'}
    ]);
    assert.equal(diff.lines,4);
    assert.equal(callDetail(item,false),payload.path);
    assert.deepEqual(stats(diff),[3,3]);
  }
});

test('legacy fields, Write, fallback tool names and whitespace reproduce Android previews', () => {
  for (const [oldKey,newKey] of [['old_string','new_string'],['oldText','newText'],['old_text','new_text']]) {
    const item = call('Edit',{[oldKey]:'  中文\n',[newKey]:'🦞\n\n'});
    assert.deepEqual(toolFileDiff(item).changes,[{before:'  中文\n',after:'🦞\n\n'}]);
  }
  const text={content:'  code\n'};
  const file=toolFileDiff(call('write_file',text));
  assert.deepEqual(file.changes,[{after:text.content}]);
  assert.deepEqual(stats(file),[2,0]);
  assert.deepEqual(toolFileDiff({...call('  ',text),state:{name:'Write'}}),file);
  assert.deepEqual(toolFileDiff({...call(undefined,text),output:{toolName:'Write'}}),file);
  assert.deepEqual(stats(toolFileDiff(call('Write',{content:'  '}))),[1,0]);
});

test('non-edit tools, malformed, empty and unchanged payloads do not produce a comparison', () => {
  for (const input of ['', '{', 'null', '[]', '{}', {edits:null}, {edits:'bad'}, {oldText:1,newText:'x'},
    {oldText:'same',newText:'same'}, {file_path:'legacy.js'}]) {
    assert.equal(toolFileDiff(call('Edit',input)),undefined);
  }
  for (const name of [undefined,'Read','Bash','browser','unknown','apply_patch']) {
    assert.equal(toolFileDiff(call(name,{edits:[{oldText:'a',newText:'b'}]})),undefined);
  }
  assert.equal(toolFileDiff(call('Write',{content:''})),undefined);
  assert.equal(toolFileDiff({output:call('Write',{content:'foo'}).input}),undefined);
  assert.deepEqual(toolFileDiff(call('Edit',{edits:[null,42,{}, {oldText:'a',newText:'b'}, {oldText:'missing'}]})).changes,
    [{before:'a',after:'b'}]);
});

test('line statistics account for common context, duplicates, trailing lines and multiple edits', () => {
  assert.deepEqual(stats(edit('keep\nold\ntail','keep\nnew\nextra\ntail')),[2,1]);
  assert.deepEqual(stats(edit('a\nb\na','a\na\nb')),[1,1]);
  assert.deepEqual(stats(edit('','insert')),[1,1]);
  assert.deepEqual(stats(edit('remove\n','')),[0,1]);
  assert.deepEqual(stats(toolFileDiff(call('Edit',{edits:[{oldText:'a',newText:'b'},{oldText:'c',newText:'d\ne'}]}))),[3,2]);
});

test('long files use bounded look-ahead, and viewport sizing is independent of split mode', () => {
  const large = Array.from({length:800},(_,i)=>'line '+i).join('\n');
  assert.deepEqual(stats(edit(large,'insert\n'+large)),[1,0]);
  assert.deepEqual(stats(edit('remove\n'+large,large)),[0,1]);
  assert.equal(toolDiffHeight(edit('a','b'),14),80);
  assert.equal(toolDiffHeight(edit('a\nb\nc','d\ne'),14),96);
  assert.equal(toolDiffHeight(edit('a\nb\nc','d\ne'),28),166);
  assert.equal(toolDiffHeight(edit(large,'insert\n'+large),14),260);
});

test('a referenced desktop edit acquires stats once materialized and remains paired with its output', () => {
  const input={type:'tool_input',blockId:'alpha',toolCallId:'one',contentRef:{contentId:'ref',version:'2'}};
  const message={messageId:'m1',role:'tool',blocks:[input,{type:'tool_output',toolCallId:'one',text:'ok'}]};
  const tools=[{toolCallId:'one',name:'edit',status:'succeeded'}];
  const row = value => timelineParts([value],tools).find(part=>part.call);
  const pending = row(message);
  assert.equal(toolFileDiff(pending.call),undefined);
  const payload = JSON.stringify({oldText:'previous',newText:'current',path:'test.txt'});
  const resolved = row(displayMessageBlocks(message,new Map([[blockContentKey('m1',input),payload]])));
  assert.equal(resolved.key,pending.key);
  assert.equal(callDetail(resolved.call,false),'test.txt');
  assert.equal(callDetail(resolved.call,true),'ok');
  assert.deepEqual(stats(toolFileDiff(resolved.call)),[1,1]);
});
