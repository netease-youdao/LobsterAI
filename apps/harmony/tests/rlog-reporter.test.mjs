import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {RLogReporter} from '../entry/src/main/ets/model/RLogReporter.ts';

const installation={uuid:'ad858bef-774e-401a-90ec-37d089469908',firstChannel:'official'};
const start=1700000000123;
function event(operation='open',revision=1,createdAt=start) {
  return {id:'06e82500-e73c-4985-90c9-ad5b8e01e8f7',createdAt,revision,
    action:'navigation',fields:{operation},context:{user_id:'one'}};
}
function fixture(t,options={}) {
  t.mock.timers.enable({apis:['setTimeout']});
  const state={now:start,reads:0,urls:[],diagnostics:[],cancelled:0,busy:0,peak:0};
  const transport={
    async send(url,permitted){
      assert.equal(permitted(),true);
      state.urls.push(url);
      state.peak=Math.max(++state.busy,state.peak);
      try {return options.send ? await options.send(permitted) : {status:204};} finally {state.busy--;}
    },
    cancel(){state.cancelled++;options.cancel?.();}
  };
  const reporter=new RLogReporter(transport,async()=>{
    state.reads++;
    return options.store ? await options.store() : installation;
  },'huawei',reason=>{state.diagnostics.push(reason);options.log?.()},()=>state.now,options.retry??(()=>0));
  t.after(()=>reporter.close());
  async function tick(ms=0){state.now+=ms;t.mock.timers.tick(ms);await setImmediate();}
  return {reporter,state,tick};
}

test('disabled, background, invalid, stale and closed work cannot trigger identity reads or sends',async t=>{
  const {reporter:r,state:s,tick}=fixture(t);
  r.track(event());
  assert.equal(r.pendingCount(),0);
  r.configure(true,false,1);
  r.track(event('private message'));r.track(event('stale',0));r.track(event());
  await tick();
  assert.equal(r.pendingCount(),1);
  assert.equal(s.reads,0);
  r.configure(false,true,2);
  r.configure(true,true,3);
  r.track(event());
  await tick();
  assert.equal(s.reads,0);
  r.track(event('open',3));
  await tick();
  assert.equal(s.reads,1);
  assert.equal(s.urls.length,1);
  r.track(event('queued',3));
  r.close();r.configure(true,true,4);r.track(event('closed',4));
  await tick();
  assert.equal(r.pendingCount(),0);
  assert.equal(s.urls.length,1);
});

test('expired and future events are discarded before reading installation, 24 hours inclusive',async t=>{
  const {reporter:r,state:s,tick}=fixture(t);
  r.configure(true,true,1);
  r.track(event('old',1,start-86400001));r.track(event('future',1,start+1));
  await tick();await tick();
  assert.equal(s.reads,0);
  r.track(event('valid',1,start-86400000));await tick();
  assert.equal(s.urls.length,1);
  assert.deepEqual(s.diagnostics,['expired']);
});

test('500 slots include the in-flight request and discard the oldest waiting entry, with one rate-limited diagnostic',async t=>{
  const gate=Promise.withResolvers();
  const {reporter:r,state:s,tick}=fixture(t,{send:()=>gate.promise});
  r.configure(true,true,1);r.track(event('first'));
  await tick();
  for(let i=0;i<700;i++) {
    r.track(event('event_'+i));
    assert.ok(r.pendingCount()<=500);
  }
  assert.equal(r.pendingCount(),500);
  assert.deepEqual(s.diagnostics,['overflow']);
  await tick();
  assert.equal(s.urls.length,1);
  gate.resolve({status:204});await setImmediate();
  for(let i=0;i<499;i++) await tick();
  assert.equal(r.pendingCount(),0);
  assert.equal(s.reads,1);
  assert.equal(s.urls.length,500);
  assert.equal(s.peak,1);
  assert.equal(new URL(s.urls[1]).searchParams.get('operation'),'event_201');
  assert.equal(new URL(s.urls.at(-1)).searchParams.get('operation'),'event_699');
});

test('a permission change while loading the installation invalidates that event, even if enabled again',async t=>{
  const gate=Promise.withResolvers();
  const {reporter:r,state:s,tick}=fixture(t,{store:()=>gate.promise});
  r.configure(true,true,1);r.track(event('old'));await tick();
  r.configure(false,true,1);r.configure(true,true,1);r.track(event('new'));
  gate.resolve(installation);await setImmediate();await tick();
  assert.equal(s.urls.length,1);
  assert.equal(new URL(s.urls[0]).searchParams.get('operation'),'new');
});

test('an in-flight failure cannot recreate a revoked event or block the next revision after settlement',async t=>{
  const gate=Promise.withResolvers();
  let probe;
  const {reporter:r,state:s,tick}=fixture(t,{send:permitted=>{
    if(probe) return {status:200};
    probe=permitted;return gate.promise;
  }});
  r.configure(true,true,1);r.track(event('old'));await tick();
  assert.ok(probe());
  r.configure(true,true,2);
  assert.equal(probe(),false);
  r.track(event('new',2));await tick();
  assert.equal(s.urls.length,1);
  gate.resolve({status:503});await setImmediate();await tick();
  assert.deepEqual(s.urls.map(url=>new URL(url).searchParams.get('operation')),['old','new']);
  assert.equal(s.peak,1);assert.equal(r.pendingCount(),0);
});

test('retryable errors share three attempts with a frozen event ID, fields and timestamp',async t=>{
  let calls=0;
  const {reporter:r,state:s,tick}=fixture(t,{send:()=>{
    if(++calls===1)throw Error('private transport message');
    return {status:calls===2?408:503};
  },log:()=>{throw Error('diagnostic failure')}});
  r.configure(true,true,1);
  const input=event();
  r.track(input);
  input.fields.operation='changed';input.context.user_id='two';input.createdAt++;
  for(let i=0;i<5;i++)await tick(1);
  assert.equal(s.urls.length,3);assert.equal(new Set(s.urls).size,1);
  const params=new URL(s.urls[0]).searchParams;
  assert.equal(params.get('operation'),'open');
  assert.equal(params.get('user_id'),'one');
  assert.equal(params.get('uts'),String(start));
  assert.deepEqual(s.diagnostics,['retry','dropped']);
  assert.equal(r.pendingCount(),0);
});

test('permanent failures and redirects are not retried',async t=>{
  const codes=[301,302,400,401,403,404,410,499,600];
  const {reporter:r,state:s,tick}=fixture(t,{send:()=>({status:codes.shift()})});
  r.configure(true,true,1);
  while(codes.length) {
    r.track(event());await tick();
    assert.equal(r.pendingCount(),0);
  }
  assert.deepEqual(s.diagnostics,['dropped']);
});

test('retry delay takes the greater of backoff and capped Retry-After, and remains suspended in background',async t=>{
  let attempts=0;
  const {reporter:r,state:s,tick}=fixture(t,{send:()=>({status:429,retryAfterMillis:++attempts===1?500000:500}),retry:n=>n===1?2000:10000});
  r.configure(true,true,1);r.track(event());await tick();
  r.configure(true,false,1);await tick(190000);assert.equal(s.urls.length,1);
  r.configure(true,true,1);await tick(109999);assert.equal(s.urls.length,1);
  await tick(1);assert.equal(s.urls.length,2);
  await tick(9999);assert.equal(s.urls.length,2);
  await tick(1);assert.equal(s.urls.length,3);
  assert.equal(r.pendingCount(),0);
});

test('a background transition during installation defers the request without spending retry attempts',async t=>{
  const gate=Promise.withResolvers();
  const {reporter:r,state:s,tick}=fixture(t,{store:()=>gate.promise,send:()=>({status:500})});
  r.configure(true,true,1);r.track(event());await tick();
  r.configure(true,false,1);gate.resolve(installation);await tick();
  assert.equal(s.urls.length,0);assert.equal(r.pendingCount(),1);
  r.configure(true,true,1);
  for(let i=0;i<3;i++) await tick();
  assert.equal(s.urls.length,3);assert.equal(r.pendingCount(),0);
});

test('installation failure disables reporting for the lifetime of the reporter',async t=>{
  const {reporter:r,state:s,tick}=fixture(t,{store:()=>{throw Error('private path')}});
  r.configure(true,true,1);r.track(event());r.track(event());await tick();
  r.configure(true,true,2);r.track(event('next',2));await tick();
  assert.equal(s.reads,1);assert.equal(s.urls.length,0);assert.equal(r.pendingCount(),0);
  assert.deepEqual(s.diagnostics,['storage_unavailable']);
});

test('a cancelled wakeup cannot consume its replacement',async t=>{
  const wakes=[];
  t.mock.method(globalThis,'setTimeout',fn=>wakes.push(fn));
  t.mock.method(globalThis,'clearTimeout',()=>{});
  const urls=[];
  const r=new RLogReporter({cancel(){},async send(url){urls.push(url);return {status:204}}},async()=>installation,'official',()=>{},()=>start);
  r.configure(true,true,1);r.track(event());r.configure(true,true,1);
  assert.equal(wakes.length,2);
  wakes[0]();await setImmediate();
  assert.equal(urls.length,0);
  wakes[1]();await setImmediate();
  assert.equal(urls.length,1);assert.equal(r.pendingCount(),0);
  r.close();
});
