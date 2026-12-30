import { describe, expect, test, vi } from 'vitest';

import { PreviewRpc } from './previewPolicy';
import { type PreviewActions, PreviewTransport } from './previewTransport';
import { WorkbenchSubmission } from './workbenchSubmission';

const origin = 'http://127.0.0.1:5188/api/';
const input = { sessionId: 'native', requestId: 'request-1', content: [{ type: 'text' as const, text: 'hello' }] };

function setup() {
  const state = { live: true, visible: true, attached: true };
  const prompt = vi.fn<PreviewActions['prompt']>().mockResolvedValue(undefined);
  const fork = vi.fn<NonNullable<PreviewActions['fork']>>();
  const actions: PreviewActions = {
    current: () => state.live, canOpen: () => state.visible, prompt, fork, permission: vi.fn(), model: vi.fn(),
    canUseDraft: (id: string) => !state.visible && id !== 'retained-version',
  };
  const transport = new PreviewTransport(() => state.attached ? actions : undefined);
  const forward = vi.fn(async (_replacement?: Request) => Response.json({ result: { ok: true, value: { sessionId: 'native' } } }));
  const call = (method: PreviewRpc, args: object = { request: input }, rpcId = 'rpc') => transport.handle(
    new Request(origin + method, { method: 'POST', body: JSON.stringify({
      type: 'client-request', rpcId, method, payload: { args },
    }) }), forward,
  );
  return { state, actions, forward, call, transport };
}

describe('native workbench transport', () => {
  test.each([PreviewRpc.Directory, PreviewRpc.ReadBytes])('adapts legacy paths only for the mounted game (%s)', async method => {
    const { state, actions, forward } = setup();
    const transport = new PreviewTransport(() => actions, () => input.sessionId);
    const read = (location: unknown, id = input.sessionId) => transport.handle(new Request(origin + method, {
      method: 'POST', body: JSON.stringify({
        type: 'client-request', rpcId: 'rpc', method, payload: { args: { workspaceFileScopeId: id, location, options: {} } },
      }),
    }), forward);
    const path = '/project/atelier/game.json';
    expect((await read(path, 'other')).status).toBe(403);
    expect((await read('relative')).status).toBe(403);
    expect((await read(path + '\0')).status).toBe(403);
    expect(forward).not.toHaveBeenCalled();
    expect((await read(path)).ok).toBe(true);
    expect((await forward.mock.calls[0][0]!.json()).payload.args)
      .toEqual({ workspaceFileScopeId: input.sessionId, location: { path }, options: {} });
    expect((await read({ path, hostId: 'remote' })).ok).toBe(true);
    expect(forward.mock.calls[1][0]).toBeUndefined();
    forward.mockImplementationOnce(async () => {
      state.visible = false;
      return Response.json({});
    });
    expect((await read(path)).status).toBe(403);
  });

  test('uses only a live, current sequence once and still serves the same authorized list', async () => {
    const { actions, transport, call, forward } = setup();
    const item = { sessionId: input.sessionId, running: false, blank: false, projections: { kind: 'sequenced', asOfSeq: 9 } };
    actions.listSessions = vi.fn().mockResolvedValue({ items: [item, { ...item, sessionId: 'other' }] });
    transport.prepareList(input.sessionId);
    expect(transport.takeOpeningSequence('other')).toBeUndefined();
    expect(await transport.takeOpeningSequence(input.sessionId)).toBe(9);
    expect(transport.takeOpeningSequence(input.sessionId)).toBeUndefined();
    expect((await (await call(PreviewRpc.List)).json()).result.value.items).toEqual([item]);
    expect(actions.listSessions).toHaveBeenCalledTimes(1);
    expect(forward).not.toHaveBeenCalled();
  });

  test('ignores cached, incomplete, ambiguous, running or stale snapshots', async () => {
    const { actions, transport, state } = setup();
    const projections = { kind: 'sequenced', asOfSeq: 9 };
    const item = { sessionId: input.sessionId, running: false, blank: false, projections };
    for (const items of [
      [item, item], [{ ...item, running: true }], [{ ...item, blank: true }], [{ sessionId: input.sessionId }],
      [{ ...item, projections: { ...projections, kind: 'cached' } }],
      [{ ...item, projections: { ...projections, asOfSeq: -1 } }],
      [{ ...item, projections: { ...projections, asOfSeq: 1.1 } }],
    ]) {
      actions.listSessions = vi.fn().mockResolvedValue({ items });
      transport.prepareList(input.sessionId);
      expect(await transport.takeOpeningSequence(input.sessionId)).toBeUndefined();
    }
    for (const key of ['visible', 'live', 'attached'] as const) {
      actions.listSessions = vi.fn().mockResolvedValue({ items: [item] });
      transport.prepareList(input.sessionId);
      const pending = transport.takeOpeningSequence(input.sessionId);
      state[key] = false;
      expect(await pending).toBeUndefined();
      state[key] = true;
    }
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      transport.prepareList(input.sessionId);
      const pending = transport.takeOpeningSequence(input.sessionId);
      clock.mockReturnValue(4_000);
      expect(await pending).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  test('consumes a prepared list once and discards it when the account changes before delivery', async () => {
    const { actions, transport, call, forward, state } = setup();
    const item = { sessionId: input.sessionId };
    const list = () => ({ items: [item, { sessionId: 'hidden' }] });
    actions.canOpen = id => state.visible && id === input.sessionId;
    const gate = Promise.withResolvers<ReturnType<typeof list>>();
    actions.boundSessionIds = () => [input.sessionId];
    actions.listSessions = vi.fn().mockResolvedValueOnce(list()).mockResolvedValueOnce(list()).mockReturnValueOnce(gate.promise);
    transport.prepareList(input.sessionId);
    expect((await (await call(PreviewRpc.List)).json()).result.value.items).toEqual([item]);
    expect(forward).not.toHaveBeenCalled();
    expect((await (await call(PreviewRpc.List)).json()).result.value.items).toEqual([item]);
    expect(actions.listSessions).toHaveBeenCalledTimes(2);
    expect(forward).not.toHaveBeenCalled();
    transport.prepareList(input.sessionId);
    const next = call(PreviewRpc.List);
    state.live = false;
    gate.resolve(list());
    expect((await (await next).json()).result.value.items).toEqual([]);
  });

  test('late cold starts and failed prefetches never fall back to a whole profile scan', async () => {
    const { actions, transport, call, forward, state } = setup();
    const item = { sessionId: input.sessionId };
    actions.boundSessionIds = () => state.visible ? [input.sessionId] : [];
    actions.listSessions = vi.fn().mockResolvedValueOnce({ items: [{ ...item, stale: true }] })
      .mockResolvedValueOnce({ items: [item] }).mockRejectedValueOnce(new Error('prefetch failed'))
      .mockResolvedValue({ items: [item] });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      transport.prepareList(input.sessionId);
      clock.mockReturnValue(3_500);
      expect((await (await call(PreviewRpc.List)).json()).result.value.items).toEqual([item]);
      transport.prepareList(input.sessionId);
      expect((await (await call(PreviewRpc.List)).json()).result.value.items).toEqual([item]);
      state.visible = false;
      expect((await (await call(PreviewRpc.List)).json()).result.value.items).toEqual([]);
      expect(vi.mocked(actions.listSessions).mock.calls).toEqual(Array(4).fill([input.sessionId]));
      expect(forward).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  test('scopes lists, attachments and event history to the live selection, including after an account switch', async () => {
    const { actions, call, forward, state } = setup();
    actions.canOpen = id => id === input.sessionId;
    const item = { sessionId: input.sessionId };
    const result = () => Response.json({ result: { ok: true, value: { items: [item, { sessionId: 'other' }] } } });
    actions.boundSessionIds = () => [input.sessionId];
    actions.listSessions = vi.fn().mockResolvedValue({ items: [item, { sessionId: 'other' }] });
    expect((await (await call(PreviewRpc.List, {})).json()).result.value.items).toEqual([item]);
    const request = { address: { sessionId: 'other' } };
    expect((await call(PreviewRpc.Events, { request })).status).toBe(403);
    expect((await call(PreviewRpc.Attachment, { request: { ...item, ...request } })).status).toBe(403);
    expect(forward).not.toHaveBeenCalled();
    forward.mockImplementationOnce(async () => {
      state.live = false;
      return result();
    });
    expect((await call(PreviewRpc.Projections, { request: item })).status).toBe(403);
    expect((await (await call(PreviewRpc.List)).json()).result.value.items).toEqual([]);
    expect(forward).toHaveBeenCalledOnce();
  });

  test('the shared plugin page cannot change product settings or answer on behalf of the composer', async () => {
    const { actions, call, forward } = setup();
    actions.productComposer = true;
    for (const method of [PreviewRpc.Command, PreviewRpc.Permission, PreviewRpc.Model, PreviewRpc.Answer, PreviewRpc.Cancel, PreviewRpc.Create]) {
      expect((await call(method)).status).toBe(403);
    }
    expect((await call(PreviewRpc.Prompt)).status).toBe(403);
    expect(forward).not.toHaveBeenCalled();
    expect(actions.prompt).not.toHaveBeenCalled();
  });

  test('the same request cannot acknowledge a different payload', async () => {
    const { actions, call } = setup();
    await call(PreviewRpc.Prompt);
    const conflict = await call(PreviewRpc.Prompt, { request: { ...input, content: [{ type: 'text', text: 'different' }] } });
    expect(conflict.status).toBe(403);
    expect(actions.prompt).toHaveBeenCalledOnce();
  });

  test('a retry follows the same admission without forwarding either prompt', async () => {
    const { actions, call, forward } = setup();
    const gate = Promise.withResolvers<void>();
    actions.prompt.mockReturnValue(gate.promise);
    const sent = [call(PreviewRpc.Prompt), call(PreviewRpc.Prompt, undefined, 'again')];
    await vi.waitFor(() => expect(actions.prompt).toHaveBeenCalledOnce());
    gate.resolve();
    const replies = await Promise.all(sent.map(async response => (await response).json()));
    expect(replies.map(reply => reply.rpcId)).toEqual(['rpc', 'again']);
    expect(replies.every(reply => reply.result.value.accepted)).toBe(true);
    expect(actions.prompt).toHaveBeenCalledOnce();
    expect(forward).not.toHaveBeenCalled();
  });

  test('failure remains visible to the editor and never falls back to a second execution', async () => {
    const { actions, call, forward } = setup();
    actions.prompt.mockRejectedValueOnce(new Error('model unavailable'));
    expect(await (await call(PreviewRpc.Prompt)).json()).toMatchObject({
      result: { ok: false, error: { message: 'model unavailable' } },
    });
    expect(await (await call(PreviewRpc.Prompt)).json()).toMatchObject({ result: { ok: true } });
    expect(forward).not.toHaveBeenCalled();
  });

  test('admits a new blank only by the id the host actually returned', async () => {
    const { state, call, actions, forward } = setup();
    state.visible = false;
    await call(PreviewRpc.Prompt);
    expect(actions.prompt).not.toHaveBeenCalled();
    await call(PreviewRpc.Create, { request: { workspaceId: 'workspace' } });
    await call(PreviewRpc.Prompt);
    expect(actions.prompt).toHaveBeenCalledWith(input, true);
    expect(forward).toHaveBeenCalledOnce();
  });

  test('only the confirmed session can control its registered Computer Use streams', async () => {
    const { actions, forward, state } = setup();
    const active = 'mounted';
    const rx = 'channel';
    const id = 'capture';
    const presentation = { owns: (session: string, channel?: unknown, capture?: unknown) =>
      session === active && (channel === rx || capture === id) };
    let confirmed: string | undefined;
    const transport = new PreviewTransport(() => actions, () => confirmed, presentation);
    const call = (method: PreviewRpc, args: object) => transport.handle(new Request(origin + method, {
      method: 'POST', body: JSON.stringify({ type: 'client-request', rpcId: 'r', method, payload: { args } }),
    }), forward);

    expect((await call(PreviewRpc.Viewport, { rx })).status).toBe(403);
    confirmed = active;
    expect((await call(PreviewRpc.Viewport, { rx })).ok).toBe(true);
    expect((await call(PreviewRpc.DismissCast, { id })).ok).toBe(true);
    expect((await call(PreviewRpc.RetryCast, { id })).ok).toBe(true);
    expect((await call(PreviewRpc.SessionAppIcon, { sessionId: active })).ok).toBe(true);
    confirmed = 'next';
    expect((await call(PreviewRpc.Viewport, { rx })).status).toBe(403);
    expect((await call(PreviewRpc.DismissCast, { id })).status).toBe(403);
    expect((await call(PreviewRpc.SessionAppIcon, { sessionId: active })).status).toBe(403);
    state.visible = false;
    expect((await call(PreviewRpc.SessionApps, { sessionId: confirmed })).status).toBe(403);
    expect(forward).toHaveBeenCalledTimes(4);
  });

  test('commands and uploads require a current mounted session', async () => {
    const { state, call, actions, forward, transport } = setup();
    const command = { agentId: 'native', line: '/plan' };
    await call(PreviewRpc.Command, command);
    state.visible = false;
    await call(PreviewRpc.Command, command);
    const upload = new Request(origin + PreviewRpc.Upload + '?sessionId=other', { method: 'POST' });
    expect((await transport.handle(upload, forward)).status).toBe(403);
    state.live = false;
    expect((await call(PreviewRpc.Prompt)).status).toBe(403);
    state.attached = false;
    expect((await call(PreviewRpc.Command, command)).status).toBe(403);
    expect(forward).toHaveBeenCalledOnce();
    expect(actions.prompt).not.toHaveBeenCalled();
  });

  test('requests a fresh native id when the suggested blank belongs to a saved message version', async () => {
    const { state, call, actions, forward } = setup();
    state.visible = false;
    const request = { sessionId: 'retained-version', workspaceId: 'ws', agentPreset: 'lobsterai' };
    await call(PreviewRpc.Create, { request });
    const outgoing = forward.mock.calls[0][0];
    expect((await outgoing!.json()).payload.args.request).toEqual({ workspaceId: 'ws', agentPreset: 'lobsterai' });
    await call(PreviewRpc.Prompt, { request: { ...input, sessionId: request.sessionId } });
    expect(actions.prompt).not.toHaveBeenCalled();
    await call(PreviewRpc.Prompt);
    expect(actions.prompt).toHaveBeenCalledWith(input, true);
  });

  test('the trusted submission preserves the native attachment receipt and rechecks binding on dispatch', async () => {
    let live = true;
    const receipt = { type: 'file' as const, receiptId: 'uploaded' };
    const turn = new WorkbenchSubmission({ ...input, content: [...input.content, receipt] }, () => live);
    const base = [{ type: 'text' as const, text: 'agent instruction\nhello' }];
    expect(turn.prompt).toBe('hello');
    expect(turn.prepare('native', input.requestId, base)).toEqual([...base, receipt]);
    expect(() => turn.prepare('wrong', input.requestId, base)).toThrow();
    expect(() => turn.prepare('native', 'wrong', base)).toThrow();
    live = false;
    expect(() => turn.prepare('native', input.requestId, base)).toThrow();
    await expect(turn.wait(Promise.resolve())).rejects.toThrow();
    turn.onAccepted();
    await expect(turn.wait(new Promise(() => {}))).resolves.toBeUndefined();
  });

  test('routes session/fork through actions.fork and only answers one-shot post-fork rename locally', async () => {
    const { call, actions, forward } = setup();
    // Arbitrary rename on an existing session is always denied and never forwarded.
    expect((await call(PreviewRpc.Rename, { request: { sessionId: 'native', title: 'Hacked' } })).status).toBe(403);
    expect(forward).not.toHaveBeenCalled();

    const forkResponse = Response.json({ type: 'server-response', rpcId: 'fork-1', result: { ok: true, value: { sessionId: 'child-1' } } });
    vi.mocked(actions.fork!).mockResolvedValueOnce({ response: forkResponse, childId: 'child-1', title: 'Task 2' });
    const res = await call(PreviewRpc.Fork, { request: { sessionId: 'native', atSeq: 12 } }, 'fork-1');
    expect(actions.fork).toHaveBeenCalledWith('native', 12, expect.any(Function));
    expect(await res.json()).toMatchObject({ result: { ok: true, value: { sessionId: 'child-1' } } });

    // Immediate post-fork rename returns the Cowork-assigned title without forwarding to DSH Host.
    const renamed = await call(PreviewRpc.Rename, { request: { sessionId: 'child-1', title: 'DSH Guess' } }, 'rename-1');
    expect(await renamed.json()).toEqual({
      type: 'server-response', rpcId: 'rename-1', result: { ok: true, value: { title: 'Task 2', seq: 0 } },
    });
    expect(forward).not.toHaveBeenCalled();

    // A second rename on the same child is denied once consumed.
    expect((await call(PreviewRpc.Rename, { request: { sessionId: 'child-1', title: 'Again' } }, 'rename-2')).status).toBe(403);
  });
});
