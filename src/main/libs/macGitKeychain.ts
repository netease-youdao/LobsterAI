import { execFile } from 'node:child_process';
import { constants, rmSync } from 'node:fs';
import { access, mkdtemp, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const HELPER = 'git-credential-osxkeychain';
const MAX_LOOKUPS = 8;
const lookups = new Map<string, Promise<string | undefined>>();
const directories = new Map<string, Promise<string | undefined>>();
const created = new Set<string>();

function removeDirectory(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    console.debug('[MacGitKeychain] Cache cleanup failed', { code: (error as NodeJS.ErrnoException).code });
  }
}

// Avoid launching Git at app startup. On a Mac without developer tools even
// running /usr/bin/git --exec-path can open the system installer.
async function findGitExecPath(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (env.GIT_EXEC_PATH) return path.isAbsolute(env.GIT_EXEC_PATH) ? env.GIT_EXEC_PATH : undefined;
  for (const dir of (env.PATH ?? '/usr/bin:/bin').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    let git: string;
    try {
      git = await realpath(path.join(dir, 'git'));
      await access(git, constants.X_OK);
    } catch {
      continue;
    }
    if (git === '/usr/bin/git') {
      const developer = await exec('/usr/bin/xcode-select', ['-p'], { env, timeout: 1500 }).catch((): null => null);
      return developer && developer.stdout.trim()
        ? path.join(developer.stdout.trim(), 'usr/libexec/git-core')
        : undefined;
    }
    return path.resolve(path.dirname(git), '../libexec/git-core');
  }
  return undefined;
}

async function prepareGitExecPath(source: string): Promise<string | undefined> {
  const start = performance.now();
  const original = path.join(source, HELPER);
  try {
    await access(original, constants.X_OK);
  } catch {
    return undefined;
  }

  // Git prepends its exec path to PATH, so a normal PATH shim cannot intercept
  // this helper. Keep Git's own transport, submodule and other helpers available.
  const entries = await readdir(source);
  const dir = await mkdtemp(path.join(homedir(), 'Library', 'Caches', 'lobsterai-git-'));
  try {
    await Promise.all(entries.filter(name => name !== HELPER).map(name =>
      symlink(path.join(source, name), path.join(dir, name))));
    // A store against an unavailable login keychain can open macOS's reset
    // dialog. Drain ignored requests without logging or persisting their input.
    const script = [
      '#!/bin/sh',
      'if [ "$1" = get ]; then',
      "  exec '" + original.replace(/'/g, "'\\''") + "' \"$@\"",
      'fi',
      'exec /bin/cat >/dev/null',
      '',
    ].join('\n');
    await writeFile(path.join(dir, HELPER), script, { flag: 'wx', mode: 0o700 });
    if (created.size === 0) {
      process.once('exit', () => created.forEach(removeDirectory));
    }
    created.add(dir);
    console.debug('[MacGitKeychain] Read-only helper ready', { elapsedMs: Math.round(performance.now() - start) });
    return dir;
  } catch (error) {
    removeDirectory(dir);
    throw error;
  }
}

/** Scope the read-only osxkeychain helper to LobsterAI's child processes. */
export async function withReadOnlyGitKeychain(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): Promise<NodeJS.ProcessEnv> {
  if (platform !== 'darwin' || (env.GIT_EXEC_PATH && created.has(env.GIT_EXEC_PATH))) return env;
  const key = JSON.stringify([env.GIT_EXEC_PATH, env.PATH, env.DEVELOPER_DIR]);
  let lookup = lookups.get(key);
  if (!lookup) {
    if (lookups.size >= MAX_LOOKUPS) {
      const oldest = lookups.keys().next();
      if (!oldest.done) lookups.delete(oldest.value);
    }
    lookup = findGitExecPath(env);
    lookups.set(key, lookup);
  }

  // DSH, plugin commands and workspace probes use different PATHs but commonly
  // resolve to one Git installation. Share its directory even on concurrent starts.
  const source = await lookup;
  if (!source) return env;
  let pending = directories.get(source);
  if (!pending) {
    pending = prepareGitExecPath(source).catch((error): undefined => {
      console.warn('[MacGitKeychain] Failed to prepare the read-only Git helper', {
        code: (error as NodeJS.ErrnoException).code,
      });
      directories.delete(source);
      return undefined;
    });
    directories.set(source, pending);
  }
  const dir = await pending;
  return dir ? { ...env, GIT_EXEC_PATH: dir } : env;
}
