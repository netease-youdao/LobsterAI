import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { DshProfileRecoveryState as State } from '../../../shared/dshEngine/pluginRecovery';
import { ProfileFile, writeProfileFile } from './dshProfileFiles';
import { DshProfileRecovery, ExtensionBootDiagnostics } from './dshProfileRecovery';

let home: string;
let profile: string;
let patch: string;
let common: string;
let manifest: string;
let archive: string;
let snapshot: string;

const custom = '# keep formatting\n- id: example\n  disabled: !!js "false"\n';
const installed = '{"dependencies":{"my-plugin":"1"},"dsh":{"profile":{"bundles":["my-plugin"]}}}\n';
const recovery = (version = '1') => new DshProfileRecovery(profile, version);
function promote() {
  const boot = recovery();
  boot.capture();
  boot.commit();
}
function backups() {
  return fs.readdirSync(archive).filter(name => name.endsWith('.bak')).map(name => fs.readFileSync(path.join(archive, name)));
}
function blockPatchReplacement() {
  const realRename = fs.renameSync;
  return vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === patch) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' });
    realRename(from, to);
  });
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-配置 恢复-'));
  profile = path.join(home, 'profiles', 'lobsterai');
  fs.mkdirSync(profile, { recursive: true });
  patch = path.join(profile, ProfileFile.Patch);
  common = path.join(home, ProfileFile.Patch);
  manifest = path.join(profile, ProfileFile.Manifest);
  archive = path.join(profile, '.lobsterai-recovery');
  snapshot = path.join(archive, 'last-good.json');
  fs.writeFileSync(manifest, installed);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('DSH profile startup recovery', () => {
  test('leaves absent files absent and respects intentional removal of a working layer', async () => {
    expect(await recovery().prepare()).toBeUndefined();
    fs.writeFileSync(patch, custom);
    expect(await recovery().prepare()).toBeUndefined();
    promote();
    fs.unlinkSync(patch);
    expect(await recovery().prepare(true)).toBeUndefined();
    expect(fs.existsSync(patch)).toBe(false);
    expect(fs.readFileSync(manifest, 'utf8')).toBe(installed);
    expect(backups()).toHaveLength(0);
  });

  test.each([0, 3, 4096])('quarantines %i empty or zero-filled bytes exactly once without a snapshot', async size => {
    const bytes = Buffer.alloc(size);
    fs.writeFileSync(patch, bytes);
    expect(await recovery().prepare()).toBe(State.Defaults);
    expect(fs.existsSync(patch)).toBe(false);
    expect(await recovery().prepare()).toBeUndefined();
    expect(backups()).toEqual([bytes]);
    expect(fs.readFileSync(manifest, 'utf8')).toBe(installed);
    expect(fs.existsSync(manifest + '.lock')).toBe(false);
    expect(fs.existsSync(common + '.lock')).toBe(false);
  });

  test('recovers only broken files from a stable healthy configuration, including optional bundles', async () => {
    const secretFile = path.join(home, '.credentials.yaml');
    fs.writeFileSync(secretFile, 'private-test-data');
    fs.writeFileSync(patch, custom);
    fs.writeFileSync(common, '[]\n');
    const untouched = fs.statSync(common, { bigint: true });
    promote();
    const original = fs.readFileSync(snapshot, 'utf8');
    expect(original).not.toContain('private-test-data');
    fs.writeFileSync(patch, Buffer.alloc(3));
    fs.writeFileSync(manifest, '{"dependencies":');
    expect(await recovery().prepare()).toBe(State.Restored);
    expect(fs.readFileSync(patch, 'utf8')).toBe(custom);
    expect(fs.readFileSync(manifest, 'utf8')).toBe(installed);
    expect(fs.statSync(common, { bigint: true }).mtimeNs).toBe(untouched.mtimeNs);
    expect(fs.readFileSync(secretFile, 'utf8')).toBe('private-test-data');
    expect(backups()).toEqual(expect.arrayContaining([Buffer.alloc(3), Buffer.from('{"dependencies":')]));
    expect(fs.readFileSync(snapshot, 'utf8')).toBe(original);
  });

  test('reuses the exact original when Windows blocks snapshot replacement until a later boot', async () => {
    fs.writeFileSync(patch, custom);
    promote();
    const damaged = Buffer.from([0, 0xff, 0x23, 0x0a]);
    fs.writeFileSync(patch, damaged);
    const rename = blockPatchReplacement();
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await recovery().prepare()).toBe(State.BaseBlocked);
      expect(fs.readFileSync(patch)).toEqual(damaged);
      expect(backups()).toEqual([damaged]);
    }
    rename.mockRestore();
    expect(await recovery().prepare()).toBe(State.Restored);
    expect(fs.readFileSync(patch, 'utf8')).toBe(custom);
    expect(await recovery().prepare()).toBeUndefined();
    expect(backups()).toEqual([damaged]);
  });

  test('does not trust or overwrite an altered backup and distinguishes a later edit', async () => {
    fs.writeFileSync(patch, custom);
    promote();
    const original = Buffer.alloc(3);
    fs.writeFileSync(patch, original);
    const rename = blockPatchReplacement();
    expect(await recovery().prepare()).toBe(State.BaseBlocked);
    rename.mockRestore();
    const backup = path.join(archive, fs.readdirSync(archive).find(name => name.endsWith('.bak'))!);
    const altered = Buffer.from('external data');
    fs.writeFileSync(backup, altered);
    expect(await recovery().prepare()).toBe(State.BaseBlocked);
    expect(fs.readFileSync(patch)).toEqual(original);
    expect(backups()).toEqual([altered]);
    const later = Buffer.from([0, 1, 2]);
    fs.writeFileSync(patch, later);
    expect(await recovery().prepare()).toBe(State.Restored);
    expect(fs.readFileSync(patch, 'utf8')).toBe(custom);
    expect(backups()).toEqual(expect.arrayContaining([altered, later]));
  });

  test('a failed boot and a concurrent edit during boot cannot replace the last good copy', async () => {
    fs.writeFileSync(patch, custom);
    promote();
    const saved = fs.readFileSync(snapshot);
    fs.writeFileSync(patch, '- id: new\n');
    const boot = recovery();
    boot.capture();
    expect(fs.readFileSync(snapshot)).toEqual(saved);
    fs.writeFileSync(patch, '- id: edited\n');
    boot.commit();
    expect(fs.readFileSync(snapshot)).toEqual(saved);
  });

  test.each(['- id: [oops', '# a comment\n', 'bad: shape', '- 4', '- insert: 42', '- id: !!unknown x', 'a\0b'])(
    'keeps nonempty invalid overrides in place until explicit repair (%s)', async contents => {
      fs.writeFileSync(common, contents);
      expect(await recovery().prepare()).toBe(State.BaseConfig);
      expect(fs.readFileSync(common, 'utf8')).toBe(contents);
      expect(fs.existsSync(archive)).toBe(false);
      expect(await recovery().prepare(true)).toBe(State.Defaults);
      expect(backups()).toEqual([Buffer.from(contents)]);
      expect(fs.existsSync(common)).toBe(false);
    },
  );

  test.each(['not JSON', '[]', '{"dsh":{"profile":{"bundles":false}}}', '{"dependencies":{"custom":1}}'])(
    'does not normalize a malformed manifest into an empty plugin list (%s)', async contents => {
      fs.writeFileSync(manifest, contents);
      expect(await recovery().prepare()).toBe(State.BaseConfig);
      expect(fs.readFileSync(manifest, 'utf8')).toBe(contents);
    },
  );

  test('does not snapshot or rewrite large overrides that are left to the runtime parser', async () => {
    const contents = '# ' + 'x'.repeat(160 * 1024) + '\n[]\n';
    fs.writeFileSync(patch, contents);
    const boot = recovery();
    expect(await boot.prepare(true)).toBeUndefined();
    boot.capture();
    expect(boot.hasOverrides()).toBe(true);
    boot.commit();
    expect(fs.existsSync(archive)).toBe(false);
    expect(fs.readFileSync(patch, 'utf8')).toBe(contents);
  });

  test('does not restore stale, corrupted, cross-version, or incompatible snapshots', async () => {
    fs.writeFileSync(patch, custom);
    promote();
    const saved = fs.readFileSync(snapshot, 'utf8');
    fs.writeFileSync(patch, '- id: [broken');
    expect(await recovery('2').prepare()).toBe(State.BaseConfig);
    fs.writeFileSync(common, '[]');
    expect(await recovery().prepare()).toBe(State.BaseConfig);
    fs.unlinkSync(common);
    fs.writeFileSync(snapshot, saved.replace('example', 'altered'));
    expect(await recovery().prepare()).toBe(State.BaseConfig);
    fs.writeFileSync(snapshot, '{');
    expect(await recovery().prepare()).toBe(State.BaseConfig);
    expect(fs.readFileSync(patch, 'utf8')).toBe('- id: [broken');
  });

  test('does not modify the profile when a writer publishes changes or startup is cancelled', async () => {
    fs.writeFileSync(patch, Buffer.alloc(3));
    const check = recovery().prepare();
    fs.writeFileSync(patch, custom);
    expect(await check).toBe(State.BaseBlocked);
    expect(fs.readFileSync(patch, 'utf8')).toBe(custom);
    fs.writeFileSync(patch, Buffer.alloc(3));
    expect(await recovery().prepare(true, () => true)).toBe(State.BaseBlocked);
    expect(fs.readFileSync(patch)).toEqual(Buffer.alloc(3));
    expect(fs.existsSync(archive)).toBe(false);
  });

  test.each(['', 'unknown', process.pid + '\n'])('leaves uncertain or live DSH locks untouched (%s)', async record => {
    fs.writeFileSync(patch, Buffer.alloc(3));
    fs.writeFileSync(common + '.lock', record);
    expect(await recovery().prepare(true)).toBe(State.BaseBlocked);
    expect(fs.readFileSync(common + '.lock', 'utf8')).toBe(record);
    expect(fs.existsSync(manifest + '.lock')).toBe(false);
    expect(fs.readFileSync(patch)).toEqual(Buffer.alloc(3));
  });

  test('reclaims a lock only after checking the same exited process under the DSH takeover claim', async () => {
    fs.writeFileSync(patch, Buffer.alloc(3));
    fs.writeFileSync(manifest + '.lock', '123456789\n');
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'ESRCH' }); });
    expect(await recovery().prepare()).toBe(State.Defaults);
    expect(kill).toHaveBeenCalledTimes(2);
    expect(kill).toHaveBeenCalledWith(123456789, 0);
    expect(fs.readdirSync(profile).filter(name => name.includes('.lock'))).toEqual([]);
  });

  test('does not touch another file via a hardlink, or use a redirected backup directory', async () => {
    const other = path.join(home, 'other');
    fs.writeFileSync(other, Buffer.alloc(3));
    fs.linkSync(other, patch);
    expect(await recovery().prepare(true)).toBe(State.BaseBlocked);
    expect(() => writeProfileFile(patch, custom)).toThrow();
    fs.unlinkSync(patch);
    fs.writeFileSync(patch, Buffer.alloc(3));
    const outside = path.join(home, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, archive, process.platform === 'win32' ? 'junction' : 'dir');
    expect(await recovery().prepare(true)).toBe(State.BaseBlocked);
    expect(fs.readFileSync(other)).toEqual(Buffer.alloc(3));
    expect(fs.readFileSync(patch)).toEqual(Buffer.alloc(3));
    expect(fs.readdirSync(outside)).toEqual([]);
    fs.unlinkSync(archive);
  });
});

describe('atomic profile writes', () => {
  test('a failed flush keeps the original file, cleans the temporary file and skips identical rewrites', () => {
    const flush = vi.spyOn(fs, 'fsyncSync').mockImplementation(() => { throw new Error('disk error'); });
    writeProfileFile(manifest, installed);
    expect(flush).not.toHaveBeenCalled();
    expect(() => writeProfileFile(manifest, '{}')).toThrow('disk error');
    expect(fs.readFileSync(manifest, 'utf8')).toBe(installed);
    expect(fs.readdirSync(profile)).toEqual([ProfileFile.Manifest]);
  });

  test('preserves an edit made while flushing a replacement', () => {
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => fs.writeFileSync(manifest, '{"concurrent":true}'));
    expect(() => writeProfileFile(manifest, '{}')).toThrow(/changed/);
    expect(fs.readFileSync(manifest, 'utf8')).toBe('{"concurrent":true}');
    expect(fs.readdirSync(profile)).toEqual([ProfileFile.Manifest]);
  });
});

describe('extension startup evidence', () => {
  test('keeps only the first managed dependency and plugin identifiers without triggering base mode', () => {
    const diagnostics = new ExtensionBootDiagnostics();
    const missing = "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@deepseek-ai/dsh-tools' imported from ";
    diagnostics.observe(missing + '/private/third-party/plugins/other.mjs');
    diagnostics.observe(missing + '/private/managed-bundles/lobsterai-channels/plugins/channels-service.mjs');
    expect(diagnostics.hostImportFailure).toBeUndefined();
    diagnostics.observe(missing + '/private/managed-bundles/lobsterai-host/plugins/tool-disclosure.mjs?token=secret');
    diagnostics.observe(missing + '/private/node_modules/@lobsterai/dsh-bundle/plugins/ops-rpc.mjs');
    expect(diagnostics.hostImportFailure).toEqual({ dependency: '@deepseek-ai/dsh-tools', plugin: 'tool-disclosure.mjs' });
    expect(diagnostics.canFallback).toBe(false);
  });

  test('a listener resource failure takes precedence over plugin activation errors', () => {
    const diagnostics = new ExtensionBootDiagnostics();
    diagnostics.observe('dsh: startup failed: 2 required plugins did not activate');
    diagnostics.observe('Error: listen ENOBUFS: no buffer space available 127.0.0.1');
    expect(diagnostics.canFallback).toBe(false);
  });

  test('recognizes a required plugin failure before stderr truncation and honors higher priority causes', () => {
    const diagnostics = new ExtensionBootDiagnostics();
    diagnostics.observe('warning: extension reported an error');
    expect(diagnostics.canFallback).toBe(false);
    diagnostics.observe('dsh: startup failed: 2 required plugins did not activate');
    diagnostics.observe('x'.repeat(4096));
    expect(diagnostics.canFallback).toBe(true);
    diagnostics.observe('credentials-local: failed to load .credentials.yaml');
    expect(diagnostics.canFallback).toBe(false);
  });
  test('matches the user patch path in the actual error and ignores the JavaScript source excerpt', () => {
    const diagnostics = new ExtensionBootDiagnostics();
    diagnostics.observe('throw new Error("failed to parse patches")');
    expect(diagnostics.canFallback).toBe(false);
    diagnostics.observe('Error: dsh: failed to parse patches C:\\profiles\\lobsterai\\cordis.patch.yml: YAMLParseError');
    expect(diagnostics.canFallback).toBe(true);
    diagnostics.observe('EADDRINUSE');
    expect(diagnostics.canFallback).toBe(false);
  });
});
