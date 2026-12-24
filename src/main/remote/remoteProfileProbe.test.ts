import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test, vi } from 'vitest';

import { RemoteInitializationFailure } from '../../shared/remote/constants';
import { RemoteIdentityErrorReason } from './installationIdentity';
import { REMOTE_OS_CRYPT_KEY_RING_FILE } from './remoteOsCryptKeyBackup';
import { probeRemoteProfile, RemoteProfileProbeKind } from './remoteProfileProbe';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));
vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd() } }));

const roots: string[] = [];
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
afterEach(() => {
  vi.restoreAllMocks();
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
    expect(JSON.parse(fs.readFileSync(path.join(temporary, 'Local State'), 'utf8'))).toEqual({
      os_crypt: { encrypted_key: 'opaque', audit_enabled: true },
    });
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

test.each([true, false])('a valid reply and successful exit suffice even with a lingering pipe (exit first: %s)', async exitFirst => {
  const userData = fixture();
  fs.writeFileSync(path.join(userData, 'Local State.old'), JSON.stringify({ os_crypt: { encrypted_key: 'original' } }));
  const child = Object.assign(new EventEmitter(), {
    connected: true,
    disconnect: vi.fn(),
    send: () => queueMicrotask(() => {
      if (exitFirst) child.emit('exit', 0);
      child.emit('message', { values: ['verified'] });
      if (!exitFirst) child.emit('exit', 0);
    }),
  });
  spawn.mockReturnValue(child);
  await expect(probeRemoteProfile(userData, [Buffer.from('sample')])).resolves.toEqual(['verified']);
  expect(child.disconnect).toHaveBeenCalledOnce();
});

test.each([1, null])('rejects a reply if the helper exits unsuccessfully without closing the pipe (%s)', async code => {
  const userData = fixture();
  fs.writeFileSync(path.join(userData, 'Local State.old'), JSON.stringify({ os_crypt: { encrypted_key: 'original' } }));
  const child = Object.assign(new EventEmitter(), {
    send: () => queueMicrotask(() => {
      child.emit('message', { values: ['unverified'] });
      child.emit('exit', code);
    }),
  });
  spawn.mockReturnValue(child);
  await expect(probeRemoteProfile(userData, [Buffer.from('sample')])).rejects.toMatchObject({
    diagnosticReason: RemoteIdentityErrorReason.ProbeIncomplete,
  });
});

test('missing app backups allow fallback while a broken candidate keeps the decision pending', async () => {
  const userData = fixture();
  await expect(probeRemoteProfile(userData, [])).resolves.toBeNull();
  fs.writeFileSync(path.join(userData, 'Local State.old'), '{');
  await expect(probeRemoteProfile(userData, [])).rejects.toThrow('incomplete');
  expect(spawn).not.toHaveBeenCalled();
});

test.each([true, false])('never trusts a replaced candidate key (positive reply: %s)', async matched => {
  const userData = fixture();
  fs.writeFileSync(path.join(userData, 'Local State.old'), JSON.stringify({ os_crypt: { encrypted_key: 'original' } }));
  spawn.mockImplementation((_exe, args: string[]) => {
    const profile = args.find(arg => arg.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length);
    const child = Object.assign(new EventEmitter(), {
      send: () => queueMicrotask(() => {
        fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'replacement' } }));
        child.emit('message', { values: [matched ? 'verified' : null] });
        child.emit('close', 0);
      }),
    });
    return child;
  });
  const attempt = probeRemoteProfile(userData, [Buffer.from('ciphertext')], { kinds: [RemoteProfileProbeKind.Identity] });
  await expect(attempt).rejects.toMatchObject({
    diagnosticReason: matched ? RemoteIdentityErrorReason.ProbeIncomplete : RemoteIdentityErrorReason.ProbeNoMatch,
  });
});

test('a temporarily locked key ring is not treated as an absent backup', async () => {
  const userData = fixture();
  const identityDir = path.join(path.dirname(userData), 'identity');
  fs.mkdirSync(identityDir);
  fs.writeFileSync(path.join(identityDir, REMOTE_OS_CRYPT_KEY_RING_FILE), JSON.stringify({ version: 1, keys: ['original'] }));
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw Object.assign(new Error(), { code: 'EBUSY' }); });
  await expect(probeRemoteProfile(userData, [Buffer.from('sample')], { identityDir }))
    .rejects.toMatchObject({ diagnosticReason: RemoteIdentityErrorReason.ProbeIncomplete });
  expect(spawn).not.toHaveBeenCalled();
});

test.each(['{', '{}'])('a readable legacy backup without a usable key requires an explicit reset (%s)', async content => {
  const userData = fixture();
  fs.writeFileSync(path.join(userData, 'Local State.bak'), content);
  await expect(probeRemoteProfile(userData, [Buffer.from('sample')]))
    .rejects.toMatchObject({ diagnosticReason: RemoteIdentityErrorReason.ProbeNoMatch });
  expect(spawn).not.toHaveBeenCalled();
});

test.each(['darwin', 'linux'])('an unsupported profile check cannot authorize identity replacement on %s', async platformName => {
  const userData = fixture();
  Object.defineProperty(process, 'platform', { value: platformName });
  await expect(probeRemoteProfile(userData, [])).rejects.toMatchObject({ failure: RemoteInitializationFailure.IdentityUnreadable });
  expect(spawn).not.toHaveBeenCalled();
});

test('probes key ring entries first and resolves files across multiple historical keys', async () => {
  const userData = fixture();
  const identityDir = path.join(path.dirname(userData), 'LobsterAI-remote-identity', 'profile');
  fs.mkdirSync(identityDir, { recursive: true });
  fs.writeFileSync(path.join(userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'K3-current' } }));
  fs.writeFileSync(path.join(identityDir, REMOTE_OS_CRYPT_KEY_RING_FILE), JSON.stringify({
    version: 1,
    keys: ['K3-current', 'K2-reg', 'K1-root'],
  }));

  const probedKeys: string[] = [];
  spawn.mockImplementation((_exe, args: string[]) => {
    const temporary = args.find(arg => arg.startsWith('--user-data-dir='))!.slice('--user-data-dir='.length);
    const key = (JSON.parse(fs.readFileSync(path.join(temporary, 'Local State'), 'utf8')) as { os_crypt: { encrypted_key: string } }).os_crypt.encrypted_key;
    probedKeys.push(key);
    const child = Object.assign(new EventEmitter(), {
      send: (payload: { items: Array<{ kind: string; ciphertext: string }> }) => queueMicrotask(() => {
        const values = payload.items.map(item => {
          const text = Buffer.from(item.ciphertext, 'base64').toString();
          return text.startsWith(`${key}:`) ? text.slice(key.length + 1) : null;
        });
        child.emit('message', { values });
        child.emit('close', 0);
      }),
    });
    return child;
  });

  const result = await probeRemoteProfile(
    userData,
    [Buffer.from('K1-root:identity-json'), Buffer.from('K2-reg:registration-json')],
    { identityDir, kinds: [RemoteProfileProbeKind.Identity, RemoteProfileProbeKind.Registration] },
  );
  expect(result).toEqual(['identity-json', 'registration-json']);
  // Current Local State key is skipped; K2 resolves registration first, then K1 resolves remaining identity.
  expect(probedKeys).toEqual(['K2-reg', 'K1-root']);
});
