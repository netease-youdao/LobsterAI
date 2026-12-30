// Copied next to dsh-atomic-write/lib/index.js. Keep the upstream PID + LF
// format so older desktop and CLI processes still use the very same lock.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, toNamespacedPath } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const EMPTY_GRACE_MS = 1_000;
const nonce = () => randomBytes(12).toString('hex');

export function isLobsterCredentialFile(filename, env = process.env) {
  const home = env.DSH_HOME;
  return Boolean(home && isAbsolute(home) && basename(home) === 'dsh-profile'
    && env.DSH_AGENTS_HOME === join(home, 'agents-home')
    && filename === join(home, '.credentials.yaml'));
}

// MoveFileExW without REPLACE_EXISTING or COPY_ALLOWED is a same-volume,
// no-clobber publish, including on Windows volumes without hard links.
function publishWindows(file, lockPath, kernel) {
  const move = kernel.func('__stdcall', 'MoveFileExW', 'int', ['str16', 'str16', 'uint']);
  const lastError = kernel.func('__stdcall', 'GetLastError', 'uint', []);
  if (move(toNamespacedPath(file), toNamespacedPath(lockPath), 0)) return;
  const win32 = lastError();
  const code = win32 === 80 || win32 === 183 ? 'EEXIST'
    : win32 === 5 || win32 === 32 ? 'EPERM' : 'EIO';
  throw Object.assign(new Error('DSH credential lock publication failed: ' + code + ' (Win32 ' + win32 + ')'), { code });
}

let kernel32;
async function windowsKernel() {
  return kernel32 ??= (await import('koffi')).default.load('kernel32.dll');
}

function movePosix(lib, fd, from, to) {
  if (process.platform === 'darwin') {
    const rename = lib.func('int renameatx_np(int, const char *, int, const char *, unsigned int)');
    return rename(fd, basename(from), fd, basename(to), 4) === 0; // RENAME_EXCL
  }
  const rename = lib.func('int renameat2(int, const char *, int, const char *, unsigned int)');
  return rename(fd, basename(from), fd, basename(to), 1) === 0; // RENAME_NOREPLACE
}

export async function publishCredentialLock(lockPath) {
  const busy = () => Object.assign(new Error('Credential lock already exists'), { code: 'EEXIST' });
  if (snapshot(lockPath)) throw busy(); // Skip temp file churn during contention.
  const file = lockPath + '.pending-' + nonce();
  const handle = await open(file, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(String(process.pid) + '\n');
    } finally {
      await handle.close();
    }
    if (process.platform === 'win32') return publishWindows(file, lockPath, await windowsKernel());
    const koffi = (await import('koffi')).default;
    const fd = openSync(dirname(lockPath), constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      if (!movePosix(koffi.load(null), fd, file, lockPath)) {
        const errno = koffi.errno();
        if (errno === koffi.os.errno.EEXIST) throw busy();
        const code = ['EACCES', 'EPERM', 'EROFS'].find(name => koffi.os.errno[name] === errno) ?? 'EIO';
        throw Object.assign(new Error('DSH credential lock publication failed: ' + code + ' (errno ' + errno + ')'), { code });
      }
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    await unlink(file).catch(() => {});
    throw error;
  }
}

function snapshot(path) {
  return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

function sameIdentity(a, b) {
  return Boolean(a && b && a.ino !== 0n && a.ino === b.ino && a.dev === b.dev);
}

function sameFile(a, b) {
  return sameIdentity(a, b) && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
}

// Other startup services create siblings in this directory. That changes
// directory timestamps without replacing the directory or touching the lock.
function sameDirectory(a, b) {
  return sameIdentity(a, b) && a.isDirectory() && b.isDirectory();
}

function regularLock(file) {
  return file?.isFile() && file.nlink === 1n
    && (process.platform === 'win32' || file.uid === BigInt(process.getuid()));
}

// Do not let upstream follow a link or read a pipe as a PID record.
export function canProbeCredentialOwner(lockPath) {
  const file = snapshot(lockPath);
  return regularLock(file) && file.size > 0n && file.size <= 11n;
}

// Win64 BY_HANDLE_FILE_INFORMATION and FILE_RENAME_INFO. The exclusive
// handle conflicts with an old wx writer even if it is suspended before its
// first write. Recheck identity and rename by that handle, never by path.
export function quarantineWindows(lockPath, backup, expected, kernel) {
  const bind = (name, args, result = 'int') => kernel.func('__stdcall', name, result, args);
  const create = bind('CreateFileW', ['str16', 'uint', 'uint', 'void *', 'uint', 'uint', 'intptr'], 'intptr');
  const info = bind('GetFileInformationByHandle', ['intptr', 'void *']);
  const rename = bind('SetFileInformationByHandle', ['intptr', 'int', 'void *', 'uint']);
  const close = bind('CloseHandle', ['intptr']);
  // DELETE | FILE_READ_ATTRIBUTES, no sharing, OPEN_EXISTING, OPEN_REPARSE_POINT.
  const handle = create(toNamespacedPath(lockPath), 0x10080, 0, null, 3, 0x200000, 0);
  if (handle === -1 || handle === -1n || !handle) return false;
  try {
    const meta = Buffer.alloc(52);
    if (!info(handle, meta) || (meta.readUInt32LE(0) & 0x410) !== 0
        || meta.readBigUInt64LE(32) !== 0n || meta.readUInt32LE(40) !== 1) return false;
    const ino = (BigInt(meta.readUInt32LE(44)) << 32n) | BigInt(meta.readUInt32LE(48));
    if (ino === 0n || ino !== expected.ino || BigInt(meta.readUInt32LE(28)) !== expected.dev) return false;
    const name = Buffer.from(backup, 'utf16le');
    const target = Buffer.alloc(20 + name.length + 2); // ReplaceIfExists = false, RootDirectory = NULL
    target.writeUInt32LE(name.length, 16);
    name.copy(target, 20);
    return rename(handle, 3, target, target.length) !== 0; // FileRenameInfo
  } finally {
    close(handle);
  }
}

// An advisory flock between repairers cannot exclude legacy wx writers.
// On Darwin ask the kernel for this user's open references. On Linux a
// read lease is refused while any process has the file open for writing.
function noLegacyWriter(lib, path, expected) {
  if (process.platform === 'darwin') {
    const list = lib.func('int proc_listpidspath(uint32_t, uint32_t, const char *, uint32_t, void *, int)');
    return list(4, process.getuid(), path, 0, Buffer.alloc(4096), 4096) === 0; // PROC_UID_ONLY
  }
  if (process.platform !== 'linux') return false;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(expected, fstatSync(fd, { bigint: true }))) return false;
    const fcntl = lib.func('int fcntl(int, int, ...)');
    if (fcntl(fd, 1024, 'int', 0) !== 0) return false; // F_SETLEASE, F_RDLCK
    return fcntl(fd, 1024, 'int', 2) === 0; // F_UNLCK
  } finally {
    closeSync(fd);
  }
}

function quarantinePosix(path, backup, expected, parent, lib) {
  // Serialize cooperating recoveries on the directory inode, without
  // leaving another claim file behind on a crash. Recheck under that lock.
  const fd = openSync(dirname(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
  try {
    const flock = lib.func('int flock(int, int)');
    if (flock(fd, 2 | 4) !== 0 || !sameDirectory(parent, fstatSync(fd, { bigint: true }))) return false;
    if (!noLegacyWriter(lib, path, expected)) return false;
    const current = snapshot(path);
    if (!regularLock(current) || current.size !== 0n || !sameFile(expected, current)) return false;
    return movePosix(lib, fd, path, backup);
  } finally {
    closeSync(fd);
  }
}

export async function recoverCredentialLock(filename, signal) {
  if (!isLobsterCredentialFile(filename)) return false;
  const path = filename + '.lock';
  try {
    const first = snapshot(path);
    if (!regularLock(first) || first.size !== 0n || first.ino === 0n
        || Date.now() - Number(first.mtimeMs) < EMPTY_GRACE_MS) return false;
    const parent = snapshot(dirname(path));
    if (!parent?.isDirectory()) return false;
    const [koffi] = await Promise.all([import('koffi'), wait(75, undefined, { signal })]);
    const current = snapshot(path);
    if (!regularLock(current) || current.size !== 0n || !sameFile(first, current)
        || !sameDirectory(parent, snapshot(dirname(path)))) return false;
    const backup = path + '.recovered-' + nonce();
    const recovered = process.platform === 'win32'
      ? quarantineWindows(path, backup, current, await windowsKernel())
      : quarantinePosix(path, backup, current, parent, koffi.default.load(null));
    if (recovered) console.warn('[DshCredentials] Quarantined an abandoned empty credential lock');
    return recovered;
  } catch {
    // An uncertain owner, denied probe or unsupported filesystem is never
    // permission to break exclusion. Readers can still use a valid document.
    signal?.throwIfAborted();
    return false;
  }
}
