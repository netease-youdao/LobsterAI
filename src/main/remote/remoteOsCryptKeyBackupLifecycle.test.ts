import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { app } from 'electron';
import { afterEach, expect, test, vi } from 'vitest';

import { readOsCryptKeyRing } from './remoteOsCryptKeyBackup';
import { backUpActiveOsCryptKey } from './remoteOsCryptKeyBackupLifecycle';
import { RemoteWorkerFile } from './remoteWorkerPath';

vi.mock('electron', async () => ({ app: new (await import('node:events')).EventEmitter() }));
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  vi.useFakeTimers();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'os-crypt-lifecycle-'));
  roots.push(root);
  const identity = path.join(root, 'identity');
  const profile = path.join(root, 'profile');
  fs.mkdirSync(identity);
  fs.mkdirSync(profile);
  const write = () => fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'wrapped' } }));
  return { root, identity, profile, write };
}

test('backs up after a delayed Local State write and stops polling on success or a current head', () => {
  const { identity, profile, write } = fixture();
  backUpActiveOsCryptKey(identity, profile);
  vi.advanceTimersByTime(12000);
  expect(readOsCryptKeyRing(identity)).toEqual([]);
  write();
  vi.advanceTimersByTime(500);
  expect(readOsCryptKeyRing(identity)).toEqual(['wrapped']);
  expect(vi.getTimerCount()).toBe(0);
  backUpActiveOsCryptKey(identity, profile);
  expect(vi.getTimerCount()).toBe(0);
  expect(app.listenerCount('quit')).toBe(0);
});

test('a namespace switch drops stale work and the final synchronous check handles late writes', () => {
  const { identity, profile, root, write } = fixture();
  const fresh = path.join(root, 'fresh');
  fs.mkdirSync(fresh);
  backUpActiveOsCryptKey(identity, profile);
  backUpActiveOsCryptKey(fresh, profile);
  expect(app.listenerCount('quit')).toBe(1);
  vi.advanceTimersByTime(35000);
  expect(vi.getTimerCount()).toBe(0);
  write();
  app.emit('quit', {}, 0);
  expect(readOsCryptKeyRing(fresh)).toEqual(['wrapped']);
  expect(readOsCryptKeyRing(identity)).toEqual([]);
  expect(spawn).not.toHaveBeenCalled();
});

test('a transient read failure retries without overwriting previous backup entries', () => {
  const { identity, profile, write } = fixture();
  fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'previous' } }));
  backUpActiveOsCryptKey(identity, profile);
  write();
  const read = fs.readFileSync;
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(read).mockImplementationOnce(() => {
    throw Object.assign(new Error(), { code: 'EBUSY' });
  });
  backUpActiveOsCryptKey(identity, profile);
  expect(readOsCryptKeyRing(identity)).toEqual(['previous']);
  vi.advanceTimersByTime(500);
  expect(readOsCryptKeyRing(identity)).toEqual(['wrapped', 'previous']);
  expect(app.listenerCount('quit')).toBe(0);
});

test('fast quit hands off only the paths to one unreferenced worker', () => {
  const { identity, profile } = fixture();
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  backUpActiveOsCryptKey(identity, profile);
  app.emit('quit', {}, 0);
  expect(spawn).toHaveBeenCalledExactlyOnceWith(process.execPath,
    [expect.stringContaining(RemoteWorkerFile.OsCryptKeyBackup), identity, profile],
    expect.objectContaining({ detached: true, stdio: 'ignore', windowsHide: true, env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' }) }));
  expect(child.unref).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  expect(app.listenerCount('quit')).toBe(0);
  child.emit('error', new Error('unavailable'));
});
