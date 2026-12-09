import { describe, expect, test } from 'vitest';

import { DSH_SESSION_ID_PREFIX } from '../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../shared/remote/constants';
import { DSH_REMOTE_BINDING_VERSION } from '../libs/dsh/dshRemoteTurnEvidence';
import {
  classifyPersistedRunBinding,
  isCompleteInboxEntry,
  isNonLiveLegacyReconcilingRun,
  isStalledUnknownInboxEntry,
  LegacyRunClassification,
  RemoteCommandStatus,
  RemoteInboxState,
} from './legacyRunEvidence';

describe('legacyRunEvidence', () => {
  test('classifies persisted gatewayRun bindings accurately', () => {
    expect(
      classifyPersistedRunBinding(null, 'run-1'),
    ).toBe(LegacyRunClassification.MissingGatewayBinding);

    expect(
      classifyPersistedRunBinding(
        { remoteRunId: 'other-run', runId: 'req-1', sessionKey: 'native', gatewayBootId: DSH_REMOTE_BINDING_VERSION },
        'run-1',
      ),
    ).toBe(LegacyRunClassification.MissingGatewayBinding);

    expect(
      classifyPersistedRunBinding(
        { remoteRunId: 'run-1', runId: 'req-1', sessionKey: 'agent:main:lobsterai:s1', gatewayBootId: 'openclaw-boot-uuid' },
        'run-1',
      ),
    ).toBe(LegacyRunClassification.RetiredOpenClawBinding);

    expect(
      classifyPersistedRunBinding(
        { remoteRunId: 'run-1', runId: 'req-1', sessionKey: 'session-abc', gatewayBootId: DSH_REMOTE_BINDING_VERSION },
        'run-1',
        `${DSH_SESSION_ID_PREFIX}session-abc`,
        true,
      ),
    ).toBe(LegacyRunClassification.ActiveDshBinding);

    expect(
      classifyPersistedRunBinding(
        { remoteRunId: 'run-1', runId: 'req-1', sessionKey: 'session-abc', gatewayBootId: DSH_REMOTE_BINDING_VERSION },
        'run-1',
        'session-abc',
        true,
      ),
    ).toBe(LegacyRunClassification.ActiveDshBinding);

    expect(
      classifyPersistedRunBinding(
        { remoteRunId: 'run-1', runId: 'req-1', sessionKey: 'session-abc', gatewayBootId: DSH_REMOTE_BINDING_VERSION },
        'run-1',
        'agent:main:lobsterai:old',
        true,
      ),
    ).toBe(LegacyRunClassification.NativeSessionMismatch);

    // Without claude_session_id column, a valid dsh-v1 binding stays conservatively ActiveDshBinding.
    expect(
      classifyPersistedRunBinding(
        { remoteRunId: 'run-1', runId: 'req-1', sessionKey: 'session-abc', gatewayBootId: DSH_REMOTE_BINDING_VERSION },
        'run-1',
        undefined,
        false,
      ),
    ).toBe(LegacyRunClassification.ActiveDshBinding);
  });

  test('identifies non-live legacy reconciling runs while keeping active DSH and live statuses protected', () => {
    const retiredBinding = {
      remoteRunId: 'run-1',
      runId: 'req-1',
      sessionKey: 'agent:main:lobsterai:s1',
      gatewayBootId: 'openclaw-boot-uuid',
    };
    const activeDshBinding = {
      remoteRunId: 'run-1',
      runId: 'req-1',
      sessionKey: 'session-live',
      gatewayBootId: DSH_REMOTE_BINDING_VERSION,
    };

    expect(isNonLiveLegacyReconcilingRun(RemoteRunStatus.Reconciling, retiredBinding, 'run-1')).toBe(true);
    expect(isNonLiveLegacyReconcilingRun(RemoteRunStatus.Reconciling, null, 'run-1')).toBe(true);
    expect(
      isNonLiveLegacyReconcilingRun(
        RemoteRunStatus.Reconciling,
        activeDshBinding,
        'run-1',
        'dsh:session-different',
        true,
      ),
    ).toBe(true);
    expect(
      isNonLiveLegacyReconcilingRun(
        RemoteRunStatus.Reconciling,
        activeDshBinding,
        'run-1',
        `${DSH_SESSION_ID_PREFIX}session-live`,
        true,
      ),
    ).toBe(false);

    // Non-reconciling live or terminal runs are never classified as non-live legacy reconciling.
    for (const status of [
      RemoteRunStatus.Starting,
      RemoteRunStatus.Running,
      RemoteRunStatus.WaitingApproval,
      RemoteRunStatus.WaitingLocal,
      RemoteRunStatus.Cancelling,
      RemoteRunStatus.Succeeded,
      RemoteRunStatus.Failed,
    ]) {
      expect(isNonLiveLegacyReconcilingRun(status, retiredBinding, 'run-1')).toBe(false);
    }
  });

  test('distinguishes stalled unknown inbox zombies from executable or active inbox commands', () => {
    const nonLiveSessions = new Map<string, string>([['legacy-sess', 'run-legacy']]);
    const liveRuns = new Set<string>(['live-sess']);
    const runningSessions = new Set<string>(['running-sess']);

    expect(isCompleteInboxEntry({ state: RemoteInboxState.Applied, command: { status: RemoteCommandStatus.Applied } })).toBe(true);
    expect(isCompleteInboxEntry({ state: RemoteInboxState.Prepared, command: { status: RemoteCommandStatus.Accepted } })).toBe(false);

    // Prepared commands can still acquire an execution permit and must NEVER be treated as stalled.
    expect(isStalledUnknownInboxEntry(
      { localSessionId: 'legacy-sess', runId: 'run-legacy', state: RemoteInboxState.Prepared, command: { status: RemoteCommandStatus.Unknown } },
      nonLiveSessions,
      liveRuns,
      runningSessions,
    )).toBe(false);

    // Executing / unknown commands tied to a non-live legacy reconciling run are stalled zombies.
    expect(isStalledUnknownInboxEntry(
      { localSessionId: 'legacy-sess', runId: 'run-legacy', state: RemoteInboxState.Executing, command: { status: RemoteCommandStatus.Unknown } },
      nonLiveSessions,
      liveRuns,
      runningSessions,
    )).toBe(true);
    expect(isStalledUnknownInboxEntry(
      { localSessionId: 'legacy-sess', runId: 'run-legacy', state: RemoteInboxState.Executing, command: { status: RemoteCommandStatus.Received } },
      nonLiveSessions,
      liveRuns,
      runningSessions,
    )).toBe(true);
    expect(isStalledUnknownInboxEntry(
      { localSessionId: null, runId: null, state: RemoteInboxState.Unknown, command: { status: RemoteCommandStatus.Unknown } },
      nonLiveSessions,
      liveRuns,
      runningSessions,
    )).toBe(true);

    // Executing commands on a session with a live run or running session status must still block.
    expect(isStalledUnknownInboxEntry(
      { localSessionId: 'live-sess', runId: 'run-live', state: RemoteInboxState.Executing, command: { status: RemoteCommandStatus.Unknown } },
      nonLiveSessions,
      liveRuns,
      runningSessions,
    )).toBe(false);
    expect(isStalledUnknownInboxEntry(
      { localSessionId: 'running-sess', runId: 'run-live', state: RemoteInboxState.Executing, command: { status: RemoteCommandStatus.Unknown } },
      nonLiveSessions,
      liveRuns,
      runningSessions,
    )).toBe(false);
    expect(isStalledUnknownInboxEntry(
      { localSessionId: 'fresh-sess', runId: 'run-fresh', state: RemoteInboxState.Executing, command: { status: RemoteCommandStatus.Received } },
      nonLiveSessions,
      liveRuns,
      runningSessions,
    )).toBe(false);
  });
});
