import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test } from 'vitest';

import {
  hasWindowsKeyRecoveryCandidate,
  inspectLocalStateDiagnostic,
  readLocalStateEncryptedKey,
  readOsCryptKeyRing,
  REMOTE_OS_CRYPT_KEY_RING_FILE,
  syncOsCryptKeyRing,
} from './remoteOsCryptKeyBackup';

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-os-crypt-backup-'));
  cleanup.push(root);
  const userData = path.join(root, 'LobsterAI');
  const identityDir = path.join(root, 'LobsterAI-remote-identity', 'profile-hash');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(identityDir, { recursive: true });
  return { root, userData, identityDir };
}

describe('remoteOsCryptKeyBackup', () => {
  test('reads only os_crypt.encrypted_key from Local State and deduplicates up to 4 historical keys', () => {
    const f = fixture();
    expect(readLocalStateEncryptedKey(f.userData)).toEqual({ present: false, encryptedKey: null, mtimeMs: null });
    expect(syncOsCryptKeyRing(f.identityDir, f.userData)).toBe(false);

    const writeKey = (key: string) => {
      fs.writeFileSync(path.join(f.userData, 'Local State'), JSON.stringify({
        os_crypt: { audit_enabled: true, encrypted_key: key },
        unrelated: 'must-not-be-copied',
      }));
    };

    writeKey('DPAPI-KEY-1');
    expect(syncOsCryptKeyRing(f.identityDir, f.userData)).toBe(true);
    expect(syncOsCryptKeyRing(f.identityDir, f.userData)).toBe(false); // Unchanged head skips write.

    const rawSaved = fs.readFileSync(path.join(f.identityDir, REMOTE_OS_CRYPT_KEY_RING_FILE), 'utf8');
    expect(rawSaved).not.toContain('must-not-be-copied');
    expect(readOsCryptKeyRing(f.identityDir)).toEqual(['DPAPI-KEY-1']);

    writeKey('DPAPI-KEY-2');
    expect(syncOsCryptKeyRing(f.identityDir, f.userData)).toBe(true);
    writeKey('DPAPI-KEY-3');
    syncOsCryptKeyRing(f.identityDir, f.userData);
    writeKey('DPAPI-KEY-4');
    syncOsCryptKeyRing(f.identityDir, f.userData);
    writeKey('DPAPI-KEY-5');
    syncOsCryptKeyRing(f.identityDir, f.userData);
    expect(readOsCryptKeyRing(f.identityDir)).toEqual([
      'DPAPI-KEY-5',
      'DPAPI-KEY-4',
      'DPAPI-KEY-3',
      'DPAPI-KEY-2',
    ]);

    // Promoting an existing key keeps deduplication intact.
    writeKey('DPAPI-KEY-3');
    expect(syncOsCryptKeyRing(f.identityDir, f.userData)).toBe(true);
    expect(readOsCryptKeyRing(f.identityDir)).toEqual([
      'DPAPI-KEY-3',
      'DPAPI-KEY-5',
      'DPAPI-KEY-4',
      'DPAPI-KEY-2',
    ]);
  });

  test('detects Windows recovery candidates from key ring or legacy Local State backups', () => {
    const f = fixture();
    fs.writeFileSync(path.join(f.userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'K1' } }));
    syncOsCryptKeyRing(f.identityDir, f.userData);
    // Same key as current Local State does not count as an alternate recovery candidate.
    expect(hasWindowsKeyRecoveryCandidate(f.identityDir, f.userData)).toBe(false);

    // Chromium replaces Local State with K2 -> K1 in key ring is now a recovery candidate.
    fs.writeFileSync(path.join(f.userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'K2' } }));
    expect(hasWindowsKeyRecoveryCandidate(f.identityDir, f.userData)).toBe(true);

    // Legacy backup file also counts as a candidate even without key ring.
    fs.rmSync(path.join(f.identityDir, REMOTE_OS_CRYPT_KEY_RING_FILE));
    expect(hasWindowsKeyRecoveryCandidate(f.identityDir, f.userData)).toBe(false);
    fs.writeFileSync(path.join(f.userData, 'Local State.bak'), JSON.stringify({ os_crypt: { encrypted_key: 'K1' } }));
    expect(hasWindowsKeyRecoveryCandidate(f.identityDir, f.userData)).toBe(true);
  });

  test('reports closed-set Local State diagnostics including mtime comparison against identity.bin', () => {
    const f = fixture();
    const identityFile = path.join(f.identityDir, 'identity.bin');
    const localStateFile = path.join(f.userData, 'Local State');
    fs.writeFileSync(identityFile, 'ciphertext');
    fs.writeFileSync(localStateFile, JSON.stringify({ os_crypt: { encrypted_key: 'K2' } }));
    const oldDate = new Date('2026-12-10T07:09:00Z');
    const newDate = new Date('2026-12-21T21:04:00Z');
    fs.utimesSync(identityFile, oldDate, oldDate);
    fs.utimesSync(localStateFile, newDate, newDate);

    expect(inspectLocalStateDiagnostic(f.identityDir, f.userData)).toEqual({
      hasKeyRingBackup: false,
      hasLegacyProfileBackup: false,
      localStatePresent: true,
      localStateNewerThanIdentity: true,
    });
  });
});
