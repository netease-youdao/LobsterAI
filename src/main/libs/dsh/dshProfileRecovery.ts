import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { parseDocument } from 'yaml';

import { DshProfileRecoveryState as State } from '../../../shared/dshEngine/pluginRecovery';
import { isSocketBufferError } from '../loopbackSelfTest';
import {
  assertProfileDirectory, type FileImage, ProfileFile, profileFileStat, readProfileFile, sameProfileImage,
  withProfileWriterLocks, writeProfileFile,
} from './dshProfileFiles';
import { isWorkspaceRegistryStorageFailure } from './dshWorkspaceIndexRecovery';

// Keep this allowlist separate from plugin version rollback. No credentials,
// session storage, installed code or paths supplied by a snapshot are restored.
const Slot = { Manifest: 'manifest', Profile: 'profile', Home: 'home' } as const;
type Slot = typeof Slot[keyof typeof Slot];
const slots = Object.values(Slot);
const MAX_BYTES = 128 * 1024;
const RECOVERY_DIR = '.lobsterai-recovery';
const SNAPSHOT = 'last-good.json';

export function profileRecoveryDirectory(profile: string): string {
  return path.join(profile, RECOVERY_DIR);
}

/** Only requested by the local plugin settings view. A healthy snapshot
 * alone isn't an original file that the user needs to recover. */
export async function findProfileBackupDirectory(profile: string): Promise<string | undefined> {
  try {
    const dir = profileRecoveryDirectory(profile);
    for (const folder of [path.dirname(path.dirname(profile)), path.dirname(profile), profile, dir]) {
      if (!(await fs.promises.lstat(folder)).isDirectory()) return;
    }
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    if (entries.some(entry => entry.isFile() && /^(?:(?:manifest|home|profile)-\d+-[a-f0-9-]+\.bak|workspace-\d+-[a-f0-9-]+\.json\.bak|pre-v3-(?:workspace|schedule)\.json\.bak)$/.test(entry.name))) return dir;
  } catch {
    // Missing or inaccessible backup storage must not hide the repair controls.
  }
}

type Images = Record<Slot, FileImage | undefined>;
type Config = Record<Slot, string | null>;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function asConfig(images: Images): Config {
  return {
    manifest: images.manifest?.data.toString() ?? null,
    profile: images.profile?.data.toString() ?? null,
    home: images.home?.data.toString() ?? null,
  };
}

// Match DSH's YAML 1.2 core schema and loader list shape. The !!js scalar
// stays data: preflight must never evaluate an expression or import a plugin.
function valid(slot: Slot, text: string | null): boolean {
  if (text === null) return true;
  if (!text || text.includes('\0') || Buffer.byteLength(text) > MAX_BYTES) return false;
  try {
    if (slot === Slot.Manifest) {
      const value: unknown = JSON.parse(text);
      if (!isObject(value)) return false;
      if (value.dependencies !== undefined && (!isObject(value.dependencies)
        || Object.values(value.dependencies).some(spec => typeof spec !== 'string'))) return false;
      if (value.dsh === undefined) return true;
      if (!isObject(value.dsh)) return false;
      const profile = value.dsh.profile;
      return profile === undefined || (isObject(profile) && (profile.bundles === undefined
        || (Array.isArray(profile.bundles) && profile.bundles.every(name => typeof name === 'string' && name.trim()))));
    }
    if (text.trim() === '[]') return true;
    const doc = parseDocument(text, {
      schema: 'core', prettyErrors: false,
      customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => ({ __jsExpr: value }) }],
    });
    if (doc.errors.length || doc.warnings.length) return false;
    const rows: unknown = doc.toJS();
    return Array.isArray(rows) && rows.every(row => isObject(row)
      && (row.insert == null || (Array.isArray(row.insert) && row.insert.every(isObject))));
  } catch {
    return false;
  }
}

/** One instance per normal startup. Never called to repair a running Host. */
export class DshProfileRecovery {
  private readonly files: Record<Slot, string>;
  private readonly dir: string;
  private readonly snapshot: string;
  private starting?: Images;
  private largeConfig = false;

  constructor(private readonly profile: string, private readonly version: string | null) {
    const home = path.dirname(path.dirname(profile));
    this.files = {
      manifest: path.join(profile, ProfileFile.Manifest),
      profile: path.join(profile, ProfileFile.Patch),
      home: path.join(home, ProfileFile.Patch),
    };
    this.dir = profileRecoveryDirectory(profile);
    this.snapshot = path.join(this.dir, SNAPSHOT);
  }

  private checkDirectories(): void {
    assertProfileDirectory(path.dirname(this.files.home));
    assertProfileDirectory(path.dirname(this.profile));
    assertProfileDirectory(this.profile);
    assertProfileDirectory(path.join(this.profile, 'node_modules'));
    assertProfileDirectory(path.join(this.profile, 'node_modules', '@lobsterai'));
  }

  private read(): Images {
    this.checkDirectories();
    return {
      manifest: readProfileFile(this.files.manifest, MAX_BYTES),
      profile: readProfileFile(this.files.profile, MAX_BYTES),
      home: readProfileFile(this.files.home, MAX_BYTES),
    };
  }

  private ensureDirectory(): void {
    this.checkDirectories();
    assertProfileDirectory(this.dir);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private lastGood(current: Config, broken: Slot[]): Config | undefined {
    try {
      if (!this.version) return;
      assertProfileDirectory(this.dir);
      const saved = readProfileFile(this.snapshot, MAX_BYTES * 8);
      if (!saved) return;
      const record = JSON.parse(saved.data.toString());
      if (record?.version !== this.version || !isObject(record.config)) return;
      const config: Config = record.config;
      if (record.checksum !== digest(JSON.stringify(config))) return;
      // A since-edited sibling, including an intentional deletion, invalidates
      // this composition. Never restore across unrelated plugin changes.
      for (const key of slots) {
        const value = config[key];
        if (value !== null && typeof value !== 'string') return;
        if (!valid(key, value) || (!broken.includes(key) && value !== current[key])) return;
      }
      if (!config.manifest) return;
      return config;
    } catch {
      return;
    }
  }

  async prepare(manual = false, cancelled = () => false): Promise<State | undefined> {
    try {
      this.checkDirectories();
      // Do not parse arbitrarily large YAML on Electron's main thread or
      // reject a valid, large configuration. Let the child validate it.
      const stats = slots.map(key => profileFileStat(this.files[key]));
      this.largeConfig = stats.some(stat => stat && stat.size > MAX_BYTES);
      if (this.largeConfig) return;
      const original = this.read();
      const config = asConfig(original);
      const broken = slots.filter(key => (original[key] && !isUtf8(original[key].data)) || !valid(key, config[key]));
      if (!broken.length) return;
      const previous = this.lastGood(config, broken);
      // A nonempty edit may be unfinished. Without a verified replacement
      // keep it in place until the user explicitly requests Quick Repair.
      if (!manual && broken.some(key => previous?.[key] == null && original[key]!.data.some(byte => byte !== 0))) {
        console.warn('[DshProfile] Keeping nonempty invalid configuration in place, affected=' + broken.join(','));
        return State.BaseConfig;
      }

      await delay(80);
      if (cancelled()) return State.BaseBlocked;
      this.checkDirectories();
      fs.mkdirSync(this.profile, { recursive: true, mode: 0o700 });
      return withProfileWriterLocks([this.files.manifest, this.files.home], () => {
        const check = this.read();
        if (slots.some(key => !sameProfileImage(original[key], check[key]))) return State.BaseBlocked;
        this.ensureDirectory();
        let usedDefault = false;
        for (const key of broken) {
          const file = this.files[key];
          const image = original[key]!;
          const replacement = previous?.[key];
          if (replacement == null) {
            // Missing is the DSH default for a patch. The profile manager
            // recreates a missing manifest with the managed bundle list.
            if (!sameProfileImage(image, readProfileFile(file, MAX_BYTES))) return State.BaseBlocked;
            const backup = path.join(this.dir, key + '-' + Date.now() + '-' + randomUUID() + '.bak');
            fs.renameSync(file, backup);
            if (process.platform !== 'win32') {
              try { fs.chmodSync(backup, 0o600); }
              catch { console.warn('[DshProfile] Preserved existing file mode in the private backup directory'); }
            }
            usedDefault = true;
          } else {
            // Windows can allow the backup but deny replacement of an open file.
            // Reuse a verified copy across retries of this exact revision only.
            const { dev, ino, mtimeNs, mtimeMs, ctimeNs } = image.stat;
            const id = createHash('sha256').update([dev, ino, mtimeNs, ctimeNs].join(':')).update(image.data).digest('hex');
            const backup = path.join(this.dir, key + '-' + (mtimeMs < 0n ? 0n : mtimeMs) + '-' + id + '.bak');
            const existing = readProfileFile(backup, MAX_BYTES);
            if (existing && !existing.data.equals(image.data)) return State.BaseBlocked;
            if (!existing) writeProfileFile(backup, image.data, null);
            if (!sameProfileImage(image, readProfileFile(file, MAX_BYTES))) return State.BaseBlocked;
            writeProfileFile(file, replacement, image.stat);
          }
          console.warn(`[DshProfile] Recovered ${key} bytes=${image.data.length} from=${replacement == null ? 'default' : 'snapshot'}`);
        }
        return usedDefault ? State.Defaults : State.Restored;
      });
    } catch (error) {
      console.warn('[DshProfile] Using base mode, profile unavailable:', (error as NodeJS.ErrnoException).code ?? 'unsafe');
      return State.BaseBlocked;
    }
  }

  /** Capture the exact files handed to the child after managed links and manifest are ready. */
  capture(): void {
    if (!this.largeConfig && this.version) this.starting = this.read();
  }

  hasOverrides(): boolean {
    return this.largeConfig || [this.starting?.profile, this.starting?.home]
      .some(image => image && image.data.toString().trim() !== '[]');
  }

  /** Only promote a configuration that was unchanged through authentication,
   * plugin verification, health and permission replay. Backup IO is optional. */
  commit(): void {
    const start = this.starting;
    if (!start?.manifest) return;
    try {
      const current = this.read();
      if (slots.some(key => !sameProfileImage(start[key], current[key]))) return;
      const config = asConfig(current);
      const checksum = digest(JSON.stringify(config));
      this.ensureDirectory();
      writeProfileFile(this.snapshot, JSON.stringify({ version: this.version, config, checksum }));
    } catch (error) {
      console.warn('[DshProfile] Could not save a healthy configuration:', (error as NodeJS.ErrnoException).code ?? 'unsafe');
    }
  }
}

export class DshExtensionBootError extends Error {}

/** Inspect before the 2 KB stderr tail can truncate the cause. A warning,
 * generic exit, network error or failed authentication is not a plugin fault. */
export class ExtensionBootDiagnostics {
  private failed = false;
  private protectedFailure = false;
  socketBufferFailure = false;
  workspaceStorageFailure = false;
  hostImportFailure?: { dependency: string; plugin: string };

  observe(line: string): void {
    // Keep only the first managed importer and package, never its path or the raw stderr line.
    if (!this.hostImportFailure && line.includes('ERR_MODULE_NOT_FOUND')) {
      const missing = /Cannot find package ['"](@deepseek-ai\/[\w-]+)['"] imported from .+?[\\/](?:managed-bundles[\\/]lobsterai-host|@lobsterai[\\/]dsh-bundle)[\\/]plugins[\\/]([\w-]+\.mjs)\b/.exec(line);
      if (missing) this.hostImportFailure = { dependency: missing[1], plugin: missing[2] };
    }
    if (isSocketBufferError(line)) this.socketBufferFailure = true;
    if (isWorkspaceRegistryStorageFailure(line)) this.workspaceStorageFailure = true;
    if (/credentials-local:|\.credentials\.yaml|host-authentication-token:|browser-session credential|\b(?:ENOSPC|EADDRINUSE|EACCES|EROFS|EPERM|SQLITE_CORRUPT|SQLITE_IOERR)\b/i.test(line)) {
      this.protectedFailure = true;
    }
    if (/^(?:(?:StartupError|Error): )?dsh: (?:startup failed: \d+ required plugins? did not activate|fatal load failure:)/.test(line)
      || /^Error: dsh: (?:failed to parse (?:overlay|patches) |(?:overlay|patches) (?:entry \d+ in )?).*[/\\]cordis\.patch\.yml(?:[: ]|$)/.test(line)) {
      this.failed = true;
    }
  }

  get canFallback(): boolean {
    return this.failed && !this.protectedFailure && !this.socketBufferFailure;
  }
}
