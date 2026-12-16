import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../entry/src/main/ets/model/NativeDesktopWebSocket.ets', import.meta.url), 'utf8')
  .replace(/^import .*?;$/gm, '').replace(/^export /gm, '');
const origin = 'https://service.example';
const target = 'wss://service.example/api/remote/v1/ws?ticket=opaque';

function fixture() {
  const calls = [];
  let callback;
  const Socket = runInNewContext(stripTypeScriptTypes(source) + '\nNativeDesktopWebSocket', {
    url: { URL },
    nativeSocket: {
      start(endpoint, fn) { calls.push(['connect', endpoint]); callback = fn; return 19; },
      send(handle, data) { calls.push(['send', handle, data]); return true; },
      close(handle) { calls.push(['close', handle]); }
    }
  });
  const events = [];
  return {calls, events, emit(...args) { callback(...args); }, ws: new Socket({
    onOpen: () => events.push('open'), onMessage: text => events.push(text),
    onClose: code => events.push(code), onError: status => events.push(status)
  })};
}

test('desktop transport accepts only the registered WSS ticket endpoint and HTTPS origin', async () => {
  for (const [endpoint, service] of [
    [target.replace('wss:', 'ws:'), origin], [target, 'http://service.example'],
    [target.replace('service.', 'another.'), origin], [target.replace('.example', '.example:9443'), origin],
    [target.replace('service.', 'user@service.'), origin], [target + '#private', origin],
    [target.replace('/ws?', '/control?'), origin], [target + '&extra=1', origin],
    [target.replace('opaque', ''), origin], [target + '\r\n', origin]
  ]) {
    const f = fixture();
    assert.equal(await f.ws.connect(endpoint, service), false);
    assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  assert.equal(await f.ws.connect(target.replace('.example', '.example:443'), origin), true);
  assert.equal(await f.ws.connect(target, origin), false);
});

test('native events retain close and handshake codes and cannot outlive a connection', async () => {
  const f = fixture();
  assert.equal(await f.ws.send('before open'), false);
  assert.equal(await f.ws.connect(target, origin), true);
  f.emit(1, 0, ''); f.emit(2, 0, 'update');
  assert.equal(await f.ws.send('ack'), true);
  f.emit(3, 4401, '');
  f.emit(2, 0, 'stale');
  assert.deepEqual(f.events, ['open', 'update', 4401]);
  assert.equal(await f.ws.send('stale'), false);
  await f.ws.close();
  assert.deepEqual(f.calls, [['connect', target], ['send', 19, 'ack']]);

  const failed = fixture();
  await failed.ws.connect(target, origin);
  failed.emit(4, 403, '');
  assert.deepEqual(failed.events, [403]);
});

test('closing during a handshake releases the native handle once and drops queued events', async () => {
  const f = fixture();
  await f.ws.connect(target, origin);
  await f.ws.close(); await f.ws.close();
  f.emit(1, 0, ''); f.emit(3, 1000, '');
  assert.deepEqual(f.calls, [['connect', target], ['close', 19]]);
  assert.deepEqual(f.events, []);
  assert.equal(await f.ws.connect(target, origin), false);
});
