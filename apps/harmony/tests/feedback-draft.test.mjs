import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePhoto,trimFeedbackText,readFeedbackPhoto} from '../entry/src/main/ets/model/FeedbackDraft.ts';

test('feedback images use the Android byte signatures and enforce all three size limits', () => {
  const jpg = Uint8Array.of(255,216,255);
  for (const head of [jpg,Uint8Array.of(137,80,78,71,13,10,26,10),Buffer.from('GIF89a'),Buffer.from('RIFF0000WEBP')]) {
    assert.equal(validatePhoto(head,123,[]),'');
  }
  assert.match(validatePhoto(Buffer.from('fake.jpg'),8,[]),/格式/);
  assert.match(validatePhoto(jpg,0,[]),/读取/);
  const max = 5*1024*1024;
  assert.match(validatePhoto(jpg,max+1,[]),/单张/);
  assert.match(validatePhoto(jpg,1,Array(4).fill({size:max})),/附件过大/);
  assert.match(validatePhoto(jpg,1,Array(10).fill({size:1})),/10 张/);
});

test('feedback receipt preserves HTTP errors even when the response body is empty',async()=>{
  const {feedbackReceipt}=await import('../entry/src/main/ets/model/FeedbackDraft.ts');
  assert.throws(()=>feedbackReceipt(429),/提交过于频繁/);
  assert.throws(()=>feedbackReceipt(401),/登录已失效/);
  assert.throws(()=>feedbackReceipt(200,{code:'40101'}),/登录已失效/);
  assert.throws(()=>feedbackReceipt(200,{code:'50301'}),/提交过于频繁/);
  assert.equal(feedbackReceipt(200,{code:'0',data:{id:42n}}),'42');
});

test('feedback displays the full Android Long receipt and rejects invalid identifiers',async()=>{
  const {feedbackReceipt}=await import('../entry/src/main/ets/model/FeedbackDraft.ts');
  assert.equal(feedbackReceipt(200,{code:0n,data:{id:9223372036854775807n}}),'9223372036854775807');
  for (const id of ['42',1.5,0n,-4n,9223372036854775808n]) {
    assert.throws(()=>feedbackReceipt(200,{code:0n,data:{id}}),/提交失败/);
  }
});

test('feedback rejects invalid and oversized image dimensions before decoding',async()=>{
  const {feedbackImageSize}=await import('../entry/src/main/ets/model/FeedbackDraft.ts');
  assert.deepEqual(feedbackImageSize(6400,3600,384),{width:200,height:112});
  assert.deepEqual(feedbackImageSize(6400,3600,1600),{width:1600,height:900});
  assert.deepEqual(feedbackImageSize(32,32,384),{width:32,height:32});
  for (const [w,h] of [[0,10],[10,NaN],[10001,10000]]) assert.throws(()=>feedbackImageSize(w,h,384),/图片读取失败/);
});

test('feedback text uses the Android UTF-16 limit without splitting an emoji', () => {
  const prefix = '中'.repeat(9998);
  assert.equal(trimFeedbackText(prefix + '😀'), prefix + '😀');
  assert.equal(trimFeedbackText(prefix + '😀多'), prefix + '😀');
  assert.equal(trimFeedbackText(prefix + '文😀'), prefix + '文');
  assert.equal(trimFeedbackText(prefix + '文好啊'), prefix + '文好');
});

test('feedback photo import reads short chunks until EOF, enforces the byte limit and honours cancellation', async () => {
  const chunks = [[1, 2], [3], [4, 5, 6], []];
  const bytes = await readFeedbackPhoto(async buffer => {
    const chunk = chunks.shift();
    new Uint8Array(buffer).set(chunk);
    return chunk.length;
  }, () => true);
  assert.deepEqual([...new Uint8Array(bytes)], [1, 2, 3, 4, 5, 6]);
  await assert.rejects(readFeedbackPhoto(async buffer => buffer.byteLength, () => true), /5 MB/);
  let current = true;
  await assert.rejects(readFeedbackPhoto(async () => { current = false; return 0; }, () => current), /已取消/);
});
