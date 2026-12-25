import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { identityDirectory, loadRemoteIdentity, remoteIdentityRoot } from '../src/main/remote/installationIdentity';

const scripts = path.resolve('scripts/support/remote-identity');
const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
const cipher = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value),
  decryptString: (bytes: Buffer) => bytes.toString(),
};

function runPowerShellCleanup(appData: string) {
  return spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(scripts, 'after-profile-removal.ps1'), '-AppData', appData]);
}

test('only runs the Windows cleanup after an explicit data purge, outside upgrades', () => {
  const installer = fs.readFileSync('scripts/nsis-installer.nsh', 'utf8');
  const hook = fs.readFileSync('scripts/nsis-uninstall-remote-identity.nsh', 'utf8');
  expect(installer).toMatch(/!macro customUnInstall\s+!insertmacro LobsterCleanRemovedProfileIdentity/);
  expect(hook).toContain('${IfNot} ${isUpdated}');
  expect(hook).toContain('${AndIf} $isDeleteAppData == "1"');
  expect(hook).toContain('SetShellVarContext current');
  expect(hook).toContain('!insertmacro LobsterExecHiddenExitCode');
});

test.for([
  { name: 'macOS', enabled: process.platform === 'darwin' },
  { name: 'PowerShell', enabled: process.platform === 'win32' || !spawnSync(shell, ['-Version']).error },
])('$name removes only the deleted profile and allows a fresh identity', ({ name, enabled }, context) => {
  context.skip(!enabled);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'identity cleanup-')));
  try {
    const appData = path.join(home, 'Library', 'Application Support');
    const profile = path.join(appData, 'LobsterAI');
    const other = path.join(appData, 'other');
    fs.mkdirSync(profile, { recursive: true });
    fs.mkdirSync(other);
    const roots = [appData, remoteIdentityRoot(appData, randomUUID())];
    // A redirected restore namespace must never cause deletion outside this app's roots.
    const redirected = path.join(home, 'redirected');
    const outside = loadRemoteIdentity(redirected, profile, cipher);
    fs.mkdirSync(path.join(appData, 'LobsterAI-remote-restores'), { recursive: true });
    fs.symlinkSync(redirected, remoteIdentityRoot(appData, randomUUID()), 'junction');
    const original = roots.map(root => loadRemoteIdentity(root, profile, cipher));
    const retained = roots.map(root => loadRemoteIdentity(root, other, cipher));
    const cleanup = () => name === 'PowerShell'
      ? runPowerShellCleanup(appData)
      : spawnSync('/bin/sh', [path.join(scripts, 'after-profile-removal.sh'), '--delete-app-data'], { env: { ...process.env, HOME: home } });

    expect(cleanup().status).toBe(1);
    expect(roots.map(root => loadRemoteIdentity(root, profile, cipher, false))).toEqual(original);
    fs.rmdirSync(profile);
    expect(cleanup().status).toBe(0);
    expect(cleanup().status).toBe(0);
    expect(roots.map(root => loadRemoteIdentity(root, other, cipher, false))).toEqual(retained);
    fs.mkdirSync(profile);
    expect(loadRemoteIdentity(redirected, profile, cipher, false)).toEqual(outside);
    for (const [i, root] of roots.entries()) {
      expect(() => loadRemoteIdentity(root, profile, cipher, false)).toThrow();
      expect(loadRemoteIdentity(root, profile, cipher).deviceKey).not.toBe(original[i].deviceKey);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test.runIf(process.platform === 'win32')('PowerShell verifies long paths before and after removing identity data', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'identity long-')));
  try {
    const appData = path.join(home, '用户 资料'.repeat(23), 'Application Support '.repeat(6).trim());
    const profile = path.join(appData, 'LobsterAI');
    const other = path.join(appData, 'other');
    fs.mkdirSync(profile, { recursive: true });
    fs.mkdirSync(other);
    expect(profile.length).toBeGreaterThan(260);
    const restored = remoteIdentityRoot(appData, randomUUID());
    const roots = [appData, restored];
    const targets = roots.map(root => identityDirectory(root, profile));
    const retained = roots.map(root => loadRemoteIdentity(root, other, cipher));
    for (const root of roots) loadRemoteIdentity(root, profile, cipher);
    const nested = path.join(targets[1], 'security-v1');
    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(nested, 'journal'), 'fixture');
    expect(runPowerShellCleanup(appData).status).toBe(1);
    expect(targets.every(target => fs.existsSync(target))).toBe(true);
    fs.rmdirSync(profile);

    const redirected = path.join(home, 'outside');
    fs.mkdirSync(redirected);
    const marker = path.join(redirected, 'keep');
    fs.writeFileSync(marker, 'untouched');
    const junction = path.join(nested, 'redirect');
    fs.symlinkSync(redirected, junction, 'junction');
    expect(runPowerShellCleanup(appData).status).toBe(1);
    expect(fs.readFileSync(marker, 'utf8')).toBe('untouched');
    fs.unlinkSync(junction);
    expect(runPowerShellCleanup(appData).status).toBe(0);
    for (const target of targets) expect(fs.existsSync(target)).toBe(false);
    expect(roots.map(root => loadRemoteIdentity(root, other, cipher, false))).toEqual(retained);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
