import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { EventEmitter } from 'events';
import type * as http from 'http';
import { describe, expect, test, vi } from 'vitest';

import { DshImageMediaType } from '../../../shared/attachments/constants';
import { DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import {
  defaultHttpRequester,
  type DshHttpRequester,
  DshRemoteError,
  type DshSessionControlFrame,
  DshSessionControlFrameType,
  DshSocketErrorCode,
  DshTypertClient,
  type DshWebSocketLike,
} from './dshTypertClient';

class FakeWebSocket implements DshWebSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.emit('open', {});
  }

  triggerMessage(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }

  private emit(type: string, event: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(event);
    }
  }
}

describe('DshTypertClient', () => {
  test('closing during authorization cancels the outstanding HTTP request', async () => {
    let pending: AbortSignal | undefined;
    const client = new DshTypertClient({
      requester: (_url, options) => new Promise((_resolve, reject) => {
        pending = options.signal;
        pending?.addEventListener('abort', () => reject(pending?.reason), { once: true });
      }),
    });
    const boot = client.connect('http://127.0.0.1:41234/?token=test');
    await client.close();
    expect(pending?.aborted).toBe(true);
    await expect(boot).rejects.toThrow(/closed/);
  });

  test('closing during WebSocket upgrade releases the pending socket immediately', async () => {
    const socket = new FakeWebSocket();
    const webSocketFactory = vi.fn(() => socket);
    const client = new DshTypertClient({
      requester: async () => ({ status: 200, headers: { 'set-cookie': 'peer=test' }, body: '' }),
      webSocketFactory,
    });
    const boot = client.connect('http://127.0.0.1:41234/?token=test');
    await vi.waitFor(() => expect(webSocketFactory).toHaveBeenCalledOnce());
    await client.close();
    expect(socket.readyState).toBe(3);
    await expect(boot).rejects.toThrow(/closed/);
  });

  test.each(['cancel', 'prompt'])('rechecks the %s guard after peer renewal before posting again', async operation => {
    let permitted = true;
    let requests = 0;
    const socket = new FakeWebSocket();
    const client = new DshTypertClient({
      requester: async (_url, options) => {
        if (options.method === 'GET') return { status: 200, headers: { 'set-cookie': 'peer=test' }, body: '' };
        requests++;
        permitted = false;
        return { status: 401, headers: {}, body: '' };
      },
      webSocketFactory: () => { queueMicrotask(() => socket.triggerOpen()); return socket; },
    });
    try {
      const boot = client.connect('http://127.0.0.1:41234/?token=owner');
      await vi.waitFor(() => expect(socket.sent[0]?.endpoint).toBe('$events'));
      socket.triggerMessage({ type: 'item', streamId: socket.sent[0].streamId, value: { type: 'ready', clientId: 'first' } });
      await boot;
      const guard = () => { if (!permitted) throw new Error('authority changed'); };
      const payload = { sessionId: 'native', requestId: 'request' };
      const result = operation === 'prompt' ? client.promptSession({ ...payload, content: [] }, guard)
        : client.callOps(DshOpsAction.CancelRemoteTurn, payload, undefined, guard);
      await expect(result).rejects.toThrow('authority changed');
      expect(requests).toBe(1);
    } finally { await client.close(); }
  });

  test('uses live plugin health without loading row translations and can query the full catalog', async () => {
    const client = new DshTypertClient();
    const inventory = { entries: [], agentPresets: [{ rows: [] }] };
    const ops = vi.spyOn(client, 'callOps').mockResolvedValueOnce(inventory)
      .mockRejectedValueOnce(new Error('Older Host'));
    const call = vi.spyOn(client, 'call').mockResolvedValueOnce(inventory).mockResolvedValue([]);
    await expect(client.listPluginInventory()).resolves.toEqual(inventory);
    expect(ops).toHaveBeenCalledWith(DshOpsAction.PluginRuntimeInventory);
    expect(call).not.toHaveBeenCalled();
    await expect(client.listPluginInventory()).resolves.toEqual(inventory);
    expect(call).toHaveBeenCalledWith('pluginInventory/list', {});
    await client.listPluginBundles(['sample']);
    await client.listPluginBundles();
    expect(call.mock.calls.slice(-2)).toEqual([
      ['pluginManager/listBundles', { options: { names: ['sample'] } }],
      ['pluginManager/listBundles', {}],
    ]);
  });

  test('loads the global model catalog through the DSH 0.3 models service', async () => {
    const client = new DshTypertClient();
    const catalog = { groups: [], failures: [], routableProviders: ['custom'] };
    const call = vi.spyOn(client, 'call').mockResolvedValue(catalog);
    await expect(client.getModelCatalog()).resolves.toEqual(catalog);
    expect(call).toHaveBeenCalledWith('models/catalog', {});
  });

  test('reserves one new blank session ID across a lost creation response', async () => {
    const client = new DshTypertClient();
    const reset = Object.assign(new Error('read reset'), { code: DshSocketErrorCode.ConnectionReset });
    const call = vi.spyOn(client, 'call').mockRejectedValueOnce(reset).mockImplementation(
      async (_method, args) => ({ sessionId: (args?.request as { sessionId: string }).sessionId }),
    );
    const params = { cwd: '/work', agentPreset: 'agent' };
    const created = await client.createSession(params);
    expect(call).toHaveBeenCalledTimes(2);
    const request = call.mock.calls[0][1]?.request;
    expect(request).toEqual({ ...params, sessionId: expect.stringMatching(/^session-[0-9a-f-]{36}$/) });
    expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
    expect(request).toMatchObject({ sessionId: created.sessionId });
    expect(params).not.toHaveProperty('sessionId');
    await client.createSession(params);
    expect(call.mock.calls[2][1]?.request).not.toEqual(request);
  });

  test('a reused claim, a workspace and a prompt cannot be replayed by reset recovery', async () => {
    const client = new DshTypertClient();
    const reset = Object.assign(new Error('read reset'), { code: DshSocketErrorCode.ConnectionReset });
    const call = vi.spyOn(client, 'call').mockRejectedValue(reset);
    await expect(client.createSession({ sessionId: 'existing' })).rejects.toBe(reset);
    await expect(client.createSession({ workspaceId: 'workspace' })).rejects.toBe(reset);
    await expect(client.promptSession({
      sessionId: 'existing', requestId: 'turn', content: [{ type: 'text', text: 'once' }], mode: 'queue',
    })).rejects.toBe(reset);
    expect(call).toHaveBeenCalledTimes(3);
  });

  test('limits blank creation and preset reads to a single retry within the same Host lifetime', async () => {
    const client = new DshTypertClient();
    const reset = Object.assign(new Error('read reset'), { code: DshSocketErrorCode.ConnectionReset });
    const call = vi.spyOn(client, 'call').mockRejectedValue(reset);
    await expect(client.createSession({})).rejects.toBe(reset);
    expect(call).toHaveBeenCalledTimes(2);
    await expect(client.listAgentPresets()).rejects.toBe(reset);
    expect(call).toHaveBeenCalledTimes(4);
    const remote = new DshRemoteError(DshSocketErrorCode.ConnectionReset, 'host rejection');
    call.mockRejectedValueOnce(remote);
    await expect(client.createSession({})).rejects.toBe(remote);
    expect(call).toHaveBeenCalledTimes(5);
    call.mockImplementationOnce(async () => {
      await client.close();
      throw reset;
    });
    await expect(client.createSession({})).rejects.toBe(reset);
    expect(call).toHaveBeenCalledTimes(6);
  });

  test('rejects a substituted session on recovery and stops retrying when the turn is cancelled', async () => {
    const client = new DshTypertClient();
    const reset = Object.assign(new Error('read reset'), { code: DshSocketErrorCode.ConnectionReset });
    const call = vi.spyOn(client, 'call').mockRejectedValueOnce(reset).mockResolvedValueOnce({ sessionId: 'another' });
    await expect(client.createSession({})).rejects.toThrow('reserved blank session');
    const controller = new AbortController();
    call.mockImplementationOnce(async () => {
      controller.abort();
      throw reset;
    });
    await expect(client.createSession({}, controller.signal)).rejects.toBe(reset);
    expect(call).toHaveBeenCalledTimes(3);
    expect(call.mock.calls[2][2]).toBe(controller.signal);
  });

  test('recovers a reset projection read once and propagates a second reset', async () => {
    const client = new DshTypertClient();
    const reset = Object.assign(new Error('socket hang up'), { code: DshSocketErrorCode.ConnectionReset });
    const projection = { values: { subagentCatalog: [] } };
    const call = vi.spyOn(client, 'call').mockRejectedValueOnce(reset).mockResolvedValueOnce(projection)
      .mockRejectedValue(reset);
    await expect(client.getSessionProjections('parent')).resolves.toEqual(projection);
    expect(call.mock.calls[0]).toEqual(call.mock.calls[1]);
    await expect(client.getSessionProjections('parent')).rejects.toBe(reset);
    expect(call).toHaveBeenCalledTimes(4);
  });

  test('does not retry a cancelled projection read or a host application error', async () => {
    const client = new DshTypertClient();
    const controller = new AbortController();
    const reset = Object.assign(new Error('socket hang up'), { code: DshSocketErrorCode.ConnectionReset });
    const call = vi.spyOn(client, 'call').mockImplementationOnce(async () => {
      controller.abort();
      throw reset;
    }).mockRejectedValueOnce(new Error('unknown session'));
    await expect(client.getSessionProjections('parent', controller.signal)).rejects.toBe(reset);
    await expect(client.getSessionProjections('parent')).rejects.toThrow('unknown session');
    expect(call).toHaveBeenCalledTimes(2);
  });

  test('concurrent waiters rejoin the same Host with one fresh API peer after mux loss', async () => {
    const sockets: FakeWebSocket[] = [];
    const grants: string[] = [];
    const cookies: string[] = [];
    const client = new DshTypertClient({
      requester: async url => {
        grants.push(url);
        return { status: 302, headers: { 'set-cookie': `peer=${grants.length}; HttpOnly` }, body: '' };
      },
      webSocketFactory: (_url, headers) => {
        cookies.push(headers.cookie);
        const socket = new FakeWebSocket();
        sockets.push(socket);
        queueMicrotask(() => socket.triggerOpen());
        return socket;
      },
    });
    const finishHandshake = async (index: number) => {
      await vi.waitFor(() => expect(sockets[index]?.sent[0]?.endpoint).toBe('$events'));
      expect(client.isConnected()).toBe(false);
      const socket = sockets[index];
      socket.triggerMessage({ type: 'item', streamId: socket.sent[0].streamId, value: { type: 'ready', clientId: String(index) } });
    };
    try {
      const boot = client.connect('http://127.0.0.1:41234/?token=original');
      await finishHandshake(0);
      await boot;
      sockets[0].close();
      const waiting = client.waitUntilConnected();
      expect(client.waitUntilConnected()).toBe(waiting);
      await finishHandshake(1);
      await waiting;
      expect(client.isConnected()).toBe(true);
      expect(cookies).toEqual(['peer=1', 'peer=2']);
      expect(grants[1]).toBe(grants[0]);
      sockets[1].close();
      const closed = expect(client.waitUntilConnected()).rejects.toMatchObject({ code: 'gateway/closed' });
      await client.close();
      await closed;
    } finally {
      await client.close();
    }
  });

  test('authenticates via /connect, establishes $events, invokes unary RPC & ops, and answers waterfall events', async () => {
    const httpLog: Array<{ url: string; method: string; headers?: Record<string, string>; body?: string }> = [];
    const fakeWs = new FakeWebSocket();

    const requester: DshHttpRequester = async (url, options) => {
      httpLog.push({ url, method: options.method, headers: options.headers, body: options.body });

      if (url.includes('/connect?')) {
        return {
          status: 302,
          headers: { 'set-cookie': ['dsh-auth-abc=signed-val; Path=/; HttpOnly'] },
          body: '',
        };
      }

      if (url.endsWith('/api/lobsterai/ops')) {
        const req = JSON.parse(options.body ?? '{}') as { action: string };
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ ok: true, result: { action: req.action, healthy: true } }),
        };
      }

      if (url.endsWith('/api/session/create')) {
        const req = JSON.parse(options.body ?? '{}') as { rpcId: string };
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            type: 'server-response',
            rpcId: req.rpcId,
            result: { ok: true, value: { sessionId: 'session-42' } },
          }),
        };
      }

      if (url.endsWith('/api/$events/result')) {
        const req = JSON.parse(options.body ?? '{}') as { rpcId: string };
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            type: 'server-response',
            rpcId: req.rpcId,
            result: { ok: true, value: null },
          }),
        };
      }

      return { status: 404, headers: {}, body: 'not found' };
    };

    const client = new DshTypertClient({
      requester,
      webSocketFactory: (_wsUrl, headers) => {
        expect(headers.cookie).toBe('dsh-auth-abc=signed-val');
        queueMicrotask(() => {
          fakeWs.triggerOpen();
          queueMicrotask(() => {
            const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
            expect(openEvents).toBeDefined();
            fakeWs.triggerMessage({
              type: 'item',
              streamId: openEvents!.streamId,
              value: { type: 'ready', clientId: 'client-1', host: { home: '/tmp/dsh-home' } },
            });
          });
        });
        return fakeWs;
      },
    });

    client.onWaterfall('approval/request', async (evt) => {
      expect(evt.agentId).toBe('session-42');
      expect(evt.request.toolName).toBe('bash');
      return { kind: 'result', value: 'allowed-once' };
    });

    const connected = await client.connect('http://127.0.0.1:41234/?token=secret-token');
    expect(connected).toEqual({ origin: 'http://127.0.0.1:41234', hostHome: '/tmp/dsh-home' });
    expect(client.isConnected()).toBe(true);

    const created = await client.createSession({ cwd: '/work' });
    expect(created.sessionId).toBe('session-42');

    const health = await client.callOps<{ action: string; healthy: boolean }>(DshOpsAction.Health);
    expect(health).toEqual({ action: 'health', healthy: true });

    // Deliver a forwarded waterfall approval request over $events and verify $events/result reply.
    const eventsStreamId = fakeWs.sent.find((m) => m.endpoint === '$events')!.streamId as string;
    fakeWs.triggerMessage({
      type: 'item',
      streamId: eventsStreamId,
      value: {
        type: 'waterfall',
        event: 'approval/request',
        eventId: 'evt-99',
        agentId: 'session-42',
        request: { toolName: 'bash', reason: 'Run command' },
      },
    });

    await new Promise((r) => setTimeout(r, 20));
    const resultCall = httpLog.find((entry) => entry.url.endsWith('/api/$events/result'));
    expect(resultCall).toBeDefined();
    const resultBody = JSON.parse(resultCall!.body!) as {
      payload: { args: { clientId: string; eventId: string; outcome: { kind: string; value: string } } };
    };
    expect(resultBody.payload.args).toEqual({
      clientId: 'client-1',
      eventId: 'evt-99',
      outcome: { kind: 'result', value: 'allowed-once' },
    });

    await client.close();
  });

  test('late cleanup of a cancelled approval preserves cancellation of the replacement', async () => {
    const socket = new FakeWebSocket();
    const webSocketFactory = vi.fn(() => socket);
    const client = new DshTypertClient({
      requester: async () => ({ status: 200, headers: { 'set-cookie': 'peer=test' }, body: '' }),
      webSocketFactory,
    });
    const signals: AbortSignal[] = [];
    const first = Promise.withResolvers<void>();
    client.onWaterfall('approval/request', async ({ signal }) => {
      signals.push(signal);
      if (signals.length === 1) await first.promise;
      else await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      return { kind: 'next' };
    });
    try {
      const connected = client.connect('http://127.0.0.1:41234/?token=test');
      await vi.waitFor(() => expect(webSocketFactory).toHaveBeenCalledOnce());
      socket.triggerOpen();
      await vi.waitFor(() => expect(socket.sent.some(frame => frame.endpoint === '$events')).toBe(true));
      const streamId = socket.sent.find(frame => frame.endpoint === '$events')!.streamId;
      const send = (value: Record<string, unknown>) => socket.triggerMessage({ type: 'item', streamId, value });
      send({ type: 'ready', clientId: 'test' });
      await connected;
      const event = { type: 'waterfall', event: 'approval/request', eventId: 'same', agentId: 'native', request: {} };
      send(event);
      send({ type: 'cancel', eventId: event.eventId });
      send(event);
      await vi.waitFor(() => expect(signals).toHaveLength(2));
      expect(signals.map(signal => signal.aborted)).toEqual([true, false]);
      first.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      send({ type: 'cancel', eventId: event.eventId });
      await vi.waitFor(() => expect(signals[1].aborted).toBe(true));
    } finally {
      first.resolve();
      await client.close();
    }
  });

  test('streams multiplexed frames and propagates RemoteError', async () => {
    const fakeWs = new FakeWebSocket();
    const requester: DshHttpRequester = async (url) => {
      if (url.includes('/connect?')) {
        return {
          status: 302,
          headers: { 'set-cookie': ['dsh-auth-x=1; Path=/'] },
          body: '',
        };
      }
      return { status: 200, headers: {}, body: '{}' };
    };

    const client = new DshTypertClient({
      requester,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.triggerOpen();
          queueMicrotask(() => {
            const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
            fakeWs.triggerMessage({
              type: 'item',
              streamId: openEvents!.streamId,
              value: { type: 'ready', clientId: 'c1', host: { home: '/tmp' } },
            });
          });
        });
        return fakeWs;
      },
    });

    await client.connect('http://127.0.0.1:41234/?token=tok');

    const stream = client.followSession<{ type: string; text?: string }>({
      address: { kind: 'session', sessionId: 's1' },
      assistantStream: true,
    });

    const received: Array<{ type: string; text?: string }> = [];
    const consumePromise = (async () => {
      for await (const item of stream) {
        received.push(item);
      }
    })();

    await new Promise((r) => setTimeout(r, 10));
    const followOpen = fakeWs.sent.find((m) => m.endpoint === 'session/follow');
    expect(followOpen).toBeDefined();
    const sid = followOpen!.streamId as string;

    fakeWs.triggerMessage({ type: 'item', streamId: sid, value: { type: 'snapshot' } });
    fakeWs.triggerMessage({ type: 'item', streamId: sid, value: { type: 'chunk', text: 'hello' } });
    fakeWs.triggerMessage({
      type: 'error',
      streamId: sid,
      error: { code: 'session/not-found', message: 'missing', details: {} },
    });

    await expect(consumePromise).rejects.toThrow(DshRemoteError);
    expect(received).toEqual([{ type: 'snapshot' }, { type: 'chunk', text: 'hello' }]);

    await client.close();
  });

  test('executeCommand posts exact commands/execute contract and handles goal, compact, and unresolved results', async () => {
    const fakeWs = new FakeWebSocket();
    const commandRequests: Array<{ url: string; payload: Record<string, unknown> }> = [];

    const requester: DshHttpRequester = async (url, options) => {
      if (url.includes('/connect?')) {
        return {
          status: 302,
          headers: { 'set-cookie': ['dsh-auth-cmd=ok; Path=/'] },
          body: '',
        };
      }
      if (url.endsWith('/api/commands/execute')) {
        const parsed = JSON.parse(options.body ?? '{}') as {
          rpcId: string;
          method: string;
          payload: { args: Record<string, unknown> };
        };
        commandRequests.push({ url, payload: parsed });
        const line = String(parsed.payload.args.line ?? '');
        if (line === '/unknown') {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              type: 'server-response',
              rpcId: parsed.rpcId,
              result: { ok: true },
            }),
          };
        }
        if (line === '/compact') {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              type: 'server-response',
              rpcId: parsed.rpcId,
              result: {
                ok: true,
                value: {
                  commandId: 'cmd-compact',
                  result: {
                    kind: 'success',
                    text: 'Compacted 4 history items (~1200 tokens).',
                    sourceEventSeq: 12,
                  },
                },
              },
            }),
          };
        }
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            type: 'server-response',
            rpcId: parsed.rpcId,
            result: {
              ok: true,
              value: {
                commandId: 'cmd-1',
                result: { kind: 'success', text: 'Goal created' },
              },
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: 'not found' };
    };

    const client = new DshTypertClient({
      requester,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.triggerOpen();
          queueMicrotask(() => {
            const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
            fakeWs.triggerMessage({
              type: 'item',
              streamId: openEvents!.streamId,
              value: { type: 'ready', clientId: 'c-cmd', host: { home: '/tmp' } },
            });
          });
        });
        return fakeWs;
      },
    });

    await client.connect('http://127.0.0.1:41234/?token=tok');

    const res1 = await client.executeCommand({
      agentId: 'session-42',
      line: '/goal Build release checklist',
    });
    expect(res1).toEqual({
      commandId: 'cmd-1',
      result: { kind: 'success', text: 'Goal created' },
    });
    expect(commandRequests[0].payload).toMatchObject({
      type: 'client-request',
      method: 'commands/execute',
      payload: {
        args: {
          agentId: 'session-42',
          line: '/goal Build release checklist',
          submittedAttachments: [],
        },
      },
    });
    expect(Object.keys((commandRequests[0].payload.payload as { args: Record<string, unknown> }).args).sort()).toEqual([
      'agentId',
      'line',
      'submittedAttachments',
    ]);

    const res2 = await client.executeCommand({
      agentId: 'session-42',
      line: '/goal edit With image',
      submittedAttachments: [
        { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: 'spec.png' },
      ],
    });
    expect(res2?.result.kind).toBe('success');
    expect((commandRequests[1].payload.payload as { args: { submittedAttachments: unknown[] } }).args.submittedAttachments).toEqual([
      { type: 'image', mediaType: 'image/png', data: 'iVBORw0KGgo=', name: 'spec.png' },
    ]);

    const compactRes = await client.executeCommand({
      agentId: 'session-99',
      line: '/compact',
    });
    expect(compactRes).toEqual({
      commandId: 'cmd-compact',
      result: {
        kind: 'success',
        text: 'Compacted 4 history items (~1200 tokens).',
        sourceEventSeq: 12,
      },
    });
    expect(commandRequests[2].payload).toMatchObject({
      type: 'client-request',
      method: 'commands/execute',
      payload: {
        args: {
          agentId: 'session-99',
          line: '/compact',
          submittedAttachments: [],
        },
      },
    });

    const resUnknown = await client.executeCommand({
      agentId: 'session-42',
      line: '/unknown',
    });
    expect(resUnknown).toBeUndefined();

    await client.close();
  });

  test('calls pluginManager/listVersions and pluginManager/updateBundle and emits forwarded plugin events', async () => {
    const fakeWs = new FakeWebSocket();
    const rpcCalls: Array<{ method: string; args: Record<string, unknown> }> = [];

    const requester: DshHttpRequester = async (url, options) => {
      if (url.includes('/connect')) {
        return {
          status: 204,
          headers: { 'set-cookie': 'dsh_session=plugin-sess; HttpOnly' },
          body: '',
        };
      }
      if (url.endsWith('/api/pluginManager/listVersions') || url.endsWith('/api/pluginManager/updateBundle')) {
        const parsed = JSON.parse(options.body ?? '{}') as {
          rpcId: string;
          method: string;
          payload?: { args?: Record<string, unknown> };
        };
        rpcCalls.push({ method: parsed.method, args: parsed.payload?.args ?? {} });

        if (parsed.method === 'pluginManager/listVersions') {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              type: 'server-response',
              rpcId: parsed.rpcId,
              result: {
                ok: true,
                value: {
                  status: 'listed',
                  installed: '1.0.0',
                  registry: 'https://registry.npmmirror.com/',
                  attempts: [{ registry: 'https://registry.npmmirror.com/' }],
                  versions: [
                    {
                      version: '1.2.0',
                      tags: ['latest'],
                      prerelease: false,
                      bundle: true,
                    },
                  ],
                  omitted: 0,
                },
              },
            }),
          };
        }

        if (parsed.method === 'pluginManager/updateBundle') {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              type: 'server-response',
              rpcId: parsed.rpcId,
              result: {
                ok: true,
                value: {
                  from: '1.0.0',
                  to: '1.2.0',
                  step: 'install',
                  result: {
                    changed: true,
                    application: 'applied',
                    stage: 'enable',
                    target: '@acme/tool',
                    bundle: '@acme/tool',
                    version: '1.2.0',
                  },
                },
              },
            }),
          };
        }
      }
      return { status: 404, headers: {}, body: 'not found' };
    };

    const client = new DshTypertClient({
      requester,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.triggerOpen();
          queueMicrotask(() => {
            const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
            fakeWs.triggerMessage({
              type: 'item',
              streamId: openEvents!.streamId,
              value: { type: 'ready', clientId: 'c-plugin', host: { home: '/tmp' } },
            });
          });
        });
        return fakeWs;
      },
    });

    await client.connect('http://127.0.0.1:41234/?token=tok');

    const updateStates: unknown[] = [];
    const installStates: unknown[] = [];
    const installLogs: unknown[] = [];
    const pluginChanges: unknown[] = [];
    client.on('remote:plugin-manager/update-state', (payload) => updateStates.push(payload));
    client.on('remote:plugin-manager/install-state', (payload) => installStates.push(payload));
    client.on('remote:plugin-manager/install-log', (payload) => installLogs.push(payload));
    client.on('remote:plugin-manager/changed', (payload) => pluginChanges.push(payload));

    const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
    fakeWs.triggerMessage({
      type: 'item',
      streamId: openEvents!.streamId,
      value: {
        type: 'emit',
        event: 'plugin-manager/install-state',
        args: [{ requestId: 'ins-1', phase: 'installing', attempt: { registry: null, index: 1, total: 2 } }],
      },
    });
    fakeWs.triggerMessage({
      type: 'item',
      streamId: openEvents!.streamId,
      value: {
        type: 'emit',
        event: 'plugin-manager/install-log',
        args: [{ requestId: 'ins-1', jobId: 'job-1', argv: ['pnpm', 'add', 'foo'], cwd: '/tmp', stream: 'stdout', text: 'Adding foo\n' }],
      },
    });
    fakeWs.triggerMessage({
      type: 'item',
      streamId: openEvents!.streamId,
      value: {
        type: 'emit',
        event: 'plugin-manager/update-state',
        args: [{ requestId: 'upd-1', step: 'removing' }],
      },
    });
    fakeWs.triggerMessage({
      type: 'item',
      streamId: openEvents!.streamId,
      value: {
        type: 'emit',
        event: 'plugin-manager/changed',
        args: [{ reason: 'install' }],
      },
    });

    const versions = await client.listPluginVersions('@acme/tool', {
      registry: 'https://registry.npmmirror.com/',
    });
    expect(versions.status).toBe('listed');
    expect(rpcCalls[0]).toEqual({
      method: 'pluginManager/listVersions',
      args: {
        name: '@acme/tool',
        options: { registry: 'https://registry.npmmirror.com/' },
      },
    });

    const updated = await client.updatePluginBundle('@acme/tool', '1.2.0', {
      registry: 'https://registry.npmmirror.com/',
      requestId: 'upd-1',
    });
    expect(updated.step).toBe('install');
    expect(updated.result.application).toBe('applied');
    expect(rpcCalls[1]).toEqual({
      method: 'pluginManager/updateBundle',
      args: {
        name: '@acme/tool',
        version: '1.2.0',
        options: {
          registry: 'https://registry.npmmirror.com/',
          requestId: 'upd-1',
        },
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(installStates).toEqual([
      { requestId: 'ins-1', phase: 'installing', attempt: { registry: null, index: 1, total: 2 } },
    ]);
    expect(installLogs).toEqual([
      { requestId: 'ins-1', jobId: 'job-1', argv: ['pnpm', 'add', 'foo'], cwd: '/tmp', stream: 'stdout', text: 'Adding foo\n' },
    ]);
    expect(updateStates).toEqual([{ requestId: 'upd-1', step: 'removing' }]);
    expect(pluginChanges).toEqual([{ reason: 'install' }]);

    await client.close();
  });

  test('observeSessionControl opens session/control stream and yields baseline and projection frames', async () => {
    const fakeWs = new FakeWebSocket();
    const requester: DshHttpRequester = async (url) => {
      if (url.includes('/connect?')) {
        return {
          status: 302,
          headers: { 'set-cookie': ['dsh-auth-ctl=1; Path=/'] },
          body: '',
        };
      }
      return { status: 200, headers: {}, body: '{}' };
    };

    const client = new DshTypertClient({
      requester,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.triggerOpen();
          queueMicrotask(() => {
            const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
            fakeWs.triggerMessage({
              type: 'item',
              streamId: openEvents!.streamId,
              value: { type: 'ready', clientId: 'c-ctl', host: { home: '/tmp' } },
            });
          });
        });
        return fakeWs;
      },
    });

    await client.connect('http://127.0.0.1:41234/?token=tok');

    const frames: DshSessionControlFrame[] = [];
    const consumePromise = (async () => {
      for await (const frame of client.observeSessionControl()) {
        frames.push(frame);
      }
    })();

    await vi.waitFor(() => {
      expect(fakeWs.sent.some((m) => m.endpoint === 'session/control')).toBe(true);
    });
    const openFrame = fakeWs.sent.find((m) => m.endpoint === 'session/control')!;
    expect(openFrame.payload).toEqual({ args: {} });
    const streamId = openFrame.streamId as string;

    const baselineFrame: DshSessionControlFrame = {
      type: DshSessionControlFrameType.Baseline,
      value: {
        projections: {
          'dsh-1': {
            asOfSeq: 4,
            values: {
              contextPressure: { projectedTokens: 12_000, contextWindow: 200_000 },
              contextBreakdown: { systemTokens: 3_000, toolsTokens: 2_000, messageTokens: 7_000 },
            },
          },
        },
      },
    };
    const projectionFrame: DshSessionControlFrame = {
      type: DshSessionControlFrameType.Projection,
      sessionId: 'dsh-1',
      seq: 5,
      changes: [
        { key: 'contextPressure', val: { projectedTokens: 15_000, contextWindow: 200_000 } },
      ],
    };

    fakeWs.triggerMessage({ type: 'item', streamId, value: baselineFrame });
    fakeWs.triggerMessage({ type: 'item', streamId, value: projectionFrame });
    fakeWs.triggerMessage({ type: 'end', streamId });

    await consumePromise;
    expect(frames).toEqual([baselineFrame, projectionFrame]);

    await client.close();
  });

  test('calls all 7 goals/* Typert RPCs with exact DSH parameter names', async () => {
    const fakeWs = new FakeWebSocket();
    const calls: Array<{ method: string; args: unknown }> = [];
    const sampleView = {
      id: 'goal-1',
      revision: 1,
      objective: 'Ship',
      phase: 'active',
      maxGoalRounds: 100,
      roundsStarted: 0,
      createdAt: 1,
      updatedAt: 1,
      activation: 'armed',
    };

    const requester: DshHttpRequester = async (url, options) => {
      if (url.includes('/connect?')) {
        return {
          status: 204,
          headers: { 'set-cookie': 'dsh_session=goal-sess; HttpOnly' },
          body: '',
        };
      }
      if (url.includes('/api/goals/')) {
        const parsed = JSON.parse(options.body ?? '{}') as {
          rpcId: string;
          method: string;
          payload: { args: unknown };
        };
        calls.push({ method: parsed.method, args: parsed.payload.args });
        const value = parsed.method === 'goals/create'
          ? { ref: { id: 'goal-1', revision: 1 } }
          : parsed.method === 'goals/clear'
            ? { id: 'goal-1', revision: 2 }
            : sampleView;
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            type: 'server-response',
            rpcId: parsed.rpcId,
            result: { ok: true, value },
          }),
        };
      }
      return { status: 404, headers: {}, body: 'not found' };
    };

    const client = new DshTypertClient({
      requester,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.triggerOpen();
          queueMicrotask(() => {
            const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
            fakeWs.triggerMessage({
              type: 'item',
              streamId: openEvents!.streamId,
              value: { type: 'ready', clientId: 'c-goal', host: { home: '/tmp' } },
            });
          });
        });
        return fakeWs;
      },
    });
    await client.connect('http://127.0.0.1:43210/?token=tok');

    const ref = { id: 'goal-1', revision: 1 };
    await client.getGoal('sess-1');
    await client.createGoal('sess-1', { objective: 'Ship', maxGoalRounds: 100 });
    await client.editGoal('sess-1', ref, { objective: 'Ship v2', maxGoalRounds: 120 });
    await client.pauseGoal('sess-1', ref);
    await client.resumeGoal('sess-1', ref);
    await client.completeGoal('sess-1', ref);
    await client.clearGoal('sess-1', ref);

    expect(calls).toEqual([
      { method: 'goals/get', args: { agentId: 'sess-1' } },
      { method: 'goals/create', args: { agentId: 'sess-1', request: { objective: 'Ship', maxGoalRounds: 100 } } },
      { method: 'goals/edit', args: { agentId: 'sess-1', ref, request: { objective: 'Ship v2', maxGoalRounds: 120 } } },
      { method: 'goals/pause', args: { agentId: 'sess-1', ref } },
      { method: 'goals/resume', args: { agentId: 'sess-1', ref } },
      { method: 'goals/complete', args: { agentId: 'sess-1', ref } },
      { method: 'goals/clear', args: { agentId: 'sess-1', ref } },
    ]);
    // The host's parameter name (agent) differs from the wire key (agentId).
    // Check the actual bundled schema as well when a runtime is installed.
    const descriptor = resolve('vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-goal/lib/typert.host.js');
    if (existsSync(descriptor)) {
      const { TYPERT } = await import(pathToFileURL(descriptor).href);
      for (const call of calls) {
        const operation = TYPERT.invocations.find((entry: { service: string; method: string }) =>
          `${entry.service}/${entry.method}` === call.method);
        const keys = operation.parameters.map((param: { wire?: string; name: string }) => param.wire ?? param.name);
        expect(Object.keys(call.args as object).sort()).toEqual(keys.sort());
      }
    }

    await client.close();
  });

  test('calls agentPresets/list RPC and returns preset metadata', async () => {
    const fakeWs = new FakeWebSocket();
    let seenMethod = '';

    const requester: DshHttpRequester = async (url, options) => {
      if (url.includes('/connect?')) {
        return {
          status: 204,
          headers: { 'set-cookie': 'dsh_session=preset-sess; HttpOnly' },
          body: '',
        };
      }
      if (url.endsWith('/api/agentPresets/list')) {
        const parsed = JSON.parse(options.body ?? '{}') as { rpcId: string; method: string };
        seenMethod = parsed.method;
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            type: 'server-response',
            rpcId: parsed.rpcId,
            result: {
              ok: true,
              value: {
                presets: [
                  { id: 'lobsterai', name: 'LobsterAI', isDefault: true },
                  { id: 'pi', name: 'Pi', description: 'Minimal coding agent', order: 10, isDefault: false },
                ],
              },
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: 'not found' };
    };

    const client = new DshTypertClient({
      requester,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.triggerOpen();
          queueMicrotask(() => {
            const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
            fakeWs.triggerMessage({
              type: 'item',
              streamId: openEvents!.streamId,
              value: { type: 'ready', clientId: 'c-preset', host: { home: '/tmp' } },
            });
          });
        });
        return fakeWs;
      },
    });

    await client.connect('http://127.0.0.1:41234/?token=tok');
    const result = await client.listAgentPresets();
    expect(seenMethod).toBe('agentPresets/list');
    expect(result.presets).toEqual([
      { id: 'lobsterai', name: 'LobsterAI', isDefault: true },
      { id: 'pi', name: 'Pi', description: 'Minimal coding agent', order: 10, isDefault: false },
    ]);

    await client.close();
  });

  test('uploads session images and files via binary POST with 401 peer cookie refresh and DSH error parsing', async () => {
    const fakeWs = new FakeWebSocket();
    let grantCalls = 0;
    let uploadCalls = 0;
    const seenUploads: Array<{ url: string; contentType?: string; cookie?: string; bodyLen: number }> = [];

    const requester: DshHttpRequester = async (url, init) => {
      if (url.includes('?token=')) {
        grantCalls += 1;
        return { status: 302, headers: { 'set-cookie': `peer=p${grantCalls}; HttpOnly` }, body: '' };
      }
      if (url.includes('/api/session/uploadFileBinary')) {
        uploadCalls += 1;
        seenUploads.push({
          url,
          contentType: init.headers?.['content-type'],
          cookie: init.headers?.cookie,
          bodyLen: Buffer.isBuffer(init.body) ? init.body.byteLength : 0,
        });
        if (uploadCalls === 1) {
          return { status: 401, headers: {}, body: 'expired peer' };
        }
        if (url.includes('mediaType=')) {
          return {
            status: 200,
            headers: {},
            body: JSON.stringify({
              ok: true,
              value: {
                receiptId: 'rcpt-img-1',
                image: {
                  attachmentId: `sha256:${'a'.repeat(64)}`,
                  mediaType: DshImageMediaType.Png,
                  bytes: 4,
                  width: 1,
                  height: 1,
                  name: 'wechat.png',
                },
              },
            }),
          };
        }
        if (url.includes('name=bad.bin')) {
          return {
            status: 413,
            headers: {},
            body: JSON.stringify({
              ok: false,
              error: { code: 'session/attachment-too-large', message: 'Attachment exceeds limit' },
            }),
          };
        }
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({
            ok: true,
            value: {
              receiptId: 'rcpt-file-1',
              file: {
                attachmentId: `sha256:${'b'.repeat(64)}`,
                name: 'data.csv',
                bytes: 5,
              },
            },
          }),
        };
      }
      return { status: 404, headers: {}, body: 'not found' };
    };

    const client = new DshTypertClient({
      requester,
      webSocketFactory: () => {
        queueMicrotask(() => {
          fakeWs.triggerOpen();
          queueMicrotask(() => {
            const openEvents = fakeWs.sent.find((m) => m.endpoint === '$events');
            fakeWs.triggerMessage({
              type: 'item',
              streamId: openEvents!.streamId,
              value: { type: 'ready', clientId: 'c-upload', host: { home: '/tmp' } },
            });
          });
        });
        return fakeWs;
      },
    });

    await client.connect('http://127.0.0.1:41234/?token=tok');

    const imgRes = await client.uploadSessionImage({
      sessionId: 'sess-1',
      bytes: Buffer.from([1, 2, 3, 4]),
      mediaType: DshImageMediaType.Png,
      name: 'wechat.png',
    });
    expect(imgRes.receiptId).toBe('rcpt-img-1');
    expect(grantCalls).toBe(2);
    expect(seenUploads[0]?.cookie).toBe('peer=p1');
    expect(seenUploads[1]?.cookie).toBe('peer=p2');
    expect(seenUploads[1]?.contentType).toBe('application/octet-stream');
    expect(seenUploads[1]?.bodyLen).toBe(4);

    const fileRes = await client.uploadSessionFile({
      sessionId: 'sess-1',
      bytes: Buffer.from('a,b\n1'),
      name: 'data.csv',
    });
    expect(fileRes.receiptId).toBe('rcpt-file-1');
    expect(seenUploads[2]?.url).not.toContain('mediaType=');

    await expect(client.uploadSessionFile({
      sessionId: 'sess-1',
      bytes: Buffer.from('x'),
      name: 'bad.bin',
    })).rejects.toMatchObject({
      code: 'session/attachment-too-large',
      message: 'Attachment exceeds limit',
    });

    await client.close();
  });

  test('passes the required named request argument to session/list', async () => {
    const client = new DshTypertClient();
    const sessions = { items: [{ sessionId: 'sess-1' }] };
    const call = vi.spyOn(client, 'call').mockResolvedValue(sessions);

    await expect(client.listSessions()).resolves.toEqual(sessions);
    expect(call).toHaveBeenCalledWith('session/list', { _request: {} });
  });
});

function createFakeHttpRequest(
  outcomes: Array<
    | { kind: 'error'; error: NodeJS.ErrnoException }
    | { kind: 'response'; status: number; body: string }
  >,
) {
  let attempt = 0;
  const request = vi.fn((_options: unknown, onResponse?: (res: http.IncomingMessage) => void) => {
    const current = outcomes[Math.min(attempt, outcomes.length - 1)];
    attempt += 1;
    const req = Object.assign(new EventEmitter(), {
      write: vi.fn(),
      end: vi.fn(() => {
        queueMicrotask(() => {
          if (current.kind === 'error') {
            req.emit('error', current.error);
            return;
          }
          const res = Object.assign(new EventEmitter(), {
            statusCode: current.status,
            headers: {},
          }) as unknown as http.IncomingMessage;
          onResponse?.(res);
          res.emit('data', Buffer.from(current.body, 'utf8'));
          res.emit('end');
        });
      }),
      destroy: vi.fn(),
    });
    return req as unknown as http.ClientRequest;
  });
  return request as unknown as typeof http.request;
}

describe('defaultHttpRequester loopback EACCES retry', () => {
  const makeConnectEacces = () => Object.assign(
    new Error('connect EACCES 127.0.0.1:52027 - Local (undefined:undefined)'),
    { code: DshSocketErrorCode.AccessDenied, syscall: 'connect' },
  ) as NodeJS.ErrnoException;

  test('retries transient loopback connect EACCES and succeeds when a later attempt connects', async () => {
    const request = createFakeHttpRequest([
      { kind: 'error', error: makeConnectEacces() },
      { kind: 'error', error: makeConnectEacces() },
      { kind: 'response', status: 200, body: '{"ok":true}' },
    ]);

    const response = await defaultHttpRequester(
      'http://127.0.0.1:52027/api/lobsterai/ops',
      { method: 'POST', body: '{"action":"ping"}' },
      { request, retryDelaysMs: [0, 0] },
    );

    expect(response).toEqual({ status: 200, headers: {}, body: '{"ok":true}' });
    expect(request).toHaveBeenCalledTimes(3);
  });

  test('fails fast after exhausting bounded retries on persistent loopback connect EACCES', async () => {
    const persistent = makeConnectEacces();
    const request = createFakeHttpRequest([{ kind: 'error', error: persistent }]);

    await expect(
      defaultHttpRequester(
        'http://127.0.0.1:52027/api/session/prompt',
        { method: 'POST', body: '{}' },
        { request, retryDelaysMs: [0, 0] },
      ),
    ).rejects.toBe(persistent);
    expect(request).toHaveBeenCalledTimes(3);
  });

  test('does not retry non-loopback EACCES, non-connect EACCES, or other socket errors', async () => {
    const remoteRequest = createFakeHttpRequest([{ kind: 'error', error: makeConnectEacces() }]);
    await expect(
      defaultHttpRequester(
        'https://example.com/api/test',
        { method: 'GET' },
        { request: remoteRequest, retryDelaysMs: [0, 0] },
      ),
    ).rejects.toMatchObject({ code: DshSocketErrorCode.AccessDenied });
    expect(remoteRequest).toHaveBeenCalledTimes(1);

    const writeEacces = Object.assign(new Error('write EACCES'), {
      code: DshSocketErrorCode.AccessDenied,
      syscall: 'write',
    }) as NodeJS.ErrnoException;
    const writeRequest = createFakeHttpRequest([{ kind: 'error', error: writeEacces }]);
    await expect(
      defaultHttpRequester(
        'http://127.0.0.1:52027/api/test',
        { method: 'POST', body: '{}' },
        { request: writeRequest, retryDelaysMs: [0, 0] },
      ),
    ).rejects.toBe(writeEacces);
    expect(writeRequest).toHaveBeenCalledTimes(1);

    const refused = Object.assign(new Error('connect ECONNREFUSED'), {
      code: 'ECONNREFUSED',
      syscall: 'connect',
    }) as NodeJS.ErrnoException;
    const refusedRequest = createFakeHttpRequest([{ kind: 'error', error: refused }]);
    await expect(
      defaultHttpRequester(
        'http://127.0.0.1:52027/api/test',
        { method: 'GET' },
        { request: refusedRequest, retryDelaysMs: [0, 0] },
      ),
    ).rejects.toBe(refused);
    expect(refusedRequest).toHaveBeenCalledTimes(1);
  });

  test('aborts immediately during loopback connect EACCES backoff when the signal aborts', async () => {
    const controller = new AbortController();
    let firstErrorEmitted!: () => void;
    const failedOnce = new Promise<void>(resolve => { firstErrorEmitted = resolve; });
    const request = vi.fn(() => {
      const req = Object.assign(new EventEmitter(), {
        write: vi.fn(),
        end: vi.fn(() => {
          queueMicrotask(() => {
            req.emit('error', makeConnectEacces());
            firstErrorEmitted();
          });
        }),
        destroy: vi.fn(),
      });
      return req as unknown as http.ClientRequest;
    }) as unknown as typeof http.request;

    const pending = defaultHttpRequester(
      'http://127.0.0.1:52027/api/test',
      { method: 'GET', signal: controller.signal },
      { request, retryDelaysMs: [5_000] },
    );

    await failedOnce;
    await Promise.resolve();
    controller.abort(new Error('cancelled by user'));
    await expect(pending).rejects.toThrow('cancelled by user');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
