import {analytics} from './fixtures/analytics.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import * as policy from '../entry/src/main/ets/model/HomeAttachmentPolicy.ts';

const source=readFileSync(new URL('../entry/src/main/ets/components/HomeComposer.ets',import.meta.url),'utf8');
const pickerCode=stripTypeScriptTypes('new class {\n'+source.slice(source.indexOf('  private draftAttachments('),
  source.indexOf('  private attachmentRejected('))+'\n}');
const item=(id,image=true)=>({id:'id-'+id,image,label:'图片',uri:'mock://'+id});

test('after ten images both new-task and follow-up albums accept videos only until an image is removed',async()=>{
  for(const page of ['home','cloudLocation','cloudDetail','remoteDetail']) {
    const calls=[];
    const view=runInNewContext(pickerCode,{analytics,
      ...policy,businessFormsConnection:()=>undefined,
      photoAccessHelper:{PhotoViewMIMETypes:{IMAGE_VIDEO_TYPE:'mixed',VIDEO_TYPE:'video'},
        PhotoViewPicker:class {async select(options){calls.push({...options});return {photoUris:[]};}}}
    });
    Object.assign(view,{[page]:true,importSequence:0,generation:0,attachmentEnabled:true,attachmentLimit:14,submittedAttachmentIds:[],
      attachments:[...Array.from({length:10},(_,i)=>item(i)),item('doc',false)],closeImportProgress(){}});
    await view.selectMedia('照片与视频');
    view.attachments.shift();
    await view.selectMedia('照片与视频');
    assert.deepEqual(calls,[
      {MIMEType:'video',maxSelectNumber:page.startsWith('cloud')?3:10},
      {MIMEType:'mixed',maxSelectNumber:page.startsWith('cloud')?4:10}
    ]);
    assert.equal(view.picking,false);
    if (page==='remoteDetail') {
      view.attachments.unshift(item(0));
      view.submittedAttachmentIds=[item(0).id];
      await view.selectMedia('照片与视频');
      assert.deepEqual(calls.at(-1),{MIMEType:'mixed',maxSelectNumber:10});
    }
  }
});

test('a thumbnail error affects that card only, preserves the upload data and reuses the file fallback',()=>{
  const card=source.split('struct DraftAttachmentPreview {')[1].split('@CustomDialog')[0];
  const condition=card.split('build() {')[1].match(/if \((.+)\) \{/)[1];
  const onError=card.match(/\.onError\(\(\) => \{ ([^}]+) \}\)/)[1];
  const show=runInNewContext('(function(){return '+condition+';})');
  const fail=runInNewContext('(function(){'+onError+'})');
  const image=Object.freeze(item(1)),first={item:image,failed:false},second={item:item(2),failed:false};
  assert.equal(show.call(first),true);
  fail.call(first);
  assert.equal(show.call(first),false);
  assert.equal(show.call(second),true);
  assert.equal(show.call({item:item(3,false),failed:false}),false);
  assert.equal(first.item,image);
  assert.match(card,/Image\(this\.item\.uri\)\.width\(64\)\.height\(64\)/);
  assert.match(card,/this\.removeButton\(true\)/);
  assert.match(card,/Text\(this\.item\.label\)[\s\S]*?maxLines\(1\).*TextOverflow\.Ellipsis.*EllipsisMode\.CENTER/);
  assert.match(card,/maxWidth:176[\s\S]*?this\.removeButton\(false\)[\s\S]*?minHeight:48/);
  assert.match(card,/\.width\(44\)\.height\(44\)[\s\S]*?\.accessibilityText\(this\.removeLabel\)\.onClick\(this\.onRemove\)/);
  assert.match(source,/removeLabel: this\.tr\('删除%@'\).*item\.label[\s\S]*?this\.removeDraftAttachment\(item\.id\)/);
});
