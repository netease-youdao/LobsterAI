import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import { DshHostPhase } from '../../../shared/dshEngine/hostConstants';
import {
  DshProfileRecoveryState as State,
  isAutomaticBaseMode,
  type PluginRecoveryStatus,
  RecoveryError,
} from '../../../shared/dshEngine/pluginRecovery';
import {
  OpenClawEngineErrorCode,
  OpenClawEnginePhase,
} from '../../../shared/openclawEngine/constants';
import type { OpenClawEngineStatus } from '../../types/cowork';
import { ComposerEngineDock } from './ComposerEngineDock';
import {
  classifyEngineRecoveryCause,
  EngineDockPhase,
  EngineDockTone,
  EngineDoctorCheckId,
  EngineDoctorCheckStatus,
  EngineRecoveryAction,
  EngineRecoveryCause,
  EngineSoftNoticeKind,
  resolveBlockingDockModel,
  resolveDoctorChecks,
  resolveNetworkPollDelayMs,
  resolveSoftNoticeModel,
  shouldPollNetworkRecovery,
} from './engineRecoveryViewModel';
import { EngineSoftNoticeBar } from './EngineSoftNoticeBar';
import { PluginProfileRecoveryBanner, PluginRecoveryBanner } from './PluginRecoveryPanel';
import { resolvePluginRecoveryBanner, shouldShowProfileBackupAction } from './pluginRecoveryViewModel';
import { SidebarEngineStatusPill } from './SidebarEngineStatusPill';

const snapshot = vi.hoisted(() => ({ status: null as OpenClawEngineStatus | null }));

vi.mock('../../services/cowork', () => ({
  coworkService: {
    getOpenClawEngineStatusSnapshot: () => snapshot.status,
    getOpenClawEngineStatus: vi.fn(async () => snapshot.status),
    onOpenClawEngineStatus: vi.fn(() => () => undefined),
  },
}));
vi.mock('../../services/dshHost', () => ({
  dshHostService: {
    openProfileDir: vi.fn(),
    pluginRecovery: vi.fn(async () => null),
  },
}));
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('../../services/logReporter', () => ({ LogReporterAction: {}, reportYdAnalyzer: vi.fn() }));

describe('engineRecoveryViewModel', () => {
  test('maps every DSH error code to a single deterministic primary action', () => {
    const cases: Array<[OpenClawEngineStatus, EngineRecoveryCause, EngineRecoveryAction, string]> = [
      [
        { phase: OpenClawEnginePhase.Error, version: '0.3.0', errorCode: OpenClawEngineErrorCode.SessionServiceUnavailable, canRetry: true },
        EngineRecoveryCause.SessionService,
        EngineRecoveryAction.Recover,
        'dshDockRecoverNow',
      ],
      [
        { phase: OpenClawEnginePhase.Error, version: '0.3.0', errorCode: OpenClawEngineErrorCode.LoopbackBlocked, canRetry: true },
        EngineRecoveryCause.LoopbackBlocked,
        EngineRecoveryAction.AllowLoopback,
        'coworkOpenClawAllowLoopback',
      ],
      [
        { phase: OpenClawEnginePhase.Error, version: '0.3.0', errorCode: OpenClawEngineErrorCode.NetworkResourcesUnavailable, canRetry: true },
        EngineRecoveryCause.NetworkResources,
        EngineRecoveryAction.RecheckNetwork,
        'coworkOpenClawLoopbackRecheck',
      ],
      [
        { phase: OpenClawEnginePhase.Error, version: '0.3.0', errorCode: OpenClawEngineErrorCode.RuntimeFilesMissing, canRetry: false },
        EngineRecoveryCause.RuntimeFilesMissing,
        EngineRecoveryAction.DownloadInstaller,
        'dshDockDownloadInstaller',
      ],
    ];

    for (const [status, cause, action, labelKey] of cases) {
      expect(classifyEngineRecoveryCause(status)).toBe(cause);
      const model = resolveBlockingDockModel({
        status,
        isRecovering: false,
        recoveryFailedCount: 0,
        justRecovered: false,
        hasUnsentMessage: false,
      });
      expect(model.phase).toBe(EngineDockPhase.Blocked);
      expect(model.primaryAction).toBe(action);
      expect(model.primaryLabelKey).toBe(labelKey);
    }
  });

  test.each([
    [OpenClawEngineErrorCode.HostBundlePathMismatch, 'dshDockHostPathMismatchHeadline'],
    [OpenClawEngineErrorCode.HostPluginImportFailed, 'dshDockHostImportFailedHeadline'],
    [OpenClawEngineErrorCode.HostOpsUnavailable, 'dshDockHostUnavailableHeadline'],
  ] as const)('offers repair and diagnostics instead of a reinstall for %s', (errorCode, headlineKey) => {
    const status: OpenClawEngineStatus = { phase: OpenClawEnginePhase.Error, version: '0.4.0', errorCode, canRetry: true };
    const dock = { status, isRecovering: false, justRecovered: false, hasUnsentMessage: false };
    expect(resolveBlockingDockModel({ ...dock, recoveryFailedCount: 0 })).toMatchObject({
      cause: EngineRecoveryCause.HostUnavailable, headlineKey, primaryAction: EngineRecoveryAction.Recover,
      diagnosticCode: errorCode,
    });
    expect(resolveDoctorChecks(status).find(item => item.id === EngineDoctorCheckId.Runtime)).toMatchObject({
      detailKey: headlineKey, status: EngineDoctorCheckStatus.Error, action: EngineRecoveryAction.Recover,
    });
    expect(resolveBlockingDockModel({ ...dock, recoveryFailedCount: 1 })).toMatchObject({
      primaryAction: EngineRecoveryAction.ExportDiagnostics, secondaryRetryAction: EngineRecoveryAction.Recover,
    });
  });

  test('escalates SessionServiceUnavailable primary CTA to ExportDiagnostics after a failed recovery', () => {
    const status: OpenClawEngineStatus = {
      phase: OpenClawEnginePhase.Error,
      version: '0.3.0',
      errorCode: OpenClawEngineErrorCode.SessionServiceUnavailable,
      canRetry: true,
    };
    const model = resolveBlockingDockModel({
      status,
      isRecovering: false,
      recoveryFailedCount: 1,
      actionError: 'dshSessionRepairFailed',
      justRecovered: false,
      hasUnsentMessage: false,
    });
    expect(model.tone).toBe(EngineDockTone.Red);
    expect(model.primaryAction).toBe(EngineRecoveryAction.ExportDiagnostics);
    expect(model.primaryLabelKey).toBe('dshDockExportDiagnostics');
    expect(model.secondaryRetryAction).toBe(EngineRecoveryAction.Recover);
    expect(model.showFeedbackAction).toBe(true);
  });

  test('offers a resend button on the emerald recovered dock only when an unsent message exists', () => {
    const running: OpenClawEngineStatus = { phase: OpenClawEnginePhase.Running, version: '0.3.0', canRetry: false };
    const withUnsent = resolveBlockingDockModel({
      status: running,
      isRecovering: false,
      recoveryFailedCount: 0,
      justRecovered: true,
      hasUnsentMessage: true,
    });
    expect(withUnsent.phase).toBe(EngineDockPhase.Recovered);
    expect(withUnsent.tone).toBe(EngineDockTone.Emerald);
    expect(withUnsent.showResendAction).toBe(true);

    const withoutUnsent = resolveBlockingDockModel({
      status: running,
      isRecovering: false,
      recoveryFailedCount: 0,
      justRecovered: true,
      hasUnsentMessage: false,
    });
    expect(withoutUnsent.showResendAction).toBe(false);
  });

  test('never leaks private paths in safeRawDetail for profile or credential errors', () => {
    const profileFailure = resolveBlockingDockModel({
      status: {
        phase: OpenClawEnginePhase.Error,
        version: '0.3.0',
        profileRecovery: State.BaseConfig,
        message: 'failed to parse patches C:\\private\\cordis.patch.yml',
        canRetry: true,
      },
      isRecovering: false,
      recoveryFailedCount: 0,
      justRecovered: false,
      hasUnsentMessage: false,
    });
    expect(profileFailure.headlineKey).toBe('dshProfileBootFailed');
    expect(profileFailure.safeRawDetail).toBeUndefined();

    const credentialFailure = resolveBlockingDockModel({
      status: {
        phase: OpenClawEnginePhase.Error,
        version: '0.3.0',
        message: 'atomic-write: timed out waiting for the writer lock at C:\\private\\.credentials.yaml.lock',
        canRetry: true,
      },
      isRecovering: false,
      recoveryFailedCount: 0,
      justRecovered: false,
      hasUnsentMessage: false,
    });
    expect(credentialFailure.headlineKey).toBe('dshCredentialLockHint');
    expect(credentialFailure.safeRawDetail).toBeUndefined();
  });

  test('polls background network recovery only when visible, idle, and ENOBUFS-blocked', () => {
    const enobufs: OpenClawEngineStatus = {
      phase: OpenClawEnginePhase.Error,
      version: '0.3.0',
      errorCode: OpenClawEngineErrorCode.NetworkResourcesUnavailable,
      canRetry: true,
    };
    expect(shouldPollNetworkRecovery(enobufs, true, false)).toBe(true);
    expect(shouldPollNetworkRecovery(enobufs, false, false)).toBe(false);
    expect(shouldPollNetworkRecovery(enobufs, true, true)).toBe(false);
    expect(shouldPollNetworkRecovery({ ...enobufs, errorCode: OpenClawEngineErrorCode.SessionServiceUnavailable }, true, false)).toBe(false);
    expect(resolveNetworkPollDelayMs(0)).toBe(10_000);
    expect(resolveNetworkPollDelayMs(3)).toBe(60_000);
    expect(resolveNetworkPollDelayMs(99)).toBe(60_000);
  });

  test('L1 soft notices cover channels, profile recovery, and stalled config, and yield to blocking Error', () => {
    expect(resolveSoftNoticeModel({
      phase: OpenClawEnginePhase.Running,
      version: '0.3.0',
      canRetry: false,
      channelsUnavailable: true,
    })).toMatchObject({
      kind: EngineSoftNoticeKind.ChannelsUnavailable,
      messageKey: 'dshChannelsUnavailable',
      autoDismissMs: null,
    });

    expect(resolveSoftNoticeModel({
      phase: OpenClawEnginePhase.Running,
      version: '0.3.0',
      canRetry: false,
      profileRecovery: State.Restored,
    })).toMatchObject({
      kind: EngineSoftNoticeKind.ProfileRecovery,
      messageKey: 'dshProfileRestored',
      autoDismissMs: 6500,
    });

    expect(resolveSoftNoticeModel({
      phase: OpenClawEnginePhase.Running,
      version: '0.3.0',
      canRetry: false,
      configApplyStalled: { detail: 'timeout' },
    })).toMatchObject({
      kind: EngineSoftNoticeKind.ConfigStalled,
      messageKey: 'dshSoftConfigStalledMessage',
    });

    expect(resolveSoftNoticeModel({
      phase: OpenClawEnginePhase.Error,
      version: '0.3.0',
      canRetry: true,
      configApplyStalled: { detail: 'timeout' },
    })).toBeNull();
  });

  test('Doctor checks highlight the exact unhealthy subsystem with a targeted fix', () => {
    const healthy = resolveDoctorChecks({ phase: OpenClawEnginePhase.Running, version: '0.3.0', canRetry: false });
    expect(healthy.every(item => item.status === EngineDoctorCheckStatus.Ok)).toBe(true);

    const sessionBroken = resolveDoctorChecks({
      phase: OpenClawEnginePhase.Error,
      version: '0.3.0',
      errorCode: OpenClawEngineErrorCode.SessionServiceUnavailable,
      canRetry: true,
    });
    expect(sessionBroken.find(c => c.id === EngineDoctorCheckId.SessionIndex)).toMatchObject({
      status: EngineDoctorCheckStatus.Error,
      action: EngineRecoveryAction.Recover,
    });

    const channelsDegraded = resolveDoctorChecks({
      phase: OpenClawEnginePhase.Running,
      version: '0.3.0',
      channelsUnavailable: true,
      canRetry: false,
    });
    expect(channelsDegraded.find(c => c.id === EngineDoctorCheckId.Channels)).toMatchObject({
      status: EngineDoctorCheckStatus.Warning,
      action: EngineRecoveryAction.Recover,
    });
  });
});

describe('contextual recovery components SSR', () => {
  test('ComposerEngineDock renders a non-modal docked alert without leaking private paths', () => {
    const html = renderToStaticMarkup(React.createElement(ComposerEngineDock, {
      engineStatus: {
        phase: OpenClawEnginePhase.Error,
        version: '0.3.0',
        errorCode: OpenClawEngineErrorCode.SessionServiceUnavailable,
        canRetry: true,
      },
    }));
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('dshDockSessionHeadline');
    expect(html).toContain('dshDockRecoverNow');
    expect(html).toContain('dshDockShowDetails');

    const privateHtml = renderToStaticMarkup(React.createElement(ComposerEngineDock, {
      engineStatus: {
        phase: OpenClawEnginePhase.Error,
        version: '0.3.0',
        profileRecovery: State.BaseConfig,
        message: 'failed to parse patches C:\\private\\cordis.patch.yml',
        canRetry: true,
      },
    }));
    expect(privateHtml).toContain('dshProfileBootFailed');
    expect(privateHtml).not.toContain('private');
  });

  test('ComposerEngineDock stays hidden while Starting or Running', () => {
    expect(renderToStaticMarkup(React.createElement(ComposerEngineDock, {
      engineStatus: { phase: OpenClawEnginePhase.Starting, version: '0.3.0', canRetry: false },
    }))).toBe('');
    expect(renderToStaticMarkup(React.createElement(ComposerEngineDock, {
      engineStatus: { phase: OpenClawEnginePhase.Running, version: '0.3.0', canRetry: false },
    }))).toBe('');
  });

  test.each([
    [State.Restored, 'dshProfileRestored', false],
    [State.Defaults, 'dshProfileDefaults', false],
    [State.BaseConfig, 'dshProfileBaseConfig', true],
    [State.BasePlugin, 'dshProfileBasePlugin', false],
    [State.BaseBlocked, 'dshProfileBaseBlocked', false],
  ] as const)('EngineSoftNoticeBar renders non-blocking L1 notice for %s', (profileRecovery, key, expectsRepair) => {
    snapshot.status = { phase: OpenClawEnginePhase.Running, profileRecovery, version: '0.3.0', canRetry: true };
    const html = renderToStaticMarkup(React.createElement(EngineSoftNoticeBar));
    expect(html).toContain('role="status"');
    expect(html).toContain(key);
    expect(html).not.toContain('role="dialog"');
    expect(html.includes('dshProfileRepair')).toBe(expectsRepair);
    expect(renderToStaticMarkup(React.createElement(EngineSoftNoticeBar, { suspended: true }))).toBe('');
    snapshot.status = null;
  });

  test('EngineSoftNoticeBar surfaces messaging trouble while leaving chat usable', () => {
    snapshot.status = { phase: OpenClawEnginePhase.Running, version: '0.3.0', canRetry: false, channelsUnavailable: true };
    const html = renderToStaticMarkup(React.createElement(EngineSoftNoticeBar));
    snapshot.status = null;
    expect(html).toContain('role="status"');
    expect(html).toContain('dshChannelsUnavailable');
    expect(html).toContain('dshDockReloadChannels');
  });

  test('SidebarEngineStatusPill appears only away from chat when engine is in Error', () => {
    snapshot.status = { phase: OpenClawEnginePhase.Error, version: '0.3.0', canRetry: true };
    expect(renderToStaticMarkup(React.createElement(SidebarEngineStatusPill, {
      visible: true,
      onRecoverClick: vi.fn(),
    }))).toContain('dshSidebarEngineOffline');
    expect(renderToStaticMarkup(React.createElement(SidebarEngineStatusPill, {
      visible: false,
      onRecoverClick: vi.fn(),
    }))).toBe('');
    snapshot.status = { phase: OpenClawEnginePhase.Running, version: '0.3.0', canRetry: false };
    expect(renderToStaticMarkup(React.createElement(SidebarEngineStatusPill, {
      visible: true,
      onRecoverClick: vi.fn(),
    }))).toBe('');
    snapshot.status = null;
  });

  test('plugin settings keep repair reachable via PluginRecoveryPanel', () => {
    const view = (status: PluginRecoveryStatus) => renderToStaticMarkup(React.createElement(
      React.Fragment,
      null,
      React.createElement(PluginProfileRecoveryBanner, {
        state: status.profileRecovery,
        hasBackup: shouldShowProfileBackupAction(status),
        blocked: false,
        repairing: false,
        onRepair: vi.fn(),
        onRevealBackup: vi.fn(),
      }),
      React.createElement(PluginRecoveryBanner, {
        banner: resolvePluginRecoveryBanner({
          hostPhase: DshHostPhase.Ready,
          recovery: status,
          restartRequired: false,
          dismissedRecoveryKey: null,
        }),
        pluginTitle: '',
        isSafeMode: status.safe,
        hideSafeModeToggle: isAutomaticBaseMode(status.profileRecovery),
        restarting: false,
        blocked: false,
        onRestart: vi.fn(),
        onRefresh: vi.fn(),
        onRequestAction: vi.fn(),
        onClearStale: vi.fn(),
        onDismissRestored: vi.fn(),
      }),
    ));
    const damaged = view({ safe: true, profileRecovery: State.BaseConfig });
    expect(damaged).toContain('dshProfileRepair');
    expect(damaged).not.toContain('dshRecoveryAction_normal');
    const damagedWithError = view({ safe: true, profileRecovery: State.BaseConfig, error: RecoveryError.Failed });
    expect(damagedWithError).toContain('dshRecoveryError_failed');
  });
});
