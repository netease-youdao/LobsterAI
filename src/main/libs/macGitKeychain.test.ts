import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, test } from 'vitest';

import { withReadOnlyGitKeychain } from './macGitKeychain';

const helperName = 'git-credential-osxkeychain';

test('leaves an explicit Git exec directory without osxkeychain alone', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'git-empty-'));
  try {
    const env = { GIT_EXEC_PATH: dir };
    expect(await withReadOnlyGitKeychain(env)).toBe(env);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== 'darwin')('Git can read existing credentials and only other helpers can save or erase', async () => {
  const source = mkdtempSync(path.join(tmpdir(), "Git user's helpers-"));
  const calls = path.join(source, 'calls');
  const env = {
    PATH: '/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_EXEC_PATH: source,
    CALLS: calls,
  };
  try {
    writeFileSync(path.join(source, helperName), [
      '#!/bin/sh',
      'cat >/dev/null',
      'echo "keychain $1" >> "$CALLS"',
      'if [ "$1" = get ]; then echo username=fixture; echo password=fixture; fi',
    ].join('\n'), { mode: 0o700 });
    writeFileSync(path.join(source, 'git-credential-alternate'), [
      '#!/bin/sh',
      'cat >/dev/null',
      'echo "alternate $1" >> "$CALLS"',
    ].join('\n'), { mode: 0o700 });

    const [first, second] = await Promise.all([
      withReadOnlyGitKeychain(env),
      withReadOnlyGitKeychain({ ...env, PATH: '/usr/bin' }),
    ]);
    expect(first.GIT_EXEC_PATH).toBe(second.GIT_EXEC_PATH);
    expect(await withReadOnlyGitKeychain(first)).toBe(first);
    expect(first.GIT_EXEC_PATH).not.toBe(source);
    expect(env.GIT_EXEC_PATH).toBe(source);
    const git = (operation: string, input: string) => execFileSync('git', [
      '-c', 'credential.helper=', '-c', 'credential.helper=osxkeychain',
      '-c', 'credential.helper=alternate', 'credential', operation,
    ], { env: first, cwd: source, encoding: 'utf8', input });
    const filled = git('fill', 'protocol=https\nhost=example.invalid\n\n');
    expect(filled).toContain('password=fixture');
    git('approve', filled);
    git('reject', filled);
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual([
      'keychain get', 'alternate store', 'alternate erase',
    ]);
  } finally {
    rmSync(source, { recursive: true, force: true });
  }
});

test.each(['win32', 'linux'] as const)('keeps the original Git environment on %s', async platform => {
  const env = { GIT_EXEC_PATH: '/usr/libexec/git-core' };
  expect(await withReadOnlyGitKeychain(env, platform)).toBe(env);
});
