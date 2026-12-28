import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { UsageEntry } from '../../shared/analytics/usage';
import { store } from '../store';
import { resetAccountSessionData } from '../store/accountSessionBoundary';
import { invalidateAuthAccountContext } from '../store/slices/authSlice';
import { setCurrentSession, setStreaming } from '../store/slices/coworkSlice';
import { type CoworkSession, CoworkSessionStatusValue } from '../types/cowork';
import { coworkService } from './cowork';
import { beginTaskSubmission, finishTaskSubmission } from './usageAnalytics';

vi.mock('./i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('./usageAnalytics', () => ({
  beginTaskSubmission: vi.fn(),
  finishTaskSubmission: vi.fn(),
  resetDraftAnalytics: vi.fn(),
}));

const session = (): CoworkSession => ({
  id: 'session-1', title: 'Task', claudeSessionId: null, scheduledTaskId: null, status: CoworkSessionStatusValue.Running,
  pinned: false, createdAt: 1, updatedAt: 1, cwd: '/work', systemPrompt: '', executionMode: 'local',
  modelOverride: '', agentId: 'main', activeSkillIds: [], messages: [], messagesOffset: 0, totalMessages: 0,
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};

beforeEach(() => {
  coworkService.destroy();
  store.dispatch(resetAccountSessionData());
  vi.clearAllMocks();
  vi.mocked(beginTaskSubmission).mockReturnValue({ taskId: 'task', turnId: 'turn', entry: UsageEntry.Direct });
});

afterEach(() => { coworkService.destroy(); vi.unstubAllGlobals(); });

describe('account-bound task submissions', () => {
  test('manual recovery diagnostics omit tokens, content and IPC errors and tolerate logger failure', async () => {
    const current = { ...session(), historyRecoveryToken: 'private-token', title: 'private-title' };
    const fromRenderer = vi.fn();
    const getSession = vi.fn()
      .mockResolvedValueOnce({ success: true, session: current })
      .mockRejectedValueOnce(new Error('private-error'))
      .mockResolvedValueOnce({ success: true, session: session() });
    const createFromHistory = vi.fn().mockResolvedValue({ success: true, session: { ...session(), id: 'copy' } });
    vi.stubGlobal('window', { electron: { cowork: { getSession, createFromHistory }, log: { fromRenderer } } });
    store.dispatch(setCurrentSession(current));
    await coworkService.refreshSessionRecoveryTokens(current.id, true);
    expect(getSession).toHaveBeenCalledWith(current.id, { awaitRecovery: true });
    expect(fromRenderer).toHaveBeenCalledWith('debug', 'CoworkService', expect.stringContaining('historyRecoveryAvailable=true'));
    await coworkService.refreshSessionRecoveryTokens(current.id, true);
    expect(store.getState().cowork.currentSession?.historyRecoveryToken).toBe(current.historyRecoveryToken);
    fromRenderer.mockImplementation(() => { throw new Error('Logger unavailable'); });
    await coworkService.refreshSessionRecoveryTokens(current.id, true);
    expect(store.getState().cowork.currentSession?.historyRecoveryToken).toBeUndefined();
    await coworkService.createFromHistory(current.id, current.historyRecoveryToken);
    expect(createFromHistory).toHaveBeenCalledOnce();
    expect(fromRenderer).toHaveBeenCalledWith('debug', 'CoworkService', expect.stringContaining('target=copy'));
    expect(JSON.stringify(fromRenderer.mock.calls)).not.toContain('private-');
  });

  test('refreshes the open history after registration and ignores a stale initial state and repeated events', async () => {
    const current = { ...session(), readOnlyHistory: true };
    const initial = deferred<{ recoveryNewTasksOnly: boolean }>();
    const unsubscribe = vi.fn();
    const onChanged = vi.fn().mockReturnValue(unsubscribe);
    const getSession = vi.fn().mockResolvedValue({
      success: true, session: { ...current, readOnlyRestoreToken: 'verified' },
    });
    vi.stubGlobal('window', { electron: {
      remote: { state: () => initial.promise, onChanged }, cowork: { getSession },
    } });
    store.dispatch(setCurrentSession(current));
    const stop = coworkService.watchReadOnlyRecovery(current.id);
    const changed = onChanged.mock.calls[0][0];
    const registered = { deviceId: 'device', recoveryNewTasksOnly: true, connected: true };
    changed(registered);
    initial.resolve({ recoveryNewTasksOnly: true });
    await vi.waitFor(() => expect(store.getState().cowork.currentSession?.readOnlyRestoreToken).toBe('verified'));
    changed(registered);
    stop();
    changed({ ...registered, deviceId: 'other' });
    expect(getSession).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  test.each([true, false])('refreshes the open session’s own read-only history flag after recovery (%s)', async readOnlyHistory => {
    const current = session();
    const readOnlyRestoreToken = readOnlyHistory ? 'restore-token-1' : undefined;
    const getSession = vi.fn().mockResolvedValue({
      success: true,
      session: { ...current, readOnlyHistory, readOnlyRestoreToken },
    });
    vi.stubGlobal('window', { electron: { cowork: { getSession } } });
    store.dispatch(setCurrentSession({ ...current, readOnlyHistory: !readOnlyHistory }));
    expect(store.getState().cowork.sessions.find(item => item.id === current.id)?.readOnlyHistory).toBe(!readOnlyHistory);
    await coworkService.refreshSessionRecoveryTokens(current.id);
    expect(store.getState().cowork.sessions.find(item => item.id === current.id)?.readOnlyHistory).toBe(readOnlyHistory);
    expect(store.getState().cowork.currentSession?.readOnlyHistory).toBe(readOnlyHistory);
    expect(store.getState().cowork.currentSession?.readOnlyRestoreToken).toBe(readOnlyRestoreToken);
  });

  test('restoreReadOnlySession invokes IPC and reloads the current session out of read-only mode', async () => {
    const current = { ...session(), readOnlyHistory: true, readOnlyRestoreToken: 'tok-1' };
    const restoreReadOnlySession = vi.fn().mockResolvedValue({ success: true });
    const getSession = vi.fn().mockResolvedValue({
      success: true,
      session: { ...session(), readOnlyHistory: false, readOnlyRestoreToken: undefined },
    });
    const dispatchEvent = vi.fn();
    vi.stubGlobal('CustomEvent', class { constructor(public type: string, public detail?: unknown) {} });
    vi.stubGlobal('window', {
      dispatchEvent,
      electron: {
        cowork: {
          restoreReadOnlySession,
          getSession,
          markSessionViewed: vi.fn().mockResolvedValue({ success: true }),
          setActiveSession: vi.fn().mockResolvedValue({ success: true }),
          remoteManaged: vi.fn().mockResolvedValue({ success: true, remoteManaged: false }),
          getSessionMessageRailIndex: vi.fn().mockResolvedValue({ success: true, items: [] }),
          listSubagentSessions: vi.fn().mockResolvedValue({ success: true, runs: [] }),
          listRecoveredSteers: vi.fn().mockResolvedValue([]),
          hydrateSessionModes: vi.fn().mockResolvedValue({ success: true }),
        },
      },
    });
    store.dispatch(setCurrentSession(current));
    const ok = await coworkService.restoreReadOnlySession(current.id, 'tok-1');
    expect(ok).toBe(true);
    expect(restoreReadOnlySession).toHaveBeenCalledWith(current.id, 'tok-1');
    expect(store.getState().cowork.currentSession?.readOnlyHistory).toBe(false);
    expect(store.getState().cowork.sessions.find(item => item.id === current.id)?.readOnlyHistory).toBe(false);
    expect(store.getState().cowork.currentSession?.readOnlyRestoreToken).toBeUndefined();
  });

  test('an old read-only check cannot lock a newly opened task', async () => {
    const response = deferred<{ success: boolean; session: CoworkSession }>();
    vi.stubGlobal('window', { electron: { cowork: { getSession: () => response.promise } } });
    store.dispatch(setCurrentSession(session()));
    const pending = coworkService.refreshSessionRecoveryTokens('session-1');
    store.dispatch(setCurrentSession({ ...session(), id: 'new-task' }));
    response.resolve({ success: true, session: { ...session(), readOnlyHistory: true } });
    await pending;
    expect(store.getState().cowork.currentSession?.readOnlyHistory).toBeUndefined();
  });

  test('sends local picker information and usage context together', async () => {
    const startSession = vi.fn().mockResolvedValue({ success: true, session: session() });
    vi.stubGlobal('window', { electron: { cowork: { startSession } } });
    const localInput = { text: 'Read the report', attachments: [] };
    await coworkService.startSession({ prompt: 'Read the report', localInput });
    expect(startSession).toHaveBeenCalledWith({
      prompt: 'Read the report', localInput, submissionId: expect.any(String),
      analytics: { taskId: 'task', turnId: 'turn', entry: UsageEntry.Direct },
    });
    expect(finishTaskSubmission).toHaveBeenCalledWith(expect.any(Object), 'session-1', undefined);
  });

  test.each([true, false])('an old start response cannot clear new-account streaming (success=%s)', async success => {
    const response = deferred<{ success: boolean; session?: CoworkSession }>();
    vi.stubGlobal('window', { electron: { cowork: { startSession: () => response.promise } } });
    const pending = coworkService.startSession({ prompt: 'Old account task' });
    store.dispatch(invalidateAuthAccountContext());
    store.dispatch(setCurrentSession(session()));
    store.dispatch(setStreaming(true));
    const currentSessions = store.getState().cowork.sessions;
    response.resolve({ success, session: { ...session(), id: 'old-session' } });
    await expect(pending).rejects.toThrow('accountSessionChanged');
    expect(store.getState().cowork.isStreaming).toBe(true);
    expect(store.getState().cowork.sessions).toEqual(currentSessions);
  });

  test.each([true, false])('an old continuation cannot alter the new account (IPC rejection=%s)', async rejects => {
    const response = deferred<{ success: boolean }>();
    vi.stubGlobal('window', { electron: { cowork: { continueSession: () => response.promise } } });
    store.dispatch(setCurrentSession(session()));
    const pending = coworkService.continueSession({ sessionId: 'session-1', prompt: 'Continue' });
    store.dispatch(invalidateAuthAccountContext());
    store.dispatch(setCurrentSession(session()));
    store.dispatch(setStreaming(true));
    if (rejects) response.reject(new Error('Disconnected'));
    else response.resolve({ success: false });
    await expect(pending).rejects.toThrow();
    expect(store.getState().cowork.isStreaming).toBe(true);
    expect(store.getState().cowork.currentSession?.messages).toEqual([]);
    expect(store.getState().cowork.currentSession?.status).toBe(CoworkSessionStatusValue.Running);
  });

  test('stopping a queued continuation preserves the confirmed outcome without a send error', async () => {
    const response = deferred<{ success: boolean; cancelled: boolean }>();
    vi.stubGlobal('window', { electron: { cowork: { continueSession: () => response.promise } } });
    store.dispatch(setCurrentSession(session()));
    const pending = coworkService.continueSession({ sessionId: 'session-1', prompt: 'Continue' });
    store.dispatch(setCurrentSession({ ...session(), status: CoworkSessionStatusValue.Idle }));
    response.resolve({ success: false, cancelled: true });
    expect(await pending).toBe(false);
    expect(store.getState().cowork.currentSession?.status).toBe(CoworkSessionStatusValue.Idle);
    expect(store.getState().cowork.currentSession?.messages).toEqual([]);
    expect(store.getState().cowork.isStreaming).toBe(false);
  });

  test('a same-account start IPC failure clears its optimistic streaming state', async () => {
    vi.stubGlobal('window', { electron: { cowork: {
      startSession: vi.fn().mockRejectedValue(new Error('Disconnected')),
    } } });
    await expect(coworkService.startSession({ prompt: 'Start' })).rejects.toThrow('Disconnected');
    expect(store.getState().cowork.isStreaming).toBe(false);
    expect(finishTaskSubmission).toHaveBeenCalledWith(expect.any(Object), undefined, expect.any(Error));
  });
});


test('retains a failed start session while reporting failure and stopping the optimistic spinner', async () => {
  const failed = { ...session(), status: CoworkSessionStatusValue.Error, messages: [
    { id: 'input', type: 'user' as const, content: 'Original input', timestamp: 1 },
    { id: 'failure', type: 'system' as const, content: 'The session could not start.', timestamp: 2 },
  ], totalMessages: 2 };
  const dispatchEvent = vi.fn();
  vi.stubGlobal('CustomEvent', class { constructor(public type: string, public options: unknown) {} });
  vi.stubGlobal('window', { dispatchEvent, electron: { cowork: {
    startSession: vi.fn().mockResolvedValue({ success: false, session: failed, error: 'The session could not start.' }),
  } } });
  const result = await coworkService.startSession({ prompt: 'Original input' });
  expect(result).toMatchObject({ success: false, session: failed, error: 'The session could not start.' });
  expect(store.getState().cowork.sessions.some(item => item.id === failed.id)).toBe(true);
  expect(store.getState().cowork.isStreaming).toBe(false);
  expect(finishTaskSubmission).toHaveBeenCalledWith(expect.any(Object), undefined, 'The session could not start.');
  expect(dispatchEvent).toHaveBeenCalledOnce();
});
