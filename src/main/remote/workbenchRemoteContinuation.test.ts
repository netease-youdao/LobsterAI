import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, vi } from 'vitest';

import { AgentId } from '../../shared/agent/constants';
import { DSH_SESSION_ID_PREFIX } from '../../shared/dshEngine/hostConstants';
import { RemoteCommandKind, RemoteRunStatus } from '../../shared/remote/constants';
import { CoworkStore } from '../coworkStore';
import type { CoworkRuntime } from '../libs/agentEngine/types';
import type { DshBootstrap } from '../libs/dsh/dshBootstrap';
import { LocalDshSessionBindingStore } from '../libs/dsh/localDshSessionBindingStore';
import { LocalDshSessionDeletions } from '../libs/dsh/localDshSessionDeletions';
import { buildPreviewCatalog } from '../libs/dsh/previewCatalog';
import { SqliteStore } from '../sqliteStore';
import { payloadHash } from './canonical';
import type { InboxEntry, RemoteCommand } from './remoteBridge';
import { currentRemoteExecution, SessionCommandService } from './sessionCommandService';

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), getPath: () => tmpdir() } }));

test('a phone continues the selected desktop task and deletion survives a cold reopen', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'workbench-mobile-')));
  const owner = { userId: '71301', scopeKey: 'personal' };
  const other = { ...owner, userId: '71302' };
  let actor = owner;
  let file = await SqliteStore.create(dir);
  const open = () => {
    const db = file.getDatabase();
    const store = new CoworkStore(db);
    store.remoteCreationOwner = () => actor;
    const bindings = new LocalDshSessionBindingStore(db);
    const catalog = (id: string) => buildPreviewCatalog(store, {
      localDshBindingStore: bindings,
      runtimeAdapter: {
        isInternalDshSession: () => false,
        resolveExistingDshSessionId: (local: string) => bindings.getByCoworkSessionId(local)?.dshSessionId,
      },
    } as unknown as DshBootstrap, local => store.canReadSession(local, actor), {
      viewId: crypto.randomUUID(), top: 40, left: 240, bottom: 180, currentSessionId: id,
      nativeInput: false, dark: false, language: 'zh',
    });
    return { store, bindings, catalog };
  };
  try {
    const { store, bindings, catalog } = open();
    const { id } = store.createSession('Desktop', dir, '', 'local', [], AgentId.Main, '', { owner });
    const native = crypto.randomUUID();
    store.updateSession(id, { claudeSessionId: DSH_SESSION_ID_PREFIX + native });
    bindings.upsertBinding({ coworkSessionId: id, dshSessionId: native });
    store.addMessage(id, { type: 'user', content: 'Desktop input' });
    store.addMessage(id, { type: 'assistant', content: 'Desktop output' });
    const { remote } = store;
    remote.bindRemote(id, 'shared-task', 'desktop');
    const view = catalog(id);
    expect(view.initialSessionId).toBe(native);
    const runtime = new EventEmitter() as CoworkRuntime;
    const service = new SessionCommandService(store, runtime, () => actor);
    const resume = vi.fn(async ({ sessionId, prompt }) => {
      const execution = currentRemoteExecution()!;
      expect(execution.owner).toEqual(owner);
      expect(execution.preparedSessionId).toBe(sessionId);
      remote.markRunDispatched(sessionId);
      store.addMessage(sessionId, { type: 'user', content: prompt });
      store.addMessage(sessionId, { type: 'assistant', content: 'Mobile output' });
      return { success: true };
    });
    service.configure(vi.fn(), resume);
    const request = {
      commandId: 'continue', type: RemoteCommandKind.SendMessage, sessionId: 'shared-task',
      expectedControlVersion: remote.controlVersion(id), payload: { text: 'Mobile input' },
    };
    const command: RemoteCommand = {
      ...request, runId: 'phone-run', request, requestHash: payloadHash(request),
      status: 'claimed', statusVersion: '2', expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const prepare = () => remote.transaction(() => service.prepare(command, actor, dir));
    actor = other;
    expect(view.canOpen(native)).toBe(false);
    expect(prepare).toThrow();
    actor = owner;
    const entry: InboxEntry = { ...prepare(), owner, command, state: 'executing', result: null };
    expect(entry.localSessionId).toBe(id);
    await expect(service.execute(entry, () => false)).rejects.toThrow();
    actor = other;
    await expect(service.execute(entry, () => true)).rejects.toThrow();
    expect(resume).not.toHaveBeenCalled();
    actor = owner;
    await expect(service.execute(entry, () => true)).resolves.toEqual({ outcome: 'started' });
    remote.updateRun(id, RemoteRunStatus.Succeeded);
    expect(resume).toHaveBeenCalledOnce();
    file.close();
    file = await SqliteStore.create(dir);
    const reopened = open();
    expect(reopened.catalog(id).initialSessionId).toBe(native);
    expect(reopened.store.getSession(id)?.messages.map(message => message.content)).toEqual([
      'Desktop input', 'Desktop output', 'Mobile input', 'Mobile output',
    ]);
    expect(reopened.store.getVisibleSidebarSession(id, other)).toBeNull();
    reopened.store.deleteSession(id);
    expect(reopened.catalog(id).initialSessionId).toBe('');
    file.close();
    file = await SqliteStore.create(dir);
    const final = open();
    expect(final.store.getSession(id)).toBeNull();
    expect(final.catalog(id).initialSessionId).toBe('');
    expect(new LocalDshSessionDeletions(file.getDatabase()).has(native)).toBe(true);
    expect(final.store.listSessions(10, 0, AgentId.Main, owner)).toEqual([]);
  } finally {
    if (file.getDatabase().open) file.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
