import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Socket } from 'node:net';

import { describe, expect, onTestFinished, test, vi } from 'vitest';

import { createHostIpcFetch } from '../../../dsh-bundles/lobsterai-host/plugins/host-ipc-client.mjs';
import { LOBSTER_HOST_IPC_LLM_BASE_URL } from '../../shared/dshEngine/hostConstants';
import { fetchOverHostIpc } from './hostIpcServer';

const url = `${LOBSTER_HOST_IPC_LLM_BASE_URL}/v1/chat/completions`;
const done = Buffer.from('data: [DONE]\n\n');

// Drive the Node events explicitly so the order of cancellation and EOF does
// not depend on socket packet boundaries or the test runner's event loop.
async function openStream(fetchResponse: () => Promise<Response>) {
  const incoming = new http.IncomingMessage(new Socket());
  incoming.statusCode = 200;
  incoming.headers = { 'content-type': 'text/event-stream' };
  const spy = vi.spyOn(http, 'request').mockImplementationOnce((...args) => {
    const respond = args.at(-1);
    if (typeof respond !== 'function') throw new Error('Missing HTTP response callback');
    const request = new EventEmitter() as http.ClientRequest;
    request.end = () => {
      respond(incoming);
      return request;
    };
    return request;
  });
  onTestFinished(() => {
    spy.mockRestore();
    incoming.destroy();
  });
  const response = await fetchResponse();
  return { incoming, reader: response.body!.getReader() };
}

describe.each([
  {
    name: 'DSH',
    fetchResponse: () => {
      const client = createHostIpcFetch('test');
      onTestFinished(() => client.close());
      return client.fetch(url);
    },
  },
  { name: 'main', fetchResponse: () => fetchOverHostIpc('test', url) },
])('$name Host IPC response stream', ({ fetchResponse }) => {
  test('ignores a queued end after the SDK cancels at [DONE]', async () => {
    const { incoming, reader } = await openStream(fetchResponse);
    incoming.emit('data', done);
    expect((await reader.read()).value).toEqual(new Uint8Array(done));
    incoming.complete = true;
    await reader.cancel();
    expect(incoming.destroyed).toBe(true);
    expect(() => incoming.emit('end')).not.toThrow();
    expect((await reader.read()).done).toBe(true);
  });

  test('stops delivery before destroying the response on cancellation', async () => {
    const { incoming, reader } = await openStream(fetchResponse);
    const pending = reader.read();
    const cancelled = reader.cancel();
    incoming.emit('data', done);
    incoming.emit('error', new Error('socket reset during cancellation'));
    incoming.emit('close');
    await cancelled;
    expect(incoming.destroyed).toBe(true);
    expect((await pending).done).toBe(true);
  });

  test('drains queued data on normal completion', async () => {
    const { incoming, reader } = await openStream(fetchResponse);
    incoming.emit('data', done);
    incoming.complete = true;
    incoming.emit('end');
    incoming.emit('close');
    expect((await reader.read()).value).toEqual(new Uint8Array(done));
    expect((await reader.read()).done).toBe(true);
  });

  test('reports a premature close to a waiting reader', async () => {
    const { incoming, reader } = await openStream(fetchResponse);
    const pending = reader.read();
    incoming.emit('close');
    incoming.emit('end');
    await expect(pending).rejects.toThrow(/closed prematurely/);
  });

  test('preserves the original socket error even if end follows', async () => {
    const { incoming, reader } = await openStream(fetchResponse);
    const failure = new Error('connection reset');
    const pending = reader.read();
    incoming.emit('error', failure);
    incoming.emit('end');
    await expect(pending).rejects.toBe(failure);
  });
});
