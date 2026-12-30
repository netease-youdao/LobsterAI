import { CommandDangerLevel } from '../../common/commandDanger';

export function isSandboxApproval(sandboxPermissions: string, reason: string): boolean {
  // Command warnings include the command text, which can itself mention the sandbox.
  const isCommandWarning = /^(?:Potentially dangerous|Destructive) command requires confirmation \([^)]+\):/i.test(reason);
  return Boolean(sandboxPermissions || (!isCommandWarning && /sandbox|outside.*workspace|wider access/i.test(reason)));
}

export function canAllowApprovalForSession(scope: string, dangerLevel: unknown, sandboxEscalation: boolean): boolean {
  return Boolean(scope) && dangerLevel !== CommandDangerLevel.Destructive && !sandboxEscalation;
}

/** The local Gateway must route both approval kinds to the desktop operator connection. */
export const OPENCLAW_DESKTOP_GATEWAY_CAPS = ['tool-events', 'approvals'] as const;

/** Public task approval facts. The local request body and dispatch evidence never cross IPC. */
export interface ApprovalState {
  requestId: string;
  sessionId: string;
  runId: string | null;
  approvalVersion: string;
  operationDigest: string;
  title: string;
  summary: string;
  expiresAt: string | null;
  /** Desktop-only marker. Publish a local blocker until the first verified remote offer. */
  deferProjection?: true;
  remoteAllowed: boolean;
  requiresLocalAction: boolean;
  status: 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled' | 'superseded';
  resolvedAt: string | null;
  resolution: {
    phase: 'idle' | 'submitting' | 'unknown' | 'finished';
    source: 'desktop' | 'mobile' | 'system' | 'unknown' | null;
    confirmedDecision: 'approve' | 'deny' | null;
    confirmedAt: string | null;
  };
}

export interface ApprovalDecisionOptions {
  submissionId: string;
  source: 'desktop' | 'mobile' | 'system';
  expectedVersion?: string;
  operationDigest?: string;
  /** Recheck actor and, for mobile, the first dispatch execution permit. */
  beforeDispatch?: () => void | Promise<void>;
  /** Main-process-only synchronous hook consuming the first dispatch permit. */
  onDispatch?: () => void;
}

export interface ApprovalDecisionOutcome {
  kind: 'confirmed' | 'known_not_applied' | 'unknown';
  decision?: 'approve' | 'deny';
  reason?: string;
  state?: ApprovalState;
}

export interface ApprovalReconcileOptions { canProveNeverDispatched?: boolean }
export interface DualApprovalConfiguration { enabled: boolean; projectionSupported: boolean }
export const RemoteApprovalBytes = {
  LegacySummary: 4 * 1024,
  LegacyRecord: 8 * 1024,
  Summary: 24 * 1024,
  Record: 32 * 1024,
} as const;
export interface RemoteInteractionConfiguration extends DualApprovalConfiguration {
  questionsEnabled: boolean;
  /** Register a redacted, desktop-only decision while cloud sync remains available. */
  syncOnlyApprovals?: boolean;
  extendedApprovals?: boolean;
}
