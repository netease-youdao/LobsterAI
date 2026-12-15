import { build } from 'esbuild';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RemoteDisplayHealthInput } from './remoteDisplayHealth';
import { RemoteDisplayJob } from './remoteDisplayJob';
import { remotePerformance, RemotePerformanceEvent as Event, RemotePerformanceStage as Stage } from './remotePerformanceLog';
import { RemoteWorkerFile } from './remoteWorkerPath';

const input: RemoteDisplayHealthInput = {
  database: 'test-db', owner: { userId: 'test', scopeKey: 'personal' }, target: 'test',
  targetId: null, deviceId: null, availabilityScope: null, historySupported: false, settingsKey: 'settings',
  controlsKey: 'controls', nameKey: 'name', catalogFailureKey: 'catalog',
};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(done => done()));
  vi.restoreAllMocks();
});

async function fixture(delayMs = 0, timeoutMs = 1500, holdPipe = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'display-job-'));
  const supervisor = path.join(dir, RemoteWorkerFile.DisplaySupervisor);
  const job = new RemoteDisplayJob(supervisor, timeoutMs);
  cleanup.push(async () => { await job.dispose(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.copyFileSync(path.join(__dirname, RemoteWorkerFile.HistoryGuard), path.join(dir, RemoteWorkerFile.HistoryGuard));
  // Stall inside the actual synchronous fork, before a PID exists, as on affected Windows installs.
  await build({
    entryPoints: [path.join(__dirname, 'remoteDisplaySupervisorWorker.ts')], outfile: supervisor,
    platform: 'node', format: 'cjs', bundle: true, logLevel: 'silent',
    banner: { js: `
      const cp = require('child_process'), original = cp.fork;
      cp.fork = (...args) => {
        require('fs').appendFileSync(__dirname + '/starts', '1');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delayMs});
        const child = original(...args);
        if (${holdPipe}) {
          const emit = child.emit.bind(child);
          child.emit = (event, ...args) => {
            if (event !== 'close') return emit(event, ...args);
            setTimeout(() => {
              require('fs').appendFileSync(__dirname + '/starts', 'late');
              emit(event, ...args);
            }, 3000);
            return true;
          };
        }
        return child;
      };
    ` },
  });
  fs.writeFileSync(path.join(dir, RemoteWorkerFile.DisplayHealth), `
    const fs = require('fs');
    process.on('message', ({ jobId, input }) => {
      fs.appendFileSync(__dirname + '/reads', input.nameKey + '\\n');
      if (input.nameKey === 'hang') while (true) {}
      const result = { pid: process.pid, key: input.nameKey };
      if (input.nameKey === 'large') result.large = 'x'.repeat(4096);
      process.send({ jobId: input.nameKey === 'wrong' ? 'other' : jobId, result });
    });
  `);
  const events = vi.spyOn(remotePerformance, 'event');
  const spawned = () => events.mock.calls.filter(([stage, event]) => stage === Stage.DisplayWorker && event === Event.Spawn);
  const reads = () => fs.existsSync(path.join(dir, 'reads')) ? fs.readFileSync(path.join(dir, 'reads'), 'utf8').trim().split('\n') : [];
  const starts = () => fs.readFileSync(path.join(dir, 'starts'), 'utf8').length;
  const controller = new AbortController();
  const run = (nameKey: string, current = () => true) => job.run({ ...input, nameKey }, controller.signal, current);
  return { controller, job, run, reads, starts, spawned };
}

describe('remote display process supervision', () => {
  it('releases an exited display worker without waiting for a sibling to close its pipe', async () => {
    const f = await fixture(0, 5000, true);
    const result = await f.run('first') as unknown as { pid: number };
    expect(result.pid).toBeGreaterThan(0);
    await f.job.dispose();
    expect(() => process.kill(result.pid, 0)).toThrow();
    expect(f.starts()).toBe(1);
  });

  it('times out during fork without blocking timers or submitting stale input, then reuses the warm child', async () => {
    const f = await fixture(1200, 450);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    try {
      const expired = f.run('expired');
      expect(await f.run('concurrent')).toBeNull();
      expect(await expired).toBeNull();
      expect(ticks).toBeGreaterThan(5);
      expect(f.spawned()).toHaveLength(0);
      expect(await f.run('cooldown')).toBeNull();
      await vi.waitFor(() => expect(f.spawned()).toHaveLength(1), { timeout: 5000 });
      expect(f.reads()).toEqual([]);
      const pid = f.spawned()[0][2]?.workerPid;
      expect(pid).toBeGreaterThan(0);
      expect(await f.run('new')).toEqual({ pid, key: 'new' });
      expect(await f.run('next')).toEqual({ pid, key: 'next' });
      expect(f.reads()).toEqual(['new', 'next']);
      expect(f.starts()).toBe(1);
      await f.job.dispose();
      expect(() => process.kill(pid!, 0)).toThrow();
      expect(await f.run('disposed')).toBeNull();
    } finally { clearInterval(timer); }
  });

  it('discards a context invalidated before dispatch, then allows a new account to sample', async () => {
    const f = await fixture(250);
    let current = true;
    const pending = f.run('old', () => current);
    current = false;
    expect(await pending).toBeNull();
    expect(f.reads()).toEqual([]);
    expect(await f.run('new')).toMatchObject({ key: 'new' });
    expect(f.reads()).toEqual(['new']);
  });

  it.each(['abort', 'reset', 'timeout'])('reaps a blocked reader before releasing its slot on %s', async mode => {
    const f = await fixture();
    const blocked = f.run('hang');
    await vi.waitFor(() => expect(f.reads()).toEqual(['hang']));
    const pid = f.spawned()[0][2]?.workerPid;
    if (mode === 'abort') f.controller.abort();
    if (mode === 'reset') f.job.reset();
    expect(await blocked).toBeNull();
    expect(() => process.kill(pid!, 0)).toThrow();
    if (mode === 'timeout') {
      expect(await f.run('cooldown')).toBeNull();
      expect(f.starts()).toBe(1);
    }
    f.job.reset();
    expect(await f.job.run(input, new AbortController().signal, () => true)).toMatchObject({ key: input.nameKey });
  });

  it.each(['large', 'wrong'])('fails closed for a %s task reply and backs off without starting another process', async nameKey => {
    const f = await fixture();
    expect(await f.job.run({ ...input, nameKey, contentTaskId: 'task' }, f.controller.signal, () => true)).toBeNull();
    expect(await f.run('cooldown')).toBeNull();
    expect(f.starts()).toBe(1);
    expect(f.reads()).toEqual([nameKey]);
  });
});
