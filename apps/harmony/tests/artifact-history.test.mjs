import assert from 'node:assert/strict';
import test from 'node:test';
import {sessionArtifacts} from '../entry/src/main/ets/model/ArtifactHistory.ts';
import {displayMessageBlocks, timelineParts} from '../entry/src/main/ets/model/ToolCalls.ts';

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
