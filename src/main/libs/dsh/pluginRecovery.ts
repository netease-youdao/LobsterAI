import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { DSH_CHANNELS_BUNDLE_NAME, DSH_HOST_BUNDLE_NAME, DshPluginHealth } from '../../../shared/dshEngine/hostConstants';
import {
  type PluginRecoveryStatus, RECOVERABLE_PLUGINS, RecoveryError, RecoveryPhase, RestoreReason,
} from '../../../shared/dshEngine/pluginRecovery';
import type { DshTypertClient } from './dshTypertClient';
import { pluginHealth } from './pluginHealth';

// Only these paths move. Never roll back the home, generated projects, credentials,
// user patch files, session logs, private plugin data, or host-managed workspaces.
const parts = ['package.json', 'pnpm-lock.yaml', 'node_modules'];
const config = ['cordis.patch.yml', 'pnpm-workspace.yaml'];
const managedLinks = [DSH_HOST_BUNDLE_NAME, DSH_CHANNELS_BUNDLE_NAME].map(name => path.join('node_modules', name));
const revisions = new Set(Object.values(RecoveryPhase));
type Change = { name: string; from: string; to: string };
interface Journal extends Change {
  id: string;
  phase: RecoveryPhase;
  original: string[];
  source: string;
  candidate: string;
  installed?: string;
  reason?: RestoreReason;
}

async function stat(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function writeAtomically(file: string, value: object) {
  const tmp = file + '.' + randomUUID();
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, file);
}

// Hash paths, link targets and bytes. Do not traverse links into another profile.
// Only called while staging or changing versions, never on an ordinary startup.
async function fingerprint(root: string, names: string[]) {
  const hash = createHash('sha256');
  const visit = async (relative: string): Promise<void> => {
    const target = path.join(root, relative);
    const info = await stat(target);
    hash.update(relative).update('\0');
    if (!info) { hash.update('missing'); return; }
    if (info.isSymbolicLink()) {
      const link = await fs.readlink(target);
      const relativeTarget = path.relative(path.join(root, 'node_modules'), path.resolve(path.dirname(target), link));
      if (!managedLinks.includes(relative) && (path.isAbsolute(link) || path.isAbsolute(relativeTarget)
        || relativeTarget === '..' || relativeTarget.startsWith('..' + path.sep))) {
        throw new Error('External plugin link is not recoverable');
      }
      hash.update('link').update(link).update('\0');
    } else if (info.isDirectory()) {
      hash.update('directory');
      for (const name of (await fs.readdir(target)).sort()) await visit(path.join(relative, name));
    } else if (info.isFile()) {
      hash.update(`file:${info.size}\0`);
      if (info.size < 1024 * 1024) hash.update(await fs.readFile(target));
      else for await (const chunk of createReadStream(target)) hash.update(chunk);
    } else {
      throw new Error('Unsupported plugin file');
    }
  };
  for (const name of names) await visit(name);
  return hash.digest('hex');
}

export class PluginRecovery {
  readonly root: string;
  private readonly marker: string;
  private readonly safeMarker: string;
  private active?: Journal;
  private busy = false;

  constructor(private readonly profile: string, private readonly automaticBase = () => false) {
    this.root = path.join(path.dirname(profile), '.lobsterai-recovery');
    this.marker = path.join(this.root, 'change.json');
    this.safeMarker = path.join(this.root, 'base-only');
  }

  get switching(): boolean {
    return !!this.active;
  }

  private async checkRoot(create = false) {
    if (create) await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const info = await stat(this.root);
    if (info && !info.isDirectory()) throw new Error('Invalid recovery directory');
  }

  private async read(): Promise<Journal | undefined> {
    await this.checkRoot();
    const marker = await stat(this.marker);
    if (!marker) return undefined;
    if (!marker.isFile()) throw new Error('Invalid recovery marker');
    const data: Journal = JSON.parse(await fs.readFile(this.marker, 'utf8'));
    if (typeof data.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(data.id)
      || !RECOVERABLE_PLUGINS.includes(data.name) || !(await stat(path.join(this.root, data.id)))?.isDirectory()
      || typeof data.from !== 'string' || typeof data.to !== 'string'
      || !/^[a-f0-9]{128}$/.test(data.source) || !/^[a-f0-9]{64}$/.test(data.candidate)
      || !revisions.has(data.phase) || !Array.isArray(data.original)
      || !data.original.every(name => parts.includes(name))) throw new Error('Invalid plugin recovery metadata');
    return data;
  }

  async status(): Promise<PluginRecoveryStatus> {
    const safe = this.automaticBase() || !!await stat(this.safeMarker);
    const item = await this.read().catch((): null => null);
    if (item === null) return { safe, error: RecoveryError.Failed };
    if (!item) return { safe };
    const result: PluginRecoveryStatus = {
      safe,
      id: item.id,
      phase: item.phase,
      name: item.name,
      from: item.from,
      to: item.to,
    };
    if (item.phase === RecoveryPhase.Applied) {
      const original = path.join(this.root, item.id, 'old');
      if (safe || typeof item.installed !== 'string' || (await stat(original))?.isDirectory() !== true) {
        result.canRestore = false;
      }
    }
    if (item.reason === RestoreReason.Auto || item.reason === RestoreReason.Manual) {
      result.restoreReason = item.reason;
    }
    return result;
  }

  async setSafe(enabled: boolean): Promise<void> {
    await this.checkRoot(true);
    if (enabled) await writeAtomically(this.safeMarker, {});
    else await fs.rm(this.safeMarker, { force: true });
  }

  async discard(): Promise<void> {
    const current = await this.read();
    if (!current || ![RecoveryPhase.Pending, RecoveryPhase.Stale].some(phase => phase === current.phase)) {
      throw new Error('No staged update to discard');
    }
    await fs.unlink(this.marker);
    await fs.rm(path.join(this.root, current.id), { recursive: true, force: true });
  }

  async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('Plugin profile is busy');
    this.busy = true;
    try {
      await this.checkRoot(true);
      const lock = path.join(this.root, 'writer.lock');
      const lockInfo = await stat(lock);
      if (lockInfo?.isFile()) {
        const pid = Number(await fs.readFile(lock, 'utf8'));
        if (!pid && Date.now() - lockInfo.mtimeMs > 30_000) await fs.unlink(lock);
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') await fs.unlink(lock);
          }
        }
      }
      await fs.writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      try { return await operation(); }
      finally { await fs.unlink(lock); }
    } finally { this.busy = false; }
  }

  async stage(change: Change, prepare: (candidate: string, scratch: string) => Promise<void>): Promise<void> {
    if (!RECOVERABLE_PLUGINS.includes(change.name)) throw new Error('Unsupported plugin');
    const previous = await this.read();
    if (previous && previous.phase !== RecoveryPhase.Restored && previous.phase !== RecoveryPhase.Applied) {
      throw new Error('Resolve the pending plugin change first');
    }
    const id = randomUUID();
    const root = path.join(this.root, id);
    const candidate = path.join(root, 'new');
    await fs.mkdir(candidate, { recursive: true, mode: 0o700 });
    try {
      const original: string[] = [];
      for (const part of parts) {
        const input = path.join(this.profile, part);
        const info = await stat(input);
        if (!info) continue;
        if (info.isSymbolicLink()) throw new Error('Linked install root is not recoverable');
        original.push(part);
        await fs.cp(input, path.join(candidate, part), { recursive: true, verbatimSymlinks: true });
      }
      const source = await fingerprint(this.profile, parts);
      if (source !== await fingerprint(candidate, parts)) throw new Error('Profile changed during snapshot');
      const settings = await fingerprint(this.profile, config);
      const scratch = path.join(root, 'scratch');
      await prepare(candidate, scratch);
      await fs.rm(scratch, { recursive: true, force: true });
      const journal: Journal = {
        id, ...change, original, phase: RecoveryPhase.Pending, source: source + settings,
        candidate: await fingerprint(candidate, parts),
      };
      await writeAtomically(this.marker, journal);
    } catch (error) {
      await fs.rm(root, { recursive: true, force: true }).catch((): void => undefined);
      throw error;
    }
    if (previous) await fs.rm(path.join(this.root, previous.id), { recursive: true, force: true }).catch((): void => undefined);
  }

  private async identity() {
    return await fingerprint(this.profile, parts) + await fingerprint(this.profile, config);
  }

  // Reject manual restore before interrupting the running Host. Check again
  // after shutdown since DSH or another client can still change the profile.
  async canRestore(): Promise<boolean> {
    const item = await this.read();
    if (item?.phase !== RecoveryPhase.Applied || await stat(this.safeMarker)) return false;
    const original = path.join(this.root, item.id, 'old');
    return (await stat(original))?.isDirectory() === true && item.installed === await this.identity()
      && await fingerprint(original, parts) === item.source.slice(0, 64);
  }

  // Called with the previous Host stopped. Every move is on the same volume.
  // An interrupted move is recognized by its old file in the recovery directory.
  async beforeBoot(restore = false): Promise<boolean> {
    this.active = undefined;
    if (await stat(this.safeMarker)) return true;
    const item = await this.read();
    if (!item) return false;
    if (item.phase === RecoveryPhase.Switching) {
      await this.reverse(item, RestoreReason.Auto);
    } else if (restore) {
      if (!await this.canRestore()) return false;
      await writeAtomically(this.marker, { ...item, phase: RecoveryPhase.Switching });
      await this.reverse(item, RestoreReason.Manual);
    } else if (item.phase === RecoveryPhase.Pending) {
      const root = path.join(this.root, item.id);
      const candidate = path.join(root, 'new');
      if (!(await stat(candidate))?.isDirectory() || item.source !== await this.identity() || item.candidate !== await fingerprint(candidate, parts)) {
        await writeAtomically(this.marker, { ...item, phase: RecoveryPhase.Stale });
        return false;
      }
      const backup = path.join(root, 'old');
      if (!(await stat(backup))) await fs.mkdir(backup, { mode: 0o700 });
      if (!(await stat(backup))?.isDirectory() || (await fs.readdir(backup)).length) {
        throw new Error('Invalid backup directory');
      }
      item.phase = RecoveryPhase.Switching;
      await writeAtomically(this.marker, item);
      this.active = item;
      for (const part of parts) {
        const live = path.join(this.profile, part);
        if (item.original.includes(part)) await fs.rename(live, path.join(root, 'old', part));
        const from = path.join(candidate, part);
        if (await stat(from)) await fs.rename(from, live);
      }
    }
    return false;
  }

  async verify(client: Pick<DshTypertClient, 'listPluginBundles' | 'listPluginInventory'>): Promise<void> {
    const item = this.active;
    if (!item) return;
    const bundles = await client.listPluginBundles();
    const target = bundles.find(entry => entry.name === item.name);
    if (!target?.installed || !target.enabled || target.version !== item.to || target.error) {
      throw new Error('Updated plugin unavailable');
    }
    for (let attempt = 0; attempt < 16; attempt++) {
      const { health } = pluginHealth(target, await client.listPluginInventory());
      if (health === DshPluginHealth.Running) return;
      if (health !== DshPluginHealth.Starting && health !== DshPluginHealth.Unverified) break;
      await delay(200);
    }
    throw new Error('Updated plugin failed its startup check');
  }

  async commit(stillRunning: () => boolean): Promise<void> {
    if (!this.active) return;
    const installed = await this.identity();
    if (!stillRunning()) throw new Error('Host exited while verifying the plugin update');
    await writeAtomically(this.marker, { ...this.active, installed, phase: RecoveryPhase.Applied });
    this.active = undefined;
  }

  async recoverFailure(): Promise<boolean> {
    if (!this.active) return false;
    await this.reverse(this.active, RestoreReason.Auto);
    this.active = undefined;
    return true;
  }

  private async reverse(item: Journal, reason: RestoreReason) {
    const root = path.join(this.root, item.id);
    const quarantine = path.join(root, 'rejected');
    if (!(await stat(path.join(root, 'old')))?.isDirectory()) throw new Error('Backup is missing');
    if (!(await stat(quarantine))) await fs.mkdir(quarantine, { mode: 0o700 });
    if (!(await stat(quarantine))?.isDirectory()) throw new Error('Invalid quarantine directory');
    for (const part of parts) {
      const old = path.join(root, 'old', part);
      const live = path.join(this.profile, part);
      const exists = !!await stat(old);
      if (item.original.includes(part) && !exists) continue;
      if (await stat(live)) await fs.rename(live, path.join(quarantine, part));
      if (exists) await fs.rename(old, live);
    }
    if (await fingerprint(this.profile, parts) !== item.source.slice(0, 64)) {
      throw new Error('Could not verify the previous plugin installation');
    }
    await writeAtomically(this.marker, { ...item, phase: RecoveryPhase.Restored, reason });
  }
}
