import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  normalizeSkillPolicy, sameRelease, type TeamInstall, type TeamSkill, TeamSkillAction,
  type TeamSkillRequest, type TeamSkillResult,
} from '../../shared/enterpriseAccount/skillPolicy';
import type { EnterpriseAccountContext, EnterpriseAccountContextResult } from '../../shared/enterpriseAccount/types';
import { digest, prepareTeamArchive, readTeamArchive } from './teamArchive';

interface Dependencies {
  userData: () => string;
  origin: () => string;
  current: () => EnterpriseAccountContext | null;
  fetchWithAuth: (url: string, options: RequestInit) => Promise<Response>;
  changed: () => void;
}

type ActiveSkill = { root: string; runtimeId: string; skill: TeamSkill };
const remove = (dir: string) => fs.rmSync(dir, { force: true, recursive: true });
const failed = { success: false };

// Private archives are never part of the global skills root. DSH only sees live, verified copies.
export class TeamSkillStore {
  private generation = 0;
  private disposed = false;
  private queue = Promise.resolve();
  private owner = '';
  private installed = new Map<string, TeamInstall>();
  private live = new Map<string, ActiveSkill>();
  private pending?: { key: string; token: string };
  private initialized = false;
  private official = new Set<string>();

  constructor(private deps: Dependencies) {}

  get active() { return [...this.live.values()]; }
  get disabledOfficialIds() { return this.official; }
  private get base() { return path.join(this.deps.userData(), 'team-skills'); }
  private get runtime() { return path.join(this.base, 'runtime'); }
  private scope(context: EnterpriseAccountContext | null) {
    return context ? digest(JSON.stringify([this.deps.origin(), context.enterpriseId, context.memberId])) : '';
  }

  private serialize<T>(operation: () => Promise<T>) {
    const result = this.queue.then(operation);
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  private deactivate(id: string) {
    const item = this.live.get(id);
    if (!item) return;
    this.live.delete(id);
    // A file locked by a running tool must not prevent logout or keep other skills active.
    try {
      remove(item.root);
    } catch {
      console.warn('[TeamSkills] Runtime cleanup deferred until restart');
    }
  }

  // Logout must publish a policy change. Shutdown only removes verified runtime
  // copies, since both the renderer and the DSH host are already stopping.
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const active = this.live.size;
    this.reset();
    console.debug(`[TeamSkills] Shutdown cleanup active=${active}`);
  }

  reset() {
    this.generation++;
    this.owner = '';
    this.pending = undefined;
    this.installed.clear();
    const changed = !this.disposed && (this.live.size || this.official.size);
    this.official.clear();
    for (const id of this.live.keys()) this.deactivate(id);
    if (changed) this.deps.changed();
  }

  private load(owner: string) {
    const dir = path.join(this.base, owner);
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, entry.name, 'install.json'), 'utf8'));
        const skill = normalizeSkillPolicy({ teamSkills: [data.skill] })?.teamSkills[0];
        if (skill?.sha256 && skill.releaseId && digest(skill.id) === entry.name) {
          this.installed.set(skill.id, { skill, enabled: data.enabled === true });
        }
      } catch { /* Ignore an interrupted install, allowing it to be installed again. */ }
    }
  }

  sync(result: EnterpriseAccountContextResult): Promise<EnterpriseAccountContextResult> {
    const epoch = this.generation;
    return this.serialize(async () => {
      if (this.disposed || epoch !== this.generation) return { ...failed, context: null };
      const context = result.context;
      if (!context || this.scope(context) !== this.scope(this.deps.current())) {
        this.reset();
        return { ...result, context: null };
      }
      if (!result.success) {
        this.reset();
        // A cached policy cannot authorize running team skills, but still restricts official ones.
        this.official = new Set(context.skillPolicy?.disabledOfficialIds);
        if (this.official.size) this.deps.changed();
        return { ...result, context: { ...context, teamInstalls: [] } };
      }
      if (!this.initialized) {
        remove(this.runtime);
        this.initialized = true;
      }
      const owner = this.scope(context);
      if (this.owner !== owner) {
        this.reset();
        this.owner = owner;
        this.load(owner);
      }
      const generation = this.generation;
      const policy = context.skillPolicy;
      const disabled = new Set(policy?.disabledOfficialIds);
      let changed = disabled.size !== this.official.size || [...disabled].some(id => !this.official.has(id));
      this.official = disabled;
      const visible = new Map(policy?.teamSkills.map(skill => [skill.id, skill]));
      for (const [id, item] of this.live) {
        const latest = visible.get(id);
        if (!latest || !sameRelease(item.skill, latest)
            || !fs.existsSync(path.join(item.root, item.runtimeId, 'SKILL.md'))) {
          this.deactivate(id);
          changed = true;
        } else if (item.skill.name !== latest.name || item.skill.description !== latest.description) {
          item.skill = latest;
          changed = true;
        }
      }
      for (const [id, entry] of this.installed) {
        const latest = visible.get(id);
        if (!latest || !sameRelease(entry.skill, latest)) continue;
        entry.skill = { ...latest };
        if (!entry.enabled || this.live.has(id)) continue;
        try {
          const restored = await this.activate(latest, generation);
          changed ||= restored.success;
        } catch { /* Leave the skill inactive. The member may reinstall a damaged archive. */ }
        if (generation !== this.generation) return { ...failed, context: null };
      }
      if (changed) this.deps.changed();
      const teamInstalls = [...this.installed.values()].map(item => ({
        ...item, runtimeId: this.live.get(item.skill.id)?.runtimeId,
      }));
      return { ...result, context: { ...context, teamInstalls } };
    }).catch(() => {
      if (this.disposed) return { ...failed, context: null };
      console.warn('[TeamSkills] Could not restore local installations');
      this.reset();
      return result;
    });
  }

  private dir(id: string) { return path.join(this.base, this.owner, digest(id)); }

  private save(skill: TeamSkill, enabled: boolean, archive?: Buffer) {
    const dir = this.dir(skill.id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const record = { skill, enabled };
    const write = (name: string, content: string | Buffer) => {
      const tmp = path.join(dir, randomUUID());
      try {
        fs.writeFileSync(tmp, content, { mode: 0o600 });
        fs.renameSync(tmp, path.join(dir, name));
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    };
    if (archive) write(skill.sha256 + '.zip', archive);
    write('install.json', JSON.stringify(record));
    const old = this.installed.get(skill.id);
    this.installed.set(skill.id, { ...record, skill: { ...skill } });
    if (old && old.skill.sha256 !== skill.sha256) {
      try { remove(path.join(dir, old.skill.sha256 + '.zip')); }
      catch { console.warn('[TeamSkills] Could not remove previous archive'); }
    }
  }

  // A draft may outlive a revocation or upgrade. Ordinary turns stay entirely local.
  async canRunSelection(
    ids: readonly string[] | undefined,
    refresh: () => Promise<EnterpriseAccountContextResult>,
  ): Promise<boolean> {
    const selected = ids?.filter(id => /^team-[a-f0-9]{20}$/.test(id));
    if (!selected?.length) return true;
    if (this.disposed) return false;
    const epoch = this.generation;
    const result = await refresh();
    if (!result.success || !result.context || epoch !== this.generation
        || this.owner !== this.scope(result.context) || this.owner !== this.scope(this.deps.current())) return false;
    return selected.every(id => {
      const active = this.active.find(item => item.runtimeId === id);
      return active && sameRelease(active.skill, result.context?.skillPolicy?.teamSkills.find(s => s.id === active.skill.id));
    });
  }

  change(request: TeamSkillRequest): Promise<TeamSkillResult> {
    const generation = this.generation;
    return this.serialize(async () => {
      if (this.disposed || generation !== this.generation) return failed;
      const context = this.deps.current();
      if (!context || this.scope(context) !== this.owner
          || context.enterpriseId !== request.enterpriseId || context.memberId !== request.memberId) return failed;
      const { id, action } = request;
      const installed = this.installed.get(id);
      if (action === TeamSkillAction.Remove || action === TeamSkillAction.Disable) {
        if (!installed || !sameRelease(installed.skill, request)) return failed;
        if (action === TeamSkillAction.Remove) {
          remove(this.dir(id));
          this.installed.delete(id);
        } else this.save(installed.skill, false);
        this.deactivate(id);
      } else {
        const skill = context.skillPolicy?.teamSkills.find(item => item.id === id);
        if (!skill?.sha256 || !skill.releaseId || !sameRelease(skill, request)) return failed;
        let archive: Buffer | undefined;
        if (action === TeamSkillAction.Install) {
          const url = this.deps.origin() + '/api/enterprise/' + context.enterpriseId
            + '/v2/skills/' + skill.releaseId + '/versions/' + encodeURIComponent(skill.version) + '/download';
          archive = await readTeamArchive(await this.deps.fetchWithAuth(url, {
            redirect: 'error', signal: AbortSignal.timeout(30000),
          }));
        } else if (action !== TeamSkillAction.Enable || !sameRelease(skill, installed?.skill)) return failed;
        const result = await this.activate(skill, generation, request, archive);
        if (generation !== this.generation) return failed;
        if (!result.success) return result;
      }
      this.deps.changed();
      return { success: true };
    });
  }

  private async activate(skill: TeamSkill, generation: number, request?: TeamSkillRequest,
    archive?: Buffer): Promise<TeamSkillResult> {
    if (generation !== this.generation) return failed;
    fs.mkdirSync(this.runtime, { recursive: true, mode: 0o700 });
    const stage = fs.mkdtempSync(path.join(this.base, 'stage-'));
    try {
      const file = archive ? path.join(stage, 'package.zip') : path.join(this.dir(skill.id), skill.sha256 + '.zip');
      if (archive) fs.writeFileSync(file, archive, { mode: 0o600 });
      const { dir, report } = await prepareTeamArchive(path.join(stage, 'content'), file, skill);
      if (generation !== this.generation) return failed;
      const current = this.deps.current();
      if (this.scope(current) !== this.owner
          || !sameRelease(skill, current?.skillPolicy?.teamSkills.find(s => s.id === skill.id))) return failed;
      if (report.riskLevel === 'critical' || report.riskLevel === 'high') return { ...failed, blocked: true };
      if (report.riskLevel === 'medium' && archive) {
        const key = JSON.stringify([this.owner, skill.id, skill.releaseId, skill.version, skill.sha256]);
        if (this.pending?.key !== key || this.pending.token !== request?.confirmation) {
          this.pending = { key, token: randomUUID() };
          return { ...failed, confirmation: this.pending.token, report };
        }
        this.pending = undefined;
      }
      const enabled = !archive || (!request?.installDisabled && (this.installed.get(skill.id)?.enabled ?? true));
      const runtimeId = 'team-' + digest(this.owner + skill.id).slice(0, 20);
      const root = fs.mkdtempSync(path.join(this.runtime, 'active-'));
      try {
        if (enabled) fs.renameSync(dir, path.join(root, runtimeId));
        if (request) this.save(skill, enabled, archive);
        this.deactivate(skill.id);
        if (enabled) this.live.set(skill.id, { root, runtimeId, skill: { ...skill } });
      } finally {
        if (this.live.get(skill.id)?.root !== root) remove(root);
      }
      return { success: true };
    } finally { remove(stage); }
  }
}
