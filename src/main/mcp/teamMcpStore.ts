import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  normalizeMcpPolicy, sameConnection, type TeamConnector, type TeamMcpInstall,
  type TeamMcpRequest, type TeamMcpResult,
} from '../../shared/enterpriseAccount/mcpPolicy';
import type { EnterpriseAccountContext, EnterpriseAccountContextResult } from '../../shared/enterpriseAccount/types';
import { TEAM_MCP_SERVER_PREFIX } from '../../shared/mcp/constants';
import type { LobsterMcpServerRecord } from '../libs/dsh/dshProviderSync';

type Saved = TeamMcpInstall & { sealedKey?: string };

interface Dependencies {
  origin: () => string;
  userData: () => string;
  current: () => EnterpriseAccountContext | null;
  encrypt: (key: string) => string;
  decrypt: (sealed: string) => string;
  forgetToken: (id: string) => void;
  waitForTools?: (ids: string[]) => Promise<void>;
  publish: (id?: string) => Promise<boolean>;
}

// Policy changes and revocations are full refreshes. A manual enable must instead
// confirm that its specific server connected, so it cannot share a queued refresh.
export function createTeamMcpPublisher(
  syncAccount: (reason: string) => Promise<{ success: boolean }>,
  syncConnector: (options: { reason: string; waitForMcpServerId: string }) => Promise<{
    success: boolean; mcpServerConnected?: boolean; needsReauthMcpIds?: string[];
  }>,
): Dependencies['publish'] {
  const reason = 'team-mcp-change';
  return async id => {
    if (!id) return (await syncAccount(reason)).success;
    const result = await syncConnector({ reason, waitForMcpServerId: id });
    return result.success && result.mcpServerConnected === true && !result.needsReauthMcpIds?.includes(id);
  };
}

export type Probe = (server: LobsterMcpServerRecord, signal: AbortSignal) => Promise<number>;
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
// Bound synchronous local IO. Credentials and installation metadata only, never tool schemas.
const maxInstallBytes = 4 * 1024 * 1024;
const changed = { success: false, reason: 'changed' } as const;

// Keep team installations out of mcp_servers. Personal edits, backup and registry
// operations must never turn a revoked team server into an unscoped personal one.
export class TeamMcpStore {
  private owner = '';
  private saved = new Map<string, Saved>();
  private visible = new Map<string, TeamConnector>();
  private active = new Map<string, LobsterMcpServerRecord>();
  private pending?: { connector: TeamConnector; controller: AbortController };
  private tail = Promise.resolve(true);
  private dirty = false;
  private restored = false;
  private warming?: Promise<void>;
  private readable = true;
  revision = 0;

  constructor(private readonly deps: Dependencies) {}

  private scope(c: EnterpriseAccountContext | null) {
    return c ? digest([this.deps.origin(), c.enterpriseId, c.memberId]) : '';
  }

  private serverId(c: TeamConnector) {
    return TEAM_MCP_SERVER_PREFIX + digest([this.owner, c.id, c.url, c.transport, c.auth, c.header]).slice(0, 32);
  }

  private get file() {
    return path.join(this.deps.userData(), 'team-mcp', this.owner + '.json');
  }

  private load() {
    this.readable = true;
    try {
      if (fs.statSync(this.file).size > maxInstallBytes) throw new Error('Oversized installation file');
      const rows: Saved[] = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(rows)) throw new Error('Unexpected installation format');
      for (const item of rows) {
        const connector = normalizeMcpPolicy({ teamConnectors: [item?.connector] })?.teamConnectors[0];
        if (!connector) continue;
        this.saved.set(connector.id, {
          connector, enabled: item.enabled === true,
          toolCount: Number.isSafeInteger(item.toolCount) ? item.toolCount : 0,
          sealedKey: typeof item.sealedKey === 'string' ? item.sealedKey : undefined,
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      // A transient lock, corrupt file or newer format must not be overwritten.
      this.readable = false;
      console.warn('[TeamMcp] Cannot read installations, preserving the existing file');
    }
  }

  private persist() {
    const data = JSON.stringify([...this.saved.values()]);
    if (!this.readable || Buffer.byteLength(data) > maxInstallBytes) throw new Error('Cannot store installations');
    const file = this.file;
    const tmp = file + '.' + randomUUID() + '.tmp';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* Write may not have created a file. */ }
      console.warn('[TeamMcp] Installation write failed');
      throw err;
    }
  }

  private forgetToken(id: string) {
    try { this.deps.forgetToken(id); } catch {
      // Keychain errors must not prevent removal of tools from the running host.
      console.warn('[TeamMcp] OAuth token removal failed');
    }
  }

  // DSH has already excluded these servers. Keep the UI in sync on token expiry.
  needsReauth(ids: string[]) {
    if (!this.active.size || !ids.length) return;
    const invalid = new Set(ids);
    let modified = false;
    for (const [id, server] of this.active) {
      if (!server.oauthEnabled || !invalid.has(server.id)) continue;
      this.active.delete(id);
      const item = this.saved.get(id);
      if (item) item.enabled = false;
      modified = true;
    }
    if (modified) {
      console.warn('[TeamMcp] OAuth authorization expired, reconnection required');
      try { this.persist(); } catch { /* Runtime stays disabled. */ }
      void this.publish();
    }
  }

  get servers() {
    return this.active.size && this.owner === this.scope(this.deps.current()) ? [...this.active.values()] : [];
  }

  // Resolve changes before a new turn. Ordinary accounts never make a request here.
  async readyForTurn(refresh: () => Promise<EnterpriseAccountContextResult>) {
    if (this.active.size) {
      try {
        if (!(await refresh()).success && this.active.size) this.reset();
      } catch {
        console.warn('[TeamMcp] Permission check failed, clearing active tools');
        this.reset();
      }
    }
    if (this.dirty && !await this.tail) await this.publish();
    if (!this.dirty && this.restored && this.active.size && this.deps.waitForTools) {
      this.restored = false;
      this.warming = this.deps.waitForTools(this.servers.map(s => s.id));
    }
    if (this.warming) {
      const pending = this.warming;
      try { await pending; } finally {
        if (this.warming === pending) this.warming = undefined;
      }
    }
    return !this.dirty;
  }

  private publish(id?: string) {
    const revision = ++this.revision;
    this.dirty = true;
    this.tail = this.tail.then(async () => {
      let ok = false;
      try { ok = await this.deps.publish(id); } catch { /* Retry before next turn. */ }
      if (!ok) console.warn(`[TeamMcp] Runtime sync failed revision=${revision} active=${this.active.size}`);
      if (revision === this.revision && ok) this.dirty = false;
      return ok;
    });
    return this.tail;
  }

  reset() {
    this.pending?.controller.abort();
    this.pending = undefined;
    this.restored = false;
    this.warming = undefined;
    this.saved.clear();
    this.visible.clear();
    this.owner = '';
    if (this.active.size || this.dirty) {
      this.active.clear();
      void this.publish();
    }
  }

  private record(c: TeamConnector, sealedKey?: string): LobsterMcpServerRecord {
    const id = this.serverId(c);
    const slug = c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 17);
    const server: LobsterMcpServerRecord = {
      id, name: 'team-' + (slug || 'mcp') + '-' + id.slice(TEAM_MCP_SERVER_PREFIX.length, TEAM_MCP_SERVER_PREFIX.length + 8),
      enabled: true, transportType: c.transport, url: c.url, oauthEnabled: c.auth === 'oauth',
    };
    if (c.auth === 'apiKey') {
      if (!sealedKey) throw new Error('Missing credential');
      const key = this.deps.decrypt(sealedKey);
      server.headers = c.header === 'X-API-Key' ? { 'X-API-Key': key } : { Authorization: 'Bearer ' + key };
    }
    return server;
  }

  async sync(result: EnterpriseAccountContextResult): Promise<EnterpriseAccountContextResult> {
    const ctx = result.context;
    const owner = this.scope(ctx);
    if (!result.success || !ctx?.mcpPolicy || !owner || owner !== this.scope(this.deps.current())) {
      this.reset();
      return ctx ? { ...result, context: { ...ctx, mcpInstalls: [] } } : result;
    }
    if (this.owner !== owner || !this.readable) {
      this.reset();
      this.owner = owner;
      this.load();
    }
    this.visible = new Map(ctx.mcpPolicy.teamConnectors.map(c => [c.id, c]));
    if (this.pending && !this.allowed(this.pending.connector)) this.pending.controller.abort();
    let modified = false;
    let runtimeChanged = false;
    for (const [id, item] of this.saved) {
      const c = this.allowed(item.connector);
      if (!c) {
        runtimeChanged = this.active.delete(id) || runtimeChanged;
        if (item.enabled || item.sealedKey) {
          if (item.connector.auth === 'oauth') this.forgetToken(this.serverId(item.connector));
          item.enabled = false;
          delete item.sealedKey;
          modified = true;
        }
        continue;
      }
      item.connector = c;
      if (!item.enabled || this.active.has(id)) continue;
      try {
        this.active.set(id, this.record(c, item.sealedKey));
        this.restored = true;
        runtimeChanged = true;
      } catch {
        console.warn('[TeamMcp] Could not restore credential, reconnection required');
        item.enabled = false;
        delete item.sealedKey;
        modified = true;
      }
    }
    if (modified) {
      try { this.persist(); } catch { console.warn('[TeamMcp] Cannot save disabled state'); }
    }
    if (runtimeChanged) {
      console.log(`[TeamMcp] Policy updated active=${this.active.size} installed=${this.saved.size}`);
      await this.publish();
    } else if (this.dirty && !await this.tail) await this.publish();
    if (owner !== this.owner) return { success: false, context: null };
    const mcpInstalls = [...this.saved.values()].map(({ connector, enabled, toolCount }) =>
      ({ connector, enabled: enabled && !this.dirty, toolCount }));
    return { ...result, context: { ...ctx, mcpInstalls } };
  }

  private allowed(c: TeamConnector) {
    const live = this.visible.get(c.id);
    return live && sameConnection(live, c) ? live : undefined;
  }

  async change(
    req: TeamMcpRequest, refresh: () => Promise<EnterpriseAccountContextResult>,
    probe: Probe, cancelled?: AbortSignal,
  ): Promise<TeamMcpResult> {
    if (this.pending && (req?.enabled === true || this.pending.connector.id === req?.connector?.id)) {
      return { success: false, reason: 'busy' };
    }
    const ctx = this.deps.current();
    if (!req?.connector?.id || !ctx || ctx.enterpriseId !== req.enterpriseId || ctx.memberId !== req.memberId
      || ![true, false, null].includes(req.enabled) || this.owner !== this.scope(ctx)) return changed;
    if (!this.readable) return { success: false, reason: 'sync' };
    const owner = this.owner;
    const { id } = req.connector;
    const previous = this.saved.get(id);
    if (req.enabled !== true) {
      if (!previous || !sameConnection(req.connector, previous.connector)) return changed;
      if (req.enabled === null) this.saved.delete(id);
      else this.saved.set(id, { connector: previous.connector, enabled: false, toolCount: previous.toolCount });
      try {
        this.persist();
      } catch {
        this.saved.set(id, previous);
        return { success: false, reason: 'sync' };
      }
      if (previous.connector.auth === 'oauth') this.forgetToken(this.serverId(previous.connector));
      if (!this.active.delete(id) && !this.dirty) return { success: true };
      return await this.publish() ? { success: true } : { success: false, reason: 'sync' };
    }

    const connector = this.allowed(req.connector);
    if (!connector || previous?.enabled) return changed;
    const controller = new AbortController();
    const signal = cancelled ? AbortSignal.any([controller.signal, cancelled]) : controller.signal;
    if (signal.aborted) return changed;
    this.pending = { connector, controller };
    const current = () => !signal.aborted && owner === this.owner
      && owner === this.scope(this.deps.current()) && !!this.allowed(connector);
    const tokenId = this.serverId(connector);
    const started = Date.now();
    let committed = false;
    let reason: TeamMcpResult['reason'] = 'auth';
    try {
      let sealedKey: string | undefined;
      if (connector.auth === 'apiKey') {
        const key = req.apiKey?.trim();
        if (!key || key.length > 8192 || /[^\x21-\x7e]/.test(key) || key.includes('${')) return { success: false, reason };
        sealedKey = this.deps.encrypt(key);
      }
      const server = this.record(connector, sealedKey);
      if (!server.oauthEnabled) reason = 'connection';
      const toolCount = await probe(server, signal);
      console.debug(`[TeamMcp] Discovery auth=${connector.auth} transport=${connector.transport} tools=${toolCount} ms=${Date.now() - started}`);
      if (!toolCount) return { success: false, reason: 'connection' };
      if (!current() || !(await refresh()).success || !current()) return changed;
      reason = 'sync';
      const item = { enabled: true, connector, toolCount, sealedKey };
      this.saved.set(id, item);
      this.active.set(id, server);
      try {
        if (!await this.publish(server.id) || !current() || !item.enabled) return { success: false, reason };
        this.persist();
        committed = true;
        return { success: true };
      } finally {
        if (!committed && this.saved.get(id) === item) {
          this.active.delete(id);
          if (previous) this.saved.set(id, previous);
          else this.saved.delete(id);
          await this.publish();
        }
      }
    } catch {
      console.warn(`[TeamMcp] Activation interrupted phase=${reason} aborted=${signal.aborted}`);
      return signal.aborted ? changed : { success: false, reason };
    } finally {
      if (!committed && connector.auth === 'oauth' && (!this.pending || this.pending.controller === controller || owner !== this.owner)) {
        this.forgetToken(tokenId);
      }
      if (this.pending?.controller === controller) this.pending = undefined;
    }
  }
}
