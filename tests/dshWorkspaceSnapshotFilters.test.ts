import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { expect, test, vi } from 'vitest';

const entry = path.resolve('vendor/dsh-runtime/current/node_modules/@deepseek-ai/dsh-workspace-changes/lib/index.js');

async function recorderFixture(cwd: string) {
  const { apply } = await import(pathToFileURL(entry).href);
  const hooks = new Map<string, (...args: unknown[]) => Promise<void>>();
  const emit = (name: string, ...args: unknown[]) => hooks.get(name)!(...args);
  const signal = new AbortController().signal;
  const append = vi.fn(() => ({ seq: 3 }));
  const session = { id: 'test', header: { cwd }, append };
  const warn = vi.fn();
  const provide = vi.fn();
  let dispose: (() => Promise<void>) | undefined;
  apply({
    on: (event: string, hook: (...args: unknown[]) => Promise<void>) => hooks.set(event, hook),
    effect: (setup: () => () => Promise<void>) => { dispose = setup(); },
    provide, logger: { info: vi.fn(), warn }, get: vi.fn(),
    subprocess: {
      resolveExecutable: () => 'git',
      spawn: ({ argv, cwd, env, stdio }: {
        argv: string[]; cwd: string; env: NodeJS.ProcessEnv; stdio: { stdin: { data?: string } };
      }) => {
        const result = spawnSync(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, input: stdio.stdin.data, encoding: 'utf8' });
        const reader = (text: string) => ({ readFrom: () => ({ text, lossy: false }) });
        return { done: Promise.resolve({ exitCode: result.status }), collected: { stdout: reader(result.stdout), stderr: reader(result.stderr) } };
      },
    },
  }, { timeoutMs: 5000, outputMaxBytes: 65536, maxFiles: 10, maxFileBytes: 4096, diffTimeoutMs: 100 });
  return { emit, signal, session, append, provide, warn, dispose };
}

test.skipIf(!existsSync(entry)).each(['full', 'sparse', 'sparse-index'])(
  'workspace snapshots retain unfiltered edits with a %s checkout', async checkout => {
    const cwd = mkdtempSync(path.join(tmpdir(), 'snapshot-filters-'));
    const tracked = 'visible/[sample] file.txt';
    const file = path.join(cwd, tracked);
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    const { emit, signal, session, append, provide, warn, dispose } = await recorderFixture(cwd);
    try {
      git('init', '-q');
      writeFileSync(path.join(cwd, '.gitattributes'), '*.txt filter=slow\n');
      mkdirSync(path.join(cwd, 'visible'));
      mkdirSync(path.join(cwd, 'hidden'));
      writeFileSync(path.join(cwd, 'hidden/other.txt'), 'before\n');
      writeFileSync(file, 'before\n');
      git('config', 'filter.slow.clean', 'sed s/before/staged/');
      git('config', 'filter.slow.smudge', 'sed s/staged/before/');
      git('add', '.');
      expect(git('show', ':' + tracked)).toBe('staged\n');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture');
      if (checkout !== 'full') {
        git('sparse-checkout', 'init', '--cone', ...(checkout === 'sparse-index' ? ['--sparse-index'] : []));
        git('sparse-checkout', 'set', 'visible');
      }
      git('config', 'filter.slow.clean', 'echo invoked >> filter.log; exit 1');
      git('config', 'filter.slow.required', 'true');
      const originalIndex = readFileSync(path.join(cwd, '.git/index'));
      await emit('session/event', session, { type: 'turn/start', data: { turn: 2 } });
      await emit('tools/pre-execute', { name: 'bash', agent: { session }, signal }, () => writeFileSync(file, 'after\n'));
      await emit('session/event', session, { type: 'tool/result', data: { turn: 2 }, seq: 2 });
      await emit('agent/turn-stopping', { agent: { session }, turn: 2, signal });
      expect(warn).not.toHaveBeenCalled();
      expect(append).toHaveBeenCalledWith('workspace/changes', { turn: 2 });
      const recorder = provide.mock.calls[0][1];
      expect(recorder.summary(session.id, 3).files).toEqual([expect.objectContaining({ path: tracked, added: 1, deleted: 1 })]);
      expect((await recorder.diff(session.id, 3, 0, signal)).hunks[0].lines).toEqual(['-before', '+after']);
      expect(existsSync(path.join(cwd, 'filter.log'))).toBe(false);
      expect(readFileSync(path.join(cwd, '.git/index'))).toEqual(originalIndex);
    } finally {
      await dispose?.();
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);
