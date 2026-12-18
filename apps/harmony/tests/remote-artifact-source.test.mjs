import test from 'node:test';
import assert from 'node:assert/strict';
import {remoteArtifactFile,representation} from '../entry/src/main/ets/model/Artifacts.ts';
const old={fileName:'报告.html',mimeType:'text/html',sha256:'a'.repeat(64),sizeBytes:'8',artifactVersion:'1',
  previewBundle:{sizeBytes:'15',sha256:'b'.repeat(64)}};
const detail={sessionId:'s',artifactId:'a',name:'报告.html',availability:'ready',selectedVersion:old,
  latest:{...old,artifactVersion:'2',sha256:'c'.repeat(64)}};
const file={artifactId:'a',artifactVersion:'1',name:old.fileName};
test('download metadata resolves the pinned version for original and website archive',()=>{
  assert.equal(remoteArtifactFile(JSON.stringify(detail),'s',file).sha256,old.sha256);
  const bundle=representation({...file,...old},'preview');
  assert.equal(remoteArtifactFile(JSON.stringify(detail),'s',bundle).sha256,old.previewBundle.sha256);
});
test('stale, replaced or cross-session metadata cannot satisfy the download',()=>{
  for(const bad of [{sessionId:'other'},{selectedVersion:null},{pendingArtifactVersion:'1'},{availability:'gone'}])
    assert.throws(()=>remoteArtifactFile(JSON.stringify({...detail,...bad}),'s',file));
  assert.throws(()=>remoteArtifactFile(JSON.stringify(detail),'s',{...file,sha256:'d'.repeat(64)}));
});

test('latest references resolve the current publication despite stale size, name or version in the message',async()=>{
  const {artifactDetailPath,resolveRemoteArtifact}=await import('../entry/src/main/ets/model/Artifacts.ts');
  const raw=JSON.stringify({...detail,latestVersion:'2'});
  for(const mode of ['latest',undefined]) {
    const latest={...file,artifactId:'a/b',referenceMode:mode,sizeBytes:'24',name:'renamed.html',sha256:old.sha256};
    assert.equal(artifactDetailPath('s +',latest),'/api/remote/v1/sessions/s%20%2B/artifacts/a%2Fb');
    for(const version of ['1',undefined]) {
      const selected=resolveRemoteArtifact(raw,'s',{...latest,artifactId:'a',artifactVersion:version});
      assert.equal(selected.referenceMode,'pinned');assert.equal(selected.artifactVersion,'2');
      assert.equal(selected.sha256,detail.latest.sha256);assert.equal(selected.name,detail.latest.fileName);
      assert.equal(representation(selected,'export').representation,'preview-bundle');
    }
  }
  assert.equal(resolveRemoteArtifact(JSON.stringify(detail),'s',{artifactId:'a'}).artifactVersion,'2');
  assert.equal(artifactDetailPath('s',{...file,referenceMode:'pinned'}),'/api/remote/v1/sessions/s/artifacts/a?version=1');
  assert.throws(()=>artifactDetailPath('s',{artifactId:'a',referenceMode:'pinned'}));
  assert.throws(()=>resolveRemoteArtifact(raw,'s',{...file,referenceMode:'pinned',sha256:'bad'}));
});

test('pending, invalid or mismatched publications never become downloadable',async()=>{
  const {resolveRemoteArtifact}=await import('../entry/src/main/ets/model/Artifacts.ts');
  const load=changes=>resolveRemoteArtifact(JSON.stringify({...detail,...changes}),'s',{artifactId:'a',referenceMode:'latest'});
  for(const changes of [{pendingArtifactVersion:'2'},{latest:null},{latestVersion:'3'},{sessionId:'z'},{artifactId:'z'},
    ...['0','-1','01','2.5','268435457','1e2'].map(sizeBytes=>({latest:{...detail.latest,sizeBytes}})),
    {latest:{...detail.latest,sha256:'bad'}}])assert.throws(()=>load(changes));
});

test('a previously promoted reference cannot open a latest version that now belongs to another reply',async()=>{
  const {resolveRemoteArtifact}=await import('../entry/src/main/ets/model/Artifacts.ts');
  const file={artifactId:'a',referenceMode:'latest',replyMessageIds:['original','same-turn']};
  const read=messageId=>resolveRemoteArtifact(JSON.stringify({...detail,latest:{...detail.latest,messageId}}),'s',file);
  assert.equal(read('same-turn').artifactVersion,'2');
  assert.throws(()=>read('other-turn'));assert.throws(()=>read(undefined));
});
