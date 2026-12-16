import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { fixture } from './fixtures/business-forms.mjs';
import { wav } from '../entry/src/main/ets/model/VoiceInput.ts';

test('debug endpoint accepts a WAV, deduplicates feedback and refreshes invoice status',async t => {
  const server = fixture().listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:'+server.address().port;
  const post = async (path,body,headers) => (await fetch(origin+path,{method:'POST',body,headers})).json();
  const audio = new FormData();
  audio.set('file',new Blob([wav(new Uint8Array(3200))],{type:'audio/wav'}),'recording.wav');
  assert.equal((await post('/api/mobile/asr/recognize',audio)).data.text,'这是本地示例转写。');
  const form = new FormData();
  for (const [k,v] of Object.entries({requestId:'fixture',content:'示例',platform:'harmony',includeLogs:'false'})) { form.set(k,v); }
  assert.equal((await post('/api/feedback',form)).data.id,1);
  assert.equal((await post('/api/feedback',form)).data.id,1);
  form.set('includeLogs','true');
  assert.equal((await post('/api/feedback',form)).code,400);
  const draft = JSON.stringify({orderNos:['EXAMPLE-1'],headerType:'personal',headerName:'示例',email:'a@example.com'});
  assert.equal((await post('/api/invoice/create',draft,{'Content-Type':'application/json'})).code,0);
  assert.equal((await post('/api/invoice/create',draft,{'Content-Type':'application/json'})).code,409);
  assert.equal((await (await fetch(origin+'/api/invoice/billing')).json()).data[0].invoiceStatus,'pending');
  assert.equal((await (await fetch(origin+'/api/invoice/order/EXAMPLE-1')).json()).data.headerName,'示例');
});
