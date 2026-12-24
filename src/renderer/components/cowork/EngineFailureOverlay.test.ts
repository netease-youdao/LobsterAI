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
import { OpenClawEngineErrorCode, OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';
import type { OpenClawEngineStatus } from '../../types/cowork';
import { PluginProfileRecoveryBanner, PluginRecoveryBanner } from '../dsh/PluginRecoveryPanel';
import { resolvePluginRecoveryBanner, shouldShowProfileBackupAction } from '../dsh/pluginRecoveryViewModel';
import EngineFailureOverlay from './EngineFailureOverlay';

const snapshot = vi.hoisted(() => ({ status: null as OpenClawEngineStatus | null }));

vi.mock('../../services/cowork', () => ({
  coworkService: { getOpenClawEngineStatusSnapshot: () => snapshot.status },
}));
vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));
vi.mock('../../services/logReporter', () => ({ LogReporterAction: {}, reportYdAnalyzer: vi.fn() }));

test('messaging trouble leaves chat usable and offers repair', () => {
  snapshot.status = { phase: OpenClawEnginePhase.Running, version: '1', canRetry: false, channelsUnavailable: true };
  const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
  snapshot.status = null;
  expect(html).toContain('role="status"');
  expect(html).toContain('dshChannelsUnavailable');
  expect(html).toContain('dshProfileRepair');
  expect(html).not.toContain('coworkOpenClawError');
});

test('plugin settings keep repair reachable without reopening the retired engine settings tab', () => {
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
  expect(damaged).not.toContain('dshRecoveryExitAndRestart');
  expect(damaged).not.toContain('dshRecoveryAction_normal');
  expect(view({ safe: true })).toContain('dshRecoveryExitAndRestart');
  expect(view({ safe: true, profileRecovery: State.BasePlugin })).not.toContain('dshProfileRepair');
  const damagedWithError = view({ safe: true, profileRecovery: State.BaseConfig, error: RecoveryError.Failed });
  expect(damagedWithError).toContain('dshProfileRepair');
  expect(damagedWithError).toContain('dshRecoveryError_failed');
  expect(damagedWithError).not.toContain('dshRecoveryAction_normal');
  const backup = { safe: false, backupPath: 'private-backup-location' };
  expect(view(backup)).toBe('');
  expect(shouldShowProfileBackupAction(backup)).toBe(true);
  expect(shouldShowProfileBackupAction({ safe: false })).toBe(false);
  const repaired = view({ ...backup, profileRecovery: State.Defaults });
  expect(repaired).toContain('openClawRepairViewBackup');
  expect(repaired).not.toContain(backup.backupPath);
});

describe('EngineFailureOverlay', () => {
  test.each([
    [State.Restored, 'dshProfileRestored'],
    [State.Defaults, 'dshProfileDefaults'],
    [State.BaseConfig, 'dshProfileBaseConfig'],
    [State.BasePlugin, 'dshProfileBasePlugin'],
    [State.BaseBlocked, 'dshProfileBaseBlocked'],
  ] as const)('shows a nonblocking notice for %s and only offers reset for damaged settings', (profileRecovery, key) => {
    snapshot.status = { phase: OpenClawEnginePhase.Running, profileRecovery, version: '1', canRetry: true };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    expect(html).toContain('role="status"');
    expect(html).toContain(key);
    expect(html).not.toContain('role="dialog"');
    expect(html.includes('dshProfileRepair')).toBe(profileRecovery === State.BaseConfig);
    expect(renderToStaticMarkup(React.createElement(EngineFailureOverlay, { suspended: true }))).toBe('');
  });

  test('does not expose private configuration text if base startup also fails', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error, version: '1', profileRecovery: State.BaseConfig, canRetry: true,
      message: 'failed to parse patches C:\\private\\cordis.patch.yml',
    };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    expect(html).toContain('dshProfileBootFailed');
    expect(html).not.toContain('private');
    expect(html).not.toContain('dshProfileBaseTitle');
  });

  test('explains a credential lock failure without displaying a private profile path', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '0.2.2-rc.5',
      message: 'DSH host exited before ready\nError: atomic-write: timed out waiting for the writer lock at C:\\private\\.credentials.yaml.lock',
      canRetry: true,
    };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    expect(html).toContain('dshCredentialLockHint');
    expect(html).toContain('coworkOpenClawQuickRepair');
    expect(html).not.toContain('coworkOpenClawErrorRepairHint');
    expect(html).not.toContain('private');
  });

  test('shows the initial startup cause without requiring a repair attempt', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '2026.8.1',
      message: 'Cannot find package openclaw imported from discord/dist/owner-access.js',
      canRetry: true,
    };

    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));

    expect(html).toContain('role="dialog"');
    expect(html).toContain(snapshot.status.message);
    expect(html).toContain('coworkOpenClawQuickRepair');
  });

  test('does not offer repair while the supervisor is recovering', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Starting,
      version: '2026.8.1',
      message: 'Restarting OpenClaw gateway (attempt 1/5)...',
      canRetry: false,
    };

    expect(renderToStaticMarkup(React.createElement(EngineFailureOverlay))).toBe('');
  });

  test('offers Quick Repair for an unavailable host bundle', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '2026.8.1',
      errorCode: OpenClawEngineErrorCode.RuntimeFilesMissing,
      canRetry: false,
    };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    expect(html).toContain('dshBundleRepairHint');
    expect(html).toContain('coworkOpenClawQuickRepair');
    expect(html).not.toContain('coworkOpenClawRestartGateway');
  });

  test('tells the user to handle the listed legacy data when startup migrations were refused', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '2026.8.1',
      errorCode: OpenClawEngineErrorCode.StartupMigrationRefused,
      message: 'OpenClaw startup migrations did not complete cleanly; refusing to report the gateway ready.\n'
        + '- Legacy channel allowFrom channel/account is unresolved; left in place at credentials/openclaw-weixin-a74391227cd8-im-bot-allowFrom.json',
      canRetry: true,
    };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    expect(html).toContain('openClawStartupMigrationRefusedHint');
    expect(html).toContain('openclaw-weixin-a74391227cd8-im-bot-allowFrom.json');
    expect(html).toContain('coworkOpenClawQuickRepair');
  });

  test.each([
    [OpenClawEngineErrorCode.NetworkResourcesUnavailable, 'dshNetworkBusyHint', 'coworkOpenClawRestartGateway'],
    [OpenClawEngineErrorCode.SessionServiceUnavailable, 'dshSessionUnavailableHint', 'coworkOpenClawRestartGateway'],
  ] as const)('offers targeted recovery for %s', (errorCode, hint, action) => {
    snapshot.status = { phase: OpenClawEnginePhase.Error, version: '', errorCode, canRetry: true };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    expect(html).toContain(hint);
    expect(html).toContain(action);
    expect(html).toContain('coworkOpenClawQuickRepair');
    expect(html).not.toContain('coworkOpenClawAllowLoopback');
  });

  test('offers the loopback firewall rule instead of config repair when local connections are dropped', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '2026.9.23',
      errorCode: OpenClawEngineErrorCode.LoopbackBlocked,
      message: 'Local connection self-test failed (ETIMEDOUT). AI engine startup is paused.',
      canRetry: true,
    };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    expect(html).toContain('coworkOpenClawLoopbackBlockedTitle');
    expect(html).toContain('coworkOpenClawLoopbackBlockedHint');
    expect(html).toContain('ETIMEDOUT');
    expect(html).toContain('coworkOpenClawAllowLoopback');
    expect(html).toContain('coworkOpenClawLoopbackRecheck');
    expect(html).not.toContain('coworkOpenClawQuickRepair');
    expect(html).not.toContain('coworkOpenClawRestartGateway');
  });

  test('shows a stalled config apply as a compact notice that leads with Quick Repair', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Running,
      version: '2026.8.1',
      message: 'OpenClaw gateway is running on loopback:18789.',
      canRetry: false,
      configApplyStalled: { detail: 'config.apply failed: gateway request timeout for config.apply' },
    };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    // Tasks keep running during a stall, so nothing modal covers the app.
    expect(html).not.toContain('role="dialog"');
    expect(html).toContain('coworkOpenClawConfigStalledShort');
    expect(html).not.toContain('coworkOpenClawErrorShort');
    expect(html).toContain('coworkOpenClawQuickRepair');
  });

  test('stays hidden while the gateway runs without a stalled config', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Running,
      version: '2026.8.1',
      message: 'OpenClaw gateway is running on loopback:18789.',
      canRetry: false,
    };
    expect(renderToStaticMarkup(React.createElement(EngineFailureOverlay))).toBe('');
  });

  test('lets an engine failure take precedence over a stalled config', () => {
    snapshot.status = {
      phase: OpenClawEnginePhase.Error,
      version: '2026.8.1',
      message: 'OpenClaw gateway failed to become healthy in time.',
      canRetry: true,
      configApplyStalled: { detail: 'config.apply failed: gateway request timeout for config.apply' },
    };
    const html = renderToStaticMarkup(React.createElement(EngineFailureOverlay));
    expect(html).toContain('role="dialog"');
    expect(html).toContain('coworkOpenClawError');
    expect(html).not.toContain('coworkOpenClawConfigStalledTitle');
    expect(html).toContain('failed to become healthy in time');
  });
});
