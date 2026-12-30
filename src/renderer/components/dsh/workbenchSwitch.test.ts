import { CoworkSessionSource, CoworkSessionStatusValue } from '@shared/cowork/constants';
import type { PreviewRequest } from '@shared/dshEngine/workbench';
import { describe, expect, test, vi } from 'vitest';

import { isWorkbenchPreviewSession, type PreparedSwitch, watchWorkbenchSwitch } from './workbenchSwitch';

function fixture({ previousPreload = false, home = false } = {}) {
  type Store = Parameters<typeof watchWorkbenchSwitch>[0];
  const session = { id: 'first', agentId: 'main', claudeSessionId: 'dsh:first', status: CoworkSessionStatusValue.Completed };
  const state: ReturnType<Store['getState']> = {
    auth: { accountGeneration: 1 },
    agent: { currentAgentId: 'main' },
    cowork: { currentSession: home ? null : session, currentSessionId: home ? null : session.id, remoteManaged: false, pendingPermissions: [] },
  };
  let notify: (() => void) | undefined;
  const store = {
    getState: () => state,
    subscribe: (listener: () => void) => {
      notify = listener;
      return () => { notify = undefined; };
    },
  };
  const api = {
    preview: vi.fn(async (_request: PreviewRequest) => ({ ok: true })),
    hide: vi.fn(),
    commitPreview: previousPreload ? undefined : vi.fn(),
  };
  const pending: { current: PreparedSwitch | null } = { current: null };
  const restore = vi.fn();
  const request = {
    viewId: 'original', currentSessionId: session.id, nativeInput: false, top: 1, left: 280, bottom: 184,
    language: 'zh', dark: false,
  };
  const prepare = vi.fn((): PreviewRequest | null => request);
  const stop = watchWorkbenchSwitch(store, api, home ? prepare : request, pending, restore);
  const select = (id: string, patch: Partial<NonNullable<typeof state.cowork.currentSession>> = {}) => {
    state.cowork.currentSessionId = id;
    state.cowork.currentSession = { ...session, id, claudeSessionId: 'dsh:' + id, ...patch };
    notify?.();
  };
  return { state, pending, api, select, restore, stop, prepare };
}

describe('workbench session switches', () => {
  test('only stages an accepted desktop selection from Home, leaving reveal to the matching dock', () => {
    const f = fixture({ home: true });
    expect(f.api.preview).not.toHaveBeenCalled();
    f.select('new', { status: CoworkSessionStatusValue.Running });
    f.select('remote', { source: CoworkSessionSource.Im });
    f.select('other-agent', { agentId: 'other' });
    expect(f.prepare).not.toHaveBeenCalled();
    f.select('history');
    f.select('history');
    const first = f.pending.current!;
    expect(f.api.preview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      viewId: first.viewId, currentSessionId: 'history', staged: true, nativeInput: false,
    }));
    expect(f.api.commitPreview).not.toHaveBeenCalled();
    f.select('another');
    expect(f.api.hide).toHaveBeenCalledWith(first.viewId);
    expect(f.pending.current?.sessionId).toBe('another');
    f.state.auth.accountGeneration++;
    f.select('another');
    expect(f.pending.current).toBeNull();
    expect(f.api.hide).toHaveBeenCalledTimes(2);
    expect(f.restore).not.toHaveBeenCalled();
  });

  test('falls back to regular layout for cold Home or an incompatible preload', () => {
    const f = fixture({ home: true });
    f.prepare.mockReturnValue(null);
    f.select('history');
    expect(f.api.preview).not.toHaveBeenCalled();
    const legacy = fixture({ home: true, previousPreload: true });
    legacy.select('history');
    expect(legacy.api.preview).not.toHaveBeenCalled();
  });

  test('uses normal navigation when the window preload predates staged switches', () => {
    const f = fixture({ previousPreload: true });
    f.select('second');
    expect(f.api.preview).not.toHaveBeenCalled();
    expect(f.pending.current).toBeNull();
  });

  test('coalesces repeated state updates and discards obsolete selections before commit', () => {
    const f = fixture();
    f.select('second');
    f.select('second');
    expect(f.api.preview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      currentSessionId: 'second', staged: true, viewId: f.pending.current?.viewId,
    }));
    const second = f.pending.current!;
    f.select('third');
    expect(f.api.hide).toHaveBeenCalledWith(second.viewId);
    expect(f.pending.current?.viewId).not.toBe(second.viewId);
    f.select('first');
    expect(f.pending.current).toBeNull();
    expect(f.restore).toHaveBeenCalledOnce();
    f.stop?.();
    f.select('fourth');
    expect(f.api.preview).toHaveBeenCalledTimes(2);
  });

  test('leaves cross-account, cross-agent, recovered, unbound and non-desktop switches to normal navigation', () => {
    const f = fixture();
    f.select('second', { agentId: 'other' });
    f.select('second', { status: CoworkSessionStatusValue.Running });
    f.select('second', { readOnlyHistory: true });
    f.select('second', { claudeSessionId: null });
    f.select('second', { source: CoworkSessionSource.Im });
    f.state.cowork.remoteManaged = true;
    f.select('second');
    f.state.cowork.remoteManaged = false;
    f.state.auth.accountGeneration++;
    f.select('second');
    expect(f.api.preview).not.toHaveBeenCalled();
  });

  test('stages error and idle desktop DSH history sessions and classifies preview eligibility', () => {
    const f = fixture();
    f.select('errored', { status: CoworkSessionStatusValue.Error });
    expect(f.pending.current?.sessionId).toBe('errored');
    f.select('idle-task', { status: CoworkSessionStatusValue.Idle });
    expect(f.pending.current?.sessionId).toBe('idle-task');
    expect(f.api.preview).toHaveBeenCalledTimes(2);

    expect(isWorkbenchPreviewSession({ claudeSessionId: 'dsh:abc', source: CoworkSessionSource.Desktop })).toBe(true);
    expect(isWorkbenchPreviewSession({ claudeSessionId: 'dsh:abc' })).toBe(true);
    expect(isWorkbenchPreviewSession({ claudeSessionId: null })).toBe(false);
    expect(isWorkbenchPreviewSession({ claudeSessionId: 'legacy-1' })).toBe(false);
    expect(isWorkbenchPreviewSession({ claudeSessionId: 'dsh:abc', source: CoworkSessionSource.Im })).toBe(false);
    expect(isWorkbenchPreviewSession({ claudeSessionId: 'dsh:abc', readOnlyHistory: true })).toBe(false);
    expect(isWorkbenchPreviewSession({ claudeSessionId: 'dsh:abc', imPlatform: 'feishu' })).toBe(false);
    expect(isWorkbenchPreviewSession({ claudeSessionId: 'dsh:abc', historyRecoveryToken: 'tok' })).toBe(false);
    expect(isWorkbenchPreviewSession({ claudeSessionId: 'dsh:abc', legacyContinuationToken: 'tok' })).toBe(false);
  });
});
