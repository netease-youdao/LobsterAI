import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, expect, test, vi } from 'vitest';

const helper = pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/agent-workspace-sync.mjs')).href;
const cacheModule = path.resolve('vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-session-projection-cache/lib/index.js');
const scratch: string[] = [];

async function fixture() {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-agent-workspaces-'));
  scratch.push(home);
  const statePath = path.join(home, 'registered.json');
  const history = path.join(home, 'history');
  const idle = path.join(home, 'idle');
  const missing = path.join(home, 'missing');
  await Promise.all([fs.mkdir(history), fs.mkdir(idle)]);

  type Workspace = { title: string; sessionIds: string[] };
  const rows = new Map<string, Workspace>();
  const create = vi.fn(async (directory: string) => {
    const canonical = await fs.realpath(directory);
    const existing = rows.get(canonical);
    if (existing) return existing;

    const workspace: Workspace = {
      title: path.basename(canonical),
      sessionIds: [],
    };
    rows.set(canonical, workspace);
    return workspace;
  });
  const registry = { create, list: () => [...rows.values()] };
  const ctx = {
    get(name: string) {
      return name === 'workspaceRegistry' ? registry : undefined;
    },
    logger: { warn: vi.fn() },
  };
  return { home, statePath, history, idle, missing, registry, ctx, rows, create };
}

afterEach(async () => {
  for (const directory of scratch.splice(0)) await fs.rm(directory, { recursive: true, force: true });
});

test('adds a workspace with no history and preserves an existing group for a shared directory', async () => {
  const { createAgentWorkspaceSync } = await import(helper);
  const { ctx, statePath, registry, history, idle, missing } = await fixture();
  const existing = await registry.create(history);
  existing.title = 'Existing user title';
  existing.sessionIds.push('already-grouped');

  const sync = createAgentWorkspaceSync(ctx, statePath);
  await sync([idle, history, history, missing, 'relative']);
  expect(registry.list().map(({ title, sessionIds }) => [title, sessionIds])).toEqual([
    ['Existing user title', ['already-grouped']],
    ['idle', []],
  ]);
  expect(JSON.parse(await fs.readFile(statePath, 'utf8'))).toEqual([idle, history]);
  expect(ctx.logger.warn).not.toHaveBeenCalled();
});

test('serializes updates and leaves a user-removed workspace unregistered across host restarts', async () => {
  const { createAgentWorkspaceSync } = await import(helper);
  const { ctx, statePath, registry, idle, history, rows, create } = await fixture();
  const sync = createAgentWorkspaceSync(ctx, statePath);
  await Promise.all([sync([idle]), sync([idle, history])]);
  expect(create.mock.calls).toEqual([[idle], [history]]);

  rows.delete(await fs.realpath(idle));
  const restarted = createAgentWorkspaceSync(ctx, statePath);
  await restarted([idle, history]);
  expect(registry.list().map(workspace => workspace.title)).toEqual(['history']);

  await restarted([history]);
  await restarted([history, idle]);
  expect(registry.list().map(workspace => workspace.title)).toEqual(['history', 'idle']);
});

test('reconciles deferred agent directories once workspaceRegistry mounts after startup', async () => {
  const { createAgentWorkspaceSync } = await import(helper);
  const { statePath, registry, idle, history } = await fixture();
  let mounted = false;
  const readyCallbacks: Array<() => void> = [];
  const ctx = {
    get(name: string) {
      return name === 'workspaceRegistry' && mounted ? registry : undefined;
    },
    inject(services: string[], callback: () => void) {
      if (services.includes('workspaceRegistry')) {
        readyCallbacks.push(callback);
      }
    },
    logger: { info: vi.fn(), warn: vi.fn() },
  };

  const sync = createAgentWorkspaceSync(ctx, statePath);
  const initial = await sync([idle, history]);
  expect(initial).toMatchObject({ deferred: true, registeredCount: 0 });
  expect(registry.list()).toEqual([]);

  mounted = true;
  for (const callback of readyCallbacks) callback();
  await vi.waitFor(() => {
    expect(registry.list().map(workspace => workspace.title)).toEqual(['idle', 'history']);
  });
  expect(JSON.parse(await fs.readFile(statePath, 'utf8'))).toEqual([idle, history]);
});

test('retries a directory that appears on disk later and attaches top-level sessions to their workspace', async () => {
  const { attachSessionToWorkspace, createAgentWorkspaceSync } = await import(helper);
  const { ctx, statePath, registry, idle, missing } = await fixture();
  const attachSession = vi.fn(async () => {});
  const resolveByPath = vi.fn(async (directory: string) => {
    const canonical = await fs.realpath(directory);
    return canonical === await fs.realpath(idle) ? { attachSession } : undefined;
  });
  Object.assign(registry, { resolveByPath });

  const sync = createAgentWorkspaceSync(ctx, statePath);
  await sync([idle, missing]);
  expect(registry.list().map(workspace => workspace.title)).toEqual(['idle']);

  await fs.mkdir(missing);
  await sync([idle, missing]);
  expect(registry.list().map(workspace => workspace.title)).toEqual(['idle', 'missing']);

  expect(await attachSessionToWorkspace(ctx, 'sess-1', idle)).toBe(true);
  expect(attachSession).toHaveBeenCalledWith('sess-1');
  expect(await attachSessionToWorkspace(ctx, 'sess-2', missing)).toBe(false);
});

test('never guesses ownership of new or historical sessions sharing a v3 directory', async () => {
  const { createAgentWorkspaceSync, attachSessionToWorkspace } = await import(helper);
  const { ctx, statePath, registry, history } = await fixture();
  const owner = { attachSession: vi.fn() };
  const other = { attachSession: vi.fn() };
  const findByMainDirectory = vi.fn(async () => [owner, other]);
  const resolveByPath = vi.fn(async () => owner);
  Object.assign(registry, { findByMainDirectory, resolveByPath });
  const sync = createAgentWorkspaceSync(ctx, statePath);
  const result = await sync([history], [{ sessionId: 'old', cwd: history }]);
  expect(result.attachedSessionsCount).toBe(0);
  expect(await attachSessionToWorkspace(ctx, 'new', history)).toBe(false);
  expect(owner.attachSession).not.toHaveBeenCalled();
  expect(other.attachSession).not.toHaveBeenCalled();
  expect(resolveByPath).not.toHaveBeenCalled();
  findByMainDirectory.mockResolvedValue([other]);
  expect(await attachSessionToWorkspace(ctx, 'new', history)).toBe(true);
  expect(other.attachSession).toHaveBeenCalledWith('new');
});

test('reconciles historical knownSessions into matching workspaces without disturbing live order or archived sessions', async () => {
  const { createAgentWorkspaceSync } = await import(helper);
  const { ctx, statePath, registry, idle, history, rows } = await fixture();

  const makeManagedWorkspace = (ws: { title: string; sessionIds: string[] }) => Object.assign(ws, {
    attachSession: async (sessionId: string) => {
      if (!ws.sessionIds.includes(sessionId)) {
        ws.sessionIds.unshift(sessionId);
      }
    },
    moveSession: async (sessionId: string, beforeSessionId?: string) => {
      ws.sessionIds = ws.sessionIds.filter(id => id !== sessionId);
      if (beforeSessionId === undefined) {
        ws.sessionIds.push(sessionId);
      } else {
        const idx = ws.sessionIds.indexOf(beforeSessionId);
        ws.sessionIds.splice(idx >= 0 ? idx : ws.sessionIds.length, 0, sessionId);
      }
    },
  });

  const historyWs = makeManagedWorkspace(await registry.create(history));
  historyWs.sessionIds.push('live-recent');

  Object.assign(registry, {
    archivedSessionIds: ['archived-old'],
    resolveByPath: async (directory: string) => {
      const canonical = await fs.realpath(directory);
      const found = rows.get(canonical);
      return found ? makeManagedWorkspace(found) : undefined;
    },
  });

  const sync = createAgentWorkspaceSync(ctx, statePath);
  const result = await sync(
    [idle, history],
    [
      { sessionId: 'hist-older', cwd: history, updatedAt: 100 },
      { sessionId: 'hist-newer', cwd: history, updatedAt: 200 },
      { sessionId: 'archived-old', cwd: history, updatedAt: 150 },
      { sessionId: 'live-recent', cwd: history, updatedAt: 300 },
      { sessionId: 'idle-old', cwd: idle, updatedAt: 10 },
      { sessionId: 'idle-new', cwd: idle, updatedAt: 20 },
    ],
  );

  expect(result.attachedSessionsCount).toBe(4);
  // Populated workspace keeps live sessions on top and appends historical sessions newest-first.
  expect(historyWs.sessionIds).toEqual(['live-recent', 'hist-newer', 'hist-older']);
  // Previously empty workspace ends up ordered newest-first.
  const idleWs = rows.get(await fs.realpath(idle));
  expect(idleWs?.sessionIds).toEqual(['idle-new', 'idle-old']);
});

test('warms DSH sessionProjectionCache for uncached cold historical sessions newest-first while skipping cached, live, and subagent sessions', async () => {
  const { createAgentWorkspaceSync } = await import(helper);
  const { statePath, registry, history } = await fixture();
  const ws = await registry.create(history);
  ws.sessionIds.push('cold-older', 'cold-newer', 'cached-named', 'cached-blank', 'live-sess', 'subagent-sess', 'broken-sess');

  const headers = new Map<string, Record<string, unknown>>([
    ['cold-older', { id: 'cold-older', cwd: history, createdAt: 100 }],
    ['cold-newer', { id: 'cold-newer', cwd: history, createdAt: 200 }],
    ['cached-named', { id: 'cached-named', cwd: history, createdAt: 150 }],
    ['cached-blank', { id: 'cached-blank', cwd: history, createdAt: 120 }],
    ['live-sess', { id: 'live-sess', cwd: history, createdAt: 300 }],
    ['subagent-sess', { id: 'subagent-sess', cwd: history, createdAt: 250, origin: 'subagent' }],
    ['broken-sess', { id: 'broken-sess', cwd: history, createdAt: 180 }],
  ]);

  const cachedMap = new Map<string, { asOfSeq: number; values: Record<string, unknown> }>([
    ['cached-named', { asOfSeq: 5, values: { title: 'Existing Title', sessionListMetadata: { blank: false, lastPromptAt: 150 } } }],
    ['cached-blank', { asOfSeq: 0, values: { title: null, sessionListMetadata: { blank: true, lastPromptAt: null } } }],
  ]);

  const persistence = {
    list: vi.fn(async () => [...headers.values()].map(header => ({ header }))),
  };
  const close = vi.fn();
  const sessionData = {
    open: vi.fn(async (id: string) => ({
      header: { ...headers.get(id), id },
      inheritedEventCount: id === 'cold-newer' ? 4 : 0,
      close: async () => close(id),
    })),
  };
  const cache = {
    warmColdListProjections: vi.fn(async (data: { header: { id: string } }) => {
      if (data.header.id === 'broken-sess') throw new Error('projection unavailable');
      return true;
    }),
  };
  const sessions = {
    get: vi.fn((sessionId: string) => (sessionId === 'live-sess' ? { id: 'live-sess' } : undefined)),
  };
  const sessionProjections = {
    getProjectionsFromCache: vi.fn((header: Record<string, unknown>) => cachedMap.get(String(header.id))),
    summaryKeys: () => new Set(['title', 'sessionListMetadata']),
  };

  const ctx = {
    get(name: string) {
      if (name === 'workspaceRegistry') return registry;
      if (name === 'sessionPersistence') return persistence;
      if (name === 'sessionProjectionCache') return cache;
      if (name === 'sessionData') return sessionData;
      if (name === 'sessions') return sessions;
      if (name === 'sessionProjections') return sessionProjections;
      return undefined;
    },
    logger: { info: vi.fn(), warn: vi.fn() },
  };

  const sync = createAgentWorkspaceSync(ctx, statePath);
  const result = await sync(
    [history],
    [
      { sessionId: 'cold-older', cwd: history, updatedAt: 100 },
      { sessionId: 'broken-sess', cwd: history, updatedAt: 180 },
      { sessionId: 'cold-newer', cwd: history, updatedAt: 200 },
    ],
  );

  expect(result.warmedProjectionsCount).toBe(2);
  // Newest-first order from knownSessions; cached/live/subagent are never opened.
  const openOrder = () => sessionData.open.mock.calls.map(([id]) => id);
  expect(openOrder()).toEqual(['cold-newer', 'broken-sess', 'cold-older']);
  expect(sessionData.open).toHaveBeenCalledWith('cold-newer', { mode: 'read' });
  expect(close.mock.calls.flat()).toEqual(openOrder());
  expect(cache.warmColdListProjections).toHaveBeenCalledWith(
    expect.objectContaining({ header: expect.objectContaining({ id: 'cold-newer' }), inheritedEventCount: 4 }),
    ['title', 'sessionListMetadata'],
  );

  // Subsequent sync does not re-open already-warmed sessions.
  const second = await sync([history]);
  expect(second.warmedProjectionsCount).toBe(0);
  expect(openOrder()).toEqual(['cold-newer', 'broken-sess', 'cold-older', 'broken-sess']);
});

test('waits until title and sessionListMetadata projection units are registered before warming via deferred inject', async () => {
  const { createAgentWorkspaceSync } = await import(helper);
  const { statePath, registry, history } = await fixture();
  const ws = await registry.create(history);
  ws.sessionIds.push('hist-1');

  const registeredSummaryKeys = new Set<string>();
  const deferredCallbacks: Array<() => void> = [];
  const header = { id: 'hist-1', cwd: history, createdAt: 500 };

  const persistence = { list: vi.fn(async () => [{ header }]) };
  const data = { header, close: vi.fn(async () => {}) };
  const sessionData = { open: vi.fn(async () => data) };
  const projections = {
    summaryKeys: () => registeredSummaryKeys,
    getProjectionsFromCache: vi.fn(() => undefined),
  };
  const cache = { warmColdListProjections: vi.fn(async () => true) };

  const ctx = {
    get(name: string) {
      if (name === 'workspaceRegistry') return registry;
      if (name === 'sessionPersistence') return persistence;
      if (name === 'sessionProjectionCache') return cache;
      if (name === 'sessionData') return sessionData;
      if (name === 'sessionProjections') return projections;
      return undefined;
    },
    inject(services: string[], callback: () => void) {
      if (services.includes('sessionTitle') && services.includes('sessionQuery')) {
        deferredCallbacks.push(callback);
      }
    },
    logger: { info: vi.fn(), warn: vi.fn() },
  };

  const sync = createAgentWorkspaceSync(ctx, statePath);
  // Before sessionTitle & sessionQuery register their projection units, warm-up skips cleanly.
  const first = await sync([history], [{ sessionId: 'hist-1', cwd: history, updatedAt: 500 }]);
  expect(first.warmedProjectionsCount).toBe(0);
  expect(cache.warmColdListProjections).not.toHaveBeenCalled();

  // Once both projection units register and the deferred inject fires, warm-up runs.
  registeredSummaryKeys.add('title');
  registeredSummaryKeys.add('sessionListMetadata');
  for (const cb of deferredCallbacks) cb();
  await vi.waitFor(() => {
    expect(cache.warmColdListProjections).toHaveBeenCalledTimes(1);
  });
  expect(cache.warmColdListProjections).toHaveBeenCalledWith(data, ['title', 'sessionListMetadata']);
  expect(data.close).toHaveBeenCalledOnce();
});

async function startupFixture() {
  const { createAgentWorkspaceSync } = await import(helper);
  const { statePath, registry, history } = await fixture();
  const header = { id: 'indexed', cwd: history, createdAt: 1 };
  const headers = new Map([[header.id, header]]);
  const persisted = [header];
  const list = vi.fn(async () => persisted.map(value => ({ header: value })));
  const close = vi.fn(async () => {});
  const open = vi.fn(async (id: string) => ({ header: persisted.find(value => value.id === id), close }));
  const warm = vi.fn(async () => true);
  const services: Record<string, unknown> = {
    workspaceRegistry: { ...registry, headers },
    sessionPersistence: { list },
    sessionProjectionCache: { warmColdListProjections: warm },
    sessionData: { open },
    sessionProjections: {
      summaryKeys: () => new Set(['title', 'sessionListMetadata']),
      getProjectionsFromCache: vi.fn(() => undefined),
    },
  };
  const callbacks: Array<() => void> = [];
  const sync = createAgentWorkspaceSync({
    get: (key: string) => services[key],
    inject(keys: string[], cb: () => void) {
      if (keys.includes('sessionQuery')) callbacks.push(cb);
    },
    logger: { info: vi.fn(), warn: vi.fn() },
  }, statePath);
  return { start: () => callbacks.forEach(cb => cb()), sync: () => sync([history], []), header, headers, persisted, list, open, close, warm };
}

test('only startup uses indexed headers and overlapping sync waits for the same read', async () => {
  const f = await startupFixture();
  let finish!: (ok: boolean) => void;
  const hold = new Promise<boolean>(resolve => { finish = resolve; });
  f.warm.mockImplementationOnce(() => hold);
  f.start();
  await vi.waitFor(() => expect(f.warm).toHaveBeenCalledOnce());
  expect(f.list).not.toHaveBeenCalled();
  const done = vi.fn();
  const syncing = f.sync().then(done);
  await vi.waitFor(() => expect(f.list).toHaveBeenCalledOnce());
  expect(done).not.toHaveBeenCalled();
  expect(f.open).toHaveBeenCalledOnce();
  finish(true);
  await syncing;
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.open).toHaveBeenCalledOnce();

  // A freshly imported session need not be in the index or a workspace yet.
  f.persisted.push({ ...f.header, id: 'imported', createdAt: 2 });
  expect(await f.sync()).toMatchObject({ warmedProjectionsCount: 1 });
  expect(f.list).toHaveBeenCalledTimes(2);
  expect(f.open).toHaveBeenLastCalledWith('imported', { mode: 'read' });
  expect(f.close).toHaveBeenCalledTimes(2);
});

test('an invalid startup index falls back to storage and a failed warm-up can retry', async () => {
  const f = await startupFixture();
  f.headers.set('wrong-key', f.header);
  f.warm.mockRejectedValueOnce(new Error('retry later'));
  f.start();
  await vi.waitFor(() => expect(f.close).toHaveBeenCalledOnce());
  expect(f.list).toHaveBeenCalledOnce();
  expect(await f.sync()).toMatchObject({ warmedProjectionsCount: 1 });
  expect(f.open).toHaveBeenCalledTimes(2);
  expect(f.close).toHaveBeenCalledTimes(2);
});

test.skipIf(!existsSync(cacheModule))('cold checkpoints preserve other rows and never promote synthetic or stale events', async () => {
  const { SessionProjectionCache } = await import(pathToFileURL(cacheModule).href);
  const put = vi.fn();
  const live = vi.fn(() => false);
  const existing = { ver: 1, seq: 6, val: 'unchanged' };
  const cache = {
    ctx: { sessions: { get: live } },
    checkpointRowsFor: vi.fn((): Record<string, typeof existing> => ({ other: existing })),
    put,
  };
  const data = {
    header: { id: 'history', version: 4, createdAt: 1, isSeeded: false },
    seq: 8, persistedEventCount: 8, inheritedEventCount: 0,
    getStates: () => ({ states: { title: 'Restored' }, meta: { title: { stateVersion: 1, seq: 7 } } }),
  };
  const warm = (source: typeof data) => SessionProjectionCache.prototype.warmColdListProjections.call(cache, source, ['title']);
  expect(await warm({ ...data, persistedEventCount: 7 })).toBe(false);
  live.mockReturnValueOnce(true);
  expect(await warm(data)).toBe(false);
  cache.checkpointRowsFor.mockReturnValueOnce({ other: existing, title: { ...existing, seq: 9 } });
  expect(await warm(data)).toBe(false);
  expect(put).not.toHaveBeenCalled();
  expect(await warm(data)).toBe(true);
  expect(put).toHaveBeenCalledWith('history', expect.objectContaining({ inheritedEventCount: 0 }), {
    other: existing, title: { ver: 1, seq: 7, val: 'Restored' },
  });
});

test('deferWarmup resolves directory registration immediately without blocking on cold projection warmup', async () => {
  const { createAgentWorkspaceSync } = await import(helper);
  const { statePath, registry, history } = await fixture();
  const header = { id: 'slow-cold-session', cwd: history, createdAt: 1 };
  let releaseList!: () => void;
  const listGate = new Promise<void>((resolve) => { releaseList = resolve; });
  const list = vi.fn(async () => {
    await listGate;
    return [{ header }];
  });
  const warm = vi.fn(async () => true);
  const close = vi.fn(async () => {});
  const open = vi.fn(async () => ({ header, close }));
  const services: Record<string, unknown> = {
    workspaceRegistry: registry,
    sessionPersistence: { list },
    sessionProjectionCache: { warmColdListProjections: warm },
    sessionData: { open },
    sessionProjections: {
      summaryKeys: () => new Set(['title', 'sessionListMetadata']),
      getProjectionsFromCache: vi.fn(() => undefined),
    },
  };
  const sync = createAgentWorkspaceSync({
    get: (key: string) => services[key],
    logger: { info: vi.fn(), warn: vi.fn() },
  }, statePath);

  const result = await sync([history], undefined, { deferWarmup: true });
  expect(result).toMatchObject({
    deferred: false,
    registeredCount: 1,
    createdCount: 1,
    warmupDeferred: true,
  });
  expect(list).not.toHaveBeenCalled();
  expect(warm).not.toHaveBeenCalled();
  releaseList();
});
