import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { SettingsRejected } from '../entry/src/main/ets/model/AgentSettings.ts';
import { remoteHint } from '../entry/src/main/ets/model/RemoteRealtime.ts';

// Exercise the real ArkTS orchestration with deterministic platform callbacks and no remote account.
function loadModel(file, exported, platform) {
  const source = readFileSync(new URL('../entry/src/main/ets/model/' + file, import.meta.url), 'utf8')
    .replace(/^import .*?;$/gm, '').replace(/^export /gm, '');
  return runInNewContext(stripTypeScriptTypes(source) + '\n' + exported, platform);
}

const conn = {origin:'https://test.example', owner:'owner+target', headers:{'X-Remote-Projection-Version':'1'}};
const validTicket = JSON.stringify({wsUrl:conn.origin.replace('https:', 'wss:') + '/api/remote/v1/ws?ticket=test',
  protocolVersion:1, projectionVersion:1, expiresAt:'2099-01-01T00:00:00Z'});
const drain = () => new Promise(resolve => setImmediate(resolve));

function fixture(online, read = async () => validTicket, registerError = undefined, binding = conn) {
  const state = {online, tickets:0, sockets:0, unregistered:false, timers:new Map(), listeners:{}, socketListeners:{}, sent:[], hints:[]};
  let nextTimer = 0;
  const connection = {
    hasDefaultNetSync:() => state.online,
    createNetConnection:() => ({
      on:(event, fn) => { state.listeners[event] = fn; },
      register:fn => fn(registerError),
      unregister:fn => { state.unregistered = true; fn(); }
    })
  };
  const Stream = loadModel('RemoteDesktopStream.ets', 'RemoteDesktopStream', {
    feedbackDiagnostics:{record(){}},connection, url:{URL}, SettingsRejected, remoteHint, util:{generateRandomUUID:() => 'r'+(++nextTimer),TextEncoder:class { encodeInto(data) { return new TextEncoder().encode(data); } }},
    settingsRequest:() => async () => { state.tickets++; return read(); },
    NativeDesktopWebSocket:class {
      constructor(callbacks) { state.socketListeners = callbacks; }
      async close() {}
      async send(raw) { state.sent.push(JSON.parse(raw)); return true; }
      async connect(target, origin) {
        assert.equal(target, JSON.parse(validTicket).wsUrl);
        assert.equal(origin, conn.origin);
        state.sockets++;
        return true;
      }
    },
    setTimeout:(fn, delay) => { state.timers.set(++nextTimer, {fn, delay}); return nextTimer; },
    clearTimeout:id => state.timers.delete(id), setInterval:() => 1, clearInterval:() => {}
  });
  const stream = new Stream(hint => state.hints.push(hint.type));
  stream.start(binding);
  return {stream, state, network(available) {
    state.online = available;
    state.listeners[available ? 'netAvailable' : 'netLost']();
  }};
}

test('negotiated receipts arrive between hello and subscribed, old sockets and legacy servers cannot emit them',async()=>{
  for(const supportsSessionReads of [false,true]){
    const {stream,state}=fixture(true,undefined,undefined,{...conn,supportsSessionReads});
    await drain();
    const send=frame=>state.socketListeners.onMessage(JSON.stringify(frame));
    const receipt={type:'session.read.changed',sessionId:'s',deviceId:'d',runId:'r'};
    send(receipt);
    assert.deepEqual(state.hints,supportsSessionReads?['session.read.flush']:[]);
    send({type:'hello',protocolVersion:1});
    send(receipt);
    send({type:'subscribed',catalog:true,requestId:state.sent[0].requestId});
    send(receipt);
    const expected=supportsSessionReads?['session.read.flush',receipt.type,'session.read.reconcile','reconcile',receipt.type]:['reconcile'];
    assert.deepEqual(state.hints,expected);
    assert.ok(![...state.timers.values()].some(t=>t.delay===5000));
    stream.stop();
    send(receipt);
    assert.deepEqual(state.hints,expected);
  }
});

test('HTTP receipt recovery runs once per outage while the socket is unavailable',async()=>{
  const {stream,state,network}=fixture(false,undefined,undefined,{...conn,supportsSessionReads:true});
  assert.deepEqual(state.hints,[]);
  network(true);
  await drain();
  const reads=()=>state.hints.filter(t=>t.startsWith('session.read.'));
  const fallback=()=>[...state.timers.values()].find(t=>t.delay===5000);
  assert.deepEqual(reads(),['session.read.flush']);
  const first=fallback();
  state.socketListeners.onClose(1006);
  assert.equal(fallback(),first);
  first.fn();
  assert.deepEqual(reads(),['session.read.flush','session.read.reconcile']);
  network(false);
  assert.equal(fallback(),undefined);
  network(true);
  await drain();
  assert.deepEqual(reads(),['session.read.flush','session.read.reconcile','session.read.flush']);
  state.socketListeners.onClose(4403);
  assert.equal(fallback(),undefined);
  stream.stop();
});

test('an offline start issues no tickets, restores immediately once, and ignores callbacks after stopping', async () => {
  const {stream, state, network} = fixture(false);
  assert.equal(state.tickets, 0);
  assert.equal(state.timers.size, 0);
  network(true);
  network(true);
  await drain();
  assert.equal(state.tickets, 1);
  assert.equal(state.sockets, 1);
  network(false);
  assert.equal(state.timers.size, 0);
  stream.stop();
  network(true);
  assert.equal(state.unregistered, true);
  assert.equal(state.tickets, 1);
});

test('loss during a ticket request drops the stale reply after the network returns', async () => {
  const replies = [];
  const {stream, state, network} = fixture(true, () => new Promise(resolve => replies.push(resolve)));
  network(false);
  network(true);
  assert.equal(replies.length, 2);
  replies[1](validTicket);
  await drain();
  replies[0](validTicket);
  await drain();
  assert.equal(state.sockets, 1);
  stream.stop();
});

test('if platform monitoring fails, offline recovery polls connectivity without requesting tickets', async () => {
  const {stream, state} = fixture(false, undefined, {code:1});
  assert.equal(state.tickets, 0);
  const offlineCheck = [...state.timers.values()][0];
  offlineCheck.fn();
  assert.equal(state.tickets, 0);
  state.online = true;
  [...state.timers.values()][0].fn();
  await drain();
  assert.equal(state.sockets, 1);
  stream.stop();
});

test('a changed target stops ticket retries until a new binding is installed', async () => {
  let changed = true;
  const {stream, state, network} = fixture(true, async () => {
    if (changed) throw new SettingsRejected('target changed',47039,409);
    return validTicket;
  });
  await drain();
  network(false);
  network(true);
  assert.equal(state.tickets, 1);
  assert.equal(state.timers.size, 0);
  changed = false;
  stream.start({...conn,owner:'new target'});
  await drain();
  assert.equal(state.sockets, 1);
  stream.stop();
});

test('a stalled ticket request has a hard deadline and cannot open a stale socket afterwards', async () => {
  let release;
  const {stream,state} = fixture(true,() => new Promise(resolve => { release = resolve; }));
  [...state.timers.values()].find(timer => timer.delay === 25000).fn();
  assert.deepEqual(state.hints,['connection.lost']);
  release(validTicket);
  await drain();
  assert.equal(state.sockets,0);
  stream.stop();
});

test('a transport error before the first hello activates HTTP recovery only once across repeated failures', async () => {
  const {stream, state} = fixture(true);
  await drain();
  state.socketListeners.onError(403);
  assert.deepEqual(state.hints,['connection.lost']);
  const retry = [...state.timers.values()][0];
  retry.fn();
  await drain();
  state.socketListeners.onError(403);
  assert.deepEqual(state.hints,['connection.lost']);
  assert.equal(state.tickets,2);
  stream.stop();
});

test('a superseded native socket cannot deliver frames or close the new connection', async () => {
  const {stream, state, network} = fixture(true);
  await drain();
  const previous = state.socketListeners;
  network(false);
  network(true);
  await drain();
  assert.notEqual(previous, state.socketListeners);
  previous.onMessage(JSON.stringify({type:'hello',protocolVersion:1,projectionVersion:1}));
  previous.onClose(4403);
  assert.deepEqual(state.sent,[]);
  state.socketListeners.onMessage(JSON.stringify({type:'hello',protocolVersion:1,projectionVersion:1}));
  assert.equal(state.sent[0].type,'subscribe');
  assert.ok(!state.hints.includes('access.revoked'));
  stream.stop();
});

test('the native transport preserves terminal close codes and never retries revoked access', async () => {
  const {stream, state} = fixture(true);
  await drain();
  state.socketListeners.onClose(4403);
  assert.deepEqual(state.hints,['access.revoked']);
  assert.equal(state.timers.size,0);
  stream.stop();
});

test('missing catalog or session acknowledgement times out and leaves HTTP recovery active', async () => {
  const {stream, state} = fixture(true);
  await drain();
  const initial = [...state.timers.values()].find(timer => timer.delay === 15000);
  initial.fn();
  assert.deepEqual(state.hints,['connection.lost']);
  [...state.timers.values()][0].fn();
  await drain();
  const deliver = frame => state.socketListeners.onMessage(JSON.stringify(frame));
  deliver({type:'hello',protocolVersion:1,projectionVersion:1});
  deliver({type:'subscribed',catalog:true,requestId:state.sent[0].requestId});
  stream.watchSession('s','1');
  assert.equal(stream.watching('s'),false);
  [...state.timers.values()].find(timer => timer.delay === 15000).fn();
  assert.equal(stream.watching('s'),false);
  assert.deepEqual(state.hints,['connection.lost','reconcile','connection.lost']);
  stream.stop();
});

test('target invalidation ignores stale scope and only re-registers once for HTTP 409 / 47039', () => {
  const store = new Map([['remoteInputConnection',conn]]);
  let refreshes = 0;
  const retire = loadModel('RemoteSyncTarget.ets','retireChangedTarget',{
    AppStorage:{get:key => store.get(key),setOrCreate:(key,value) => store.set(key,value)},
    accountService:{syncConnections:async retry => { assert.equal(retry,true); refreshes++; }}
  });
  retire({...conn,owner:'old target'},409,47039);
  retire({...conn,origin:'https://other.example'},409,47039);
  retire(conn,409,47014);
  retire(conn,403,47039);
  assert.equal(store.get('remoteInputConnection'),conn);
  retire(conn,409,47039);
  retire(conn,409,47039);
  assert.equal(store.get('remoteInputConnection'),null);
  assert.equal(refreshes,1);
});

async function connectedSession() {
  const {stream,state,network}=fixture(true);
  await drain();
  const receive=frame=>state.socketListeners.onMessage(JSON.stringify(frame));
  const subscribed=(fields={})=>receive({type:'subscribed',requestId:state.sent.at(-1).requestId,...fields});
  receive({type:'hello',protocolVersion:1,projectionVersion:1});
  subscribed({catalog:true});
  stream.configure(['independent_subscriptions_v1']);
  stream.watchSession('s','1');
  return {stream,state,network,receive,subscribed};
}

test('a missing isolated acknowledgement array falls back without tearing down catalog events',async()=>{
  const {stream,state,subscribed,receive}=await connectedSession();
  assert.equal(state.sent.at(-1).isolateSessions,true);
  subscribed({failedSessions:[]});
  assert.equal(state.sent.at(-1).isolateSessions,undefined);
  subscribed({sessions:[{sessionId:'s'}]});
  assert.equal(stream.watching('s'),true);
  receive({type:'error',code:47002,deviceId:'another'});
  assert.equal(state.hints.at(-1),'access.changed');
  assert.equal(stream.watching('s'),true);
  stream.stop();
});

test('repeated session subscription failures back off independently and respect the server minimum beyond 30s',async()=>{
  const {stream,state,subscribed,receive}=await connectedSession();
  for(const delay of [2000,4000,8000,16000,30000,60000]){
    receive({type:'error',code:47011,requestId:state.sent.at(-1).requestId,retryAfterMs:delay===60000?60000:0});
    const retry=state.timers.get(Math.max(...state.timers.keys()));
    assert.equal(retry.delay,delay);
    retry.fn();
  }
  subscribed({sessions:[{sessionId:'s'}],failedSessions:[]});
  assert.equal(stream.watching('s'),true);
  stream.watchSession('s','2',stream.baselineVersion);
  assert.equal(stream.watching('s'),false);
  assert.equal(state.sent.at(-1).sessions[0].afterSeq,'2');
  receive({type:'error',code:47014,requestId:state.sent.at(-1).requestId});
  const stale=state.timers.get(Math.max(...state.timers.keys()));
  assert.equal(stale.delay,2000);
  stream.watchSession('another','10');
  const sent=state.sent.length;
  stale.fn();
  assert.equal(state.sent.length,sent);
  assert.equal(state.sockets,1);
  stream.stop();
});

test('resync rejects stale snapshots and old acknowledgements after a newer cursor or a new network',async()=>{
  const {stream,state,subscribed,receive,network}=await connectedSession();
  const first=stream.baselineVersion;
  const initialRequest=state.sent.at(-1).requestId;
  stream.watchSession('s','2',first);
  subscribed({requestId:initialRequest,sessions:[{sessionId:'s'}],failedSessions:[]});
  assert.equal(stream.watching('s'),false);
  subscribed({sessions:[{sessionId:'s'}],failedSessions:[]});
  receive({type:'resync.required',sessionId:'s',data:{reason:'refresh'}});
  assert.equal(stream.watching('s'),false);
  const sent=state.sent.length;
  stream.watchSession('s','3',first);
  assert.equal(state.sent.length,sent);
  const baseline=stream.baselineVersion;
  stream.watchSession('s','4',baseline);
  assert.equal(state.sent.at(-1).sessions[0].afterSeq,'4');
  network(false);network(true);await drain();
  receive({type:'hello',protocolVersion:1,projectionVersion:1});
  subscribed({catalog:true});
  stream.watchSession('s','5',baseline);
  assert.equal(state.sent.at(-1).sessions[0].afterSeq,'4');
  assert.notEqual(stream.baselineVersion,baseline);
  stream.stop();
});
