import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { RemoteWorkerFile, remoteWorkerPath } from '../remote/remoteWorkerPath';
import { SupervisedProcess } from './supervisedProcess';

const children: SupervisedProcess[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill('SIGKILL');
    await child.exited;
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function launch(body: string, hook?: string, missing = false) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lobster-launch-'));
  dirs.push(cwd);
  const supervisor = hook && path.join(cwd, 'supervisor.cjs');
  if (hook) fs.writeFileSync(supervisor, `${hook}\nrequire(${JSON.stringify(remoteWorkerPath(RemoteWorkerFile.ProcessSupervisor))});`);
  const child = new SupervisedProcess({
    executable: missing ? path.join(cwd, 'unavailable') : process.execPath, args: ['-e', body],
    options: { cwd, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true },
  }, supervisor);
  children.push(child);
  return { child, cwd };
}

describe('isolated child process lifetime', () => {
  test('preserves output channels and exit status of a short-lived process', async () => {
    const { child } = launch("console.log('ready');console.error('stderr');process.exitCode=23;");
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    await once(child, 'exit');
    expect(child.pid).not.toBe(process.pid);
    expect(child.exitCode).toBe(23);
    expect(out.trim()).toBe('ready');
    expect(err.trim()).toBe('stderr');
  });

  test('preserves the actual exit code when a pipe stays open after OS exit', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { child, cwd } = launch("console.log('started'); setTimeout(() => { process.exitCode = 27; }, 450);", `
        const cp = require('node:child_process'), original = cp.spawn;
        cp.spawn = (...args) => {
          const handle = original(...args), emit = handle.emit.bind(handle);
          handle.emit = (event, ...args) => {
            if (event !== 'close') return emit(event, ...args);
            setTimeout(() => {
              require('node:fs').writeFileSync(__dirname + '/late-close', '');
              emit(event, ...args);
            }, 3000);
            return true;
          };
          return handle;
        };
      `);
      let out = '';
      child.stdout.on('data', chunk => { out += chunk; });
      await child.exited;
      expect(child.exitCode).toBe(27);
      expect(out.trim()).toBe('started');
      expect(warning).toHaveBeenCalledWith(expect.stringContaining(`pid=${child.pid}`));
      expect(fs.existsSync(path.join(cwd, 'late-close'))).toBe(false);
      expect(() => process.kill(child.pid!, 0)).toThrow();
    } finally { warning.mockRestore(); }
  });

  test('reports launch errors and releases the slot even when the OS never assigned a PID', async () => {
    const { child } = launch('', undefined, true);
    const [error] = await once(child, 'error');
    await child.exited;
    expect(error.code).toBe('ENOENT');
    expect(child.closed).toBe(true);
    expect(child.pid).toBeUndefined();
  });

  test('stops a late child after cancellation during OS creation, without publishing it', async () => {
    const { child, cwd } = launch('setInterval(()=>{},1000)', `
      const cp = require('node:child_process'), original = cp.spawn;
      cp.spawn = (...args) => {
        require('node:fs').writeFileSync(__filename + '.creating', '');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
        return original(...args);
      };
    `);
    const spawned = vi.fn();
    child.on('spawn', spawned);
    await vi.waitFor(() => expect(fs.existsSync(path.join(cwd, 'supervisor.cjs.creating'))).toBe(true), { timeout: 3000 });
    child.kill('SIGTERM');
    await child.exited;
    expect(spawned).not.toHaveBeenCalled();
    expect(child.pid).toEqual(expect.any(Number));
    expect(() => process.kill(child.pid!, 0)).toThrow();
  });

  test('keeps the parent loop running during a slow OS termination', async () => {
    const { child } = launch('setInterval(()=>{},1000)', `
      const cp = require('node:child_process'), original = cp.spawn;
      cp.spawn = (...args) => {
        const child = original(...args), kill = child.kill.bind(child);
        child.kill = (...args) => {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
          return kill(...args);
        };
        return child;
      };
    `);
    await once(child, 'spawn');
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    try {
      child.kill('SIGKILL');
      await child.exited;
      expect(ticks).toBeGreaterThan(5);
      expect(() => process.kill(child.pid!, 0)).toThrow();
    } finally { clearInterval(timer); }
  });
});
