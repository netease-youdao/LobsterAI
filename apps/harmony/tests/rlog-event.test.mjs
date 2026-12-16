import test from 'node:test';
import assert from 'node:assert/strict';
import {rlogUrl,validRLogChannel,validRLogUuid,validRLogEvent} from '../entry/src/main/ets/model/RLogEvent.ts';

const installation={uuid:'ad858bef-774e-401a-90ec-37d089469908',firstChannel:'official'};
const event={id:'06e82500-e73c-4985-90c9-ad5b8e01e8f7',createdAt:1700000000123,revision:1,
  action:'navigation',fields:{page:'new_task',operation:'open'},context:{user_id:'id+with space中文!~()*'}};
const encode=(value)=>rlogUrl(value,installation,'huawei');
const valid=(action,fields)=>validRLogEvent({...event,action,fields});

test('the collector query uses deterministic Java form encoding, event time and first/latest distribution',()=>{
  const encoded=encode(event);
  assert.ok(encoded.startsWith('https://rlogs.youdao.com/rlog.php?'));
  assert.ok(encoded.includes('user_id=id%2Bwith+space%E4%B8%AD%E6%96%87%21%7E%28%29*'));
  const query=new URL(encoded).searchParams;
  assert.deepEqual([...query.keys()],[...query.keys()].sort());
  assert.deepEqual(Object.fromEntries(query),{
    _npid:'wisdom',_ncat:'actions',client_schema_version:'3',action:'lobsterai_harmony_navigation',
    os_platform:'harmony',uuid:installation.uuid,eventId:event.id,uts:String(event.createdAt),
    keyfrom:'huawei',firstKeyfrom:'official',latestKeyfrom:'huawei',distribution_channel:'huawei',
    ...event.context,...event.fields});
  assert.equal(encoded,encode({...event,fields:{operation:'open',page:'new_task'}}));
});

test('all Android action suffixes are allowed, each with its own metadata, never arbitrary action or payload text',()=>{
  const names=['app_started','lifecycle','auth_action','input_submit','remote_command','device_action','model_selected',
    'agent_selected','voice_input','purchase_action','feedback_action','setting_changed','navigation','recommendation',
    'file_action','history_action','usage_action','search_action','agent_settings_action','conversation_action',
    'check_in_action','storage_action','drawer_action','help_action','pricing_action'];
  for(const name of names) {
    assert.equal(valid(name,{operation:'open'}),true,name);
    assert.equal(valid(name,{prompt:'secret'}),false,name);
    assert.equal(valid(name,{user_id:'injected'}),false,name);
  }
  for(const action of ['not_supported','constructor','toString','__proto__']) assert.equal(valid(action,{}),false);
  for(const key of ['command_id','category','decision','user_id','uuid','text','prompt','uri','__proto__'])
    assert.equal(valid('model_selected',{[key]:'approve'}),false,key);
  for(const operation of ['','private message','https://example.test','hello\n','x'.repeat(97),null,42])
    assert.equal(valid('input_submit',{operation}),false);
  for(const key of ['authorization','userId','_npid','action','environmentURL','owner','conversation','filePath','__proto__'])
    assert.equal(encode({...event,context:{[key]:'secret'}}),undefined);
  assert.equal(encode({...event,context:{user_id:'\ud800'}}),undefined);
});

test('command and operation IDs, channel, boolean and decimal fields follow Android bounds',()=>{
  assert.ok(validRLogUuid(event.id.toUpperCase()));
  for(const bad of ['1-1-1-1-1','',event.id+'0',event.id.slice(1),'not_an_id']) {
    assert.equal(validRLogUuid(bad),false);
    assert.equal(valid('remote_command',{command_id:bad}),false);
    assert.equal(valid('lifecycle',{operation_id:bad}),false);
    assert.equal(rlogUrl(event,{...installation,uuid:bad},'official'),undefined);
  }
  for(const channel of ['A','2abc','official/test','a'.repeat(65),'']) {
    assert.equal(validRLogChannel(channel),false);
    assert.equal(rlogUrl(event,installation,channel),undefined);
    assert.equal(rlogUrl(event,{...installation,firstChannel:channel},'official'),undefined);
  }
  assert.ok(validRLogChannel('a'+'b'.repeat(63)));
  for(const action of ['remote_command','input_submit']) {
    assert.ok(valid(action,{command_id:event.id,attachment_count:'0',duration_ms:'9223372036854775807'}));
    for(const count of ['-1','12.1',' 1','1e3','9223372036854775808','999999999999999999999']) {
      assert.equal(valid(action,{attachment_count:count}),false);
    }
  }
  for(const value of ['true','false','yes','0',true]) {
    const accepted=value==='true'||value==='false';
    assert.equal(valid('voice_input',{has_transcript:value}),accepted);
    assert.equal(valid('feedback_action',{include_logs:value}),accepted);
  }
  for(const createdAt of [NaN,-1,.1,Infinity]) assert.equal(encode({...event,createdAt}),undefined);
});

test('8192 bytes applies to the encoded URL, including the scheme and expansion of Unicode',()=>{
  const build=id=>encode({...event,context:{user_id:id}});
  const size=8192-build('').length;
  assert.equal(build('x'.repeat(size)).length,8192);
  assert.equal(build('x'.repeat(size+1)),undefined);
  assert.equal(build('测'.repeat(Math.ceil((size+1)/9))),undefined);
  assert.equal(build('x'.repeat(9000)),undefined);
});
