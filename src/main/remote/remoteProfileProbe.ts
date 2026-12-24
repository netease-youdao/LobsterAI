import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { app } from 'electron';

import { RemoteInitializationFailure } from '../../shared/remote/constants';
import { RemoteIdentityError, RemoteIdentityErrorReason } from './installationIdentity';
import { readLocalStateEncryptedKey, tryReadOsCryptKeyRing } from './remoteOsCryptKeyBackup';

export const RemoteProfileProbeKind = {
  Identity: 'identity',
  Checkpoint: 'checkpoint',
  Registration: 'registration',
} as const;
export type RemoteProfileProbeKind = typeof RemoteProfileProbeKind[keyof typeof RemoteProfileProbeKind];

export interface RemoteProfileProbeOptions {
  identityDir?: string;
  kinds?: RemoteProfileProbeKind[];
}

/**
 * Probe backed-up DPAPI-wrapped `os_crypt.encrypted_key` values (from the identity key ring first,
 * then conventional local backups of this app's profile; never browser or other application profiles).
 * Supports resolving files across multiple historical key epochs.
 */
export async function probeRemoteProfile(
  userData: string,
  bytes: Buffer[],
  options: RemoteProfileProbeOptions = {},
): Promise<string[] | null> {
  if (process.platform !== 'win32') {
    throw new RemoteIdentityError(RemoteInitializationFailure.IdentityUnreadable, RemoteIdentityErrorReason.ProbeNoCandidate);
  }
  const currentKey = readLocalStateEncryptedKey(userData).encryptedKey;
  const candidateKeys: string[] = [];
  const seenKeys = new Set<string>();
  const addKey = (key: string) => {
    if (!key || key === currentKey || seenKeys.has(key)) return;
    seenKeys.add(key);
    candidateKeys.push(key);
  };

  let incomplete = false;
  let rejectedKey = false;
  if (options.identityDir) {
    const keys = tryReadOsCryptKeyRing(options.identityDir);
    if (keys) keys.forEach(addKey);
    else incomplete = true;
  }

  const fileCandidates = [path.join(userData, 'Local State.bak'), path.join(userData, 'Local State.old')];
  const parent = path.dirname(userData);
  const prefix = path.basename(userData).toLowerCase();
  for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const name = entry.name.toLowerCase();
    if (name === `${prefix}.bak` || name === `${prefix}.old` || name.startsWith(`${prefix}.old.`)) {
      fileCandidates.push(path.join(parent, entry.name, 'Local State'));
    }
  }

  for (const candidate of fileCandidates) {
    try {
      const key = await readCandidateKey(candidate);
      if (key) addKey(key);
    } catch (error) {
      // A readable but malformed legacy backup cannot be fixed by retrying.
      // Keep automatic replacement blocked, but allow a user-confirmed reset.
      if (error instanceof SyntaxError || error instanceof RemoteIdentityError) rejectedKey = true;
      else incomplete = true;
    }
  }

  if (!bytes.length) {
    if (incomplete || rejectedKey) throw new Error('Remote profile check incomplete');
    return null;
  }

  const resolved: Array<string | null> = bytes.map((): string | null => null);
  for (const candidateKey of candidateKeys) {
    const pendingIndices = resolved.map((value, index) => (value === null ? index : -1)).filter(index => index >= 0);
    if (!pendingIndices.length) break;
    const pendingBytes = pendingIndices.map(index => bytes[index]);
    const pendingKinds = options.kinds ? pendingIndices.map(index => options.kinds![index]) : undefined;
    try {
      const values = await probeCandidateKey(candidateKey, pendingBytes, pendingKinds);
      if (values) {
        for (let i = 0; i < pendingIndices.length; i++) {
          const decrypted = values[i];
          if (typeof decrypted === 'string') resolved[pendingIndices[i]] = decrypted;
        }
        if (resolved.every(value => value !== null)) return resolved as string[];
      }
    } catch (error) {
      if (error instanceof RemoteIdentityError && error.diagnosticReason === RemoteIdentityErrorReason.ProbeNoMatch) {
        rejectedKey = true;
      } else {
        incomplete = true;
      }
    }
  }

  if (incomplete) throw new RemoteIdentityError(RemoteInitializationFailure.IdentityUnreadable, RemoteIdentityErrorReason.ProbeIncomplete);
  if (rejectedKey) throw new RemoteIdentityError(RemoteInitializationFailure.IdentityUnreadable, RemoteIdentityErrorReason.ProbeNoMatch);
  return null;
}

async function readCandidateKey(candidate: string): Promise<string | null> {
  let stat;
  try { stat = await fs.lstat(candidate); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid recovery profile');
  const original = (JSON.parse(await fs.readFile(candidate, 'utf8')) as { os_crypt?: { encrypted_key?: unknown } } | null)?.os_crypt?.encrypted_key;
  if (typeof original !== 'string' || !original.length) {
    throw new RemoteIdentityError(RemoteInitializationFailure.IdentityUnreadable, RemoteIdentityErrorReason.ProbeNoCandidate);
  }
  return original;
}

async function probeCandidateKey(
  original: string,
  bytes: Buffer[],
  kinds?: RemoteProfileProbeKind[],
): Promise<Array<string | null> | null> {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-remote-profile-'));
  try {
    const localState = path.join(profile, 'Local State');
    // Without the audit marker Chromium rewraps even a valid key on first use.
    // Set it only in this disposable profile. The original profile is never changed.
    await fs.writeFile(localState, JSON.stringify({ os_crypt: { encrypted_key: original, audit_enabled: true } }), { mode: 0o600 });
    const payload = kinds
      ? { items: bytes.map((buffer, index) => ({ kind: kinds[index], ciphertext: buffer.toString('base64') })) }
      : { ciphertexts: bytes.map(buffer => buffer.toString('base64')) };
    const values = await new Promise<Array<string | null> | null>((resolve, reject) => {
      const args = process.defaultApp ? [app.getAppPath()] : [];
      const child = spawn(process.execPath, [...args, '--lobster-remote-profile-check', `--user-data-dir=${profile}`],
        { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
      let result: Array<string | null> | null | undefined;
      // On Windows the IPC pipe may remain open after the helper has exited.
      // Require both a complete reply and a clean exit, in either order.
      let exited = false;
      const fail = () => {
        clearTimeout(timer);
        reject(new Error('Remote profile check unavailable'));
        if (child.connected) child.disconnect();
      };
      const finish = () => {
        if (!exited || result === undefined) return;
        clearTimeout(timer);
        resolve(result);
        if (child.connected) child.disconnect();
      };
      const timer = setTimeout(() => {
        fail();
        if (!exited) child.kill();
      }, 20000);
      child.once('error', err => { clearTimeout(timer); reject(err); });
      child.once('message', (message: { match?: boolean; values?: Array<string | null> }) => {
        if (message.match === false) {
          result = null;
        } else if (Array.isArray(message.values) && message.values.length === bytes.length
          && message.values.every(value => value === null || typeof value === 'string')) {
          result = message.values;
        }
        finish();
      });
      child.once('exit', code => {
        if (code !== 0) return fail();
        exited = true;
        finish();
      });
      child.once('close', code => {
        if (exited && result !== undefined) return;
        if (code !== 0 || result === undefined) return fail();
        exited = true;
        finish();
      });
      child.send(payload, error => { if (error) child.kill(); });
    });
    // Never accept values from a replaced key. A completed probe with no matches
    // permits a confirmed reset, but a discarded positive reply must be retried.
    const after = (JSON.parse(await fs.readFile(localState, 'utf8')) as { os_crypt?: { encrypted_key?: unknown } }).os_crypt?.encrypted_key;
    if (after !== original) {
      if (typeof after === 'string' && after && !values?.some(value => typeof value === 'string')) {
        throw new RemoteIdentityError(RemoteInitializationFailure.IdentityUnreadable, RemoteIdentityErrorReason.ProbeNoMatch);
      }
      throw new Error('Profile protection unavailable');
    }
    return values;
  } finally {
    await fs.rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}
