import { afterEach, expect, test, vi } from 'vitest';

import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import type { RemoteStore } from '../../remote/remoteStore';
import { DSH_REMOTE_BINDING_VERSION, DshRemoteTurnEvidence, DshRemoteTurnStatus } from './dshRemoteTurnEvidence';
import type { DshSessionFollowParams, DshTypertClient } from './dshTypertClient';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const snapshot = {
  sessionKey: 'native', runId: 'request', gatewayBootId: DSH_REMOTE_BINDING_VERSION,
  status: DshRemoteTurnStatus.Running, hasActiveRun: true,
};

function fixture() {
  const binding = { ...snapshot, remoteRunId: 'run' };
  const remote = {
    get: (key: string) => key === 'gatewayRun:local' ? binding : null,
    run: () => ({ runId: binding.remoteRunId }),
  } as unknown as RemoteStore;
  const start = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  const callOps = vi.fn().mockResolvedValueOnce(snapshot)
    .mockResolvedValue({ status: DshRemoteTurnStatus.Succeeded, hasActiveRun: false });
  const followSession = vi.fn(async function* (_params: DshSessionFollowParams, signal: AbortSignal) {
    const aborted = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    await Promise.race([start.promise, aborted]);
    if (signal.aborted) return;
    yield { type: 'snapshot', cursor: 1 };
    await Promise.race([end.promise, aborted]);
    if (!signal.aborted) yield { type: 'event', event: { type: 'turn/end' } };
  });
  const client = { callOps, followSession } as unknown as DshTypertClient;
  const evidence = new DshRemoteTurnEvidence(() => ({
    remote, getSession: () => ({ claudeSessionId: DSH_SESSION_ID_PREFIX + snapshot.sessionKey }),
    runSessionTransaction: operation => operation(),
  }), () => client);
  const terminal = vi.fn(), lost = vi.fn();
  const observe = () => evidence.observe('local', 'run', snapshot, terminal, lost);
  return { start, end, binding, evidence, observe, terminal, lost, callOps, followSession };
}

test('read-only observation waits for the opening snapshot and confirms the exact terminal once', async () => {
  const f = fixture();
  const ready = vi.fn();
  const first = f.observe().then(ready);
  const second = f.observe();
  await Promise.resolve();
  expect(f.followSession).toHaveBeenCalledExactlyOnceWith({
    address: { kind: 'session', sessionId: snapshot.sessionKey }, activate: false,
  }, expect.any(AbortSignal));
  expect(ready).not.toHaveBeenCalled();
  f.start.resolve();
  await first;
  expect(ready).toHaveBeenCalledWith(true);
  expect(await second).toBe(true);
  f.end.resolve();
  await vi.waitFor(() => expect(f.terminal).toHaveBeenCalledExactlyOnceWith(DshRemoteTurnStatus.Succeeded));
  expect(f.lost).not.toHaveBeenCalled();
});

test('failed or silent openings leave bounded recovery in charge without a recursive lost signal', async () => {
  vi.useFakeTimers();
  const f = fixture();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  f.followSession.mockImplementationOnce(async function* () {
    yield* [];
    throw Object.assign(new Error('rejected'), { code: 'gateway/input-invalid' });
  });
  expect(await f.observe()).toBe(false);
  const silent = f.observe();
  await vi.advanceTimersByTimeAsync(4001);
  expect(await silent).toBe(false);
  expect(f.followSession.mock.calls[1][1].aborted).toBe(true);
  expect(f.lost).not.toHaveBeenCalled();
  expect(f.terminal).not.toHaveBeenCalled();
});

test('a terminal during the opening snapshot never promotes the run back to running', async () => {
  const f = fixture();
  f.callOps.mockReset().mockResolvedValue({ status: DshRemoteTurnStatus.Cancelled, hasActiveRun: false });
  f.start.resolve();
  expect(await f.observe()).toBe(false);
  expect(f.terminal).toHaveBeenCalledExactlyOnceWith(DshRemoteTurnStatus.Cancelled);
  expect(f.lost).not.toHaveBeenCalled();
});

test('a busy terminal frame yields to reconciliation instead of silently waiting for another event', async () => {
  const f = fixture();
  f.callOps.mockResolvedValue({ status: DshRemoteTurnStatus.Succeeded, hasActiveRun: true });
  f.start.resolve();
  expect(await f.observe()).toBe(true);
  f.end.resolve();
  await vi.waitFor(() => expect(f.lost).toHaveBeenCalledOnce());
  expect(f.terminal).not.toHaveBeenCalled();
});

test('a replaced binding cannot receive an old observation or its late terminal', async () => {
  const f = fixture();
  const current = f.observe();
  f.binding.remoteRunId = 'new-run';
  f.start.resolve();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await current).toBe(false);
  expect(f.callOps).not.toHaveBeenCalled();
  expect(f.terminal).not.toHaveBeenCalled();
  expect(f.lost).not.toHaveBeenCalled();
});
