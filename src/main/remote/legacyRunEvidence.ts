import { DSH_SESSION_ID_PREFIX } from '../../shared/dshEngine/hostConstants';
import { RemoteRunStatus } from '../../shared/remote/constants';
import { DSH_REMOTE_BINDING_VERSION } from '../libs/dsh/dshRemoteTurnEvidence';

export const LegacyRunClassification = {
  ActiveDshBinding: 'active_dsh_binding',
  RetiredOpenClawBinding: 'retired_openclaw_binding',
  NativeSessionMismatch: 'native_session_mismatch',
  MissingGatewayBinding: 'missing_gateway_binding',
} as const;
export type LegacyRunClassification =
  typeof LegacyRunClassification[keyof typeof LegacyRunClassification];

export const RemoteInboxState = {
  Prepared: 'prepared',
  Executing: 'executing',
  Applied: 'applied',
  Rejected: 'rejected',
  Unknown: 'unknown',
} as const;
export type RemoteInboxState = typeof RemoteInboxState[keyof typeof RemoteInboxState];

export const RemoteCommandStatus = {
  Accepted: 'accepted',
  Received: 'received',
  Applied: 'applied',
  Rejected: 'rejected',
  Expired: 'expired',
  Unknown: 'unknown',
} as const;
export type RemoteCommandStatus = typeof RemoteCommandStatus[keyof typeof RemoteCommandStatus];

export interface PersistedGatewayRunBinding {
  gatewayBootId?: unknown;
  sessionKey?: unknown;
  runId?: unknown;
  remoteRunId?: unknown;
}

export interface PersistedInboxSummary {
  localSessionId?: unknown;
  runId?: unknown;
  state?: unknown;
  executionTarget?: { agentId?: unknown } | null;
  command?: {
    status?: unknown;
    request?: { payload?: { agentId?: unknown } | null } | null;
  } | null;
}

const COMPLETE_INBOX_STATES = new Set<string>([
  RemoteInboxState.Applied,
  RemoteInboxState.Rejected,
]);
const COMPLETE_COMMAND_STATUSES = new Set<string>([
  RemoteCommandStatus.Applied,
  RemoteCommandStatus.Rejected,
  RemoteCommandStatus.Expired,
]);

export function isCompleteInboxEntry(entry: PersistedInboxSummary | null | undefined): boolean {
  if (!entry || typeof entry !== 'object') return true;
  const state = typeof entry.state === 'string' ? entry.state : '';
  const commandStatus = typeof entry.command?.status === 'string' ? entry.command.status : '';
  return COMPLETE_INBOX_STATES.has(state) && COMPLETE_COMMAND_STATUSES.has(commandStatus);
}

export function matchesDshNativeSession(
  sessionKey: string,
  claudeSessionId: string | null | undefined,
): boolean {
  if (!claudeSessionId) return false;
  return claudeSessionId === DSH_SESSION_ID_PREFIX + sessionKey
    || (sessionKey.startsWith('session-') && claudeSessionId === sessionKey);
}

/**
 * Classifies a persisted `gatewayRun:<sessionId>` binding against the current `runId`
 * and optional `cowork_sessions.claude_session_id`.
 *
 * When `hasClaudeSessionIdColumn` is false (e.g. minimal SQLite schemas in tests),
 * a matching `dsh-v1` binding is conservatively treated as `ActiveDshBinding`.
 */
export function classifyPersistedRunBinding(
  binding: PersistedGatewayRunBinding | null | undefined,
  runId: string,
  claudeSessionId?: string | null,
  hasClaudeSessionIdColumn = false,
): LegacyRunClassification {
  if (!binding || typeof binding !== 'object' || binding.remoteRunId !== runId) {
    return LegacyRunClassification.MissingGatewayBinding;
  }
  const bootId = typeof binding.gatewayBootId === 'string' ? binding.gatewayBootId.trim() : '';
  if (bootId.length > 0 && bootId !== DSH_REMOTE_BINDING_VERSION) {
    return LegacyRunClassification.RetiredOpenClawBinding;
  }
  const sessionKey = typeof binding.sessionKey === 'string' ? binding.sessionKey.trim() : '';
  const requestId = typeof binding.runId === 'string' ? binding.runId.trim() : '';
  if (bootId !== DSH_REMOTE_BINDING_VERSION || !sessionKey || !requestId) {
    return LegacyRunClassification.MissingGatewayBinding;
  }
  if (hasClaudeSessionIdColumn && !matchesDshNativeSession(sessionKey, claudeSessionId)) {
    return LegacyRunClassification.NativeSessionMismatch;
  }
  return LegacyRunClassification.ActiveDshBinding;
}

/**
 * Returns true when a persisted `reconciling` run provably cannot correspond to a live
 * recoverable DSH turn (retired OpenClaw boot ID, missing binding, or mismatched native session).
 */
export function isNonLiveLegacyReconcilingRun(
  runStatus: string,
  binding: PersistedGatewayRunBinding | null | undefined,
  runId: string,
  claudeSessionId?: string | null,
  hasClaudeSessionIdColumn = false,
): boolean {
  if (runStatus !== RemoteRunStatus.Reconciling) return false;
  return classifyPersistedRunBinding(binding, runId, claudeSessionId, hasClaudeSessionIdColumn)
    !== LegacyRunClassification.ActiveDshBinding;
}

/**
 * Returns true when an incomplete remote command inbox entry is a stalled non-executable
 * legacy/unknown zombie that will never obtain a new execution permit or start running:
 * - Never true for `prepared` entries (which may still obtain a permit and execute).
 * - Never true for complete entries (already terminal).
 * - True for `unknown` local state when server status is `unknown` or tied to a non-live legacy run.
 * - True for `executing` local state only when bound to a provably non-live legacy reconciling run
 *   (or when server status is already `unknown` and the session has no live/running state).
 */
export function isStalledUnknownInboxEntry(
  entry: PersistedInboxSummary | null | undefined,
  nonLiveLegacyReconcilingRunIdBySession: ReadonlyMap<string, string>,
  liveRunSessionIds?: ReadonlySet<string>,
  runningSessionIds?: ReadonlySet<string>,
): boolean {
  if (!entry || typeof entry !== 'object' || isCompleteInboxEntry(entry)) return false;
  const state = typeof entry.state === 'string' ? entry.state : '';
  if (state === RemoteInboxState.Prepared) return false;

  const commandStatus = typeof entry.command?.status === 'string' ? entry.command.status : '';
  const localSessionId = typeof entry.localSessionId === 'string' && entry.localSessionId
    ? entry.localSessionId
    : null;
  const entryRunId = typeof entry.runId === 'string' && entry.runId ? entry.runId : null;

  const legacyRunId = localSessionId ? nonLiveLegacyReconcilingRunIdBySession.get(localSessionId) : undefined;
  const matchesNonLiveLegacyRun = Boolean(
    legacyRunId && (!entryRunId || entryRunId === legacyRunId),
  );
  const sessionHasLiveExecution = Boolean(
    localSessionId && (liveRunSessionIds?.has(localSessionId) || runningSessionIds?.has(localSessionId)),
  );

  if (state === RemoteInboxState.Unknown) {
    return commandStatus === RemoteCommandStatus.Unknown || matchesNonLiveLegacyRun;
  }
  if (state === RemoteInboxState.Executing) {
    if (sessionHasLiveExecution) return false;
    return matchesNonLiveLegacyRun || commandStatus === RemoteCommandStatus.Unknown;
  }
  return false;
}
