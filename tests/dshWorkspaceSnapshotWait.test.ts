import { existsSync } from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { expect, test, vi } from 'vitest';

const entry = path.resolve('vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-workspace-changes/lib/index.js');

test.skipIf(!existsSync(entry))('a resumed read finishes during a pending snapshot while a replacement tool waits for it', async () => {
  const { apply } = await import(pathToFileURL(entry).href);
  const git = Promise.withResolvers<string>();
  const read = vi.fn();
  const readMarker = Symbol.for('lobsterai.workspaceReadExecute');
  let definition = { execute: read, [readMarker]: read };
  const hooks = new Map<string, (...args: unknown[]) => unknown>();
  const session = { id: 'workspace-test', header: { cwd: process.cwd() } };
  const agent = { session };
  const signal = new AbortController().signal;
  const next = vi.fn();
  const emit = (name: string, ...args: unknown[]) => hooks.get(name)!(...args);
  const start = (turn: number) => emit('session/event', session, { type: 'turn/start', data: { turn } });
  const runTool = (toolSignal: AbortSignal) => emit('tools/pre-execute', { agent, name: 'read', signal: toolSignal }, next);
  let dispose: (() => Promise<void>) | undefined;
  apply({
    on: (name: string, hook: (...args: unknown[]) => unknown) => hooks.set(name, hook),
    effect: (setup: () => () => Promise<void>) => { dispose = setup(); },
    provide: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn() },
    get: () => ({ executable: () => definition }),
    subprocess: { resolveExecutable: () => git.promise },
  }, { timeoutMs: 1000, outputMaxBytes: 1000, maxFiles: 20, maxFileBytes: 2048, diffTimeoutMs: 100 });

  try {
    start(1);
    emit('session/event', session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } });
    start(2);
    const readFinished = Promise.resolve(runTool(signal)).then(() => true);
    expect(await Promise.race([readFinished, setImmediate(false)])).toBe(true);
    expect(next).toHaveBeenCalledTimes(1);
    const turnFinished = Promise.resolve(emit('agent/turn-stopping', { agent, turn: 2, signal })).then(() => true);
    expect(await Promise.race([turnFinished, setImmediate(false)])).toBe(true);
    emit('session/event', session, { type: 'turn/end', data: { turn: 2 } });

    start(3);
    await runTool(signal);
    next.mockClear();
    // Same name and copied marker, different executable.
    definition = { ...definition, execute: vi.fn() };
    const cancelled = new AbortController();
    const waiting = runTool(cancelled.signal);
    cancelled.abort(new Error('stopped before execution'));
    await expect(waiting).rejects.toThrow('stopped before execution');
    expect(next).not.toHaveBeenCalled();

    const writer = runTool(signal);
    git.reject(new Error('No Git in fixture'));
    await writer;
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    git.reject(new Error('Fixture closed'));
    await dispose?.();
  }
});
