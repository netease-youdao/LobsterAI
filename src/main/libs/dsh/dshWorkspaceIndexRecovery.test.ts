import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import { findProfileBackupDirectory } from './dshProfileRecovery';
import {
  backupAndQuarantineWorkspaceIndex,
  DSH_AGENT_WORKSPACES_STATE_FILENAME,
  DSH_STORAGES_DIR_NAME,
  DSH_WORKSPACE_STORAGE_FILENAME,
  isSessionControllerUnavailableError,
  isWorkspaceRegistryStorageFailure,
  preserveLegacyWorkspaceStorage,
  WorkspaceIndexQuarantineReason,
} from './dshWorkspaceIndexRecovery';

const tempDirs: string[] = [];

function createTempLayout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-ws-recovery-'));
  tempDirs.push(root);
  const dshHomeDir = path.join(root, 'dsh-profile');
  const profileDir = path.join(dshHomeDir, 'profiles', 'lobsterai');
  fs.mkdirSync(path.join(dshHomeDir, DSH_STORAGES_DIR_NAME), { recursive: true });
  fs.mkdirSync(profileDir, { recursive: true });
  return { root, dshHomeDir, profileDir };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('isWorkspaceRegistryStorageFailure', () => {
  test('matches workspace domain inconsistency, schema failure, and JSON syntax errors', () => {
    expect(isWorkspaceRegistryStorageFailure(
      "workspace (@deepseek-ai/dsh-workspace): Error: workspace domain is inconsistent: path '/tmp' is claimed by both workspace 'a' and workspace 'b'",
    )).toBe(true);
    expect(isWorkspaceRegistryStorageFailure(
      "[dsh-logger][error][workspace-registry] Error: workspace domain is inconsistent: session 's1' is accounted by both workspace 'w1' and workspace 'w2'",
    )).toBe(true);
    expect(isWorkspaceRegistryStorageFailure(
      "workspace (@deepseek-ai/dsh-workspace): DomainError: domain 'workspace': stored record 'a' does not match its schema",
    )).toBe(true);
    expect(isWorkspaceRegistryStorageFailure(
      'workspace (@deepseek-ai/dsh-workspace): SyntaxError: Unexpected end of JSON input',
    )).toBe(true);
  });

  test('ignores unrelated startup warnings or sessionController pending lines', () => {
    expect(isWorkspaceRegistryStorageFailure(
      'session-controller (@deepseek-ai/dsh-api-session-controller): pending (waiting for service: workspaceRegistry)',
    )).toBe(false);
    expect(isWorkspaceRegistryStorageFailure(
      'dsh: warning: 4 entries did not activate',
    )).toBe(false);
    expect(isWorkspaceRegistryStorageFailure('')).toBe(false);
  });
});

describe('isSessionControllerUnavailableError', () => {
  test('detects typert gateway sessionController unavailable errors', () => {
    expect(isSessionControllerUnavailableError(
      new Error('typert gateway: session/selectModel: active Service "sessionController" is unavailable'),
    )).toBe(true);
    expect(isSessionControllerUnavailableError(
      'DshRemoteError: typert gateway: session/create: active Service "sessionController" is unavailable',
    )).toBe(true);
    expect(isSessionControllerUnavailableError(new Error('HTTP 502 Bad Gateway'))).toBe(false);
  });
});

describe('preserveLegacyWorkspaceStorage', () => {
  test('copies pre-v3 indexes byte for byte once, including nonstandard key order', async () => {
    const { dshHomeDir, profileDir } = createTempLayout();
    const dir = path.join(dshHomeDir, DSH_STORAGES_DIR_NAME);
    const workspace = JSON.stringify({ global: {}, unit: { name: 'workspace', version: 2 } }, null, 2) + '\n';
    const schedule = JSON.stringify({ unit: { name: 'schedule', version: 1 } });
    fs.writeFileSync(path.join(dir, 'workspace.json'), workspace);
    fs.writeFileSync(path.join(dir, 'schedule.json'), schedule);
    preserveLegacyWorkspaceStorage(dshHomeDir, profileDir);
    const backup = await findProfileBackupDirectory(profileDir);
    expect(backup).toBeTruthy();
    fs.writeFileSync(path.join(dir, 'workspace.json'), workspace + '\n');
    preserveLegacyWorkspaceStorage(dshHomeDir, profileDir);
    expect(fs.readFileSync(path.join(backup!, 'pre-v3-workspace.json.bak'), 'utf8')).toBe(workspace);
    expect(fs.readFileSync(path.join(backup!, 'pre-v3-schedule.json.bak'), 'utf8')).toBe(schedule);
    expect(fs.readFileSync(path.join(dir, 'workspace.json'), 'utf8')).toBe(workspace + '\n');
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(backup!, 'pre-v3-workspace.json.bak')).mode & 0o777).toBe(0o600);
    }
  });

  test('skips fresh installs, v3, and malformed indexes without interfering with quarantine', async () => {
    const { dshHomeDir, profileDir } = createTempLayout();
    preserveLegacyWorkspaceStorage(dshHomeDir, profileDir);
    const dir = path.join(dshHomeDir, DSH_STORAGES_DIR_NAME);
    fs.writeFileSync(path.join(dir, 'workspace.json'), JSON.stringify({ unit: { name: 'workspace', version: 3 } }, null, 2));
    fs.writeFileSync(path.join(dir, 'schedule.json'), '{');
    preserveLegacyWorkspaceStorage(dshHomeDir, profileDir);
    expect(await findProfileBackupDirectory(profileDir)).toBeUndefined();
    expect(fs.readFileSync(path.join(dir, 'schedule.json'), 'utf8')).toBe('{');
  });

  test('does not follow a redirected storage file', () => {
    const { root, dshHomeDir, profileDir } = createTempLayout();
    const external = path.join(root, 'outside.json');
    fs.writeFileSync(external, '{"unit":{"name":"workspace","version":2}}');
    fs.symlinkSync(external, path.join(dshHomeDir, DSH_STORAGES_DIR_NAME, DSH_WORKSPACE_STORAGE_FILENAME));
    expect(() => preserveLegacyWorkspaceStorage(dshHomeDir, profileDir)).toThrow('Unexpected DSH config file');
    expect(fs.readFileSync(external, 'utf8')).toBe('{"unit":{"name":"workspace","version":2}}');
  });
});

describe('backupAndQuarantineWorkspaceIndex', () => {
  test('moves workspace.json into recovery backups and resets agent workspace cache', async () => {
    const { dshHomeDir, profileDir } = createTempLayout();
    const workspaceFile = path.join(dshHomeDir, DSH_STORAGES_DIR_NAME, DSH_WORKSPACE_STORAGE_FILENAME);
    const agentCacheFile = path.join(dshHomeDir, DSH_AGENT_WORKSPACES_STATE_FILENAME);
    fs.writeFileSync(workspaceFile, '{"broken": true}', 'utf8');
    fs.writeFileSync(agentCacheFile, '["/tmp/a"]\n', 'utf8');

    const result = backupAndQuarantineWorkspaceIndex(dshHomeDir, profileDir);
    expect(result.quarantined).toBe(true);
    expect(result.reason).toBe(WorkspaceIndexQuarantineReason.Quarantined);
    expect(result.backupPath).toBeTruthy();
    expect(fs.existsSync(workspaceFile)).toBe(false);
    expect(fs.existsSync(agentCacheFile)).toBe(false);
    expect(fs.readFileSync(result.backupPath!, 'utf8')).toBe('{"broken": true}');

    const detectedBackupDir = await findProfileBackupDirectory(profileDir);
    expect(detectedBackupDir).toBe(path.dirname(result.backupPath!));
  });

  test('returns missing when workspace.json does not exist', () => {
    const { dshHomeDir, profileDir } = createTempLayout();
    const result = backupAndQuarantineWorkspaceIndex(dshHomeDir, profileDir);
    expect(result).toEqual({
      quarantined: false,
      reason: WorkspaceIndexQuarantineReason.Missing,
    });
  });

  test('refuses to follow a symlinked workspace.json', () => {
    const { root, dshHomeDir, profileDir } = createTempLayout();
    const target = path.join(root, 'outside.json');
    fs.writeFileSync(target, '{"keep": true}', 'utf8');
    fs.symlinkSync(target, path.join(dshHomeDir, DSH_STORAGES_DIR_NAME, DSH_WORKSPACE_STORAGE_FILENAME));

    const result = backupAndQuarantineWorkspaceIndex(dshHomeDir, profileDir);
    expect(result.quarantined).toBe(false);
    expect(result.reason).toBe(WorkspaceIndexQuarantineReason.NotAFile);
    expect(fs.readFileSync(target, 'utf8')).toBe('{"keep": true}');
  });
});
