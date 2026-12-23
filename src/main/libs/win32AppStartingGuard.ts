import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';

export const WIN32_APP_STARTING_GUARD_FILENAME = 'win32-app-starting-guard.cjs';
const WM_QUIT = 0x0012;
const MSG_BUFFER_BYTES = 64;

interface KoffiLibraryLike {
  func(signature: string): (...args: unknown[]) => unknown;
}

export interface KoffiModuleLike {
  load(dllName: string): KoffiLibraryLike;
}

export interface DismissCursorOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  electronVersion?: string | null;
  koffiPath?: string | null;
  loadKoffi?: (moduleId: string) => KoffiModuleLike;
}

function resolveAsarUnpackedPath(targetPath: string): string | null {
  const pattern = /([\\/])app\.asar(?=[\\/]|$)/u;
  if (!pattern.test(targetPath)) return null;
  return targetPath.replace(pattern, '$1app.asar.unpacked');
}

/**
 * Resolve the on-disk path to the `koffi` package so spawned standalone Node
 * scripts outside `node_modules` (under `userData`) can still load it.
 */
export function resolveKoffiModulePath(): string | null {
  try {
    const resolved = require.resolve('koffi');
    const unpacked = resolveAsarUnpackedPath(resolved);
    if (unpacked && fs.existsSync(unpacked)) return unpacked;
    return resolved;
  } catch {
    return null;
  }
}

function loadKoffiDefault(moduleId: string): KoffiModuleLike {
  // Prefer module-scoped require in CJS worker bundles (never `Function('return require')()`,
  // which runs in global scope where `require` is undefined in CJS modules).
  if (typeof require === 'function') {
    return require(moduleId) as KoffiModuleLike;
  }
  return createRequire(path.join(process.cwd(), 'package.json'))(moduleId) as KoffiModuleLike;
}

/**
 * Clear the Windows `IDC_APPSTARTING` busy cursor immediately in an
 * `ELECTRON_RUN_AS_NODE=1` child process.
 *
 * Because `LobsterAI.exe` is compiled with the Windows GUI subsystem, launching
 * it via `child_process.spawn`/`fork` triggers the OS application-starting busy
 * cursor for 5-10 seconds unless the process signals input-idle by pumping a
 * Win32 message queue. Creating the queue with `PeekMessageW`, posting a
 * non-blocking `WM_QUIT` to the current thread, and consuming it with
 * `GetMessageW` clears the cursor immediately without blocking the Node loop.
 */
export function dismissWin32AppStartingCursor(options: DismissCursorOptions = {}): boolean {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const electronVersion = options.electronVersion !== undefined
    ? options.electronVersion
    : (process.versions.electron ?? null);
  if (platform !== 'win32' || env.ELECTRON_RUN_AS_NODE !== '1' || !electronVersion) {
    return false;
  }
  const loader = options.loadKoffi ?? loadKoffiDefault;
  const candidates = options.koffiPath ? [options.koffiPath, 'koffi'] : ['koffi'];
  for (const candidate of candidates) {
    try {
      const koffi = loader(candidate);
      const user32 = koffi.load('user32.dll');
      const kernel32 = koffi.load('kernel32.dll');
      const getCurrentThreadId = kernel32.func('uint32 __stdcall GetCurrentThreadId()');
      const peekMessageW = user32.func(
        'bool __stdcall PeekMessageW(void *lpMsg, void *hWnd, uint32 wMsgFilterMin, uint32 wMsgFilterMax, uint32 wRemoveMsg)',
      );
      const postThreadMessageW = user32.func(
        'bool __stdcall PostThreadMessageW(uint32 idThread, uint32 Msg, uintptr_t wParam, intptr_t lParam)',
      );
      const getMessageW = user32.func(
        'int __stdcall GetMessageW(void *lpMsg, void *hWnd, uint32 wMsgFilterMin, uint32 wMsgFilterMax)',
      );
      const msgBuf = Buffer.alloc(MSG_BUFFER_BYTES);
      peekMessageW(msgBuf, null, 0, 0, 0);
      const threadId = getCurrentThreadId();
      // GetMessageW blocks indefinitely if the post failed and the queue is empty.
      if (!postThreadMessageW(threadId, WM_QUIT, 0, 0)) return false;
      getMessageW(msgBuf, null, 0, 0);
      return true;
    } catch {
      // Try next candidate or fail silently; never break child startup.
    }
  }
  return false;
}

/**
 * Pure CJS snippet usable either as a standalone `--require` preload script or
 * embedded inside another Windows preload init script.
 */
export function buildWin32AppStartingGuardCjsSource(koffiModulePath: string | null): string {
  const candidates = koffiModulePath ? [koffiModulePath, 'koffi'] : ['koffi'];
  return [
    '// Auto-generated: dismiss Windows IDC_APPSTARTING busy cursor for ELECTRON_RUN_AS_NODE processes.',
    '(function dismissWin32AppStartingCursor() {',
    "  if (process.platform !== 'win32' || process.env.ELECTRON_RUN_AS_NODE !== '1' || !process.versions.electron) return;",
    `  const candidates = ${JSON.stringify(candidates)};`,
    '  for (const candidate of candidates) {',
    '    try {',
    '      const koffi = require(candidate);',
    "      const user32 = koffi.load('user32.dll');",
    "      const kernel32 = koffi.load('kernel32.dll');",
    "      const getCurrentThreadId = kernel32.func('uint32 __stdcall GetCurrentThreadId()');",
    "      const peekMessageW = user32.func('bool __stdcall PeekMessageW(void *lpMsg, void *hWnd, uint32 wMsgFilterMin, uint32 wMsgFilterMax, uint32 wRemoveMsg)');",
    "      const postThreadMessageW = user32.func('bool __stdcall PostThreadMessageW(uint32 idThread, uint32 Msg, uintptr_t wParam, intptr_t lParam)');",
    "      const getMessageW = user32.func('int __stdcall GetMessageW(void *lpMsg, void *hWnd, uint32 wMsgFilterMin, uint32 wMsgFilterMax)');",
    `      const msgBuf = Buffer.alloc(${MSG_BUFFER_BYTES});`,
    '      peekMessageW(msgBuf, null, 0, 0, 0);',
    `      if (!postThreadMessageW(getCurrentThreadId(), ${WM_QUIT}, 0, 0)) return;`,
    '      getMessageW(msgBuf, null, 0, 0);',
    '      return;',
    '    } catch {',
    '      // Fail silently; never block child startup.',
    '    }',
    '  }',
    '})();',
    '',
  ].join('\n');
}

export function ensureWin32AppStartingGuardScript(
  baseDir: string,
  options: { platform?: NodeJS.Platform; koffiModulePath?: string | null } = {},
): string | null {
  if ((options.platform ?? process.platform) !== 'win32') return null;
  try {
    fs.mkdirSync(baseDir, { recursive: true });
    const scriptPath = path.join(baseDir, WIN32_APP_STARTING_GUARD_FILENAME);
    const koffiPath = options.koffiModulePath !== undefined ? options.koffiModulePath : resolveKoffiModulePath();
    const content = buildWin32AppStartingGuardCjsSource(koffiPath);
    const existing = fs.existsSync(scriptPath) ? fs.readFileSync(scriptPath, 'utf8') : '';
    if (existing !== content) {
      fs.writeFileSync(scriptPath, content, 'utf8');
    }
    return scriptPath;
  } catch {
    return null;
  }
}

export function prependRequireArg(args: string[], scriptPath: string | null): string[] {
  if (!scriptPath) return args;
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '--require' && args[i + 1] === scriptPath) return args;
  }
  return ['--require', scriptPath, ...args];
}
