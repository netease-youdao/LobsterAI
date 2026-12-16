import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import * as files from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const code=readFileSync(new URL('../entry/src/main/ets/model/FeedbackDiagnostics.ets',import.meta.url),'utf8')
  .replace(/^import .*?;$/gm,'').replace(/^export /gm,'');
const owner={origin:'prod',owner:'user-private',headers:{Authorization:'Bearer secret'}};
const other={...owner,owner:'other'};
const environment={...owner,origin:'test'};
function store(){
  return runInNewContext(stripTypeScriptTypes(code+'\nfeedbackDiagnostics'),{
    fs:{
      OpenMode:{CREATE:1,WRITE_ONLY:2,APPEND:4,TRUNC:8},
      unlink:files.unlink,rename:files.rename,readText:p=>files.readFile(p,'utf8'),
      mkdir:p=>files.mkdir(p,{recursive:true}),
      access:async p=>{try{await files.access(p);return true;}catch{return false;}},
      lstat:async p=>{const s=await files.lstat(p);return {isDirectory:()=>s.isDirectory(),isFile:()=>s.isFile(),mtime:s.mtimeMs/1000,size:s.size}},
      open:async(p,flags)=>{const f=await files.open(p,flags&4?'a':'w');return {fd:f};},
      write:(f,s)=>f.writeFile(s),close:f=>f.fd.close()
    },
    cryptoFramework:{createMd:()=>{const h=createHash('sha256');return {update:b=>h.update(b.data),digest:()=>({data:h.digest()})}}},
    util:{generateRandomUUID:randomUUID,TextEncoder:class {encodeInto(s){return new TextEncoder().encode(s)}}}
  });
}
async function setup(t){
  const dir=await files.mkdtemp(join(tmpdir(),'feedback-test-'));
  t.after(()=>files.rm(dir,{recursive:true,force:true}));
  const log=store();
  log.configure(dir,owner);
  await log.snapshot(owner);
  return {dir,log,folder:join(dir,'feedback-diagnostics')};
}
test('diagnostics persist only known event names and bounded numeric fields, without account data',async t=>{
  const {dir,log,folder}=await setup(t);
  log.record({...owner,accountOwner:owner.owner,owner:'binding'},'remote_response',401,40100);
  log.record(owner,'socket_failed',503);
  log.record(owner,'Bearer secret');
  log.record(owner,'profile_response',200,'1\nmessage text');
  log.record(other,'image_import_ok');
  const lines=await log.snapshot(owner);
  assert.equal(lines.length,3);
  assert.match(lines[1],/event=remote_response status=401 code=40100$/);
  for(const file of await files.readdir(folder)) assert.doesNotMatch(await files.readFile(join(folder,file),'utf8'),/user-private|prod|secret|message text|image_import_ok/);
  const restarted=store(); restarted.configure(dir,owner);
  assert.equal((await restarted.snapshot(owner)).length,4);
});
test('account, environment and logout changes retire prior diagnostics and in-flight exports',async t=>{
  const {dir,log}=await setup(t);
  for (const next of [environment,other,undefined]) {
    const pending=log.snapshot(owner);
    log.configure(dir,next);
    assert.equal((await pending).length,0);
    assert.equal((await log.snapshot(next)).length,next?1:0);
    log.configure(dir,owner);
    assert.equal((await log.snapshot(owner)).length,1);
  }
});
test('rotation, age, export filtering and explicit cache clearing are enforced',async t=>{
  const {folder,log}=await setup(t);
  const file=join(folder,'events-0.log');
  await files.writeFile(file,'x'.repeat(512*1024));
  log.record(owner,'feedback_opened');
  assert.equal((await log.snapshot(owner)).length,1);
  assert.ok(await log.maintain(false)>512*1024);
  await files.utimes(join(folder,'events-1.log'),0,0);
  assert.ok(await log.maintain(false)<512*1024);
  assert.ok(await log.maintain(true)>0);
  assert.equal(await log.maintain(false),0);
  assert.equal((await log.snapshot(owner)).length,0);
});

test('badge diagnostics accept only known metadata, isolate owners and filter edited lines during export',async t=>{
  const {log,folder}=await setup(t);
  const sample={event:'permission',count:3,reason:'background_unread',request:12,enabled:true,badge:false,level:2};
  log.recordBadge(owner,sample);
  log.recordBadge(other,{...sample,count:9});
  for(const extra of [{event:'unknown'},{count:-2},{active:3},{reason:'user-private'},{request:'1\nsecret'}])
    log.recordBadge(owner,{...sample,...extra});
  await log.snapshot(owner);
  await files.appendFile(join(folder,'events-0.log'),Date.now()+' event=badge_notification_request count=1 reason=user-private request=1\n');
  const lines=await log.snapshot(owner);
  assert.equal(lines.length,2);
  assert.match(lines[1],/event=badge_notification_permission count=3 reason=background_unread request=12 notifications_enabled=true channel_importance=2 channel_badge=false$/);
});
