// SQLite rolls back uncommitted rows itself. File publication needs its own
// write-ahead record, including when the process dies before a catch can run.
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type Database from 'better-sqlite3';

import { AgentId } from '../../shared/agent/constants';
import { DSH_PROFILE_DIR_NAME, LEGACY_OPENCLAW_BACKUP_DIR_NAME, WORKSPACES_DIR_NAME } from '../../shared/dshEngine/hostConstants';
import { MIGRATION_V2_COMPLETED_KV_KEY } from '../../shared/migration/constants';
import { cpRecursiveSync } from '../fsCompat';
import { WorkspaceFileName } from '../memory/lobsterMemoryService';
import { verifyInterruptedMigration } from './legacyMigrationSafety';

const MANIFEST = 'migration-manifest.jsonl';
const STAGING = 'pending-files';
const ORIGINALS = 'originals';
const MCP_PACKAGES = 'mcp-packages';
const Mutation = {
  Header: 'header',
  Publish: 'publish',
  Move: 'move',
  Directory: 'directory',
} as const;

type Entry =
  | { kind: typeof Mutation.Directory; target: string }
  | { kind: typeof Mutation.Move; target: string; identity: string }
  | { kind: typeof Mutation.Publish; target: string; identity: string; digest: string; original?: string };

const stat = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
function identity(file: string): string {
  const info = fs.lstatSync(file, { bigint: true });
  return `${info.dev}:${info.ino}`;
}

// Check content as well as inode before undoing a published file or skill.
// A directory is hashed in stable order without following embedded symlinks.
function fingerprint(file: string): string {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  function visit(item: string): void {
    const info = fs.lstatSync(item);
    hash.update(JSON.stringify([path.relative(file, item), info.mode, info.isFile() ? info.size : 0]));
    if (info.isFile()) {
      const fd = fs.openSync(item, 'r');
      try {
        let bytes: number;
        while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, bytes));
      } finally {
        fs.closeSync(fd);
      }
    } else if (info.isSymbolicLink()) hash.update(JSON.stringify(fs.readlinkSync(item)));
    else if (info.isDirectory()) {
      for (const name of fs.readdirSync(item).sort()) visit(path.join(item, name));
    } else throw new Error('Unsupported migration file');
  }
  visit(file);
  return hash.digest('hex');
}

function directoryExists(dir: string): boolean {
  const info = stat(dir);
  if (info && !info.isDirectory()) throw new Error('Unsafe migration directory');
  return !!info;
}

// A rename on POSIX silently replaces an intervening editor save. Hard links
// install an already-complete file exclusively on NTFS, APFS and ext4. Volumes
// without link support still have exclusive creation via COPYFILE_EXCL.
function installFile(source: string, target: string): void {
  try {
    fs.linkSync(source, target);
  } catch (error) {
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw error;
    }
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
  }
}

function resolveTarget(root: string, relative: string, directory = false): string {
  const parts = relative.split(path.sep);
  if (parts.some(name => !name || name === '.' || name === '..' || /[:/\\]/.test(name))) {
    throw new Error('Invalid migration path');
  }
  const [top, second] = parts;
  const valid = (top === WORKSPACES_DIR_NAME && (directory || (parts.length >= 3 && relative.endsWith('.md'))))
    || (top === 'auth' && (directory ? parts.length === 1 : parts.length === 2 && second === 'xai-oauth.json'))
    || (top === 'SKILLs' && parts.length === (directory ? 1 : 2))
    || (top === 'cowork-image-originals' && (directory ? parts.length < 3 : parts.length === 3))
    || (top === DSH_PROFILE_DIR_NAME && ((directory && parts.length === 1)
      || (second === 'sessions' && (directory ? parts.length < 5 : parts.length === 5))))
    || (top === MCP_PACKAGES && (directory ? parts.length === 1 : parts.length <= 2));
  if (!valid) throw new Error('Invalid migration destination');
  let parent = root;
  for (const name of parts.slice(0, -1)) {
    parent = path.join(parent, name);
    directoryExists(parent);
  }
  const target = path.join(root, relative);
  if (stat(target)?.isSymbolicLink()) throw new Error('Refusing linked migration destination');
  return target;
}

export class LegacyMigrationFiles {
  readonly staging: string;
  private readonly manifest: string;

  constructor(private readonly root: string, backupDir: string) {
    this.manifest = path.join(backupDir, MANIFEST);
    this.staging = path.join(backupDir, STAGING);
  }

  static begin(root: string, backupDir: string, sqlitePath: string): LegacyMigrationFiles {
    const files = new LegacyMigrationFiles(root, backupDir);
    fs.mkdirSync(files.staging, { mode: 0o700 });
    const header = { kind: Mutation.Header, database: identity(sqlitePath) };
    const temporary = files.manifest + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(header) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(temporary, files.manifest);
    return files;
  }

  private record(entry: Entry): void {
    fs.appendFileSync(this.manifest, JSON.stringify(entry) + '\n', { flush: true });
  }

  private prepare(target: string): string {
    const relative = path.relative(this.root, target);
    resolveTarget(this.root, relative);
    let parent = this.root;
    for (const name of relative.split(path.sep).slice(0, -1)) {
      parent = path.join(parent, name);
      if (directoryExists(parent)) continue;
      this.record({ kind: Mutation.Directory, target: path.relative(this.root, parent) });
      fs.mkdirSync(parent, { mode: 0o700 });
    }
    return relative;
  }

  // Only MEMORY.md and xAI may be replaced. The transform runs on a
  // private copy. Detect concurrent edits before publishing the result.
  stageOriginal(target: string): string | undefined {
    const relative = path.relative(this.root, target);
    resolveTarget(this.root, relative);
    if (!stat(target)) return;
    const staged = path.join(this.staging, relative);
    fs.mkdirSync(path.dirname(staged), { recursive: true });
    fs.copyFileSync(target, staged, fs.constants.COPYFILE_EXCL);
    return fingerprint(staged);
  }

  publish(staged: string, target: string, previous?: string): void {
    const relative = this.prepare(target);
    const current = stat(target);
    if ((current && fingerprint(target)) !== previous) throw new Error('Migration destination changed');
    const digest = fingerprint(staged);
    if (previous === digest) return;
    const before = path.join(this.staging, ORIGINALS, relative);
    const entry = { kind: Mutation.Publish, target: relative, identity: identity(staged), digest, original: previous };
    this.record(entry);
    resolveTarget(this.root, relative);
    if (previous) {
      // The manifest flush can take long enough for another writer to save.
      // Move the actual live file aside, then validate what we captured. A
      // racing save is thus recoverable even after our last preflight check.
      if (fingerprint(target) !== previous) throw new Error('Migration original changed during publication');
      fs.mkdirSync(path.dirname(before), { recursive: true });
      fs.renameSync(target, before);
      if (fingerprint(before) !== previous) throw new Error('Migration original changed during backup');
    }
    if (stat(staged)?.isFile()) {
      installFile(staged, target);
      const installed = identity(target);
      if (installed !== entry.identity) {
        if (fingerprint(target) !== digest) throw new Error('Migration copy changed during publication');
        // An exclusive copy (unlike a hard link) has its own inode.
        this.record({ ...entry, identity: installed });
      }
      fs.unlinkSync(staged);
    } else {
      if (stat(target)) throw new Error('Migration destination changed during publication');
      fs.renameSync(staged, target);
    }
  }

  write(target: string, contents: Buffer): void {
    const staged = path.join(this.staging, randomUUID());
    fs.writeFileSync(staged, contents, { mode: 0o600, flag: 'wx' });
    this.publish(staged, target);
  }

  publishImage(staged: string): string {
    const target = resolveTarget(this.root, path.relative(this.staging, staged));
    if (!stat(target)) this.publish(staged, target);
    return target;
  }

  publishWorkspaces(previousMemory: string | undefined): void {
    const staged = path.join(this.staging, WORKSPACES_DIR_NAME);
    if (!directoryExists(staged)) return;
    // Only publish source documents. The disposable FTS index is rebuilt
    // from the live files on search, preserving unrelated agents' data.
    for (const item of fs.readdirSync(staged, { recursive: true, withFileTypes: true })) {
      if (!item.isFile() || !item.name.endsWith('.md')) continue;
      const file = path.join(item.parentPath, item.name);
      const relative = path.relative(this.staging, file);
      const target = resolveTarget(this.root, relative);
      if (relative === path.join(WORKSPACES_DIR_NAME, AgentId.Main, WorkspaceFileName.Memory)) {
        this.publish(file, target, previousMemory);
      } else if (!stat(target)) {
        this.publish(file, target);
      }
    }
  }

  installSkill(source: string, target: string): boolean | undefined {
    const staged = path.join(this.staging, randomUUID());
    try {
      if (!fs.statSync(source).isDirectory()) return;
      const manifest = path.join(source, 'SKILL.md');
      if (!stat(manifest) || !fs.statSync(manifest).isFile()) return;
      cpRecursiveSync(source, staged, { dereference: true, force: false });
      if (!stat(path.join(staged, 'SKILL.md'))?.isFile()) throw new Error('Missing staged skill manifest');
    } catch (error) {
      // Keep a broken skill in OpenClaw for repair without publishing a partial copy.
      if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      console.warn('[MigrationV2] Skipped incomplete legacy skill', path.basename(target));
      return false;
    }
    this.publish(staged, target);
    return true;
  }

  relocateMcpPackages(): void {
    const legacy = path.join(this.root, 'openclaw');
    const source = path.join(legacy, MCP_PACKAGES);
    const target = path.join(this.root, MCP_PACKAGES);
    if (!directoryExists(legacy) || !directoryExists(source)) return;
    if (!directoryExists(target) && this.movePackage(target)) return;
    for (const name of fs.readdirSync(source)) {
      const destination = path.join(target, name);
      if (stat(destination) || this.movePackage(destination)) continue;
      // Cross-device copies preserve the original until commit.
      const staged = path.join(this.staging, randomUUID());
      fs.cpSync(path.join(source, name), staged, { recursive: true, verbatimSymlinks: true });
      this.publish(staged, destination);
    }
  }

  private movePackage(target: string): boolean {
    const relative = this.prepare(target);
    const from = resolveTarget(path.join(this.root, 'openclaw'), relative);
    const source = identity(from);
    this.record({ kind: Mutation.Move, target: relative, identity: source });
    resolveTarget(this.root, relative);
    if (stat(target) || identity(from) !== source) throw new Error('MCP package changed during migration');
    try {
      fs.renameSync(from, target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      return false;
    }
  }

  private undo(entry: Entry): void {
    const target = resolveTarget(this.root, entry.target, entry.kind === Mutation.Directory);
    const current = stat(target);
    if (entry.kind === Mutation.Directory) {
      if (current && !fs.readdirSync(target).length) fs.rmdirSync(target);
      return;
    }
    if (entry.kind === Mutation.Move) {
      if (entry.target.split(path.sep)[0] !== MCP_PACKAGES) throw new Error('Invalid package move');
      const legacy = path.join(this.root, 'openclaw');
      directoryExists(legacy);
      const original = resolveTarget(legacy, entry.target);
      if (stat(original) && identity(original) === entry.identity) return; // Not moved or already restored.
      if (stat(original) || !current || identity(target) !== entry.identity) throw new Error('MCP package ownership changed');
      fs.renameSync(target, original);
      return;
    }
    if (entry.kind !== Mutation.Publish) throw new Error('Unknown migration operation');
    if (!current && !entry.original) return;
    const originals = path.join(this.staging, ORIGINALS);
    const before = entry.original && directoryExists(originals) ? resolveTarget(originals, entry.target) : undefined;
    const saved = before && stat(before);
    if (saved && !saved.isFile()) throw new Error('Invalid migration original');
    if (saved && !current) {
      // Interrupted after taking the original aside and before installation.
      installFile(before, target);
      return;
    }
    // A rejected exclusive install leaves the staged file untouched. The
    // destination belongs to the other writer and must survive this retry.
    const staged = resolveTarget(this.staging, entry.target);
    if (!saved && stat(staged) && identity(staged) === entry.identity && (!current || identity(target) !== entry.identity)) {
      return;
    }
    const digest = current && fingerprint(target);
    if (entry.original && (digest === entry.original || (saved && identity(target) === identity(before)))) return;
    if (!current || identity(target) !== entry.identity || digest !== entry.digest) {
      throw new Error('Refusing to overwrite a file edited after migration');
    }
    if (entry.original) {
      if (!saved || fingerprint(before) !== entry.original) throw new Error('Migration backup changed');
      fs.renameSync(target, path.join(this.staging, randomUUID()));
      installFile(before, target);
    } else {
      // Move the entire item out atomically. Recursive deletion is restartable
      // in private storage even when a skill has thousands of files.
      fs.renameSync(target, path.join(this.staging, randomUUID()));
    }
  }

  rollback(sqlitePath: string): void {
    if (!stat(this.manifest)?.isFile()) throw new Error('Missing migration file manifest');
    directoryExists(this.staging);
    const lines = fs.readFileSync(this.manifest, 'utf8').split('\n');
    // An append interrupted before its newline cannot have published its file.
    lines.pop();
    const header = JSON.parse(lines.shift() ?? '');
    if (header.kind !== Mutation.Header || header.database !== identity(sqlitePath)) {
      throw new Error('Incorrect migration database');
    }
    for (const line of lines.reverse()) this.undo(JSON.parse(line));
    this.finish();
  }

  finish(): void {
    if (directoryExists(this.staging)) fs.rmSync(this.staging, { recursive: true, force: true });
    fs.unlinkSync(this.manifest);
  }
}

// Run before the normal completed/fresh-install guards. A committed migration
// only needs cleanup, even if the process died before exporting the report.
export function recoverLegacyMigrationFiles(root: string, db?: Database.Database): void {
  const backups = path.join(root, LEGACY_OPENCLAW_BACKUP_DIR_NAME);
  if (!directoryExists(backups)) return;
  const pending = fs.readdirSync(backups, { withFileTypes: true })
    .filter(item => item.isDirectory() && stat(path.join(backups, item.name, MANIFEST)));
  if (!pending.length) return;
  if (!db) throw new Error('Missing database for interrupted migration');
  if (pending.length !== 1 || !/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-[a-zA-Z0-9]{6})?$/.test(pending[0].name)) {
    throw new Error('Unknown or ambiguous interrupted migration');
  }
  const backupDir = path.join(backups, pending[0].name);
  const files = new LegacyMigrationFiles(root, backupDir);
  db.transaction(() => {
    const kv = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='kv'").get();
    const marker = kv && db.prepare('SELECT value FROM kv WHERE key = ?').pluck().get(MIGRATION_V2_COMPLETED_KV_KEY);
    if (!marker) {
      verifyInterruptedMigration(db, backupDir);
      files.rollback(db.name);
    } else if (JSON.parse(String(marker)).backupDir === backupDir) {
      files.finish();
    } else throw new Error('Migration backup does not match the database');
  }).immediate();
}
