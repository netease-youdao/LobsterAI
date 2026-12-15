import type { DshPluginEntry } from '@/services/dshHost';

import { DshHostPhase } from '../../../shared/dshEngine/hostConstants';
import {
  isAutomaticBaseMode,
  type PluginRecoveryStatus,
  type RecoveryError,
  RecoveryPhase,
  type RestoreReason,
} from '../../../shared/dshEngine/pluginRecovery';
import { resolveHostPhaseLabelKey, resolvePluginDisplayTitle } from './pluginViewModel';

export const PluginRecoveryBannerKind = {
  Error: 'error',
  SafeMode: 'safe-mode',
  Switching: 'switching',
  HostFailed: 'host-failed',
  PendingUpdate: 'pending-update',
  RestartRequired: 'restart-required',
  StaleUpdate: 'stale-update',
  Restored: 'restored',
} as const;
export type PluginRecoveryBannerKind =
  typeof PluginRecoveryBannerKind[keyof typeof PluginRecoveryBannerKind];

export const MenuHostStatusTone = {
  Ready: 'ready',
  Safe: 'safe',
  Failed: 'failed',
  Busy: 'busy',
} as const;
export type MenuHostStatusTone = typeof MenuHostStatusTone[keyof typeof MenuHostStatusTone];

export type PluginRecoveryBannerState =
  | { readonly kind: typeof PluginRecoveryBannerKind.Error; readonly error: RecoveryError }
  | { readonly kind: typeof PluginRecoveryBannerKind.SafeMode }
  | { readonly kind: typeof PluginRecoveryBannerKind.Switching; readonly pluginName?: string }
  | { readonly kind: typeof PluginRecoveryBannerKind.HostFailed; readonly phase: string }
  | {
    readonly kind: typeof PluginRecoveryBannerKind.PendingUpdate;
    readonly pluginName?: string;
    readonly to?: string;
  }
  | { readonly kind: typeof PluginRecoveryBannerKind.RestartRequired }
  | {
    readonly kind: typeof PluginRecoveryBannerKind.StaleUpdate;
    readonly pluginName?: string;
    readonly to?: string;
  }
  | {
    readonly kind: typeof PluginRecoveryBannerKind.Restored;
    readonly noticeKey: string;
    readonly pluginName?: string;
    readonly from?: string;
    readonly restoreReason?: RestoreReason;
  };

export interface ResolvePluginRecoveryBannerInput {
  hostPhase: string | undefined;
  recovery: PluginRecoveryStatus;
  restartRequired: boolean;
  dismissedRecoveryKey: string | null | undefined;
}

export function isHostPhaseAbnormal(phase: string | undefined): boolean {
  return phase === DshHostPhase.Failed || phase === DshHostPhase.Stopped;
}

export function shouldShowSafeModeAction(input: {
  recovery: PluginRecoveryStatus;
  hostPhase: string | undefined;
  userPluginCount: number;
}): boolean {
  if (isAutomaticBaseMode(input.recovery.profileRecovery)) {
    return false;
  }
  if (input.recovery.safe || Boolean(input.recovery.error) || isHostPhaseAbnormal(input.hostPhase)) {
    return true;
  }
  return input.userPluginCount > 0;
}

export function shouldShowProfileBackupAction(recovery: PluginRecoveryStatus): boolean {
  return Boolean(recovery.backupPath);
}

export function getRestoredNoticeKey(recovery: PluginRecoveryStatus): string {
  if (recovery.id) return recovery.id;
  return `restored:${recovery.name ?? ''}:${recovery.from ?? ''}:${recovery.to ?? ''}`;
}

export function resolvePluginRecoveryBanner(
  input: ResolvePluginRecoveryBannerInput,
): PluginRecoveryBannerState | null {
  const { hostPhase, recovery, restartRequired, dismissedRecoveryKey } = input;

  if (recovery.error) {
    return { kind: PluginRecoveryBannerKind.Error, error: recovery.error };
  }
  if (recovery.safe) {
    return isAutomaticBaseMode(recovery.profileRecovery)
      ? null
      : { kind: PluginRecoveryBannerKind.SafeMode };
  }
  if (recovery.phase === RecoveryPhase.Switching) {
    return { kind: PluginRecoveryBannerKind.Switching, pluginName: recovery.name };
  }
  if (isHostPhaseAbnormal(hostPhase) && hostPhase) {
    return { kind: PluginRecoveryBannerKind.HostFailed, phase: hostPhase };
  }
  if (recovery.phase === RecoveryPhase.Pending) {
    return {
      kind: PluginRecoveryBannerKind.PendingUpdate,
      pluginName: recovery.name,
      to: recovery.to,
    };
  }
  if (restartRequired) {
    return { kind: PluginRecoveryBannerKind.RestartRequired };
  }
  if (recovery.phase === RecoveryPhase.Stale) {
    return {
      kind: PluginRecoveryBannerKind.StaleUpdate,
      pluginName: recovery.name,
      to: recovery.to,
    };
  }
  if (recovery.phase === RecoveryPhase.Restored && dismissedRecoveryKey !== undefined) {
    const noticeKey = getRestoredNoticeKey(recovery);
    if (noticeKey !== dismissedRecoveryKey) {
      return {
        kind: PluginRecoveryBannerKind.Restored,
        noticeKey,
        pluginName: recovery.name,
        from: recovery.from,
        restoreReason: recovery.restoreReason,
      };
    }
  }
  return null;
}

export function shouldShowPluginRollback(
  pluginName: string,
  recovery: PluginRecoveryStatus,
): boolean {
  return (
    recovery.phase === RecoveryPhase.Applied
    && !recovery.safe
    && !recovery.error
    && recovery.name === pluginName
    && Boolean(recovery.from?.trim())
    && recovery.canRestore === true
  );
}

export function isPluginPendingRestart(
  pluginName: string,
  recovery: PluginRecoveryStatus,
): boolean {
  return (
    recovery.phase === RecoveryPhase.Pending
    && !recovery.safe
    && !recovery.error
    && recovery.name === pluginName
  );
}

export function resolveRecoveryPluginTitle(
  pluginName: string | undefined,
  plugins: readonly DshPluginEntry[],
  language: 'zh' | 'en',
  t: (key: string) => string,
): string {
  if (!pluginName) return '';
  const matched = plugins.find((plugin) => plugin.name === pluginName);
  if (matched) {
    return resolvePluginDisplayTitle(matched, language, t);
  }
  return pluginName;
}

export function resolveMenuHostStatus(
  hostPhase: string | undefined,
  safe: boolean,
): { labelKey: string; tone: MenuHostStatusTone } {
  if (safe && hostPhase === DshHostPhase.Ready) {
    return { labelKey: 'dshPluginsEngineSafeMode', tone: MenuHostStatusTone.Safe };
  }
  if (hostPhase === DshHostPhase.Ready) {
    return { labelKey: resolveHostPhaseLabelKey(hostPhase), tone: MenuHostStatusTone.Ready };
  }
  if (hostPhase === DshHostPhase.Failed) {
    return { labelKey: resolveHostPhaseLabelKey(hostPhase), tone: MenuHostStatusTone.Failed };
  }
  return { labelKey: resolveHostPhaseLabelKey(hostPhase), tone: MenuHostStatusTone.Busy };
}
