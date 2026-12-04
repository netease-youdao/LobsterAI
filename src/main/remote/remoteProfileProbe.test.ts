import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { RemoteInitializationFailure } from '../../shared/remote/constants';
import { probeRemoteProfile } from './remoteProfileProbe';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));
vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }));

const roots: string[] = [];
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  spawn.mockReset();
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-windows-profiles-'));
  roots.push(root);
  const userData = path.join(root, 'LobsterAI');
  const other = path.join(root, 'unrelated');
  fs.mkdirSync(userData);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'Local State'), 'never inspect');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  return userData;
}

test('a later matching app backup can recover even when an earlier candidate is unreadable', async () => {
  const userData = fixture();
  fs.writeFileSync(path.join(userData, 'Local State.bak'), 'invalid');
  const source = JSON.stringify({ os_crypt: { encrypted_key: 'opaque' }, unrelated: 'omit' });
  fs.writeFileSync(path.join(userData, 'Local State.old'), source);
  let temporary = '';
  spawn.mockImplementation((_exe, args: string[]) => {
    temporary = args.find(arg => arg.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length);
    expect(JSON.parse(fs.readFileSync(path.join(temporary, 'Local State'), 'utf8'))).toEqual({ os_crypt: { encrypted_key: 'opaque' } });
    const child = Object.assign(new EventEmitter(), {
      send: () => queueMicrotask(() => { child.emit('message', { match: true, values: ['verified'] }); child.emit('close', 0); }),
    });
    return child;
  });
  await expect(probeRemoteProfile(userData, [Buffer.from('ciphertext')])).resolves.toEqual(['verified']);
  expect(spawn).toHaveBeenCalledOnce();
  expect(fs.existsSync(temporary)).toBe(false);
  expect(fs.readFileSync(path.join(userData, 'Local State.old'), 'utf8')).toBe(source);
});

test('missing app backups allow fallback while a broken candidate keeps the decision pending', async () => {
  const userData = fixture();
  await expect(probeRemoteProfile(userData, [])).resolves.toBeNull();
  fs.writeFileSync(path.join(userData, 'Local State.old'), '{');
  await expect(probeRemoteProfile(userData, [])).rejects.toThrow('incomplete');
  expect(spawn).not.toHaveBeenCalled();
});

test.each(['darwin', 'linux'])('an unsupported profile check cannot authorize identity replacement on %s', async platformName => {
  const userData = fixture();
  Object.defineProperty(process, 'platform', { value: platformName });
  await expect(probeRemoteProfile(userData, [])).rejects.toMatchObject({ failure: RemoteInitializationFailure.IdentityUnreadable });
  expect(spawn).not.toHaveBeenCalled();
});
