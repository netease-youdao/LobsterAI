import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

const entry = path.resolve('vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-workspace/lib/index.js');
type Workspace = { path: string; sessionIds: string[] };
type Header = { id: string; cwd: string };

async function start(records: Map<string, Workspace>, headers: Header[]) {
  const { WorkspaceRegistry } = await import(pathToFileURL(entry).href);
  const table = Object.assign(records, {
    async update(id: string, change: (current: Workspace) => Workspace) {
      const next = change(records.get(id)!);
      records.set(id, next);
      return next;
    },
  });
  const state = { initialized: true, workspaceIds: [...records.keys()], pinnedSessionIds: [], archivedSessionIds: [] };
  const registry = new WorkspaceRegistry({
    reflect: { provide: vi.fn() },
    effect: vi.fn(),
    get: vi.fn(),
    logger: { warn: vi.fn() },
    storageDomain: { open: async () => ({ table: () => table, global: { get: () => state } }) },
    sessionPersistence: { list: async () => headers.map(header => ({ header })) },
  });
  await registry[WorkspaceRegistry.init]();
  return registry.list();
}

describe.skipIf(!existsSync(entry))('DSH workspace membership recovery', () => {
  test('repairs known owners independently and retries unresolved ownership after restart', async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'workspace-recovery-')));
    try {
      const offline = path.join(root, 'offline');
      const first = { path: root, sessionIds: ['moved', 'offline', 'unknown'] };
      const second = { path: offline, sessionIds: ['moved', 'offline', 'moved', 'unknown'] };
      const records = new Map([['first', first], ['second', second]]);
      const headers = [{ id: 'moved', cwd: root }, { id: 'offline', cwd: offline }];
      const [a, b] = await start(records, headers);
      expect(a.sessionIds).toEqual(['moved']);
      expect(b.sessionIds).toEqual([]);
      await a.setTitle('Renamed');
      expect(records.get('first')?.sessionIds).toEqual(['moved', 'offline', 'unknown']);
      expect(records.get('second')?.sessionIds).toEqual(['offline', 'unknown']);

      mkdirSync(offline);
      headers.push({ id: 'unknown', cwd: root });
      const [restoredA, restoredB] = await start(records, headers);
      expect(restoredA.sessionIds).toEqual(['moved', 'unknown']);
      expect(restoredB.sessionIds).toEqual(['offline']);
      expect(records.get('first')?.sessionIds).toEqual(restoredA.sessionIds);
      expect(records.get('second')?.sessionIds).toEqual(restoredB.sessionIds);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('requires a verified cwd before reattaching a deferred session', async () => {
    const root = realpathSync(process.cwd());
    const records = new Map([
      ['first', { path: root, sessionIds: ['unknown'] }],
      ['second', { path: path.dirname(root), sessionIds: ['unknown'] }],
    ]);
    const headers: Header[] = [];
    const [first, second] = await start(records, headers);
    await expect(first.attachSession('unknown')).rejects.toThrow('no such session');
    headers.push({ id: 'unknown', cwd: root });
    await expect(second.attachSession('unknown')).rejects.toThrow('cwd resolves to');
    expect(records.get('second')?.sessionIds).toEqual(['unknown']);
    await first.attachSession('unknown');
    expect(first.sessionIds).toEqual(['unknown']);
    expect(records.get('second')?.sessionIds).toEqual([]);
  });

  test('still rejects conflicting workspace paths', async () => {
    const record = { path: process.cwd(), sessionIds: ['duplicate'] };
    await expect(start(new Map([['first', record], ['second', record]]), []))
      .rejects.toThrow('is claimed by both workspace');
  });
});
