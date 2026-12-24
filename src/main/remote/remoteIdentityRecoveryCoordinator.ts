import {
  RemoteHistoryRestore,
  RemoteInitializationFailure,
  type RemoteInitializationFailureValue,
  type RemoteOwner,
  RemoteSettingsError,
} from '../../shared/remote/constants';
import {
  type IdentityCipher,
  identityDirectory,
  RemoteIdentityError,
  RemoteIdentityErrorReason,
  remoteIdentityRoot,
} from './installationIdentity';
import type { RemoteBridge } from './remoteBridge';
import {
  recoverRemoteIdentity,
  RemoteIdentityRecoveryMode,
  RemoteIdentityRecoveryOutcome,
} from './remoteIdentityRecovery';
import { RemoteInitializationError } from './remoteInitialization';
import {
  hasWindowsKeyRecoveryCandidate,
  inspectLocalStateDiagnostic,
  type RemoteLocalStateDiagnostic,
} from './remoteOsCryptKeyBackup';
import type { RemoteProfileProbeOptions } from './remoteProfileProbe';
import type { RemoteStore } from './remoteStore';

interface CoordinatorDeps {
  appData(): string;
  userData(): string;
  store(): RemoteStore;
  owner?(): RemoteOwner | null;
  route?(): string | null;
  cipher: IdentityCipher;
  probe(userData: string, bytes: Buffer[], options?: RemoteProfileProbeOptions): Promise<string[] | null>;
  platform?: NodeJS.Platform;
  getEpoch(): string;
  getRouteEpoch(): number;
  getRecoveryGeneration(): number;
  canRun(): boolean;
  hasActiveWorkloads(): boolean;
  currentFailure(): RemoteInitializationFailureValue | undefined;
  retryRecovered(): RemoteBridge;
  notifyChanged(): void;
  onHistoryReset?(): void;
  log(level: 'info' | 'warn', fields: Record<string, unknown>): void;
}

/** Coordinates single-flight lossless Windows key recovery and explicit user-confirmed identity resets. */
export class RemoteIdentityRecoveryCoordinator {
  private recovering = false;
  private autoLosslessEpoch: string | null = null;

  constructor(private readonly deps: CoordinatorDeps) {}

  private get platform(): NodeJS.Platform {
    return this.deps.platform ?? process.platform;
  }

  private resolveActiveIdentityDir(): string | null {
    try {
      const namespace = this.deps.store().get<string>(RemoteHistoryRestore.NamespaceKey);
      const root = remoteIdentityRoot(this.deps.appData(), namespace);
      return identityDirectory(root, this.deps.userData());
    } catch {
      return null;
    }
  }

  diagnosticFields(): RemoteLocalStateDiagnostic | undefined {
    const dir = this.resolveActiveIdentityDir();
    if (!dir) return undefined;
    try {
      return inspectLocalStateDiagnostic(dir, this.deps.userData());
    } catch {
      return undefined;
    }
  }

  private createAssertCurrent(options: { rejectActiveWorkloadsAsSettingsError?: boolean } = {}): () => void {
    const epoch = this.deps.getEpoch();
    const route = this.deps.getRouteEpoch();
    const generation = this.deps.getRecoveryGeneration();
    return () => {
      if (this.deps.hasActiveWorkloads()) {
        if (options.rejectActiveWorkloadsAsSettingsError) {
          throw new Error(RemoteSettingsError.ActiveWorkloads);
        }
        throw new RemoteInitializationError(
          RemoteInitializationFailure.DependencyUnavailable,
          RemoteIdentityErrorReason.ActiveWorkloads,
        );
      }
      if (
        generation !== this.deps.getRecoveryGeneration()
        || !this.deps.canRun()
        || epoch !== this.deps.getEpoch()
        || route !== this.deps.getRouteEpoch()
      ) {
        throw new RemoteInitializationError(RemoteInitializationFailure.DependencyUnavailable);
      }
    };
  }

  maybeScheduleAutoLosslessRecovery(): void {
    if (this.platform !== 'win32' || this.recovering) return;
    if (this.deps.currentFailure() !== RemoteInitializationFailure.IdentityUnreadable) return;
    if (!this.deps.canRun() || this.deps.hasActiveWorkloads()) return;
    const epoch = this.deps.getEpoch();
    if (this.autoLosslessEpoch === epoch) return;
    const dir = this.resolveActiveIdentityDir();
    if (!dir || !hasWindowsKeyRecoveryCandidate(dir, this.deps.userData())) return;
    this.autoLosslessEpoch = epoch;
    void this.recoverLossless({ automatic: true }).catch((): void => undefined);
  }

  async recoverLossless(options: { automatic?: boolean } = {}): Promise<RemoteBridge | null> {
    if (this.platform !== 'win32') return null;
    if (this.recovering || !this.deps.canRun() || this.deps.hasActiveWorkloads()) return null;
    const dir = this.resolveActiveIdentityDir();
    if (!dir || !hasWindowsKeyRecoveryCandidate(dir, this.deps.userData())) return null;
    const event = options.automatic ? 'desktop.identity_auto_recovery' : 'desktop.identity_recovery';
    const assertCurrent = this.createAssertCurrent();
    this.recovering = true;
    try {
      const outcome = await recoverRemoteIdentity({
        appData: this.deps.appData(),
        userData: this.deps.userData(),
        store: this.deps.store(),
        cipher: this.deps.cipher,
        assertCurrent,
        probe: this.deps.probe,
        mode: RemoteIdentityRecoveryMode.LosslessOnly,
      });
      assertCurrent();
      const bridge = this.deps.retryRecovered();
      this.deps.notifyChanged();
      this.deps.log('info', { event, result: outcome, ...(this.diagnosticFields() ?? {}) });
      return bridge;
    } catch (error) {
      const failure = error instanceof RemoteIdentityError || error instanceof RemoteInitializationError
        ? error.failure : RemoteInitializationFailure.LocalStorageUnavailable;
      const reason = error instanceof RemoteIdentityError || error instanceof RemoteInitializationError
        ? error.diagnosticReason : undefined;
      this.deps.log('warn', {
        event,
        result: 'failed',
        failure,
        ...(reason ? { reason } : {}),
        ...(this.diagnosticFields() ?? {}),
      });
      return null;
    } finally {
      this.recovering = false;
    }
  }

  async recoverForEnable(): Promise<RemoteBridge> {
    const assertCurrent = this.createAssertCurrent();
    if (this.recovering) throw new RemoteInitializationError(RemoteInitializationFailure.DependencyUnavailable);
    this.recovering = true;
    try {
      await recoverRemoteIdentity({
        appData: this.deps.appData(),
        userData: this.deps.userData(),
        store: this.deps.store(),
        cipher: this.deps.cipher,
        assertCurrent,
        probe: this.deps.probe,
        mode: RemoteIdentityRecoveryMode.Enable,
      });
      assertCurrent();
      return this.deps.retryRecovered();
    } catch (error) {
      const failure = error instanceof RemoteIdentityError || error instanceof RemoteInitializationError
        ? error.failure : RemoteInitializationFailure.LocalStorageUnavailable;
      const reason = error instanceof RemoteIdentityError || error instanceof RemoteInitializationError
        ? error.diagnosticReason : undefined;
      this.deps.log('warn', {
        event: 'desktop.identity_recovery',
        failure,
        ...(reason ? { reason } : {}),
        ...(this.diagnosticFields() ?? {}),
      });
      throw new RemoteInitializationError(failure, reason);
    } finally {
      this.recovering = false;
    }
  }

  async resetIdentity(): Promise<{ bridge: RemoteBridge; outcome: RemoteIdentityRecoveryOutcome }> {
    const currentFailure = this.deps.currentFailure();
    if (
      currentFailure !== RemoteInitializationFailure.IdentityUnreadable
      && currentFailure !== RemoteInitializationFailure.IdentityInvalid
    ) {
      throw new RemoteInitializationError(RemoteInitializationFailure.DependencyUnavailable);
    }
    if (this.deps.hasActiveWorkloads()) {
      this.deps.log('warn', {
        event: 'desktop.identity_reset',
        result: 'failed',
        reason: RemoteIdentityErrorReason.ActiveWorkloads,
      });
      throw new Error(RemoteSettingsError.ActiveWorkloads);
    }
    const assertCurrent = this.createAssertCurrent({ rejectActiveWorkloadsAsSettingsError: true });
    if (this.recovering) throw new RemoteInitializationError(RemoteInitializationFailure.DependencyUnavailable);
    this.recovering = true;
    try {
      const outcome = await recoverRemoteIdentity({
        appData: this.deps.appData(),
        userData: this.deps.userData(),
        store: this.deps.store(),
        cipher: this.deps.cipher,
        assertCurrent,
        probe: this.deps.probe,
        mode: RemoteIdentityRecoveryMode.ExplicitReset,
        owner: this.deps.owner?.() ?? null,
        route: this.deps.route?.() ?? null,
      });
      assertCurrent();
      if (outcome === RemoteIdentityRecoveryOutcome.ResetCompleted) this.deps.onHistoryReset?.();
      const bridge = this.deps.retryRecovered();
      this.deps.notifyChanged();
      this.deps.log('info', {
        event: 'desktop.identity_reset',
        result: outcome,
        ...(this.diagnosticFields() ?? {}),
      });
      return { bridge, outcome };
    } catch (error) {
      if (error instanceof Error && error.message === RemoteSettingsError.ActiveWorkloads) {
        this.deps.log('warn', {
          event: 'desktop.identity_reset',
          result: 'failed',
          reason: RemoteIdentityErrorReason.ActiveWorkloads,
        });
        throw error;
      }
      const failure = error instanceof RemoteIdentityError || error instanceof RemoteInitializationError
        ? error.failure : RemoteInitializationFailure.LocalStorageUnavailable;
      const reason = error instanceof RemoteIdentityError || error instanceof RemoteInitializationError
        ? error.diagnosticReason : undefined;
      this.deps.log('warn', {
        event: 'desktop.identity_reset',
        result: 'failed',
        failure,
        ...(reason ? { reason } : {}),
        ...(this.diagnosticFields() ?? {}),
      });
      if (reason === RemoteIdentityErrorReason.ProbeIncomplete) {
        throw new Error(RemoteSettingsError.IdentityProbeIncomplete);
      }
      throw new RemoteInitializationError(failure, reason);
    } finally {
      this.recovering = false;
    }
  }
}
