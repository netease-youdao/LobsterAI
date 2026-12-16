import { describe, expect, test, vi } from 'vitest';

import { TerminalError, TerminalFrameType as Frame, TerminalInputType as Input, TerminalState } from '../../../shared/terminal/constants';
import type { DshTypertClient } from './dshTypertClient';
import { startTerminal, type TerminalOwner, TerminalRpc, TerminalView, UserTerminal } from './userTerminal';

const info = { id: 'tab', title: 'sh', origin: 'user', state: TerminalState.Running, exitCode: null, cols: 80, rows: 24 };

function harness() {
  const send = vi.fn();
  const call = vi.fn(async (endpoint: string, args: { request?: { id: string } }) => {
    if (endpoint === TerminalRpc.Shells) return [{ name: 'sh', path: '/bin/sh' }];
    if (endpoint === TerminalRpc.Create) return { ...info, id: args.request?.id };
    return undefined;
  });
  const callOps = vi.fn().mockResolvedValue({ idle: true });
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
    client: { call, callOps, openStream, waitUntilConnected: async () => {}, isConnected: () => true } as unknown as DshTypertClient,
    agentId: 'native', sessionId: 'desktop', current,
  };
  return { owner, current, send, call, callOps, openStream, emit: (frame: unknown) => emit(frame) };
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

  test('requires confirmation for unknown foreground state and preserves the tab for a close retry', async () => {
    const h = harness();
    const terminal = await startTerminal(h.owner);
    expect(await terminal.needsConfirmation()).toBe(false);
    h.callOps.mockRejectedValueOnce(new Error());
    expect(await terminal.needsConfirmation()).toBe(true);
    h.call.mockRejectedValueOnce(new Error('temporarily offline'));
    await expect(terminal.close()).rejects.toThrow();
    h.call.mockRejectedValueOnce({ code: TerminalError.Unavailable });
    await expect(terminal.close()).resolves.toBeUndefined();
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
