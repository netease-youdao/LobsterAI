import { isAutomaticBaseMode } from '../../shared/dshEngine/pluginRecovery';
import { OpenClawEngineErrorCode, OpenClawEnginePhase, OpenClawGatewayRepairErrorCode, OpenClawLoopbackRepairOutcome } from '../../shared/openclawEngine/constants';
import { OpenClawRepairStage } from '../../shared/openclawEngine/repair';
import type { OpenClawGatewayRepairResult, OpenClawLoopbackRepairResult } from '../types/cowork';
import { i18nService } from './i18n';

const stageMessages: Record<OpenClawRepairStage, string> = {
  [OpenClawRepairStage.LockRecovery]: 'openClawRepairLockRecoveryFailed',
  [OpenClawRepairStage.Snapshot]: 'openClawRepairSnapshotFailed',
  [OpenClawRepairStage.Preparation]: 'openClawRepairPreparationFailed',
  [OpenClawRepairStage.Doctor]: 'openClawRepairDoctorFailed',
  [OpenClawRepairStage.Recovery]: 'openClawRepairRecoveryFailed',
  [OpenClawRepairStage.Configuration]: 'openClawRepairConfigurationFailed',
  [OpenClawRepairStage.Plugins]: 'openClawRepairPluginsFailed',
  [OpenClawRepairStage.Gateway]: 'openClawRepairGatewayFailed',
};

export function resolveOpenClawRepairHistoryWarning(result: OpenClawGatewayRepairResult): string | undefined {
  const count = result.quarantinedSessionStoreCount ?? 0;
  return count > 0 ? i18nService.t('openClawRepairHistoryQuarantined').replace('{count}', String(count)) : undefined;
}

// Both startup and Quick Repair return the embedded host's stderr tail.
// Match the credential-specific diagnostic, never a generic boot timeout.
export function credentialStartupHintKey(message?: string): string | undefined {
  if (!message) return undefined;
  if (/atomic-write: timed out waiting for the writer lock at [^\r\n]*[\\/]\.credentials\.yaml\.lock(?![\w.-])/i.test(message)) {
    return 'dshCredentialLockHint';
  }
  if (/(?:EACCES|EPERM|EROFS)\b[^\r\n]*[\\/]\.credentials\.yaml\b/i.test(message)
    || /DSH credential lock publication failed: (?:EACCES|EPERM|EROFS)\b/i.test(message)
    || /credentials-local: [^\r\n]*\.credentials\.yaml is readable beyond its owner/i.test(message)) {
    return 'dshCredentialAccessHint';
  }
  if (/(?:client-connection|host-authentication-token): browser-session credential record has an (?:invalid secret|unsupported format)/i.test(message)
    || /Token device credential record [^\r\n]* has an unsupported format/i.test(message)
    || /credentials-local: (?!migrated |ignoring |watcher |reload failed )[^\r\n]*[\\/]\.credentials\.yaml\b/i.test(message)) {
    return 'dshCredentialInvalidHint';
  }
  return undefined;
}

export function resolveOpenClawRepairError(result: OpenClawGatewayRepairResult, includeBackupPath = true): string {
  if (result.errorCode === OpenClawGatewayRepairErrorCode.Busy) return i18nService.t('openClawRepairBusyError');
  if (result.status?.channelsUnavailable) return i18nService.t('dshChannelsRepairFailed');
  if (result.errorCode === OpenClawGatewayRepairErrorCode.ConfigApplyPending) return i18nService.t('openClawRepairConfigApplyPendingError');
  switch (result.status?.errorCode) {
    case OpenClawEngineErrorCode.NetworkResourcesUnavailable: return i18nService.t('dshNetworkRepairFailed');
    case OpenClawEngineErrorCode.RuntimeFilesMissing: return i18nService.t('dshBundleRepairFailed');
    case OpenClawEngineErrorCode.HostBundlePathMismatch:
    case OpenClawEngineErrorCode.HostPluginImportFailed:
    case OpenClawEngineErrorCode.HostOpsUnavailable: return i18nService.t('dshHostRepairFailed');
    case OpenClawEngineErrorCode.SessionServiceUnavailable: return i18nService.t('dshSessionRepairFailed');
  }
  const credentialHint = credentialStartupHintKey(result.error) ?? credentialStartupHintKey(result.status?.message);
  if (credentialHint) return i18nService.t(credentialHint);
  if (result.status?.profileRecovery && result.status.phase === OpenClawEnginePhase.Error) return i18nService.t('dshProfileBootFailed');
  if (isAutomaticBaseMode(result.status?.profileRecovery)) return i18nService.t('dshProfileStillLimited');
  const stageKey = result.failedStage ? stageMessages[result.failedStage] : undefined;
  return [
    stageKey ? i18nService.t(stageKey) : undefined,
    result.error?.trim() || (!stageKey ? i18nService.t('openClawRepairFailed') : undefined),
    result.failurePath ? i18nService.t('openClawRepairFailurePath').replace('{path}', () => result.failurePath!) : undefined,
    resolveOpenClawRepairHistoryWarning(result),
    includeBackupPath && result.backupPath ? i18nService.t('openClawRepairFilesPath').replace('{path}', () => result.backupPath!) : undefined,
  ].filter(Boolean).join('\n');
}

/** Undefined once the rule works: the gateway status reports what follows. */
export function resolveOpenClawLoopbackRepairMessage(result: OpenClawLoopbackRepairResult): string | undefined {
  if (result.outcome === OpenClawLoopbackRepairOutcome.Repaired) return undefined;
  if (result.outcome === OpenClawLoopbackRepairOutcome.Cancelled) return i18nService.t('coworkOpenClawAllowLoopbackCancelled');
  if (result.outcome === OpenClawLoopbackRepairOutcome.StillBlocked) return i18nService.t('coworkOpenClawAllowLoopbackStillBlocked');
  return [
    i18nService.t('coworkOpenClawAllowLoopbackFailed'),
    result.detail?.trim() || undefined,
    result.manualCommand ? i18nService.t('coworkOpenClawAllowLoopbackManual') : undefined,
    result.manualCommand,
  ].filter(Boolean).join('\n');
}
