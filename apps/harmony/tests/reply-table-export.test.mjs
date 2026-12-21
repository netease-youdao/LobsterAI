import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const src = readFileSync(new URL('../entry/src/main/ets/components/ReplyMarkdown.ets',import.meta.url),'utf8');
const body = src.slice(src.indexOf('  private openExport('),src.indexOf('  @Builder\n  exportAction'));
const code = stripTypeScriptTypes('class Reader {\n'+body+'\n}\nnew Reader()');
const csv = '计划,安排\r\n1,"发版,验证"';
const expected = Buffer.from('\uFEFF'+csv);
function fixture(){
  const writes=[],events=[],toasts=[];
  const state={locations:['chosen'],limit:4};
  const fileIo={OpenMode:{WRITE_ONLY:1,TRUNC:2,CREATE:4},
    open:async path=>{events.push('open');return {fd:path};},
    write:async (_,data)=>{const piece=Buffer.from(data).subarray(0,state.limit);writes.push(piece);return piece.length;},
    close:async()=>events.push('close'),mkdir:async()=>{},access:async()=>true,
    unlink:async()=>events.push('unlink'),rmdir:async()=>{throw Error('cleanup failure');}};
  const reader=runInNewContext(code,{
    fileIo,util:{generateRandomUUID:()=> 'id',TextEncoder:class{encodeInto(v){return new TextEncoder().encode(v);}},
      Base64Helper:class{decodeSync(value){return Buffer.from(value,'base64');}}},
    picker:{DocumentViewPicker:class{async save(){events.push('save');return state.locations;}}},
    fileUri:{getUriFromPath:v=>v},photoAccessHelper:{PhotoType:{IMAGE:1},getPhotoAccessHelper:()=>({
      showAssetsCreationDialog:async()=>state.locations})},
    playTapFeedback(){},copyArtifact:async()=>events.push('album'),playCopyFeedback:()=>events.push('haptic'),
    shareArtifact:async(file,path,ctx,current)=>{if(current())events.push('share');}});
  Object.assign(reader,{getUIContext:()=>({getHostContext:()=>({cacheDir:'cache'}),
    getPromptAction:()=>({showToast:({message})=>toasts.push(message)})}),tr:v=>v,ready:true,busy:false,exporting:false,
    controller:{runJavaScript:async()=>JSON.stringify('QUJD')}});
  reader.openExport(csv);
  return {reader,state,events,toasts,bytes:()=>Buffer.concat(writes)};
}

test('reader keeps a single CSV revision and writes all bytes through partial writes',async()=>{
  const {reader,events,bytes,toasts}=fixture();
  reader.openExport('changed');
  assert.match(reader.name,/^Sheet_\d{8}\.csv$/);
  assert.equal(reader.sizeLabel,expected.length+'B');
  await Promise.all([reader.runExport('本地保存'),reader.runExport('本地保存')]);
  assert.deepEqual(bytes(),expected);
  assert.deepEqual(events,['save','open','close']);
  assert.deepEqual(toasts,['保存成功']);
  assert.equal(reader.exporting,false);
});

test('a cancelled picker keeps the sheet available, while a zero-byte write closes with failure',async()=>{
  const {reader,state,events,toasts}=fixture();
  state.locations=[];
  await reader.runExport('本地保存');
  assert.equal(reader.exporting,true);
  assert.equal(reader.busy,false);
  assert.deepEqual(toasts,[]);
  state.locations=['chosen'];
  state.limit=0;
  await reader.runExport('本地保存');
  assert.deepEqual(events,['save','save','open','close']);
  assert.deepEqual(toasts,['保存失败，请重试']);
  assert.equal(reader.exporting,false);
});

test('table sharing drops only its source copy, and dismissing prevents a late share sheet',async()=>{
  for(const dismissed of [false,true]){
    const {reader,events,bytes}=fixture();
    const job=reader.runExport('其他');
    if(dismissed)reader.ready=false;
    await job;
    assert.deepEqual(bytes(),expected);
    assert.equal(events.includes('share'),!dismissed);
    assert.equal(events.at(-1),'unlink');
  }
});

test('image export respects typed array bounds, confirms success once and tolerates cleanup errors',async()=>{
  const {reader,events,bytes,toasts}=fixture();
  await reader.runExport('转存图片');
  assert.deepEqual(bytes(),Buffer.from('ABC'));
  assert.deepEqual(events,['open','close','album','haptic','unlink']);
  assert.deepEqual(toasts,['已保存到相册']);
});
