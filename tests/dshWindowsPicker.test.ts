import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const { removeStoppedTestHome, removeTree } = require('../scripts/dsh-remove-tree.cjs');
const patch = require(`../scripts/dsh-patches/${dsh.version}/42-win32-picker-cancel.cjs`);
const windows = 'win32';
const busy = Object.assign(new Error('directory in use'), { code: 'EBUSY', syscall: 'rmdir' });

afterEach(() => { vi.restoreAllMocks(); });

test('two cancellations and close retries share one lazy prototype, even under concurrent use', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-picker-binding-'));
  const file = path.join(root, 'node_modules/@deepseek-ai/dsh-host-directory-picker-native/lib/index.js');
  const driver = `
    async function closeThreadWindows(threadId) {
      const protoEnumProc = koffi.proto("int __stdcall DshEnumThreadWndProc(void *hwnd, intptr lparam)");
      return { threadId, protoEnumProc };
    }
    closeThreadWindows
  `;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const drift of [driver.repeat(2), driver.replace('DshEnumThreadWndProc', 'Changed')]) {
      fs.writeFileSync(file, drift);
      expect(() => patch.apply(root)).toThrow(/picker close binding/);
      expect(fs.readFileSync(file, 'utf8')).toBe(drift);
    }
    fs.writeFileSync(file, driver);
    patch.apply(root);
    const fixed = fs.readFileSync(file, 'utf8');
    patch.apply(root);
    expect(fs.readFileSync(file, 'utf8')).toBe(fixed);
    const prototype = {};
    const koffi = { proto: vi.fn(() => prototype) };
    const close = runInNewContext(fixed, { koffi });
    expect(koffi.proto).not.toHaveBeenCalled();
    const results = await Promise.all([close(11), close(11), close(22)]);
    expect(results.map(row => row.threadId)).toEqual([11, 11, 22]);
    for (const row of results) expect(row.protoEnumProc).toBe(prototype);
    expect(koffi.proto).toHaveBeenCalledExactlyOnceWith('__stdcall', 'int', ['void *', 'intptr']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('temporary profile cleanup after DSH shutdown', () => {
  test('rechecks links after a partial removal without following a replacement junction', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'picker-stop-'));
    const home = path.join(base, 'home');
    const profile = path.join(home, 'dsh-profile');
    const runtime = path.join(base, 'runtime');
    const source = path.join(runtime, 'worker.cjs');
    fs.mkdirSync(profile, { recursive: true });
    fs.mkdirSync(runtime);
    fs.writeFileSync(source, 'original');
    fs.writeFileSync(path.join(profile, 'test-file'), 'temporary');
    const rmdir = fs.rmdirSync;
    let locked = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const spy = vi.spyOn(fs, 'rmdirSync').mockImplementation(file => {
      if (file === profile && locked) throw busy;
      rmdir(file);
    });
    const wait = vi.fn(async () => {
      expect(fs.readdirSync(profile)).toEqual([]);
      locked = false;
      rmdir(profile);
      fs.symlinkSync(runtime, profile, process.platform === windows ? 'junction' : 'dir');
    });
    try {
      await removeStoppedTestHome(home, { platform: windows, wait });
      expect(wait).toHaveBeenCalledOnce();
      expect(fs.existsSync(home)).toBe(false);
      expect(fs.readFileSync(source, 'utf8')).toBe('original');
    } finally {
      spy.mockRestore();
      removeTree(base);
    }
  });

  test('persistent locks still fail within a bounded retry budget', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const remove = vi.fn(() => { throw busy; });
    const wait = vi.fn(async (_ms: number) => {});
    await expect(removeStoppedTestHome('temp', { platform: windows, remove, wait })).rejects.toBe(busy);
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([50, 100, 200, 400, 800]);
    expect(remove).toHaveBeenCalledTimes(6);
  });

  test.each([
    ['linux', busy],
    [windows, { ...busy, syscall: 'unlink' }],
    [windows, { ...busy, code: 'EACCES' }],
  ] as const)('does not retry unrelated failures on %s', async (platform, error) => {
    const wait = vi.fn();
    const remove = vi.fn(() => { throw error; });
    await expect(removeStoppedTestHome('temp', { platform, remove, wait })).rejects.toBe(error);
    expect(wait).not.toHaveBeenCalled();
  });
});
