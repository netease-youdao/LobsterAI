import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { DSH_PROFILE_DIR_NAME } from '../src/shared/dshEngine/hostConstants';

const fromTest = createRequire(import.meta.url);
const { dsh } = fromTest('../package.json') as { dsh: { version: string } };
const helper = fromTest.resolve(`../scripts/dsh-patches/${dsh.version}/credential-lock.mjs`);
const {
  isLobsterCredentialFile,
  publishCredentialLock,
  recoverCredentialLock,
  canProbeCredentialOwner,
  quarantineWindows,
} = fromTest(helper) as {
  isLobsterCredentialFile: (file: string) => boolean;
  publishCredentialLock: (file: string) => Promise<void>;
  recoverCredentialLock: (file: string, signal?: AbortSignal) => Promise<boolean>;
  canProbeCredentialOwner: (file: string) => boolean;
  quarantineWindows: (file: string, backup: string, expected: { ino: bigint; dev: bigint }, kernel: unknown) => boolean;
};

const filename = '.credentials.yaml';
let root: string;
let home: string;
let doc: string;
let lock: string;

function ageFile(file = lock) {
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(file, old, old);
}

function writeLock(contents = '') {
  fs.writeFileSync(lock, contents, { flag: 'wx', mode: 0o600 });
  ageFile();
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-credential-test-'));
  home = path.join(root, DSH_PROFILE_DIR_NAME);
  fs.mkdirSync(home);
  vi.stubEnv('DSH_HOME', home);
  vi.stubEnv('DSH_AGENTS_HOME', path.join(home, 'agents-home'));
  doc = path.join(home, filename);
  lock = doc + '.lock';
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('embedded DSH credential locks', () => {
  test('scopes recovery to the app-owned credential document', async () => {
    expect(isLobsterCredentialFile(doc)).toBe(true);
    for (const file of [path.join(root, filename), path.join(home, 'package.json'), path.join(home, 'settings.yaml')]) {
      fs.writeFileSync(file + '.lock', '');
      ageFile(file + '.lock');
      expect(await recoverCredentialLock(file)).toBe(false);
      expect(fs.existsSync(file + '.lock')).toBe(true);
    }
    vi.stubEnv('DSH_AGENTS_HOME', undefined);
    expect(isLobsterCredentialFile(doc)).toBe(false);
  });

  test('concurrent contenders can publish exactly one complete owner without overwriting it', async () => {
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => publishCredentialLock(lock)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.code).toBe('EEXIST');
    }
    expect(fs.readdirSync(home)).toEqual([path.basename(lock)]);
    expect(fs.readFileSync(lock, 'utf8')).toBe(process.pid + '\n');
    expect(canProbeCredentialOwner(lock)).toBe(true);
    ageFile();
    expect(await recoverCredentialLock(doc)).toBe(false);
    expect(fs.readFileSync(lock, 'utf8')).toBe(process.pid + '\n');
  });

  test('exit after exclusive creation but before writing the PID cannot strand the official lock', async () => {
    // Stop in the exact crash window, without a timing race with the OS scheduler.
    const child = spawnSync(process.execPath, ['-e', [
      'const fs = require("node:fs/promises");',
      'const original = fs.open;',
      'fs.open = async (...args) => { await original(...args); process.exit(86); };',
      'require("node:module").syncBuiltinESMExports();',
      'require(process.argv[1]).publishCredentialLock(process.argv[2]);',
    ].join('\n'), helper, lock], { timeout: 5000 });
    expect(child.status).toBe(86);
    expect(fs.existsSync(lock)).toBe(false);
    const [candidate] = fs.readdirSync(home);
    expect(candidate.startsWith(path.basename(lock) + '.pending-')).toBe(true);
    expect(fs.statSync(path.join(home, candidate)).size).toBe(0);
    await publishCredentialLock(lock);
    expect(fs.readFileSync(lock, 'utf8')).toBe(process.pid + '\n');
  });

  test('only one repair quarantines the same old file and preserves the credential document', async () => {
    fs.writeFileSync(doc, 'version: 1\n', { mode: 0o600 });
    writeLock();
    const before = fs.statSync(lock, { bigint: true });
    const result = await Promise.all([recoverCredentialLock(doc), recoverCredentialLock(doc)]);
    expect(result.sort()).toEqual([false, true]);
    expect(fs.existsSync(lock)).toBe(false);
    const copies = fs.readdirSync(home).filter(file => file.startsWith(path.basename(lock) + '.recovered-'));
    expect(copies).toHaveLength(1);
    expect(fs.statSync(path.join(home, copies[0]), { bigint: true }).ino).toBe(before.ino);
    expect(fs.readFileSync(doc, 'utf8')).toBe('version: 1\n');
    expect(await recoverCredentialLock(doc)).toBe(false);
  });

  test('unrelated profile writes during startup do not prevent empty lock recovery', async () => {
    writeLock();
    ageFile(home);
    const recovering = recoverCredentialLock(doc);
    const sibling = path.join(home, 'loopback-state.json');
    fs.writeFileSync(sibling, '{}');
    expect(await recovering).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
    expect(fs.readFileSync(sibling, 'utf8')).toBe('{}');
  });

  test('a profile redirected during recovery must not move the original lock', async () => {
    writeLock();
    const recovering = recoverCredentialLock(doc);
    const moved = path.join(root, 'moved');
    fs.renameSync(home, moved);
    fs.symlinkSync(moved, home, 'junction');
    expect(await recovering).toBe(false);
    expect(fs.statSync(lock).size).toBe(0);
    expect(fs.readdirSync(moved)).toEqual([path.basename(lock)]);
  });

  test('never takes an empty lock from a suspended legacy writer, even when old', async () => {
    const child = spawn(process.execPath, ['-e', [
      'const fs = require("node:fs");',
      'const fd = fs.openSync(process.argv[1], "wx", 0o600);',
      'process.stdout.write("open");',
      'process.stdin.on("end", () => { fs.writeSync(fd, String(process.pid) + "\\n"); fs.closeSync(fd); });',
      'process.stdin.resume();',
    ].join('\n'), lock]);
    const exit = once(child, 'exit');
    try {
      await once(child.stdout, 'data');
      ageFile();
      expect(await recoverCredentialLock(doc)).toBe(false);
    } finally {
      child.stdin.end();
      await exit;
    }
    expect(fs.readFileSync(lock, 'utf8')).toBe(child.pid + '\n');
  });

  test('rejects a new empty file, a changed owner, cancellation and nonempty malformed records', async () => {
    fs.writeFileSync(lock, '');
    expect(await recoverCredentialLock(doc)).toBe(false);
    ageFile();
    await expect(recoverCredentialLock(doc, AbortSignal.abort())).rejects.toThrow();
    const recovery = recoverCredentialLock(doc);
    fs.renameSync(lock, lock + '.old');
    writeLock('bad-owner');
    expect(await recovery).toBe(false);
    expect(await recoverCredentialLock(doc)).toBe(false);
    expect(fs.readFileSync(lock, 'utf8')).toBe('bad-owner');
  });

  test('rejects directories and multiple links', async () => {
    fs.mkdirSync(lock);
    ageFile();
    expect(await recoverCredentialLock(doc)).toBe(false);
    expect(canProbeCredentialOwner(lock)).toBe(false);
    fs.rmdirSync(lock);
    writeLock();
    fs.linkSync(lock, lock + '.other');
    expect(await recoverCredentialLock(doc)).toBe(false);
    expect(fs.statSync(lock).nlink).toBe(2);
  });

  test.skipIf(process.platform === 'win32')('does not follow a symlink or mutate a redirected home', async () => {
    const other = path.join(root, 'external');
    fs.writeFileSync(other, '');
    ageFile(other);
    fs.symlinkSync(other, lock);
    expect(await recoverCredentialLock(doc)).toBe(false);
    expect(canProbeCredentialOwner(lock)).toBe(false);
    expect(fs.lstatSync(lock).isSymbolicLink()).toBe(true);
    fs.unlinkSync(lock);
    writeLock();
    const redirected = home + '-external';
    fs.renameSync(home, redirected);
    fs.symlinkSync(redirected, home);
    expect(await recoverCredentialLock(doc)).toBe(false);
    expect(fs.existsSync(lock)).toBe(true);
  });
});

describe('Windows credential lock quarantine', () => {
  const expected = { ino: (123n << 32n) + 456n, dev: 789n };
  const backup = 'C:\\配置目录\\.credentials.yaml.lock.recovered-test';

  function win32(handle = 41, metadata?: (info: Buffer) => void) {
    const api = {
      CreateFileW: vi.fn(() => handle),
      GetFileInformationByHandle: vi.fn((_fd: number, info: Buffer) => {
        info.writeUInt32LE(789, 28);
        info.writeUInt32LE(1, 40);
        info.writeUInt32LE(123, 44);
        info.writeUInt32LE(456, 48);
        metadata?.(info);
        return 1;
      }),
      SetFileInformationByHandle: vi.fn((_fd: number, _kind: number, _target: Buffer, _size: number) => 1),
      CloseHandle: vi.fn(),
    };
    const kernel = { func: (_abi: string, name: keyof typeof api) => api[name] };
    return { api, kernel };
  }

  test('uses an exclusive open and a non-replacing UTF-16 rename on the same handle', () => {
    const { api, kernel } = win32();
    expect(quarantineWindows(lock, backup, expected, kernel)).toBe(true);
    expect(api.CreateFileW).toHaveBeenCalledWith(path.toNamespacedPath(lock), 0x10080, 0, null, 3, 0x200000, 0);
    const [fd, kind, target, size] = api.SetFileInformationByHandle.mock.calls[0];
    expect([fd, kind, size]).toEqual([41, 3, target.length]);
    expect(target.subarray(0, 16)).toEqual(Buffer.alloc(16));
    expect(target.readUInt32LE(16)).toBe(Buffer.byteLength(backup, 'utf16le'));
    expect(target.toString('utf16le', 20, target.length - 2)).toBe(backup);
    expect(api.CloseHandle).toHaveBeenCalledWith(fd);
  });

  test('sharing violations, identity changes, reparse points and active writes preserve the file', () => {
    const denied = win32(-1);
    expect(quarantineWindows(lock, backup, expected, denied.kernel)).toBe(false);
    expect(denied.api.GetFileInformationByHandle).not.toHaveBeenCalled();
    expect(denied.api.CloseHandle).not.toHaveBeenCalled();
    for (const [offset, value] of [[0, 0x400], [0, 0x10], [28, 1], [32, 1], [36, 1], [40, 2], [48, 5]]) {
      const { api, kernel } = win32(41, info => info.writeUInt32LE(value, offset));
      expect(quarantineWindows(lock, backup, expected, kernel)).toBe(false);
      expect(api.SetFileInformationByHandle).not.toHaveBeenCalled();
      expect(api.CloseHandle).toHaveBeenCalledWith(41);
    }
    const collision = win32();
    collision.api.SetFileInformationByHandle.mockReturnValue(0);
    expect(quarantineWindows(lock, backup, expected, collision.kernel)).toBe(false);
    expect(collision.api.CloseHandle).toHaveBeenCalledWith(41);
  });
});
