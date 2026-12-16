import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../entry/src/main/ets/model/ProfileCache.ets',import.meta.url),'utf8')
  .replace(/^import .*;$/gm,'').replace(/^export /gm,'');
const cacheDir='/virtual-cache';
const uuid=i=>'00000000-0000-0000-0000-00000000000'+i;
const original=key=>'remote-downloads/'+key.repeat(64)+'/';
const now=1750000000000, day=86400000;

// File operations stay inside a map, including the deletion and failure paths.
function simulate(){
  const files=new Map([[cacheDir,{type:'dir'}]]),removed=[],diagnostics=[],fail=new Set();
  const add=(name,size=1,age=day+1000,type='file')=>{
    const path=cacheDir+'/'+name;
    for(let i=path.indexOf('/',cacheDir.length+1);i>0;i=path.indexOf('/',i+1)){
      const folder=path.slice(0,i);
      if (!files.has(folder)) files.set(folder,{type:'dir'});
    }
    files.set(path,{size,mtime:(now-age)/1000,type});
    return path;
  };
  const fs={
    access:async path=>files.has(path),
    lstat:async path=>{
      const row=files.get(path);
      if (!row) throw Error('gone');
      return {...row,isFile:()=>row.type==='file',isDirectory:()=>row.type==='dir'};
    },
    listFile:async dir=>[...files.keys()].filter(k=>k.slice(0,k.lastIndexOf('/'))===dir).map(k=>k.slice(dir.length+1)),
    unlinkSync:path=>{
      if (fail.has(path)) throw Error('busy');
      removed.push(path.slice(cacheDir.length+1)); files.delete(path);
    }
  };
  class ConversationCache{
    static async open(){ return new ConversationCache(); }
    async maintain(){ return 12; }
    close(){}
  }
  const feedbackDiagnostics={maintain:async remove=>{diagnostics.push(remove);return 800;}};
  const api=runInNewContext(stripTypeScriptTypes(source+'\n;({maintainCache,maintainActivityShares,protectCacheFile})'),
    {fs,ConversationCache,feedbackDiagnostics,Date:{now:()=>now}});
  return {add,fail,removed,diagnostics,fs,protect:api.protectCacheFile,run:remove=>api.maintainCache({cacheDir},remove),
    shares:()=>api.maintainActivityShares(cacheDir,true)};
}

test('reopening the profile during cleanup reads the final size and never counts a file twice',async()=>{
  const {add,run,fs,removed,shares}=simulate();
  const name='usage-shares/token-activity-'+uuid(1)+'.png';
  const path=add(name,5);
  const lstat=fs.lstat;
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  let reads=0;
  fs.lstat=async file=>{
    const result=await lstat(file);
    if(file===path && ++reads===1){started.resolve();await resume.promise;}
    return result;
  };
  const clearing=run(true);
  await started.promise;
  const reopened=run(false),sharing=shares();
  await new Promise(resolve=>setImmediate(resolve));
  resume.resolve();
  const [cleared,scanned,expired]=await Promise.all([clearing,reopened,sharing]);
  assert.equal(cleared.temporary,5);
  assert.equal(cleared.temporaryFailed,false);
  assert.equal(scanned.temporary,0);
  assert.equal(expired,0);
  assert.equal(reads,1);
  assert.deepEqual(removed,[name]);
});

test('a share scan failure does not block a subsequent profile cleanup',async()=>{
  const {add,run,fs,removed,shares}=simulate();
  const name='usage-shares/token-activity-'+uuid(2)+'.png';
  add(name,6);
  const listFile=fs.listFile;
  fs.listFile=async dir=>{fs.listFile=listFile;throw Error('busy');};
  await assert.rejects(shares(),/busy/);
  assert.equal((await run(true)).temporary,6);
  assert.deepEqual(removed,[name]);
});

test('profile cleanup keeps diagnostics, recent exports, live camera input, unknown data and symlinks',async()=>{
  const {add,protect,run,removed,diagnostics}=simulate();
  const expired=['usage-shares/token-activity-'+uuid(1)+'.png','usage-shares/conversation-'+uuid(2)+'.png',
    'feedback-'+uuid(3)+'.zip','feedback-'+uuid(3)+'.json','hlg-preview-'+uuid(4)+'.mp4'];
  expired.forEach(name=>add(name,3));
  protect(add('camera-draft-'+uuid(5)+'.jpg'));
  protect(add('usage-shares/conversation-'+uuid(6)+'.png'));
  add('feedback-diagnostics/events-0.log',800);
  add('feedback-'+uuid(7)+'.zip',1,day);
  add('usage-shares/conversation-'+uuid(8)+'.png',1,0);
  add('feedback-unknown.zip');
  add('usage-shares/token-activity-'+uuid(9)+'.png',1,day*2,'symlink');
  add('conversation_drafts.db');
  const scan=await run(false);
  assert.deepEqual(diagnostics,[]);
  assert.deepEqual(removed,[]);
  assert.equal(scan.temporary,15);
  const clear=await run(true);
  assert.deepEqual(diagnostics,[]);
  assert.deepEqual(removed.sort(),expired.sort());
  assert.deepEqual({...clear},{...scan});
  assert.equal((await run(true)).temporary,0);
});

test('only complete idle downloads are disposable, preserving resumable and protected files',async()=>{
  const {add,protect,run,removed}=simulate();
  const idle=original('a')+'original.pdf';
  add(idle,9);
  protect(add(original('b')+'original.png',15));
  for (const [key,marker] of [['c','partial'],['d','etag']]) {
    add(original(key)+'original'); add(original(key)+marker);
  }
  add(original('e')+'original.txt',1,day*2,'symlink');
  add(original('f').slice(0,-1),0,0,'symlink');
  add(original('f')+'original.pdf');
  add('remote-downloads/unknown/original.pdf');
  add(original('a')+'scratch');
  assert.equal((await run(false)).files,9);
  assert.deepEqual(removed,[]);
  const result=await run(true);
  assert.deepEqual(removed,[idle]);
  assert.equal(result.files,9);
  assert.equal(result.filesFailed,false);
});

test('a failed removal reports partial cleanup and still processes sibling exports and other categories',async()=>{
  const {add,fail,run,removed}=simulate();
  const shared=original('a')+'shared/';
  const activity=i=>'usage-shares/token-activity-'+uuid(i)+'.png';
  fail.add(add(activity(1)));
  add(activity(2));
  fail.add(add(shared+'busy.png'));
  add(shared+'idle.png');
  add(original('b')+'original');
  const result=await run(true);
  assert.equal(result.temporaryFailed,true);
  assert.equal(result.filesFailed,false);
  assert.equal(result.temporary,2);
  assert.deepEqual(removed.sort(),[activity(2),shared+'idle.png',original('b')+'original'].sort());
  fail.clear();
  assert.equal((await run(true)).temporaryFailed,false);
});

test('expired table exports only clear recognized staging files and completed named copies',async()=>{
  const {add,protect,run,removed,fail}=simulate();
  const dir='table-'+uuid(1)+'/';
  const stale=[dir+'Sheet_20261215.csv',dir+'shared/Sheet_20261215.csv',dir+'share-'+uuid(2),dir+'table.png'];
  stale.forEach(p=>add(p,7));
  protect(add(dir+'shared/Sheet_20261214.csv'));
  add(dir+'shared/Sheet_20261216.csv',9,day-1);
  add(dir+'shared/notes.csv');
  add('table-user/Sheet_20261215.csv');
  add('table-'+uuid(3)+'/shared',0,day*2,'symlink');
  add('table-'+uuid(3)+'/shared/Sheet_20261215.csv');
  assert.equal((await run(false)).temporary,28);
  assert.deepEqual(removed,[]);
  fail.add(add(dir+'shared/Sheet_20261217.csv'));
  const result=await run(true);
  assert.equal(result.temporaryFailed,true);
  assert.equal(result.temporary,28);
  assert.deepEqual(removed.sort(),stale.sort());
});
