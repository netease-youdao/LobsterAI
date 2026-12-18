import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudDownloadServerError,readCloudChunk} from '../entry/src/main/ets/model/CloudDownload.ts';

test('a transient failure retries the same chunk at most twice with Android delays',async()=>{
  const delays=[];
  let attempts=0;
  const read=async()=>{
    if (++attempts===1) throw Object.assign(new Error('timeout'),{code:2300028});
    if (attempts===2) throw new CloudDownloadServerError(503);
    return 'bytes';
  };
  assert.equal(await readCloudChunk(read,()=>true,async ms=>{delays.push(ms);}),'bytes');
  assert.deepEqual(delays,[300,600]);
  attempts=0;
  await assert.rejects(readCloudChunk(async()=>{attempts++;throw new CloudDownloadServerError(500);},()=>true,async()=>{}));
  assert.equal(attempts,3);
});

test('a task change during backoff and a version validation error both stop further reads',async()=>{
  let current=true, attempts=0;
  await assert.rejects(readCloudChunk(async()=>{attempts++;throw new CloudDownloadServerError(503);},
    ()=>current,async()=>{current=false;}),/任务已切换/);
  assert.equal(attempts,1);
  await assert.rejects(readCloudChunk(async()=>{throw new Error('Invalid original response');},()=>true,
    async()=>assert.fail('validation errors must not retry')),/Invalid original response/);
});
