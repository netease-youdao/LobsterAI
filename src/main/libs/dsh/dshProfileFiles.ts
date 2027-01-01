import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ProfileFile = {
  Manifest: 'package.json',
  Patch: 'cordis.patch.yml',
  Root: 'cordis.yml',
  Workspace: 'pnpm-workspace.yaml',
} as const;

const RECOVERY_DIR = '.lobsterai-recovery';

export function profileRecoveryDirectory(profile: string): string {
  return path.join(profile, RECOVERY_DIR);
}

export function assertProfileDirectory(directory: string): void {
  const info = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (info && !info.isDirectory()) throw new Error('Redirected DSH config directory');
}

export function profileFileStat(file: string): fs.BigIntStats | undefined {
  const current = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (current && (!current.isFile() || current.nlink !== 1n)) throw new Error('Unexpected DSH config file type');
  return current;
}

export function sameProfileFile(a?: fs.BigIntStats, b?: fs.BigIntStats): boolean {
  if (!a || !b) return a === b;
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

export interface FileImage {
  stat: fs.BigIntStats;
  data: Buffer;
}

export function readProfileFile(file: string, max: number): FileImage | undefined {
  const stat = profileFileStat(file);
  if (!stat) return;
  if (stat.size > max) throw new Error('Unsupported profile file');
  const data = fs.readFileSync(file);
  if (BigInt(data.length) !== stat.size || !sameProfileFile(stat, profileFileStat(file))) throw new Error('Profile changed during read');
  return { stat, data };
}

export function sameProfileImage(a?: FileImage, b?: FileImage): boolean {
  if (!a || !b) return a === b;
  return sameProfileFile(a.stat, b.stat) && a.data.equals(b.data);
}

function exited(record: string): boolean {
  const pid = Number(record);
  if (!/^\d+\n$/.test(record) || !pid || pid > 2147483647 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

// Match dsh-atomic-write's claim protocol. Never remove an empty lock,
// a reused PID, or a lock whose owner cannot be positively ruled out.
function checkExitedWriter(lock: string): void {
  const before = readProfileFile(lock, 24);
  if (!before) return;
  const record = before.data.toString();
  if (!exited(record)) return;
  const claim = lock + '.takeover-' + createHash('sha256').update(record).digest('hex').slice(0, 16);
  fs.writeFileSync(claim, process.pid + '\n', { flag: 'wx', mode: 0o600 });
  try {
    if (sameProfileImage(before, readProfileFile(lock, 24)) && exited(record)) fs.unlinkSync(lock);
  } finally {
    fs.unlinkSync(claim);
  }
}

// Same exclusion order and PID format as DSH ConfigEditor. An unknown writer
// means "use an isolated profile", never permission to take its lock.
export function withProfileWriterLocks<T>(files: string[], run: () => T): T {
  const held = new Map<string, fs.BigIntStats>();
  try {
    for (const file of files) {
      const lock = file + '.lock';
      checkExitedWriter(lock);
      const fd = fs.openSync(lock, 'wx', 0o600);
      try {
        held.set(lock, fs.fstatSync(fd, { bigint: true }));
        fs.writeFileSync(fd, process.pid + '\n');
      } finally {
        fs.closeSync(fd);
      }
    }
    return run();
  } finally {
    for (const [lock, owner] of [...held].reverse()) {
      const current = fs.lstatSync(lock, { bigint: true, throwIfNoEntry: false });
      if (current?.dev === owner.dev && current.ino === owner.ino) fs.unlinkSync(lock);
    }
  }
}

/** Publish only complete files. Never truncate a working manifest or follow a redirected target. */
export function writeProfileFile(file: string, content: string | Buffer, expected?: fs.BigIntStats | null): void {
  assertProfileDirectory(path.dirname(file));
  const current = profileFileStat(file);
  if (expected !== undefined && !sameProfileFile(expected ?? undefined, current)) throw new Error('DSH config changed during edit');
  const bytes = typeof content === 'string' ? Buffer.from(content) : content;
  if (current?.size === BigInt(bytes.length) && fs.readFileSync(file).equals(bytes)) return;
  const tmp = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    assertProfileDirectory(path.dirname(file));
    if (!sameProfileFile(current, profileFileStat(file))) throw new Error('DSH config changed before commit');
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}
