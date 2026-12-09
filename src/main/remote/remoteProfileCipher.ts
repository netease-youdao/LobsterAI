import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { IdentityCipher } from './installationIdentity';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const recoveryDirectory = 'recovered-envelopes';

/** Keep original ciphertext and the single security journal in place across crashes and upgrades. */
export function profileCipher(directory: string, native: IdentityCipher): IdentityCipher {
  return {
    isEncryptionAvailable: () => native.isEncryptionAvailable(),
    encryptString: text => native.encryptString(text),
    decryptString: bytes => decryptProfileValue(directory, native, bytes),
  };
}

export function decryptProfileValue(directory: string, native: Pick<IdentityCipher, 'decryptString'>, bytes: Buffer): string {
  try { return native.decryptString(bytes); } catch (error) {
    const source = digest(bytes);
    const file = path.join(directory, recoveryDirectory, source);
    if (!fs.existsSync(file)) throw error;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 65536) throw error;
    const envelope = JSON.parse(native.decryptString(fs.readFileSync(file)));
    if (envelope.source !== source || typeof envelope.value !== 'string') throw error;
    return envelope.value;
  }
}

export function saveRecoveredEnvelope(directory: string, native: IdentityCipher, bytes: Buffer, value: string): void {
  const source = digest(bytes);
  const text = JSON.stringify({ source, value });
  const encrypted = native.encryptString(text);
  if (native.decryptString(encrypted) !== text) throw new Error('Credential protection unavailable');
  const root = path.join(directory, recoveryDirectory);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(root).isDirectory()) throw new Error('Invalid recovery directory');
  const file = path.join(root, source);
  const temp = file + '.' + randomUUID() + '.pending';
  try {
    fs.writeFileSync(temp, encrypted, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}
