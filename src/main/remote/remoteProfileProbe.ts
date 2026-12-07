import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { app } from 'electron';

import { RemoteInitializationFailure } from '../../shared/remote/constants';
import { RemoteIdentityError } from './installationIdentity';

/** Only conventional local backups of this app's profile, never browser or other application profiles. */
export async function probeRemoteProfile(userData: string, bytes: Buffer[]): Promise<string[] | null> {
  if (process.platform !== 'win32') throw new RemoteIdentityError(RemoteInitializationFailure.IdentityUnreadable);
  const candidates = [path.join(userData, 'Local State.bak'), path.join(userData, 'Local State.old')];
  const parent = path.dirname(userData);
  const prefix = path.basename(userData).toLowerCase();
  for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const name = entry.name.toLowerCase();
    if (name === prefix + '.bak' || name === prefix + '.old' || name.startsWith(prefix + '.old.')) {
      candidates.push(path.join(parent, entry.name, 'Local State'));
    }
  }
  let incomplete = false;
  for (const candidate of candidates) {
    try {
      const values = await probeCandidate(candidate, bytes);
      if (values) return values;
    } catch { incomplete = true; }
  }
  if (incomplete) throw new Error('Remote profile check incomplete');
  return null;
}

async function probeCandidate(candidate: string, bytes: Buffer[]): Promise<string[] | null> {
  let stat;
  try { stat = await fs.lstat(candidate); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid recovery profile');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'lobster-remote-profile-'));
  try {
    const original = JSON.parse(await fs.readFile(candidate, 'utf8')).os_crypt?.encrypted_key;
    if (typeof original !== 'string' || !original.length) throw new Error('Missing profile protection');
    const localState = path.join(profile, 'Local State');
    await fs.writeFile(localState, JSON.stringify({ os_crypt: { encrypted_key: original } }), { mode: 0o600 });
    const values = await new Promise<string[] | null>((resolve, reject) => {
      const args = process.defaultApp ? [app.getAppPath()] : [];
      const child = spawn(process.execPath, [...args, '--lobster-remote-profile-check', '--user-data-dir=' + profile],
        { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
      let result: string[] | null | undefined;
      const timer = setTimeout(() => child.kill(), 20000);
      child.once('error', err => { clearTimeout(timer); reject(err); });
      child.once('message', (message: { match: boolean; values?: string[] }) => {
        if (message.match === false) result = null;
        else if (Array.isArray(message.values) && message.values.length === bytes.length) result = message.values;
      });
      child.once('close', code => {
        clearTimeout(timer);
        if (code === 0 && result !== undefined) resolve(result);
        else reject(new Error('Remote profile check unavailable'));
      });
      child.send({ ciphertexts: bytes.map(b => b.toString('base64')) }, error => { if (error) child.kill(); });
    });
    // Chromium can replace an unusable profile key; this is an inconclusive probe.
    if (JSON.parse(await fs.readFile(localState, 'utf8')).os_crypt?.encrypted_key !== original) {
      throw new Error('Profile protection unavailable');
    }
    return values;
  } finally { await fs.rm(profile, { recursive: true, force: true, maxRetries: 3 }); }
}
