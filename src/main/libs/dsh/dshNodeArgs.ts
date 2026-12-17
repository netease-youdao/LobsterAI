import { execFileSync } from 'node:child_process';

// Keep this file loadable by the Node 24 verification scripts without a build.
function readTranslationState(): string {
  return execFileSync('/usr/sbin/sysctl', ['-in', 'sysctl.proc_translated'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 1_000,
  });
}

export function resolveDshNodeExecArgv(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
  probe = readTranslationState,
): string[] {
  // Cordis needs Node internals for HMR. Its fallback native addon cannot
  // resolve GetAlignedPointerFromEmbedderData under Electron's Node build.
  const args = ['--expose-internals', '--max-old-space-size=2048'];
  if (platform !== 'darwin' || arch !== 'x64') return args;

  // Optimizing JIT compilation under Rosetta can consume the entire 45 s
  // boot budget loading the 0.3 plugin tree. Keep baseline JIT and WebAssembly
  // available. Native Intel and arm64 processes keep the default V8 tiers.
  try {
    if (probe().trim() === '1') args.push('--max-opt=1');
  } catch {
    // Older macOS versions can lack this sysctl. Don't infer translation.
  }
  return args;
}

export const DSH_NODE_EXEC_ARGV = resolveDshNodeExecArgv();
