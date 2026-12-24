import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { DSH_HOST_BUNDLE_NAME } from '../../../shared/dshEngine/hostConstants';
import { RECOVERABLE_PLUGINS, RecoveryError, RecoveryPhase, RestoreReason } from '../../../shared/dshEngine/pluginRecovery';
import type { DshPluginBundleInfo } from './dshTypertClient';
import { FiberPhase } from './pluginHealth';
import { PluginRecovery } from './pluginRecovery';

const change = { name: RECOVERABLE_PLUGINS[0], from: '1.0.0', to: '1.0.1' };
const manifest = 'package.json';
const lock = 'pnpm-lock.yaml';
const patch = 'cordis.patch.yml';
const moduleFile = path.join('node_modules', 'entry.js');
const untouched = [patch, 'work.md', 'session.jsonl', 'secrets'];
let root: string;
let profile: string;
let recovery: PluginRecovery;

async function prepare(candidate: string) {
  for (const name of [manifest, lock, moduleFile]) await fs.writeFile(path.join(candidate, name), change.to);
}
async function verifyContents(version: string) {
  for (const name of [manifest, moduleFile]) {
    expect(await fs.readFile(path.join(profile, name), 'utf8')).toBe(version);
  }
  if (version === change.from) await expect(fs.stat(path.join(profile, lock))).rejects.toMatchObject({ code: 'ENOENT' });
  for (const name of untouched) expect(await fs.readFile(path.join(profile, name), 'utf8')).toBe(name);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'lobsterai-recovery-'));
  profile = path.join(root, 'profiles', 'lobsterai');
  await fs.mkdir(path.join(profile, 'node_modules'), { recursive: true });
  for (const name of [manifest, moduleFile]) await fs.writeFile(path.join(profile, name), change.from);
  for (const name of untouched) await fs.writeFile(path.join(profile, name), name);
  recovery = new PluginRecovery(profile);
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('plugin recovery', () => {
  test('cleanup after failure, rollback and discard preserves linked installation files', async () => {
    const bundle = path.join(root, 'installation');
    const link = path.join(profile, 'node_modules', DSH_HOST_BUNDLE_NAME);
    await fs.mkdir(bundle);
    await fs.writeFile(path.join(bundle, manifest), 'installed');
    await fs.mkdir(path.dirname(link), { recursive: true });
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await fs.symlink(bundle, link, linkType);
    await expect(recovery.stage(change, async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    await recovery.stage(change, async (candidate, scratch) => {
      await fs.symlink(bundle, scratch, linkType);
      await prepare(candidate);
    });
    await recovery.beforeBoot();
    expect(await recovery.recoverFailure()).toBe(true);
    await recovery.stage(change, prepare);
    await recovery.discard();
    expect(await fs.readFile(path.join(link, manifest), 'utf8')).toBe('installed');
    expect(await fs.readdir(recovery.root)).toEqual([]);
  });

  test('stages only installation files and restores a missing lockfile offline', async () => {
    await recovery.stage(change, async candidate => {
      expect((await fs.readdir(candidate)).sort()).toEqual(['node_modules', manifest]);
      await prepare(candidate);
    });
    expect((await recovery.status()).phase).toBe(RecoveryPhase.Pending);
    await verifyContents(change.from);
    await recovery.beforeBoot();
    await verifyContents(change.to);
    await recovery.commit(() => true);
    const appliedStatus = await recovery.status();
    expect(appliedStatus.phase).toBe(RecoveryPhase.Applied);
    expect(appliedStatus.id).toBeTruthy();
    expect(appliedStatus.canRestore).toBeUndefined();
    expect(await recovery.canRestore()).toBe(true);
    await recovery.beforeBoot(true);
    expect(await recovery.status()).toMatchObject({
      id: appliedStatus.id,
      phase: RecoveryPhase.Restored,
      restoreReason: RestoreReason.Manual,
    });
    await verifyContents(change.from);
  });

  test('recovers on a cold start after the Host died during verification', async () => {
    await recovery.stage(change, prepare);
    await recovery.beforeBoot();
    await expect(recovery.commit(() => false)).rejects.toThrow(/exited/);
    const next = new PluginRecovery(profile);
    await next.beforeBoot();
    await next.beforeBoot();
    expect(await next.status()).toMatchObject({
      phase: RecoveryPhase.Restored,
      restoreReason: RestoreReason.Auto,
    });
    await verifyContents(change.from);
  });

  test('checks actual plugin health, rolls back a failed fiber and consumes the recovery once', async () => {
    await recovery.stage(change, prepare);
    await recovery.beforeBoot();
    const row = { entryId: 'plugin:test', moduleName: change.name, rowId: 'test' };
    const target = { ...change, version: change.to, installed: true, enabled: true, rows: [row] } as DshPluginBundleInfo;
    const client = {
      listPluginBundles: vi.fn().mockResolvedValue([target]),
      listPluginInventory: vi.fn()
        .mockResolvedValueOnce({ entries: [{ ...row, fiberPhase: FiberPhase.Loading }] })
        .mockResolvedValueOnce({ entries: [{ ...row, fiberPhase: FiberPhase.Active }] })
        .mockResolvedValueOnce({ entries: [{ ...row, fiberPhase: FiberPhase.Failed }] }),
    };
    await recovery.verify(client);
    await expect(recovery.verify(client)).rejects.toThrow(/startup check/);
    expect(await recovery.recoverFailure()).toBe(true);
    expect(await recovery.recoverFailure()).toBe(false);
    await verifyContents(change.from);
  });

  test('refuses to overwrite user changes before applying or restoring', async () => {
    await recovery.stage(change, prepare);
    await fs.writeFile(path.join(profile, patch), 'custom-patch');
    await recovery.beforeBoot();
    expect((await recovery.status()).phase).toBe(RecoveryPhase.Stale);
    await recovery.discard();
    await recovery.stage(change, prepare);
    await recovery.beforeBoot();
    await recovery.commit(() => true);
    await fs.writeFile(path.join(profile, moduleFile), 'custom-module');
    expect(await recovery.canRestore()).toBe(false);
    const appliedWithBackup = await recovery.status();
    await fs.rm(path.join(recovery.root, appliedWithBackup.id!, 'old'), { recursive: true, force: true });
    expect((await recovery.status()).canRestore).toBe(false);
    await recovery.beforeBoot(true);
    expect((await recovery.status()).phase).toBe(RecoveryPhase.Applied);
    expect(await fs.readFile(path.join(profile, moduleFile), 'utf8')).toBe('custom-module');
    expect(await fs.readFile(path.join(profile, patch), 'utf8')).toBe('custom-patch');
  });

  test('keeps the profile intact if preparation fails or base mode is requested', async () => {
    await expect(recovery.stage(change, async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    await expect(recovery.stage({ ...change, name: 'other' }, prepare)).rejects.toThrow('Unsupported');
    await recovery.stage(change, prepare);
    await expect(recovery.stage(change, prepare)).rejects.toThrow('pending');
    await recovery.setSafe(true);
    expect(await new PluginRecovery(profile).beforeBoot()).toBe(true);
    await recovery.discard();
    await recovery.setSafe(false);
    expect(await recovery.beforeBoot()).toBe(false);
    await verifyContents(change.from);
  });

  test('blocks overlapping writers and does not follow invalid backup metadata', async () => {
    await recovery.exclusive(async () => {
      const writer = vi.fn();
      await expect(recovery.exclusive(writer)).rejects.toThrow('busy');
      await expect(new PluginRecovery(profile).exclusive(writer)).rejects.toMatchObject({ code: 'EEXIST' });
      expect(writer).not.toHaveBeenCalled();
    });
    await recovery.stage(change, prepare);
    const journal = path.join(recovery.root, 'change.json');
    const data = JSON.parse(await fs.readFile(journal, 'utf8'));
    await fs.writeFile(journal, JSON.stringify({ ...data, id: '../lobsterai' }));
    await expect(recovery.discard()).rejects.toThrow('Invalid');
    expect((await recovery.status()).error).toBe(RecoveryError.Failed);
    await recovery.setSafe(true);
    expect(await recovery.beforeBoot()).toBe(true);
    await verifyContents(change.from);
  });
});
