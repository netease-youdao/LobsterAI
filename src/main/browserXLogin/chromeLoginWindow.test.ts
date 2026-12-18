import { EventEmitter } from 'node:events';

import { expect, test, vi } from 'vitest';

import { ChromeExecutable, openChromeLogin, XSite } from './chromeLoginWindow';

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), mkdir: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));
vi.mock('node:fs', () => ({ mkdirSync: mocks.mkdir }));

test('launches only regular Chrome at the fixed X URL without a debugging connection', async () => {
  const child = Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null, killed: false,
    kill: vi.fn(() => {
      child.killed = true;
      child.emit('exit', 0);
    }),
  });
  mocks.spawn.mockReturnValue(child);
  const pending = openChromeLogin('/app-only/user a', true);
  child.emit('spawn');
  const login = await pending;
  expect(mocks.mkdir).toHaveBeenCalledWith('/app-only/user a', { recursive: true, mode: 0o700 });
  expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(ChromeExecutable, [
    '--user-data-dir=/app-only/user a', '--no-first-run', '--no-default-browser-check', '--disable-sync', XSite.Login,
  ], { stdio: 'ignore' });
  await login.close();
  await login.close();
  expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM');
});

test('respects direct connections and avoids signalling an already closed process', async () => {
  const child = Object.assign(new EventEmitter(), { exitCode: 0, signalCode: null, kill: vi.fn() });
  mocks.spawn.mockReturnValue(child);
  const pending = openChromeLogin('/app-only/user b', false);
  child.emit('spawn');
  const login = await pending;
  child.emit('exit', 0);
  expect(mocks.spawn.mock.calls.at(-1)?.[1]).toContain('--no-proxy-server');
  await login.close();
  expect(child.kill).not.toHaveBeenCalled();
});
