import { describe, expect, test, vi } from 'vitest';

import { TerminalError, TerminalFrameType as Frame, TerminalInputType as Input, TerminalState } from '../../../shared/terminal/constants';
import { DshRemoteError, type DshTypertClient } from './dshTypertClient';
import { startTerminal, TerminalGatewayError, type TerminalOwner, TerminalRpc, TerminalView, UserTerminal } from './userTerminal';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn().mockResolvedValue(undefined) }));

const info = { id: 'tab', title: 'sh', origin: 'user', state: TerminalState.Running, exitCode: null, cols: 80, rows: 24 };

function harness() {
  const send = vi.fn();
  const call = vi.fn(async (endpoint: string, args: { request?: { id: string } }, _signal?: AbortSignal) => {
    if (endpoint === TerminalRpc.Shells) return [{ name: 'sh', path: '/bin/sh' }];
    if (endpoint === TerminalRpc.Create) return { ...info, id: args.request?.id };
    return undefined;
  });
  let emit: (frame: unknown) => void = () => undefined;
  const openStream = vi.fn(async function* (
    endpoint: string, _args: unknown, signal: AbortSignal, ready?: (write: typeof send) => void,
  ) {
    if (endpoint !== TerminalRpc.Attach) return;
    ready?.(send);
    const pending = (): Promise<unknown> => new Promise(resolve => {
      emit = resolve;
      signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    let next = pending();
    yield { type: Frame.Snapshot, info, writable: true, sequence: 3, screen: 'abc' };
    while (!signal.aborted) {
      const value = await next;
      if (!value) break;
      next = pending();
      yield value;
    }
  });
  const current = vi.fn(() => true);
  const owner: TerminalOwner = {
    client: { call, openStream, waitUntilConnected: async () => {}, isConnected: () => true } as unknown as DshTypertClient,
    agentId: 'native', sessionId: 'desktop', current,
  };
  return { owner, current, send, call, openStream, emit: (frame: unknown) => emit(frame) };
}

describe('user terminals', () => {
  test('only accepts discovered shell paths and falls back when the saved preference disappeared', async () => {
    const h = harness();
    await expect(startTerminal(h.owner, '/not-a-profile')).rejects.toThrow();
    expect(h.call.mock.calls.map(([endpoint]) => endpoint)).toEqual([TerminalRpc.Shells]);
    const terminal = await startTerminal(h.owner, '/not-a-profile', true);
    expect(h.call.mock.calls.at(-1)?.[1]).toEqual({ agentId: 'native',
      request: { id: terminal.info.id, cols: 80, rows: 24, shellPath: undefined } });
    expect(h.openStream).toHaveBeenCalledWith(TerminalRpc.Retain, { sessionId: 'native', id: terminal.info.id }, expect.anything());
    expect(terminal.info).not.toHaveProperty('origin');
    await terminal.close();
  });

  test('guards creation against account changes while shell discovery or allocation is pending', async () => {
    const h = harness();
    h.current.mockReturnValue(false);
    await expect(startTerminal(h.owner, '/bin/sh')).rejects.toThrow();
    expect(h.call).toHaveBeenCalledTimes(1);
    h.current.mockReturnValueOnce(true);
    await expect(startTerminal(h.owner)).rejects.toThrow();
    expect(h.call.mock.calls.at(-1)?.[0]).toBe(TerminalRpc.Close);
  });

  test('closes a running user terminal directly through DSH and releases the tab hold', async () => {
    const h = harness();
    const terminal = await startTerminal(h.owner);
    const hold = h.openStream.mock.calls[0][2];
    expect(hold.aborted).toBe(false);
    await terminal.close();
    expect(h.call.mock.calls.map(([endpoint]) => endpoint)).toEqual([TerminalRpc.Create, TerminalRpc.Close]);
    expect(h.call).toHaveBeenLastCalledWith(TerminalRpc.Close,
      { agentId: h.owner.agentId, id: terminal.info.id }, expect.any(AbortSignal));
    expect(hold.aborted).toBe(true);
  });

  test('keeps the tab for a close retry and accepts an already removed terminal', async () => {
    const h = harness();
    const terminal = await startTerminal(h.owner);
    const hold = h.openStream.mock.calls[0][2];
    h.call.mockRejectedValueOnce(new Error('temporarily offline'));
    await expect(terminal.close()).rejects.toThrow();
    expect(hold.aborted).toBe(false);
    h.call.mockRejectedValueOnce({ code: TerminalError.Unavailable });
    await expect(terminal.close()).resolves.toBeUndefined();
    expect(hold.aborted).toBe(true);
  });

  test('retries incomplete process cleanup using the same DSH terminal and deadline', async () => {
    const h = harness();
    const terminal = await startTerminal(h.owner);
    h.call.mockClear().mockRejectedValueOnce(new DshRemoteError(TerminalGatewayError.Internal, 'terminal cleanup failed'));
    await terminal.close();
    expect(h.call).toHaveBeenCalledTimes(2);
    expect(h.call.mock.calls[0][0]).toBe(TerminalRpc.Close);
    expect(h.call.mock.calls[1]).toEqual(h.call.mock.calls[0]);
    expect(h.openStream.mock.calls[0][2].aborted).toBe(true);
  });

  test('handles a startup child that outlives the first retry without extending the close deadline', async () => {
    const h = harness();
    const terminal = await startTerminal(h.owner);
    const error = new DshRemoteError(TerminalGatewayError.Internal, 'terminal cleanup failed');
    h.call.mockClear().mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    await terminal.close();
    expect(h.call).toHaveBeenCalledTimes(3);
    expect(h.call.mock.calls[2][1]).toBe(h.call.mock.calls[0][1]);
    expect(h.call.mock.calls[2][2]).toBe(h.call.mock.calls[0][2]);
    expect(h.openStream.mock.calls[0][2].aborted).toBe(true);
  });

  test('limits cleanup retries and never retries under a new account', async () => {
    const h = harness();
    const terminal = await startTerminal(h.owner);
    const error = new DshRemoteError(TerminalGatewayError.Internal, 'terminal cleanup failed');
    h.call.mockClear().mockRejectedValue(error);
    await expect(terminal.close()).rejects.toBe(error);
    expect(h.call).toHaveBeenCalledTimes(3);
    h.current.mockReturnValue(false);
    await expect(terminal.close()).rejects.toBe(error);
    expect(h.call).toHaveBeenCalledTimes(4);
    terminal.dispose();
  });

  test('only the active view can send ordered input and resize. A stale connection never replays keys', async () => {
    const h = harness();
    const terminal = new UserTerminal(h.owner, { ...info });
    const publish = vi.fn();
    const view = new TerminalView('v1', terminal, publish);
    const run = view.run();
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    const write = { type: Input.Write, data: '测试' };
    view.input(write);
    view.input({ type: Input.Resize, cols: 0, rows: 1 });
    view.input({ type: Input.Resize, cols: 96, rows: 22 });
    h.current.mockReturnValue(false);
    view.input(write);
    h.current.mockReturnValue(true);
    view.dispose();
    view.input(write);
    await run;
    expect(h.send.mock.calls).toEqual([[{ ...write, typed: true, sequence: 1 }],
      [{ type: Input.Resize, cols: 96, rows: 22, sequence: 2 }]]);
    expect(publish).toHaveBeenCalledOnce();
    terminal.dispose();
  });

  test('changes to read-only on refused input and does not send any more keystrokes', async () => {
    const h = harness();
    const terminal = new UserTerminal(h.owner, { ...info });
    const publish = vi.fn();
    const view = new TerminalView('v1', terminal, publish);
    const run = view.run();
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    view.input({ type: Input.Write, data: 'a' });
    h.emit({ type: Frame.Ack, sequence: 1, refusal: 'read-only' });
    await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith({
      type: Frame.State, writable: false, info: terminal.info,
    }));
    view.input({ type: Input.Write, data: 'b' });
    expect(h.send).toHaveBeenCalledOnce();
    view.dispose();
    await run;
    terminal.dispose();
  });

  test('charges only unrendered bytes and drops a slow view without closing the shell', async () => {
    const h = harness();
    const terminal = new UserTerminal(h.owner, { ...info });
    const publish = vi.fn();
    const view = new TerminalView('v1', terminal, publish);
    const run = view.run();
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    const data = 'a'.repeat(1024 * 1024 + 1);
    h.emit({ type: Frame.Output, sequence: 4, data });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    view.rendered(4);
    h.emit({ type: Frame.Output, sequence: 5, data });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(3));
    view.rendered(4);
    h.emit({ type: Frame.Output, sequence: 6, data });
    await run;
    expect(publish.mock.calls.map(([frame]) => frame.type)).toEqual([Frame.Snapshot, Frame.Output, Frame.Output, Frame.Disconnected]);
    expect(h.call).not.toHaveBeenCalled();
    terminal.dispose();
  });

  test.each([
    { type: Frame.Output, sequence: 9, data: 'gap' },
    { type: Frame.Ack, sequence: 1 },
    { type: Frame.State, info: { ...info, origin: 'agent' }, writable: true },
  ])('detaches invalid frames without terminating the process or publishing their content', async frame => {
    const h = harness();
    const terminal = new UserTerminal(h.owner, { ...info });
    const publish = vi.fn();
    const view = new TerminalView('v1', terminal, publish);
    const run = view.run();
    await vi.waitFor(() => expect(publish).toHaveBeenCalledOnce());
    h.emit(frame);
    await run;
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith({ type: Frame.Disconnected, error: TerminalError.Failed });
    expect(h.call).not.toHaveBeenCalled();
    terminal.dispose();
  });
});
