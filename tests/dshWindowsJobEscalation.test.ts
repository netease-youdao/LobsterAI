import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { beforeAll, expect, test, vi } from 'vitest';

import { dsh } from '../package.json';

const require = createRequire(import.meta.url);
const patch = require(path.resolve('scripts/dsh-patches', dsh.version, '31-win32-job-escalation.cjs'));
const source = `
  let directResultType;
  const owner = {
    runner: child,
    directResultType: () => directResultType,
    signal(_signal) {
      if (this.terminationSent || !this.runner.connected) return;
      this.terminationSent = true;
      this.runner.send();
    }
  };
  child.on("message", (value) => {
    if (value.type !== "target-exit") throw new Error("malformed");
    directResultType = value.type;
  });
  child.once("exit", runnerExit => {
    const { exitCode, signal } = runnerExit;
    if (!directResultType) failed();
  });
  function launch() {
    return windows ? launchWindowsJob(spec, env) : launchLinuxScope();
  }
  owner
`;
const ready = 'this.jobHandle = spawned.job;';
let patched: string;
let assigned: string;

beforeAll(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-grace-'));
  const dir = path.join(root, 'node_modules/@deepseek-ai/dsh-subprocess-local/lib');
  const runner = path.join(dir, 'runner.js');
  const host = path.join(dir, 'index.js');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(runner, ready);
    fs.writeFileSync(host, source.repeat(2));
    expect(() => patch.apply(root)).toThrow(/ownership/);
    expect(fs.readFileSync(runner, 'utf8')).toBe(ready);
    fs.writeFileSync(host, source);
    patch.apply(root);
    assigned = fs.readFileSync(runner, 'utf8');
    patched = fs.readFileSync(host, 'utf8');
    patch.apply(root);
    expect(fs.readFileSync(host, 'utf8')).toBe(patched);
    expect(fs.readFileSync(runner, 'utf8')).toBe(assigned);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixture() {
  const child = Object.assign(new EventEmitter(), {
    connected: true, killed: false, signalCode: null, exitCode: null as number | null,
    send: vi.fn(), kill: vi.fn(() => true),
  });
  child.kill.mockImplementation(() => { child.killed = true; return true; });
  const failed = vi.fn();
  const onForcedRunnerExit = vi.fn();
  const owner = runInNewContext(patched, { child, failed, internals: { onForcedRunnerExit }, console: { warn: vi.fn() } });
  const acknowledge = () => runInNewContext(assigned, {
    spawned: { job: {} }, sendMessage: async (_host: unknown, data: unknown) => { child.emit('message', data); },
  });
  return { child, acknowledge, failed, onForcedRunnerExit,
    cancel: () => owner.signal('SIGTERM'), escalate: () => owner.signal('SIGKILL') };
}

test.each([true, false])('limits escalation to the assigned runner, acknowledgement before grace %s', async early => {
  const { child, acknowledge, failed, onForcedRunnerExit, cancel, escalate } = fixture();
  const unrelated = fixture();
  await unrelated.acknowledge();
  if (early) await acknowledge();
  cancel();
  cancel();
  expect(child.send).toHaveBeenCalledOnce();
  expect(child.kill).not.toHaveBeenCalled();
  escalate();
  if (!early) {
    expect(child.kill).not.toHaveBeenCalled();
    await acknowledge();
  }
  escalate();
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  expect(unrelated.child.kill).not.toHaveBeenCalled();
  expect(onForcedRunnerExit).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
  child.emit('exit', { exitCode: 1 });
  expect(onForcedRunnerExit).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledOnce();
});

test('normal target exit, exited runner and malformed assignment never trigger a kill', async () => {
  const normal = fixture();
  await normal.acknowledge();
  normal.cancel();
  normal.child.emit('message', { type: 'target-exit' });
  normal.escalate();
  expect(normal.child.kill).not.toHaveBeenCalled();
  const exited = fixture();
  await exited.acknowledge();
  exited.cancel();
  exited.child.exitCode = 0;
  exited.escalate();
  expect(exited.child.kill).not.toHaveBeenCalled();
  const bad = fixture();
  bad.cancel();
  expect(() => bad.child.emit('message', { type: 'lobster-job-owned', extra: 1 })).toThrow('malformed');
  bad.escalate();
  expect(bad.child.kill).not.toHaveBeenCalled();
});

test('a refused kill cannot release a live runner', async () => {
  const f = fixture();
  await f.acknowledge();
  f.cancel();
  f.child.kill.mockImplementationOnce(() => false);
  f.escalate();
  expect(f.onForcedRunnerExit).not.toHaveBeenCalled();
  expect(f.failed).not.toHaveBeenCalled();
  f.child.emit('exit', { exitCode: 1 });
  expect(f.onForcedRunnerExit).not.toHaveBeenCalled();
  expect(f.failed).toHaveBeenCalledOnce();
});
