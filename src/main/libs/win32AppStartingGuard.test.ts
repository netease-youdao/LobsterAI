import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runInNewContext } from 'vm';

import {
  buildWin32AppStartingGuardCjsSource,
  dismissWin32AppStartingCursor,
  ensureWin32AppStartingGuardScript,
  prependRequireArg,
  WIN32_APP_STARTING_GUARD_FILENAME,
} from './win32AppStartingGuard';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('win32AppStartingGuard', () => {
  test('dismissWin32AppStartingCursor is a no-op off win32, without ELECTRON_RUN_AS_NODE, or outside Electron', () => {
    const loadKoffi = vi.fn();
    expect(dismissWin32AppStartingCursor({ platform: 'darwin', env: { ELECTRON_RUN_AS_NODE: '1' }, electronVersion: '43.9.2', loadKoffi })).toBe(false);
    expect(dismissWin32AppStartingCursor({ platform: 'win32', env: {}, electronVersion: '43.9.2', loadKoffi })).toBe(false);
    expect(dismissWin32AppStartingCursor({ platform: 'win32', env: { ELECTRON_RUN_AS_NODE: '1' }, electronVersion: null, loadKoffi })).toBe(false);
    expect(loadKoffi).not.toHaveBeenCalled();
  });

  test('dismissWin32AppStartingCursor pumps PeekMessageW, PostThreadMessageW(WM_QUIT), and GetMessageW on win32', () => {
    const calls: string[] = [];
    const loadKoffi = vi.fn(() => ({
      load: (dll: string) => ({
        func: (sig: string) => (...args: unknown[]) => {
          calls.push(`${dll}:${sig.split('(')[0]}:${args.length}`);
          if (sig.includes('GetCurrentThreadId')) return 4242;
          return true;
        },
      }),
    }));

    expect(
      dismissWin32AppStartingCursor({
        platform: 'win32',
        env: { ELECTRON_RUN_AS_NODE: '1' },
        electronVersion: '43.9.2',
        koffiPath: '/custom/koffi',
        loadKoffi,
      }),
    ).toBe(true);

    expect(loadKoffi).toHaveBeenCalledWith('/custom/koffi');
    expect(calls).toEqual([
      'user32.dll:bool __stdcall PeekMessageW:5',
      'kernel32.dll:uint32 __stdcall GetCurrentThreadId:0',
      'user32.dll:bool __stdcall PostThreadMessageW:4',
      'user32.dll:int __stdcall GetMessageW:4',
    ]);
  });

  test('neither the worker nor the generated preload waits on an empty queue after a failed post', () => {
    const getMessage = vi.fn();
    const post = vi.fn(() => false);
    const loadKoffi = () => ({
      load: () => ({
        func: (sig: string) => {
          if (sig.includes('GetMessageW')) return getMessage;
          if (sig.includes('PostThreadMessageW')) return post;
          return () => 1;
        },
      }),
    });
    const env = { ELECTRON_RUN_AS_NODE: '1' };
    const electronVersion = '43.9.2';
    expect(dismissWin32AppStartingCursor({ platform: 'win32', env, electronVersion, loadKoffi })).toBe(false);
    runInNewContext(buildWin32AppStartingGuardCjsSource(null), {
      process: { platform: 'win32', env, versions: { electron: electronVersion } },
      require: loadKoffi,
      Buffer,
    });
    expect(post).toHaveBeenCalledTimes(2);
    expect(getMessage).not.toHaveBeenCalled();
  });

  test('dismissWin32AppStartingCursor falls back to bare koffi and never throws when unavailable', () => {
    const loadKoffi = vi.fn(() => {
      throw new Error('koffi unavailable');
    });
    expect(
      dismissWin32AppStartingCursor({
        platform: 'win32',
        env: { ELECTRON_RUN_AS_NODE: '1' },
        electronVersion: '43.9.2',
        koffiPath: '/missing/koffi',
        loadKoffi,
      }),
    ).toBe(false);
    expect(loadKoffi).toHaveBeenNthCalledWith(1, '/missing/koffi');
    expect(loadKoffi).toHaveBeenNthCalledWith(2, 'koffi');
  });

  test('ensureWin32AppStartingGuardScript writes idempotently on win32 and returns null off win32', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win32-cursor-guard-'));
    tempDirs.push(dir);

    expect(ensureWin32AppStartingGuardScript(dir, { platform: 'darwin' })).toBeNull();

    const scriptPath = ensureWin32AppStartingGuardScript(dir, {
      platform: 'win32',
      koffiModulePath: 'C:\\app\\node_modules\\koffi\\index.js',
    });
    expect(scriptPath).toBe(path.join(dir, WIN32_APP_STARTING_GUARD_FILENAME));
    const content = fs.readFileSync(scriptPath!, 'utf8');
    expect(content).toContain('PeekMessageW');
    expect(content).toContain('PostThreadMessageW');
    expect(content).toContain('GetMessageW');
    expect(content).toContain('C:\\\\app\\\\node_modules\\\\koffi\\\\index.js');
    expect(buildWin32AppStartingGuardCjsSource(null)).toContain('["koffi"]');
  });

  test('prependRequireArg avoids duplicates and handles null script paths', () => {
    expect(prependRequireArg(['entry.mjs'], null)).toEqual(['entry.mjs']);
    expect(prependRequireArg(['entry.mjs'], 'C:\\guard.cjs')).toEqual(['--require', 'C:\\guard.cjs', 'entry.mjs']);
    expect(prependRequireArg(['--require', 'C:\\guard.cjs', 'entry.mjs'], 'C:\\guard.cjs')).toEqual([
      '--require',
      'C:\\guard.cjs',
      'entry.mjs',
    ]);
  });

  test.skipIf(process.platform !== 'win32')(
    'dismissWin32AppStartingCursor succeeds with default koffi loader on Windows',
    () => {
      expect(
        dismissWin32AppStartingCursor({
          platform: 'win32',
          env: { ELECTRON_RUN_AS_NODE: '1' },
          electronVersion: '43.9.2',
        }),
      ).toBe(true);
    },
  );
});
