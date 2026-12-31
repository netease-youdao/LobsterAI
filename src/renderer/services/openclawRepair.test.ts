import { afterEach, expect, test, vi } from 'vitest';

import { DshProfileRecoveryState } from '../../shared/dshEngine/pluginRecovery';
import { OpenClawEngineErrorCode, OpenClawEnginePhase, OpenClawGatewayRepairErrorCode, OpenClawLoopbackRepairOutcome } from '../../shared/openclawEngine/constants';
import { OpenClawRepairStage } from '../../shared/openclawEngine/repair';
import { i18nService } from './i18n';
import {
  credentialStartupHintKey,
  resolveOpenClawLoopbackRepairMessage,
  resolveOpenClawRepairError,
  resolveOpenClawRepairHistoryWarning,
} from './openclawRepair';

afterEach(() => vi.restoreAllMocks());

test.each([
  [OpenClawEngineErrorCode.HostBundlePathMismatch, 'dshHostRepairFailed'],
  [OpenClawEngineErrorCode.HostPluginImportFailed, 'dshHostRepairFailed'],
  [OpenClawEngineErrorCode.HostOpsUnavailable, 'dshHostRepairFailed'],
  [OpenClawEngineErrorCode.RuntimeFilesMissing, 'dshBundleRepairFailed'],
] as const)('uses the appropriate repair hint for %s', (errorCode, hint) => {
  vi.spyOn(i18nService, 't').mockImplementation(key => key);
  expect(resolveOpenClawRepairError({
    success: false, status: { version: '1', phase: OpenClawEnginePhase.Error, errorCode, canRetry: true },
  })).toBe(hint);
});

test('a failed repair distinguishes base mode from a stopped engine and prioritizes the idle and credential checks', () => {
  vi.spyOn(i18nService, 't').mockImplementation(key => key);
  const result = { success: false, status: {
    version: '1', profileRecovery: DshProfileRecoveryState.BasePlugin, phase: OpenClawEnginePhase.Running, canRetry: true,
  } };
  expect(resolveOpenClawRepairError(result)).toBe('dshProfileStillLimited');
  expect(resolveOpenClawRepairError({ ...result, errorCode: OpenClawGatewayRepairErrorCode.Busy })).toBe('openClawRepairBusyError');
  const failed = { ...result, status: { ...result.status, phase: OpenClawEnginePhase.Error } };
  expect(resolveOpenClawRepairError(failed)).toBe('dshProfileBootFailed');
  expect(resolveOpenClawRepairError({ ...failed, error: 'EPERM: cannot open C:\\private\\.credentials.yaml' })).toBe('dshCredentialAccessHint');
});

test.each([
  ['atomic-write: timed out waiting for the writer lock at /test/.credentials.yaml.lock', 'dshCredentialLockHint'],
  ['credentials-local: /test/.credentials.yaml is readable beyond its owner (mode 644)', 'dshCredentialAccessHint'],
  ['EPERM: operation not permitted, open C:\\test\\.credentials.yaml.lock', 'dshCredentialAccessHint'],
  ['DSH credential lock publication failed: EPERM (Win32 5)', 'dshCredentialAccessHint'],
  ['credentials-local: invalid document at /test/.credentials.yaml: BAD_INDENT', 'dshCredentialInvalidHint'],
  ['client-connection: browser-session credential record has an invalid secret', 'dshCredentialInvalidHint'],
  ['host-authentication-token: browser-session credential record has an invalid secret', 'dshCredentialInvalidHint'],
  ['Token device credential record host-authentication-token/device-credentials-abc has an unsupported format.', 'dshCredentialInvalidHint'],
])('identifies the same credential failure during startup and repair (%s)', (error, hint) => {
  vi.spyOn(i18nService, 't').mockImplementation(key => key);
  expect(credentialStartupHintKey(error)).toBe(hint);
  expect(resolveOpenClawRepairError({ success: false, error })).toBe(hint);
});

test('does not attribute unrelated writer locks or a slow launch to credentials', () => {
  expect(credentialStartupHintKey('atomic-write: timed out waiting for the writer lock at /test/package.json.lock')).toBeUndefined();
  expect(credentialStartupHintKey('DSH host boot timed out after 90000ms.')).toBeUndefined();
  expect(credentialStartupHintKey('stage=tree-pending packages=@deepseek-ai/dsh-client-connection')).toBeUndefined();
  expect(credentialStartupHintKey('credentials-local: migrated /tmp/.credentials.yaml to the version 1 layout')).toBeUndefined();
  expect(credentialStartupHintKey('credentials-local: ignoring unknown top-level keys in /tmp/.credentials.yaml')).toBeUndefined();
  expect(credentialStartupHintKey('atomic-write: timed out waiting for the writer lock at /test/.credentials.yaml.lock.other')).toBeUndefined();
});

test('shows the failure stage, source and diagnostic location without implying a complete backup', () => {
  vi.spyOn(i18nService, 't').mockImplementation(key => `${key}${key.endsWith('Path') ? ' {path}' : ''}`);
  const result = { success: false, failedStage: OpenClawRepairStage.Snapshot,
    errorCode: OpenClawGatewayRepairErrorCode.SnapshotFailed, error: 'EPERM', failurePath: 'source.sqlite', backupPath: 'partial-backup' };
  expect(resolveOpenClawRepairError(result)).toBe([
    'openClawRepairSnapshotFailed', 'EPERM', 'openClawRepairFailurePath source.sqlite', 'openClawRepairFilesPath partial-backup',
  ].join('\n'));
  expect(resolveOpenClawRepairError(result, false)).not.toContain('partial-backup');
});

test('older repair responses retain their actual error', () => {
  expect(resolveOpenClawRepairError({ success: false, error: 'Existing repair error' })).toBe('Existing repair error');
});

test('history isolation is visible even when the gateway starts, without warning on ordinary repairs', () => {
  vi.spyOn(i18nService, 't').mockImplementation(key => `${key} {count}`);
  expect(resolveOpenClawRepairHistoryWarning({ success: true, quarantinedSessionStoreCount: 2 }))
    .toBe('openClawRepairHistoryQuarantined 2');
  expect(resolveOpenClawRepairHistoryWarning({ success: true })).toBeUndefined();
  expect(resolveOpenClawRepairError({ success: false, quarantinedSessionStoreCount: 1 }))
    .toContain('openClawRepairHistoryQuarantined 1');
});

test('lock recovery failures state that backup and later repairs have not run', () => {
  vi.spyOn(i18nService, 't').mockImplementation(key => key);
  expect(resolveOpenClawRepairError({ success: false, failedStage: OpenClawRepairStage.LockRecovery,
    error: 'Owner identity unavailable' })).toContain('openClawRepairLockRecoveryFailed');
});

test('explains each loopback repair outcome and hands failures the administrator command', () => {
  vi.spyOn(i18nService, 't').mockImplementation(key => key);
  expect(resolveOpenClawLoopbackRepairMessage({ outcome: OpenClawLoopbackRepairOutcome.Repaired })).toBeUndefined();
  expect(resolveOpenClawLoopbackRepairMessage({ outcome: OpenClawLoopbackRepairOutcome.Cancelled }))
    .toBe('coworkOpenClawAllowLoopbackCancelled');
  expect(resolveOpenClawLoopbackRepairMessage({ outcome: OpenClawLoopbackRepairOutcome.StillBlocked, detail: 'ETIMEDOUT' }))
    .toBe('coworkOpenClawAllowLoopbackStillBlocked');
  expect(resolveOpenClawLoopbackRepairMessage({
    outcome: OpenClawLoopbackRepairOutcome.Failed,
    detail: 'exit 1',
    manualCommand: 'netsh advfirewall firewall add rule name="LobsterAI loopback"',
  })).toBe([
    'coworkOpenClawAllowLoopbackFailed',
    'exit 1',
    'coworkOpenClawAllowLoopbackManual',
    'netsh advfirewall firewall add rule name="LobsterAI loopback"',
  ].join('\n'));
  expect(resolveOpenClawLoopbackRepairMessage({ outcome: OpenClawLoopbackRepairOutcome.Unsupported }))
    .toBe('coworkOpenClawAllowLoopbackFailed');
});
