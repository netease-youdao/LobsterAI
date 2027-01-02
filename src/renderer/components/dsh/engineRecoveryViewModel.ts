import {
  DshProfileRecoveryState,
  isAutomaticBaseMode,
} from '../../../shared/dshEngine/pluginRecovery';
import {
  OpenClawEngineErrorCode,
  OpenClawEnginePhase,
} from '../../../shared/openclawEngine/constants';
import { credentialStartupHintKey } from '../../services/openclawRepair';
import type { OpenClawEngineStatus } from '../../types/cowork';

export const EngineRecoveryCause = {
  SessionService: 'session_service',
  LoopbackBlocked: 'loopback_blocked',
  NetworkResources: 'network_resources',
  RuntimeFilesMissing: 'runtime_files_missing',
  HostUnavailable: 'host_unavailable',
  ProfileBootFailed: 'profile_boot_failed',
  CredentialLock: 'credential_lock',
  CredentialAccess: 'credential_access',
  CredentialInvalid: 'credential_invalid',
  Generic: 'generic',
} as const;
export type EngineRecoveryCause =
  typeof EngineRecoveryCause[keyof typeof EngineRecoveryCause];

export const EngineRecoveryAction = {
  Recover: 'recover',
  AllowLoopback: 'allow_loopback',
  RecheckNetwork: 'recheck_network',
  DownloadInstaller: 'download_installer',
  Retry: 'retry',
  ExportDiagnostics: 'export_diagnostics',
} as const;
export type EngineRecoveryAction =
  typeof EngineRecoveryAction[keyof typeof EngineRecoveryAction];

export const EngineDockPhase = {
  Hidden: 'hidden',
  Blocked: 'blocked',
  Recovering: 'recovering',
  Recovered: 'recovered',
} as const;
export type EngineDockPhase =
  typeof EngineDockPhase[keyof typeof EngineDockPhase];

export const EngineDockTone = {
  Amber: 'amber',
  Red: 'red',
  Emerald: 'emerald',
} as const;
export type EngineDockTone =
  typeof EngineDockTone[keyof typeof EngineDockTone];

export const EngineSoftNoticeKind = {
  ChannelsUnavailable: 'channels_unavailable',
  ProfileRecovery: 'profile_recovery',
  ConfigStalled: 'config_stalled',
} as const;
export type EngineSoftNoticeKind =
  typeof EngineSoftNoticeKind[keyof typeof EngineSoftNoticeKind];

export const EngineDoctorCheckId = {
  Runtime: 'runtime',
  Loopback: 'loopback',
  SessionIndex: 'session_index',
  Channels: 'channels',
} as const;
export type EngineDoctorCheckId =
  typeof EngineDoctorCheckId[keyof typeof EngineDoctorCheckId];

export const EngineDoctorCheckStatus = {
  Ok: 'ok',
  Warning: 'warning',
  Error: 'error',
  Checking: 'checking',
} as const;
export type EngineDoctorCheckStatus =
  typeof EngineDoctorCheckStatus[keyof typeof EngineDoctorCheckStatus];

export interface EngineBlockingDockModel {
  phase: EngineDockPhase;
  tone: EngineDockTone;
  cause: EngineRecoveryCause;
  headlineKey: string;
  progressKey: string;
  primaryAction: EngineRecoveryAction;
  primaryLabelKey: string;
  secondaryRetryAction?: EngineRecoveryAction;
  showFeedbackAction: boolean;
  showResendAction: boolean;
  diagnosticCode: string;
  /** Safe user-facing failure note from the most recent manual recovery attempt. */
  actionError?: string;
  /** Only populated when safe (never leaks private local paths from profile/credential errors). */
  safeRawDetail?: string;
}

export interface EngineSoftNoticeModel {
  kind: EngineSoftNoticeKind;
  key: string;
  messageKey: string;
  titleKey?: string;
  actionLabelKey?: string;
  autoDismissMs: number | null;
  profileState?: DshProfileRecoveryState;
  detail?: string;
}

export interface EngineDoctorCheckItem {
  id: EngineDoctorCheckId;
  titleKey: string;
  status: EngineDoctorCheckStatus;
  detailKey: string;
  action?: EngineRecoveryAction;
  actionLabelKey?: string;
}

export const NETWORK_POLL_BACKOFF_MS: readonly number[] = [10_000, 15_000, 30_000, 60_000];
export const LOBSTERAI_DOWNLOAD_URL = 'https://lobsterai.youdao.com/';

export function classifyEngineRecoveryCause(status: OpenClawEngineStatus | null): EngineRecoveryCause {
  if (!status) return EngineRecoveryCause.Generic;
  switch (status.errorCode) {
    case OpenClawEngineErrorCode.SessionServiceUnavailable:
      return EngineRecoveryCause.SessionService;
    case OpenClawEngineErrorCode.LoopbackBlocked:
      return EngineRecoveryCause.LoopbackBlocked;
    case OpenClawEngineErrorCode.NetworkResourcesUnavailable:
      return EngineRecoveryCause.NetworkResources;
    case OpenClawEngineErrorCode.HostBundlePathMismatch:
    case OpenClawEngineErrorCode.HostPluginImportFailed:
    case OpenClawEngineErrorCode.HostOpsUnavailable:
      return EngineRecoveryCause.HostUnavailable;
    case OpenClawEngineErrorCode.RuntimeFilesMissing:
    case OpenClawEngineErrorCode.RuntimeEntryMissing:
      return EngineRecoveryCause.RuntimeFilesMissing;
    default:
      break;
  }

  const credentialKey = !status.errorCode ? credentialStartupHintKey(status.message) : undefined;
  if (credentialKey === 'dshCredentialLockHint') return EngineRecoveryCause.CredentialLock;
  if (credentialKey === 'dshCredentialAccessHint') return EngineRecoveryCause.CredentialAccess;
  if (credentialKey === 'dshCredentialInvalidHint') return EngineRecoveryCause.CredentialInvalid;
  if (status.profileRecovery && !status.errorCode) return EngineRecoveryCause.ProfileBootFailed;
  return EngineRecoveryCause.Generic;
}

function isSensitiveStartupCause(cause: EngineRecoveryCause): boolean {
  return cause === EngineRecoveryCause.ProfileBootFailed
    || cause === EngineRecoveryCause.CredentialLock
    || cause === EngineRecoveryCause.CredentialAccess
    || cause === EngineRecoveryCause.CredentialInvalid;
}

function hostFailureHeadline(code?: OpenClawEngineErrorCode): string {
  if (code === OpenClawEngineErrorCode.HostBundlePathMismatch) return 'dshDockHostPathMismatchHeadline';
  return code === OpenClawEngineErrorCode.HostPluginImportFailed
    ? 'dshDockHostImportFailedHeadline'
    : 'dshDockHostUnavailableHeadline';
}

export function isEngineBlockingError(status: OpenClawEngineStatus | null): boolean {
  return status?.phase === OpenClawEnginePhase.Error;
}

export function shouldPollNetworkRecovery(
  status: OpenClawEngineStatus | null,
  isWindowVisible: boolean,
  isBusy: boolean,
): boolean {
  return status?.phase === OpenClawEnginePhase.Error
    && status.errorCode === OpenClawEngineErrorCode.NetworkResourcesUnavailable
    && isWindowVisible
    && !isBusy;
}

export function resolveNetworkPollDelayMs(attempt: number): number {
  const index = Math.min(Math.max(0, attempt), NETWORK_POLL_BACKOFF_MS.length - 1);
  return NETWORK_POLL_BACKOFF_MS[index];
}

export function resolveBlockingDockModel(input: {
  status: OpenClawEngineStatus | null;
  isRecovering: boolean;
  recoveryFailedCount: number;
  actionError?: string | null;
  justRecovered: boolean;
  hasUnsentMessage: boolean;
}): EngineBlockingDockModel {
  const {
    status,
    isRecovering,
    recoveryFailedCount,
    actionError,
    justRecovered,
    hasUnsentMessage,
  } = input;

  if (justRecovered && status?.phase === OpenClawEnginePhase.Running) {
    return {
      phase: EngineDockPhase.Recovered,
      tone: EngineDockTone.Emerald,
      cause: EngineRecoveryCause.Generic,
      headlineKey: 'dshDockRecoveredHeadline',
      progressKey: 'dshDockRecoveringGeneric',
      primaryAction: EngineRecoveryAction.Recover,
      primaryLabelKey: 'dshDockResendLastMessage',
      showFeedbackAction: false,
      showResendAction: hasUnsentMessage,
      diagnosticCode: 'ok',
    };
  }

  if (!status || status.phase !== OpenClawEnginePhase.Error) {
    return {
      phase: EngineDockPhase.Hidden,
      tone: EngineDockTone.Amber,
      cause: EngineRecoveryCause.Generic,
      headlineKey: '',
      progressKey: '',
      primaryAction: EngineRecoveryAction.Recover,
      primaryLabelKey: '',
      showFeedbackAction: false,
      showResendAction: false,
      diagnosticCode: '',
    };
  }

  const cause = classifyEngineRecoveryCause(status);
  const escalated = recoveryFailedCount > 0;
  const diagnosticCode = status.errorCode ?? cause;
  const trimmedError = actionError?.trim() || undefined;
  const safeRawDetail = !isSensitiveStartupCause(cause) && status.message?.trim()
    ? status.message.trim()
    : undefined;

  if (isRecovering) {
    const progressKey = cause === EngineRecoveryCause.LoopbackBlocked
      ? 'coworkOpenClawAllowLoopbackRunning'
      : cause === EngineRecoveryCause.NetworkResources
        ? 'dshDockRecheckingNetwork'
        : 'dshDockRecoveringGeneric';
    return {
      phase: EngineDockPhase.Recovering,
      tone: EngineDockTone.Amber,
      cause,
      headlineKey: progressKey,
      progressKey,
      primaryAction: EngineRecoveryAction.Recover,
      primaryLabelKey: 'dshDockRecoveringBtn',
      showFeedbackAction: false,
      showResendAction: false,
      diagnosticCode,
    };
  }

  switch (cause) {
    case EngineRecoveryCause.HostUnavailable:
    case EngineRecoveryCause.SessionService:
      return {
        phase: EngineDockPhase.Blocked,
        tone: escalated ? EngineDockTone.Red : EngineDockTone.Amber,
        cause,
        headlineKey: escalated ? 'dshDockStillUnavailableHeadline'
          : cause === EngineRecoveryCause.HostUnavailable ? hostFailureHeadline(status.errorCode) : 'dshDockSessionHeadline',
        progressKey: 'dshDockRecoveringGeneric',
        primaryAction: escalated ? EngineRecoveryAction.ExportDiagnostics : EngineRecoveryAction.Recover,
        primaryLabelKey: escalated ? 'dshDockExportDiagnostics' : 'dshDockRecoverNow',
        secondaryRetryAction: escalated ? EngineRecoveryAction.Recover : undefined,
        showFeedbackAction: escalated,
        showResendAction: false,
        diagnosticCode,
        actionError: trimmedError,
        safeRawDetail,
      };

    case EngineRecoveryCause.LoopbackBlocked:
      return {
        phase: EngineDockPhase.Blocked,
        tone: escalated ? EngineDockTone.Red : EngineDockTone.Amber,
        cause,
        headlineKey: 'dshDockLoopbackHeadline',
        progressKey: 'coworkOpenClawAllowLoopbackRunning',
        primaryAction: EngineRecoveryAction.AllowLoopback,
        primaryLabelKey: 'coworkOpenClawAllowLoopback',
        secondaryRetryAction: escalated ? EngineRecoveryAction.RecheckNetwork : undefined,
        showFeedbackAction: escalated,
        showResendAction: false,
        diagnosticCode,
        actionError: trimmedError,
        safeRawDetail,
      };

    case EngineRecoveryCause.NetworkResources:
      return {
        phase: EngineDockPhase.Blocked,
        tone: escalated ? EngineDockTone.Red : EngineDockTone.Amber,
        cause,
        headlineKey: 'dshDockNetworkHeadline',
        progressKey: 'dshDockRecheckingNetwork',
        primaryAction: EngineRecoveryAction.RecheckNetwork,
        primaryLabelKey: 'coworkOpenClawLoopbackRecheck',
        showFeedbackAction: escalated,
        showResendAction: false,
        diagnosticCode,
        actionError: trimmedError,
        safeRawDetail,
      };

    case EngineRecoveryCause.RuntimeFilesMissing:
      return {
        phase: EngineDockPhase.Blocked,
        tone: EngineDockTone.Red,
        cause,
        headlineKey: 'dshDockRuntimeMissingHeadline',
        progressKey: 'dshDockRecoveringGeneric',
        primaryAction: EngineRecoveryAction.DownloadInstaller,
        primaryLabelKey: 'dshDockDownloadInstaller',
        secondaryRetryAction: EngineRecoveryAction.Recover,
        showFeedbackAction: escalated,
        showResendAction: false,
        diagnosticCode,
        actionError: trimmedError,
        safeRawDetail,
      };

    case EngineRecoveryCause.CredentialLock:
    case EngineRecoveryCause.CredentialAccess:
    case EngineRecoveryCause.CredentialInvalid: {
      const headlineKey = cause === EngineRecoveryCause.CredentialLock
        ? 'dshCredentialLockHint'
        : cause === EngineRecoveryCause.CredentialAccess
          ? 'dshCredentialAccessHint'
          : 'dshCredentialInvalidHint';
      return {
        phase: EngineDockPhase.Blocked,
        tone: escalated ? EngineDockTone.Red : EngineDockTone.Amber,
        cause,
        headlineKey,
        progressKey: 'dshDockRecoveringGeneric',
        primaryAction: escalated ? EngineRecoveryAction.ExportDiagnostics : EngineRecoveryAction.Retry,
        primaryLabelKey: escalated ? 'dshDockExportDiagnostics' : 'retry',
        secondaryRetryAction: escalated ? EngineRecoveryAction.Retry : undefined,
        showFeedbackAction: escalated,
        showResendAction: false,
        diagnosticCode,
        actionError: trimmedError,
      };
    }

    case EngineRecoveryCause.ProfileBootFailed:
      return {
        phase: EngineDockPhase.Blocked,
        tone: escalated ? EngineDockTone.Red : EngineDockTone.Amber,
        cause,
        headlineKey: 'dshProfileBootFailed',
        progressKey: 'dshDockRecoveringGeneric',
        primaryAction: escalated ? EngineRecoveryAction.ExportDiagnostics : EngineRecoveryAction.Recover,
        primaryLabelKey: escalated ? 'dshDockExportDiagnostics' : 'dshDockRecoverNow',
        secondaryRetryAction: escalated ? EngineRecoveryAction.Recover : undefined,
        showFeedbackAction: escalated,
        showResendAction: false,
        diagnosticCode,
        actionError: trimmedError,
      };

    case EngineRecoveryCause.Generic:
    default:
      return {
        phase: EngineDockPhase.Blocked,
        tone: escalated ? EngineDockTone.Red : EngineDockTone.Amber,
        cause: EngineRecoveryCause.Generic,
        headlineKey: escalated ? 'dshDockStillUnavailableHeadline' : 'dshDockGenericHeadline',
        progressKey: 'dshDockRecoveringGeneric',
        primaryAction: escalated ? EngineRecoveryAction.ExportDiagnostics : EngineRecoveryAction.Recover,
        primaryLabelKey: escalated ? 'dshDockExportDiagnostics' : 'dshDockReconnectNow',
        secondaryRetryAction: escalated ? EngineRecoveryAction.Recover : undefined,
        showFeedbackAction: escalated,
        showResendAction: false,
        diagnosticCode,
        actionError: trimmedError,
        safeRawDetail,
      };
  }
}

const PROFILE_RECOVERY_MESSAGE_KEYS: Record<DshProfileRecoveryState, string> = {
  [DshProfileRecoveryState.Restored]: 'dshProfileRestored',
  [DshProfileRecoveryState.Defaults]: 'dshProfileDefaults',
  [DshProfileRecoveryState.BaseConfig]: 'dshProfileBaseConfig',
  [DshProfileRecoveryState.BasePlugin]: 'dshProfileBasePlugin',
  [DshProfileRecoveryState.BaseBlocked]: 'dshProfileBaseBlocked',
};

export function resolveSoftNoticeModel(status: OpenClawEngineStatus | null): EngineSoftNoticeModel | null {
  if (!status || status.phase === OpenClawEnginePhase.Error) return null;

  if (status.phase === OpenClawEnginePhase.Running && status.profileRecovery) {
    const state = status.profileRecovery;
    const limited = isAutomaticBaseMode(state);
    return {
      kind: EngineSoftNoticeKind.ProfileRecovery,
      key: `profile:${state}`,
      titleKey: limited ? 'dshProfileBaseTitle' : undefined,
      messageKey: PROFILE_RECOVERY_MESSAGE_KEYS[state],
      actionLabelKey: limited
        ? (state === DshProfileRecoveryState.BaseConfig ? 'dshProfileRepair' : 'retry')
        : undefined,
      autoDismissMs: limited ? null : 6500,
      profileState: state,
    };
  }

  if (status.phase === OpenClawEnginePhase.Running && status.channelsUnavailable) {
    return {
      kind: EngineSoftNoticeKind.ChannelsUnavailable,
      key: 'channels-unavailable',
      messageKey: 'dshChannelsUnavailable',
      actionLabelKey: 'dshDockReloadChannels',
      autoDismissMs: null,
    };
  }

  if (status.configApplyStalled) {
    return {
      kind: EngineSoftNoticeKind.ConfigStalled,
      key: 'config-stalled',
      messageKey: 'dshSoftConfigStalledMessage',
      actionLabelKey: 'dshSoftConfigReapply',
      autoDismissMs: null,
      detail: status.configApplyStalled.detail,
    };
  }

  return null;
}

export function resolveDoctorChecks(status: OpenClawEngineStatus | null): EngineDoctorCheckItem[] {
  const phase = status?.phase;
  const cause = classifyEngineRecoveryCause(status);
  const checking = !status
    || phase === OpenClawEnginePhase.Starting
    || phase === OpenClawEnginePhase.Installing;
  const running = phase === OpenClawEnginePhase.Running;

  const runtimeItem: EngineDoctorCheckItem = checking
    ? {
      id: EngineDoctorCheckId.Runtime,
      titleKey: 'dshDoctorCheckRuntime',
      status: EngineDoctorCheckStatus.Checking,
      detailKey: 'dshDoctorStatusChecking',
    }
    : cause === EngineRecoveryCause.RuntimeFilesMissing && phase === OpenClawEnginePhase.Error
      ? {
        id: EngineDoctorCheckId.Runtime,
        titleKey: 'dshDoctorCheckRuntime',
        status: EngineDoctorCheckStatus.Error,
        detailKey: 'dshDoctorRuntimeMissing',
        action: EngineRecoveryAction.DownloadInstaller,
        actionLabelKey: 'dshDockDownloadInstaller',
      }
      : running && isAutomaticBaseMode(status?.profileRecovery)
        ? {
          id: EngineDoctorCheckId.Runtime,
          titleKey: 'dshDoctorCheckRuntime',
          status: EngineDoctorCheckStatus.Warning,
          detailKey: 'dshDoctorRuntimeBaseMode',
          action: EngineRecoveryAction.Recover,
          actionLabelKey: 'dshProfileRepair',
        }
        : phase === OpenClawEnginePhase.Error
          && cause !== EngineRecoveryCause.LoopbackBlocked
          && cause !== EngineRecoveryCause.NetworkResources
          && cause !== EngineRecoveryCause.SessionService
          ? {
            id: EngineDoctorCheckId.Runtime,
            titleKey: 'dshDoctorCheckRuntime',
            status: EngineDoctorCheckStatus.Error,
            detailKey: cause === EngineRecoveryCause.HostUnavailable
              ? hostFailureHeadline(status.errorCode) : 'dshDoctorRuntimeError',
            action: EngineRecoveryAction.Recover,
            actionLabelKey: 'dshDockRecoverNow',
          }
          : {
            id: EngineDoctorCheckId.Runtime,
            titleKey: 'dshDoctorCheckRuntime',
            status: EngineDoctorCheckStatus.Ok,
            detailKey: 'dshDoctorRuntimeOk',
          };

  const loopbackItem: EngineDoctorCheckItem = checking
    ? {
      id: EngineDoctorCheckId.Loopback,
      titleKey: 'dshDoctorCheckLoopback',
      status: EngineDoctorCheckStatus.Checking,
      detailKey: 'dshDoctorStatusChecking',
    }
    : phase === OpenClawEnginePhase.Error && cause === EngineRecoveryCause.LoopbackBlocked
      ? {
        id: EngineDoctorCheckId.Loopback,
        titleKey: 'dshDoctorCheckLoopback',
        status: EngineDoctorCheckStatus.Error,
        detailKey: 'dshDoctorLoopbackBlocked',
        action: EngineRecoveryAction.AllowLoopback,
        actionLabelKey: 'coworkOpenClawAllowLoopback',
      }
      : phase === OpenClawEnginePhase.Error && cause === EngineRecoveryCause.NetworkResources
        ? {
          id: EngineDoctorCheckId.Loopback,
          titleKey: 'dshDoctorCheckLoopback',
          status: EngineDoctorCheckStatus.Error,
          detailKey: 'dshDoctorNetworkExhausted',
          action: EngineRecoveryAction.RecheckNetwork,
          actionLabelKey: 'coworkOpenClawLoopbackRecheck',
        }
        : {
          id: EngineDoctorCheckId.Loopback,
          titleKey: 'dshDoctorCheckLoopback',
          status: running ? EngineDoctorCheckStatus.Ok : EngineDoctorCheckStatus.Warning,
          detailKey: running ? 'dshDoctorLoopbackOk' : 'dshDoctorWaitingForService',
        };

  const sessionItem: EngineDoctorCheckItem = checking
    ? {
      id: EngineDoctorCheckId.SessionIndex,
      titleKey: 'dshDoctorCheckSessionIndex',
      status: EngineDoctorCheckStatus.Checking,
      detailKey: 'dshDoctorStatusChecking',
    }
    : phase === OpenClawEnginePhase.Error && cause === EngineRecoveryCause.SessionService
      ? {
        id: EngineDoctorCheckId.SessionIndex,
        titleKey: 'dshDoctorCheckSessionIndex',
        status: EngineDoctorCheckStatus.Error,
        detailKey: 'dshDoctorSessionUnavailable',
        action: EngineRecoveryAction.Recover,
        actionLabelKey: 'dshDockRecoverNow',
      }
      : {
        id: EngineDoctorCheckId.SessionIndex,
        titleKey: 'dshDoctorCheckSessionIndex',
        status: running ? EngineDoctorCheckStatus.Ok : EngineDoctorCheckStatus.Warning,
        detailKey: running ? 'dshDoctorSessionOk' : 'dshDoctorWaitingForService',
      };

  const channelsItem: EngineDoctorCheckItem = checking
    ? {
      id: EngineDoctorCheckId.Channels,
      titleKey: 'dshDoctorCheckChannels',
      status: EngineDoctorCheckStatus.Checking,
      detailKey: 'dshDoctorStatusChecking',
    }
    : running && status?.channelsUnavailable
      ? {
        id: EngineDoctorCheckId.Channels,
        titleKey: 'dshDoctorCheckChannels',
        status: EngineDoctorCheckStatus.Warning,
        detailKey: 'dshDoctorChannelsUnavailable',
        action: EngineRecoveryAction.Recover,
        actionLabelKey: 'dshDockReloadChannels',
      }
      : {
        id: EngineDoctorCheckId.Channels,
        titleKey: 'dshDoctorCheckChannels',
        status: running ? EngineDoctorCheckStatus.Ok : EngineDoctorCheckStatus.Warning,
        detailKey: running ? 'dshDoctorChannelsOk' : 'dshDoctorWaitingForService',
      };

  return [runtimeItem, loopbackItem, sessionItem, channelsItem];
}
