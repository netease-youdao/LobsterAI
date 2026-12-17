import { describe, expect, test } from 'vitest';

import type { DshPluginEntry } from '@/services/dshHost';

import { DshHostPhase } from '../../../shared/dshEngine/hostConstants';
import {
  DshProfileRecoveryState,
  RecoveryError,
  RecoveryPhase,
  RestoreReason,
} from '../../../shared/dshEngine/pluginRecovery';
import {
  getRestoredNoticeKey,
  isHostPhaseAbnormal,
  isPluginPendingRestart,
  MenuHostStatusTone,
  PluginRecoveryBannerKind,
  resolveMenuHostStatus,
  resolvePluginRecoveryBanner,
  resolveRecoveryPluginTitle,
  shouldShowPluginRollback,
  shouldShowProfileBackupAction,
  shouldShowSafeModeAction,
} from './pluginRecoveryViewModel';

const samplePlugin: DshPluginEntry = {
  name: '@zseven-w/dsh-openpencil',
  specifier: '1.0.1',
  version: '1.0.1',
  managed: false,
  enabled: true,
  title: { zh: 'OpenPencil 设计', en: 'OpenPencil' },
};

describe('pluginRecoveryViewModel', () => {
  test('treats only Failed and Stopped host phases as abnormal', () => {
    expect(isHostPhaseAbnormal(DshHostPhase.Failed)).toBe(true);
    expect(isHostPhaseAbnormal(DshHostPhase.Stopped)).toBe(true);
    expect(isHostPhaseAbnormal(DshHostPhase.Ready)).toBe(false);
    expect(isHostPhaseAbnormal(DshHostPhase.Starting)).toBe(false);
    expect(isHostPhaseAbnormal(DshHostPhase.Restarting)).toBe(false);
    expect(isHostPhaseAbnormal(undefined)).toBe(false);
  });

  test('does not flicker a banner during transient starting or restarting phases', () => {
    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Starting,
        recovery: { safe: false },
        restartRequired: false,
        dismissedRecoveryKey: null,
      }),
    ).toBeNull();

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Restarting,
        recovery: { safe: false },
        restartRequired: false,
        dismissedRecoveryKey: null,
      }),
    ).toBeNull();
  });

  test('resolves a single banner in strict priority order', () => {
    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Failed,
        recovery: { safe: true, error: RecoveryError.Failed, phase: RecoveryPhase.Pending },
        restartRequired: true,
        dismissedRecoveryKey: null,
      }),
    ).toEqual({ kind: PluginRecoveryBannerKind.Error, error: RecoveryError.Failed });

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Failed,
        recovery: { safe: true, phase: RecoveryPhase.Pending },
        restartRequired: true,
        dismissedRecoveryKey: null,
      }),
    ).toEqual({ kind: PluginRecoveryBannerKind.SafeMode });

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Failed,
        recovery: { safe: false, phase: RecoveryPhase.Switching, name: samplePlugin.name },
        restartRequired: true,
        dismissedRecoveryKey: null,
      }),
    ).toEqual({ kind: PluginRecoveryBannerKind.Switching, pluginName: samplePlugin.name });

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Failed,
        recovery: { safe: false, phase: RecoveryPhase.Pending, name: samplePlugin.name, to: '1.0.1' },
        restartRequired: true,
        dismissedRecoveryKey: null,
      }),
    ).toEqual({ kind: PluginRecoveryBannerKind.HostFailed, phase: DshHostPhase.Failed });

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: { safe: false, phase: RecoveryPhase.Pending, name: samplePlugin.name, to: '1.0.1' },
        restartRequired: true,
        dismissedRecoveryKey: null,
      }),
    ).toEqual({
      kind: PluginRecoveryBannerKind.PendingUpdate,
      pluginName: samplePlugin.name,
      to: '1.0.1',
    });

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: { safe: false, phase: RecoveryPhase.Stale, name: samplePlugin.name, to: '1.0.1' },
        restartRequired: true,
        dismissedRecoveryKey: null,
      }),
    ).toEqual({ kind: PluginRecoveryBannerKind.RestartRequired });

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: { safe: false, phase: RecoveryPhase.Stale, name: samplePlugin.name, to: '1.0.1' },
        restartRequired: false,
        dismissedRecoveryKey: null,
      }),
    ).toEqual({
      kind: PluginRecoveryBannerKind.StaleUpdate,
      pluginName: samplePlugin.name,
      to: '1.0.1',
    });
  });

  test('never displays a banner for Applied updates and gates Restored notice on dismissal', () => {
    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: {
          safe: false,
          id: 'rev-1',
          phase: RecoveryPhase.Applied,
          name: samplePlugin.name,
          from: '1.0.0',
          to: '1.0.1',
          canRestore: true,
        },
        restartRequired: false,
        dismissedRecoveryKey: null,
      }),
    ).toBeNull();

    const restored = {
      safe: false,
      id: 'rev-2',
      phase: RecoveryPhase.Restored,
      name: samplePlugin.name,
      from: '1.0.0',
      to: '1.0.1',
      restoreReason: RestoreReason.Auto,
    };

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: restored,
        restartRequired: false,
        dismissedRecoveryKey: undefined,
      }),
    ).toBeNull();

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: restored,
        restartRequired: false,
        dismissedRecoveryKey: 'rev-1',
      }),
    ).toEqual({
      kind: PluginRecoveryBannerKind.Restored,
      noticeKey: 'rev-2',
      pluginName: samplePlugin.name,
      from: '1.0.0',
      restoreReason: RestoreReason.Auto,
    });

    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: restored,
        restartRequired: false,
        dismissedRecoveryKey: getRestoredNoticeKey(restored),
      }),
    ).toBeNull();

    expect(
      getRestoredNoticeKey({
        safe: false,
        phase: RecoveryPhase.Restored,
        name: samplePlugin.name,
        from: '1.0.0',
        to: '1.0.1',
      }),
    ).toBe(`restored:${samplePlugin.name}:1.0.0:1.0.1`);
  });

  test('shows safe mode action only when plugins exist or recovery/host needs attention', () => {
    expect(
      shouldShowSafeModeAction({ recovery: { safe: false }, hostPhase: DshHostPhase.Ready, userPluginCount: 0 }),
    ).toBe(false);
    expect(
      shouldShowSafeModeAction({ recovery: { safe: false }, hostPhase: DshHostPhase.Ready, userPluginCount: 1 }),
    ).toBe(true);
    expect(
      shouldShowSafeModeAction({ recovery: { safe: true }, hostPhase: DshHostPhase.Ready, userPluginCount: 0 }),
    ).toBe(true);
    expect(
      shouldShowSafeModeAction({
        recovery: { safe: false, error: RecoveryError.Failed },
        hostPhase: DshHostPhase.Ready,
        userPluginCount: 0,
      }),
    ).toBe(true);
    expect(
      shouldShowSafeModeAction({ recovery: { safe: false }, hostPhase: DshHostPhase.Failed, userPluginCount: 0 }),
    ).toBe(true);
    expect(
      shouldShowSafeModeAction({
        recovery: { safe: true, profileRecovery: DshProfileRecoveryState.BaseConfig },
        hostPhase: DshHostPhase.Ready,
        userPluginCount: 2,
      }),
    ).toBe(false);
    expect(
      shouldShowSafeModeAction({
        recovery: { safe: false, profileRecovery: DshProfileRecoveryState.Defaults },
        hostPhase: DshHostPhase.Ready,
        userPluginCount: 1,
      }),
    ).toBe(true);
  });

  test('suppresses manual safe-mode banner during automatic base mode and exposes backup visibility', () => {
    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: {
          safe: true,
          profileRecovery: DshProfileRecoveryState.BasePlugin,
          phase: RecoveryPhase.Pending,
        },
        restartRequired: true,
        dismissedRecoveryKey: null,
      }),
    ).toBeNull();
    expect(
      resolvePluginRecoveryBanner({
        hostPhase: DshHostPhase.Ready,
        recovery: {
          safe: true,
          profileRecovery: DshProfileRecoveryState.BaseConfig,
          error: RecoveryError.Failed,
        },
        restartRequired: false,
        dismissedRecoveryKey: null,
      }),
    ).toEqual({ kind: PluginRecoveryBannerKind.Error, error: RecoveryError.Failed });
    expect(shouldShowProfileBackupAction({ safe: false })).toBe(false);
    expect(shouldShowProfileBackupAction({ safe: false, backupPath: '/tmp/recovery' })).toBe(true);
  });

  test('shows rollback button only for the matching applied plugin with verified restore point', () => {
    const applied = {
      safe: false,
      id: 'rev-1',
      phase: RecoveryPhase.Applied,
      name: samplePlugin.name,
      from: '1.0.0',
      to: '1.0.1',
      canRestore: true,
    };
    expect(shouldShowPluginRollback(samplePlugin.name, applied)).toBe(true);
    expect(shouldShowPluginRollback('@other/plugin', applied)).toBe(false);
    expect(shouldShowPluginRollback(samplePlugin.name, { ...applied, canRestore: false })).toBe(false);
    expect(shouldShowPluginRollback(samplePlugin.name, { ...applied, canRestore: undefined })).toBe(false);
    expect(shouldShowPluginRollback(samplePlugin.name, { ...applied, safe: true })).toBe(false);
    expect(shouldShowPluginRollback(samplePlugin.name, { ...applied, phase: RecoveryPhase.Pending })).toBe(false);

    expect(
      isPluginPendingRestart(samplePlugin.name, {
        safe: false,
        phase: RecoveryPhase.Pending,
        name: samplePlugin.name,
      }),
    ).toBe(true);
    expect(
      isPluginPendingRestart(samplePlugin.name, {
        safe: true,
        phase: RecoveryPhase.Pending,
        name: samplePlugin.name,
      }),
    ).toBe(false);
  });

  test('resolves localized plugin titles and menu host status', () => {
    const t = (key: string) => key;
    expect(resolveRecoveryPluginTitle(samplePlugin.name, [samplePlugin], 'zh', t)).toBe('OpenPencil 设计');
    expect(resolveRecoveryPluginTitle(samplePlugin.name, [samplePlugin], 'en', t)).toBe('OpenPencil');
    expect(resolveRecoveryPluginTitle('@unknown/pkg', [samplePlugin], 'zh', t)).toBe('@unknown/pkg');
    expect(resolveRecoveryPluginTitle(undefined, [samplePlugin], 'zh', t)).toBe('');

    expect(resolveMenuHostStatus(DshHostPhase.Ready, true)).toEqual({
      labelKey: 'dshPluginsEngineSafeMode',
      tone: MenuHostStatusTone.Safe,
    });
    expect(resolveMenuHostStatus(DshHostPhase.Ready, false)).toEqual({
      labelKey: 'dshPluginsEngineReady',
      tone: MenuHostStatusTone.Ready,
    });
    expect(resolveMenuHostStatus(DshHostPhase.Failed, false)).toEqual({
      labelKey: 'dshPluginsEngineFailed',
      tone: MenuHostStatusTone.Failed,
    });
    expect(resolveMenuHostStatus(DshHostPhase.Starting, false)).toEqual({
      labelKey: 'dshPluginsEngineStarting',
      tone: MenuHostStatusTone.Busy,
    });
  });
});
