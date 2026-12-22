import { RemoteInitializationFailure } from '../../shared/remote/constants';
import { RemoteIdentityError, type RemoteIdentityErrorReason } from './installationIdentity';

type Failure = typeof RemoteInitializationFailure[keyof typeof RemoteInitializationFailure];
const AUTOMATIC_RETRY_MS = 30_000;
const MANUAL_RETRY_MS = 1000;

export const RemoteInitializationStage = {
  Precheck: 'precheck',
  SyncSchema: 'sync_schema',
  Identity: 'identity',
  Fence: 'fence',
  SecurityJournal: 'security_journal',
  AgentSettings: 'agent_settings',
  AgentSettingsAccess: 'agent_settings_access',
  RegistrationStore: 'registration_store',
  BridgeConstruct: 'bridge_construct',
  BridgeStart: 'bridge_start',
  SettingsReader: 'settings_reader',
} as const;
export type RemoteInitializationStage = typeof RemoteInitializationStage[keyof typeof RemoteInitializationStage];

export interface RemoteInitializationDiagnostic {
  stage?: RemoteInitializationStage;
  errorType: string;
  errorCode?: string;
  reason?: RemoteIdentityErrorReason;
}

const ALLOWED_ERROR_TYPES = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'SqliteError', 'AgentSettingsError',
  'RemoteIdentityError', 'RemoteInitializationError', 'RemoteSecurityJournalError',
  'RemoteSyncStateError', 'RemoteInputError',
]);
const SAFE_ERRNO_CODE = /^(?:E[A-Z0-9_]{1,31}|ERR_[A-Z0-9_]{1,40}|SQLITE_[A-Z0-9_]{1,40})$/u;
const SAFE_AGENT_SETTINGS_REASON = /^[A-Z][A-Z0-9_]{1,47}$/u;

/** Extract closed-set diagnostic fields only; never forward raw messages, paths, or cipher errors. */
export function classifyRemoteInitializationDiagnostic(
  error: unknown,
  stage?: RemoteInitializationStage,
): RemoteInitializationDiagnostic {
  if (!(error instanceof Error)) {
    return { ...(stage ? { stage } : {}), errorType: 'Unknown' };
  }
  const errorType = ALLOWED_ERROR_TYPES.has(error.name) ? error.name : 'Error';
  const candidate = error as Error & { code?: unknown; reason?: unknown };
  let errorCode: string | undefined;
  if (error.name === 'AgentSettingsError' && typeof candidate.reason === 'string' && SAFE_AGENT_SETTINGS_REASON.test(candidate.reason)) {
    errorCode = candidate.reason;
  } else if (typeof candidate.code === 'string' && SAFE_ERRNO_CODE.test(candidate.code)) {
    errorCode = candidate.code;
  }
  return {
    ...(stage ? { stage } : {}),
    errorType,
    ...(errorCode ? { errorCode } : {}),
  };
}

export class RemoteInitializationStageError extends Error {
  constructor(readonly stage: RemoteInitializationStage, readonly cause: unknown) {
    super(`Remote initialization failed at ${stage}`);
    this.name = 'RemoteInitializationStageError';
  }
}

export class RemoteInitializationError extends Error {
  constructor(readonly failure: Failure, readonly diagnosticReason?: RemoteIdentityErrorReason) {
    super(failure);
    this.name = 'RemoteInitializationError';
  }
}

interface Dependencies {
  initialize(): void;
  canRetry(): boolean;
  changed(): void;
  report(failure: Failure | null, attempt: number, diagnostic?: RemoteInitializationDiagnostic): void;
}

/** Retries the original files only. It never resets credentials or security evidence. */
export class RemoteInitializationRecovery {
  private currentFailure: Failure | undefined;
  private initialized = false;
  private initializing = false;
  private disposed = false;
  private attempts = 0;
  private lastAttemptAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: Dependencies) {}
  get failure(): Failure | undefined { return this.currentFailure; }

  ensure(manual = false): void { this.attempt(manual, false); }

  retryRecovered(): void {
    if (this.currentFailure === RemoteInitializationFailure.IdentityUnreadable
      || this.currentFailure === RemoteInitializationFailure.IdentityInvalid) {
      this.lastAttemptAt = -Infinity;
    }
    this.ensure(true);
  }

  private attempt(manual: boolean, automatic: boolean): void {
    if (this.disposed) throw new RemoteInitializationError(this.currentFailure ?? RemoteInitializationFailure.DependencyUnavailable);
    if (this.initialized) return;
    if (this.currentFailure && !manual && !automatic) throw new RemoteInitializationError(this.currentFailure);
    if (this.initializing || Date.now() - this.lastAttemptAt < (manual ? MANUAL_RETRY_MS : AUTOMATIC_RETRY_MS)) {
      throw new RemoteInitializationError(this.currentFailure ?? RemoteInitializationFailure.DependencyUnavailable);
    }
    this.initializing = true;
    this.lastAttemptAt = Date.now();
    this.attempts++;
    const previous = this.currentFailure;
    try {
      this.deps.initialize();
      this.initialized = true;
      this.currentFailure = undefined;
      clearTimeout(this.timer); this.timer = undefined;
      if (previous) this.report(null);
    } catch (error) {
      const stage = error instanceof RemoteInitializationStageError ? error.stage : undefined;
      const underlying = error instanceof RemoteInitializationStageError ? error.cause : error;
      this.currentFailure = underlying instanceof RemoteIdentityError || underlying instanceof RemoteInitializationError
        ? underlying.failure : RemoteInitializationFailure.DependencyUnavailable;
      // Do not forward raw exceptions, paths, decrypted JSON or native cipher messages.
      const identityReason = (underlying instanceof RemoteIdentityError || underlying instanceof RemoteInitializationError)
        ? underlying.diagnosticReason
        : undefined;
      const diagnostic = this.currentFailure === RemoteInitializationFailure.DependencyUnavailable
        ? classifyRemoteInitializationDiagnostic(underlying, stage)
        : identityReason
          ? { ...(stage ? { stage } : {}), errorType: underlying instanceof Error ? underlying.name : 'Error', reason: identityReason }
          : undefined;
      if (previous !== this.currentFailure) this.report(this.currentFailure, diagnostic);
      this.schedule();
      throw new RemoteInitializationError(this.currentFailure);
    } finally {
      this.initializing = false;
      if (previous !== this.currentFailure) {
        try { this.deps.changed(); } catch { /* Optional settings listeners cannot affect recovery. */ }
      }
    }
  }

  private report(failure: Failure | null, diagnostic?: RemoteInitializationDiagnostic): void {
    try {
      if (diagnostic) this.deps.report(failure, this.attempts, diagnostic);
      else this.deps.report(failure, this.attempts);
    } catch { /* Diagnostics are never execution evidence. */ }
  }

  private schedule(): void {
    clearTimeout(this.timer); this.timer = undefined;
    // Invalid/unreadable identities require an explicit check after original material is restored.
    if (this.disposed || (this.currentFailure !== RemoteInitializationFailure.SecureStorageUnavailable
      && this.currentFailure !== RemoteInitializationFailure.LocalStorageUnavailable)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try {
        if (!this.deps.canRetry()) { this.schedule(); return; }
        this.attempt(false, true);
      } catch {
        // A failed eligibility read also preserves the original files and retries within the same budget.
        if (!this.timer) this.schedule();
      }
    }, AUTOMATIC_RETRY_MS);
    this.timer.unref?.();
  }

  dispose(): void { this.disposed = true; clearTimeout(this.timer); this.timer = undefined; }
}
