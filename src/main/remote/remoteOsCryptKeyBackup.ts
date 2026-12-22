import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const REMOTE_OS_CRYPT_KEY_RING_FILE = 'os-crypt-keys.json';
const KEY_RING_VERSION = 1;
const MAX_KEY_RING_ENTRIES = 4;
const MAX_LOCAL_STATE_BYTES = 1024 * 1024;
const MAX_KEY_RING_BYTES = 256 * 1024;
const MAX_ENCRYPTED_KEY_CHARS = 65536;

export interface RemoteLocalStateSnapshot {
  present: boolean;
  encryptedKey: string | null;
  mtimeMs: number | null;
}

export interface RemoteLocalStateDiagnostic {
  hasKeyRingBackup: boolean;
  hasLegacyProfileBackup: boolean;
  localStatePresent: boolean;
  localStateNewerThanIdentity?: boolean;
}

function isValidEncryptedKey(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ENCRYPTED_KEY_CHARS;
}

/** Read only the DPAPI-wrapped `os_crypt.encrypted_key` from Chromium `Local State`. Never exposes plaintext. */
export function readLocalStateEncryptedKey(userData: string): RemoteLocalStateSnapshot {
  const filename = path.join(userData, 'Local State');
  let present = false;
  let mtimeMs: number | null = null;
  try {
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) return { present: false, encryptedKey: null, mtimeMs: null };
    present = true;
    mtimeMs = stat.mtimeMs;
    if (stat.size <= 0 || stat.size > MAX_LOCAL_STATE_BYTES) return { present, encryptedKey: null, mtimeMs };
    const parsed = JSON.parse(fs.readFileSync(filename, 'utf8')) as { os_crypt?: { encrypted_key?: unknown } };
    const encryptedKey = isValidEncryptedKey(parsed?.os_crypt?.encrypted_key) ? parsed.os_crypt.encrypted_key : null;
    return { present, encryptedKey, mtimeMs };
  } catch {
    return { present, encryptedKey: null, mtimeMs };
  }
}

/** Read deduplicated DPAPI-wrapped `os_crypt.encrypted_key` history kept alongside `identity.bin`. */
export function readOsCryptKeyRing(identityDir: string): string[] {
  return tryReadOsCryptKeyRing(identityDir) ?? [];
}

/** A transient I/O error must never look like an empty ring to a writer or a reset. */
export function tryReadOsCryptKeyRing(identityDir: string): string[] | null {
  const filename = path.join(identityDir, REMOTE_OS_CRYPT_KEY_RING_FILE);
  let stat;
  try { stat = fs.lstatSync(filename); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_KEY_RING_BYTES) return null;
  let text: string;
  try { text = fs.readFileSync(filename, 'utf8'); }
  catch { return null; }
  try {
    const parsed = JSON.parse(text) as { version?: unknown; keys?: unknown };
    if (parsed?.version !== KEY_RING_VERSION || !Array.isArray(parsed.keys)) return [];
    const unique: string[] = [];
    for (const candidate of parsed.keys) {
      if (isValidEncryptedKey(candidate) && !unique.includes(candidate)) {
        unique.push(candidate);
        if (unique.length >= MAX_KEY_RING_ENTRIES) break;
      }
    }
    return unique;
  } catch {
    return [];
  }
}

/**
 * Persist the current DPAPI-wrapped `os_crypt.encrypted_key` into the active identity directory
 * outside `userData`. Only writes when the newest key changed, and never blocks normal startup.
 */
export function syncOsCryptKeyRing(identityDir: string, userData: string): boolean {
  return updateKeyRing(identityDir, userData) === true;
}

/** An unchanged head is already durable. Only a pending write needs a retry. */
export function ensureOsCryptKeyRing(identityDir: string, userData: string): boolean {
  return updateKeyRing(identityDir, userData) !== null;
}

// true = written, false = already current, null = not yet available.
function updateKeyRing(identityDir: string, userData: string): boolean | null {
  const localState = readLocalStateEncryptedKey(userData);
  if (!localState.encryptedKey) return null;
  try {
    const stat = fs.lstatSync(identityDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  const existing = tryReadOsCryptKeyRing(identityDir);
  if (!existing) return null;
  if (existing[0] === localState.encryptedKey) return false;
  const nextKeys = [localState.encryptedKey, ...existing.filter(key => key !== localState.encryptedKey)].slice(0, MAX_KEY_RING_ENTRIES);
  const target = path.join(identityDir, REMOTE_OS_CRYPT_KEY_RING_FILE);
  const temp = `${target}.${randomUUID()}.tmp`;
  const payload = JSON.stringify({ version: KEY_RING_VERSION, keys: nextKeys });
  try {
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
    return true;
  } catch {
    return null;
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch { /* Best-effort cleanup of temp file. */ }
  }
}

export function listLegacyLocalStateBackupCandidates(userData: string): string[] {
  const candidates = [path.join(userData, 'Local State.bak'), path.join(userData, 'Local State.old')];
  const parent = path.dirname(userData);
  const prefix = path.basename(userData).toLowerCase();
  try {
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const name = entry.name.toLowerCase();
      if (name === `${prefix}.bak` || name === `${prefix}.old` || name.startsWith(`${prefix}.old.`)) {
        candidates.push(path.join(parent, entry.name, 'Local State'));
      }
    }
  } catch {
    // Missing or unreadable parent directory just means no sibling backups are available.
  }
  return candidates;
}

export function hasLegacyLocalStateBackup(userData: string): boolean {
  for (const candidate of listLegacyLocalStateBackupCandidates(userData)) {
    try {
      const stat = fs.lstatSync(candidate);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size > 0 && stat.size <= MAX_LOCAL_STATE_BYTES) return true;
    } catch {
      // Skip missing or inaccessible backup candidate.
    }
  }
  return false;
}

export function hasWindowsKeyRecoveryCandidate(identityDir: string, userData: string): boolean {
  const currentKey = readLocalStateEncryptedKey(userData).encryptedKey;
  if (readOsCryptKeyRing(identityDir).some(key => key !== currentKey)) return true;
  return hasLegacyLocalStateBackup(userData);
}

/** Closed-set diagnostic flags only: never returns file paths, keys, or ciphertext contents. */
export function inspectLocalStateDiagnostic(identityDir: string, userData: string): RemoteLocalStateDiagnostic {
  const localState = readLocalStateEncryptedKey(userData);
  const hasKeyRingBackup = readOsCryptKeyRing(identityDir).length > 0;
  const hasLegacyProfileBackup = hasLegacyLocalStateBackup(userData);
  let localStateNewerThanIdentity: boolean | undefined;
  if (localState.mtimeMs !== null) {
    try {
      const identityStat = fs.lstatSync(path.join(identityDir, 'identity.bin'));
      if (identityStat.isFile() && !identityStat.isSymbolicLink()) {
        localStateNewerThanIdentity = localState.mtimeMs > identityStat.mtimeMs;
      }
    } catch {
      // Identity file may be absent or unreadable.
    }
  }
  return {
    hasKeyRingBackup,
    hasLegacyProfileBackup,
    localStatePresent: localState.present,
    ...(localStateNewerThanIdentity !== undefined ? { localStateNewerThanIdentity } : {}),
  };
}
