import assert from 'node:assert/strict';
import test from 'node:test';
import {sessionArtifacts} from '../entry/src/main/ets/model/ArtifactHistory.ts';
import {displayMessageBlocks, timelineParts} from '../entry/src/main/ets/model/ToolCalls.ts';
import {fileGroups} from '../entry/src/main/ets/model/Artifacts.ts';

test('late publication replaces the placeholder and removes only matching delivery rows in that reply',()=>{
  const name='generated-image-20261221-112046-1.jpg';
  const path='C:/workspace/lobsterai/project/'+name;
  const notice={type:'notice',text:'['+name+'](file:///'+path+')'};
  const placeholder={type:'artifact',artifactId:'image',name,availability:'desktop_only'};
  const image={...placeholder,availability:'ready',sizeBytes:'957000',artifactVersion:'1'};
  const body={type:'markdown',text:'小猫图已生成。\nMEDIA:'+path+'\n描述'};
  const first={role:'assistant',messageId:'m1',runId:'run',blocks:[notice,placeholder]};
  const last={role:'assistant',messageId:'m2',runId:'run',blocks:[body,image]};
  const rows=timelineParts([first,last],[],[]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].text,'小猫图已生成。\n描述');
  assert.deepEqual(fileGroups(rows[1].artifacts,rows[1].text),{images:[image],primary:[],process:[]});
  assert.equal(rows[1].footerSource,1);
  assert.equal(placeholder.availability,'desktop_only');
  assert.equal(timelineParts([first],[],[]).length,1);
  const otherRun=timelineParts([{...first,blocks:[notice]},{...last,runId:'next'}],[],[]);
  assert.equal(otherRun[0].notice,notice.text);
});

test('image cleanup preserves prose, code, unmatched links, errors and partial paths',()=>{
  const image={type:'artifact',artifactId:'image',name:'海报+1.png',availability:'ready'};
  const path='/tmp/%E6%B5%B7%E6%8A%A5+1.png';
  const link='[海报+1.png](file://'+path+')';
  const media='MEDIA:'+path;
  const display=(type,text,artifact=image)=>timelineParts([
    {role:'assistant',messageId:'m',blocks:[{type,text},artifact]}
  ],[],[]);
  assert.equal(display('notice',link).length,1);
  assert.equal(display('text','MEDIA:`D:\\tmp\\海报+1.png`').length,1);
  assert.equal(display('markdown',media+'\n正文  ').at(0).text,'正文  ');
  for(const text of [link,'下载失败：'+link,'~~~\n'+media+'\n~~~','    '+media,
    'MEDIA:https://example.com'+path,'MEDIA:/tmp/%ZZ.png','MEDIA:/tmp/海报+1']){
    assert.equal(display('markdown',text)[0].text,text);
  }
  for(const text of ['失败：'+link,'[下载失败](file://'+path+')','[海报+1.png](file:///tmp/b.png)']){
    assert.equal(display('notice',text)[0].notice,text);
  }
  assert.equal(display('notice',link,{...image,artifactId:undefined})[0].notice,link);
  assert.equal(display('error',media)[0].errorText,media);
});

test('two generated images do not hide a link whose label and target disagree',()=>{
  const files=['a.jpg','b.jpg'].map(name=>({type:'artifact',artifactId:name,name,availability:'ready'}));
  const link='[a.jpg](file:///tmp/b.jpg)';
  const blocks=[{type:'notice',text:link},...files];
  const rows=timelineParts([{role:'assistant',messageId:'m',blocks}],[],[]);
  assert.equal(rows[0].notice,link);
  assert.deepEqual(rows[1].artifacts,files);
});

test('a later publication cannot replace pinned history, expired images or unrelated files',()=>{
  for(const previous of [
    {name:'report.pdf',availability:'desktop_only'},
    {name:'poster.jpg',availability:'missing'},
    {name:'poster.jpg',availability:'desktop_only',reason:'retention_expired'},
    {name:'poster.jpg',availability:'desktop_only',artifactVersion:'1',referenceMode:'pinned'}
  ]) {
    const first={type:'artifact',artifactId:'file',...previous};
    const next={type:'artifact',artifactId:'file',name:first.name,availability:'ready',artifactVersion:'2'};
    const rows=timelineParts([{role:'assistant',messageId:'m',blocks:[first,next]}],[],[]);
    assert.deepEqual(rows[0].artifacts,[first]);
  }
});

test('a generated image and its local placeholder appear once per reply in either order', async () => {
  const {resolveReplyArtifacts} = await import('../entry/src/main/ets/model/ArtifactHistory.ts');
  const local = {type:'artifact', artifactId:'local', name:'cat.jpg', availability:'desktop_only'};
  const ready = {...local, artifactId:'published', availability:'ready', artifactVersion:'1', referenceMode:'latest'};
  const manifest = {id:'published', localId:'local', messageId:'answer', versions:[ready]};
  const tool = {role:'assistant', messageId:'tool', runId:'run', blocks:[local]};
  const answer = {role:'assistant', messageId:'answer', runId:'run', blocks:[ready]};
  function images(messages) {
    const resolved = resolveReplyArtifacts(messages, [manifest]);
    const displayed = resolved.map(message => displayMessageBlocks(message, new Map()));
    return timelineParts(displayed, [], []).flatMap(row => row.artifacts ?? []).map(file => file.artifactId);
  }
  assert.deepEqual(images([tool, answer]), ['published']);
  assert.deepEqual(images([answer, tool]), ['published']);
  const other = {...ready, artifactId:'other'};
  assert.deepEqual(images([tool, {...answer, blocks:[other, ready]}]), ['published', 'other']);
});

test('history groups by artifact identity and returns the metadata for each exact revision', () => {
  const first = {type:'artifact',referenceMode:'pinned',artifactId:'a',artifactVersion:'1',name:'old.md',originalAvailable:false};
  const second = {...first,artifactVersion:'2',name:'report.html',originalAvailable:true};
  const other = {...second,artifactId:'b'};
  const large = {...second,artifactVersion:'9007199254740993'};
  const slightlySmaller = {...large,artifactVersion:'9007199254740992'};
  const rows = sessionArtifacts([{role:'user',blocks:[{...other,artifactId:'attachment'}]},
    {role:'assistant',blocks:[second,first,large,other]}, {role:'tool',blocks:[first,slightlySmaller]}]);
  assert.equal(rows.length,2);
  assert.deepEqual(rows.find(r=>r.id==='a').versions,[large,slightlySmaller,second,first]);
  assert.deepEqual(rows.find(r=>r.id==='b').versions,[other]);
});

test('unversioned placeholders are displayed once without inventing historical versions', () => {
  const empty = {type:'artifact',artifactId:'f',name:'doc.txt',availability:'desktop_only'};
  const exact = {...empty,referenceMode:'pinned',artifactVersion:'7',availability:'ready'};
  assert.deepEqual(sessionArtifacts([{role:'tool',blocks:[empty,empty]}])[0].versions,[empty]);
  assert.deepEqual(sessionArtifacts([{role:'assistant',blocks:[empty,{...exact,referenceMode:'latest'}]}])[0].versions,[exact]);
  assert.deepEqual(sessionArtifacts([]),[]);
});

test('chat links resolve pinned versions within the message before the turn and session fallback',async()=>{
  const {replyFile}=await import('../entry/src/main/ets/model/ArtifactHistory.ts');
  const file=(id,version)=>({type:'artifact',artifactId:id,artifactVersion:version,name:'Report+A.md'});
  const msg=(id,blocks,runId)=>({role:'assistant',messageId:id,blocks,runId});
  const rows=[msg('old',[file('r','1')],'run'),msg('new',[file('r','2')],'run'),msg('other',[],'next')];
  const path='sandbox:/data/Report%2BA.MD?q=1#page';
  assert.equal(replyFile(path,rows,'old').artifactVersion,'1');
  assert.equal(replyFile(path,rows,'new').artifactVersion,'2');
  assert.equal(replyFile(path,rows,'other').artifactVersion,'2');
  rows[2].blocks=[file('one','1'),file('two','3')];
  assert.equal(replyFile(path,rows,'other'),undefined);
  assert.equal(replyFile(path,rows,'missing-message'),undefined);
});

test('only a matching published message in the same reply can promote a local upload placeholder',async()=>{
  const {resolveReplyArtifacts,replyFile}=await import('../entry/src/main/ets/model/ArtifactHistory.ts');
  const block={type:'artifact',artifactId:'local',availability:'desktop_only',reason:'sync_pending',name:'temp.txt'};
  const messages=[{role:'assistant',messageId:'m1',runId:'first',blocks:[block]},
    {role:'user',messageId:'question'},
    {role:'assistant',messageId:'m2',runId:'second',blocks:[block]},
    {role:'assistant',messageId:'m3',runId:'second',blocks:[]}];
  const file={artifactId:'remote',name:'report.txt',availability:'ready',artifactVersion:'2',referenceMode:'pinned'};
  const manifest={id:'remote',localId:'local',messageId:'m3',versions:[file]};
  const result=resolveReplyArtifacts(messages,[manifest]);
  assert.equal(result[0].blocks[0],block);
  assert.equal(result[2].blocks[0].artifactId,'remote');
  assert.equal(result[2].blocks[0].referenceMode,'latest');
  assert.deepEqual(result[2].blocks[0].replyMessageIds,['m2','m3']);
  assert.equal(block.artifactId,'local');
  assert.equal(replyFile('report.txt',result,'m2').artifactId,'remote');
  const extra={id:'extra',versions:[{artifactId:'extra',name:'only-in-directory.pdf',availability:'ready'}]};
  const link=replyFile('only-in-directory.pdf',result,'m2',[extra]);
  assert.equal(link.artifactId,'extra');assert.equal(link.referenceMode,'latest');
  const denied=[{...messages[2],blocks:[{...block,reason:'retention_expired'}]},messages[3]];
  assert.equal(resolveReplyArtifacts(denied,[manifest])[0].blocks[0].availability,'desktop_only');
});
