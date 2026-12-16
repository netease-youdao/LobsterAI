import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeTranscript, wav, maxPcmBytes, parseVoiceResponse, noSpeech, voiceServiceError } from '../entry/src/main/ets/model/VoiceInput.ts';

test('append the transcript only to the original draft', () => {
  assert.equal(mergeTranscript('  原文 ','  原文 ','  补充  '),'原文 补充');
  assert.equal(mergeTranscript('','', '语音'),'语音');
  assert.equal(mergeTranscript('原文','新内容','旧结果'),undefined);
  assert.equal(mergeTranscript('原文','原文',' '),undefined);
});
test('encode mono 16 kHz little-endian PCM with exact RIFF and data lengths', () => {
  const result = wav(Uint8Array.of(1,2,3,4));
  const view = new DataView(result);
  assert.equal(Buffer.from(result,0,4).toString(),'RIFF');
  assert.equal(Buffer.from(result,8,4).toString(),'WAVE');
  assert.equal(view.getUint32(4,true),40);
  assert.equal(view.getUint16(22,true),1);
  assert.equal(view.getUint32(24,true),16000);
  assert.equal(view.getUint16(34,true),16);
  assert.equal(view.getUint32(40,true),4);
  assert.deepEqual([...new Uint8Array(result,44)],[1,2,3,4]);
  for (const size of [0,1,maxPcmBytes+2]) { assert.throws(() => wav(new Uint8Array(size))); }
});

test('read ASR success and distinguish missing data from no speech', () => {
  const read = (body, status = 200) => parseVoiceResponse(status, JSON.stringify(body));
  assert.equal(read({code:0, data:{text:'  会议纪要🙂  '}}, 201), '会议纪要🙂');
  for (const data of [{}, {text:'  '}, {text:null}]) {
    assert.throws(() => read({code:0, data}), { message:noSpeech });
  }
  for (const body of [null, {}, {code:0}, {code:0,data:null}]) {
    assert.throws(() => read(body), { message:voiceServiceError });
  }
  assert.throws(() => parseVoiceResponse(502, '<html>'), { message:voiceServiceError });
});

test('map Android HTTP and business failures before accepting transcripts', () => {
  const errors = [
    [401,0,'请先登录'], [403,41404,'当前账号'], [200,401,'请先登录'], [200,40100,'请先登录'],
    [200,40101,'请先登录'], [200,40302,'当前账号'], [200,41404,'额度'],
    [200,41401,'格式'], [200,41402,'格式'], [200,41403,'格式'], [200,41407,'有效语音'],
    [502,0,'暂不可用'], [200,999,'暂不可用']
  ];
  for (const [status, code, expected] of errors) {
    assert.throws(() => parseVoiceResponse(status, JSON.stringify({code,data:{text:'stale'}})), new RegExp(expected));
  }
});

test('the full 60-second recording remains encodable', () => {
  const audio = wav(new Uint8Array(16000 * 2 * 60));
  assert.equal(audio.byteLength, 44 + maxPcmBytes);
  assert.equal(new DataView(audio).getUint32(40, true), maxPcmBytes);
});

test('ASR accepts Android numeric string codes without treating missing or empty codes as success',()=>{
  const read = code => parseVoiceResponse(200,JSON.stringify({code,data:{text:'听写'}}));
  assert.equal(read('0'),'听写');
  assert.throws(()=>read('41404'),/额度/);
  assert.throws(()=>read('40100'),/登录/);
  for(const code of ['','  ',null,false,'0x0','0error',undefined]) assert.throws(()=>read(code),{message:voiceServiceError});
});
