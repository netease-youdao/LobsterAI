import path from 'node:path';

import { AgentId } from '../../../shared/agent/constants';
import { CoworkSessionSource } from '../../../shared/cowork/constants';
import type { HomeToolTarget } from '../../../shared/dshEngine/workbench';
import {
  PRODUCT_COMMANDS, WORKBENCH_COMMAND_NAME, type WorkbenchCommand, type WorkbenchCommandFiles, workbenchCommandName,
  type WorkbenchCommandResult, WorkbenchCommandScope, type WorkbenchCommandTarget,
} from '../../../shared/dshEngine/workbenchCommands';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import { checkCoworkWorkingDirectory } from '../coworkWorkingDirectory';
import type { DshBootstrap } from './dshBootstrap';
import { bindPreviewDraft, canUsePreviewDraft, sameWorkspace } from './previewActions';
import { visibleDshSession } from './previewCatalog';
import { type CommandStages, prepareCommandFiles } from './previewCommandFiles';
import { discoverShells } from './userTerminal';

interface Access {
  store: CoworkStore;
  bootstrap: DshBootstrap;
  current: () => boolean;
  commandStages?: () => CommandStages;
  desktop?: (sessionId: string) => boolean;
}

// These built-ins depend on client-specific dialogs, downloads or Cowork state.
// Only expose commands that the host can run directly from a text line.
const clientCommands = new Set<string>([
  ...PRODUCT_COMMANDS, 'model', 'permission', 'file', 'export', 'feedback',
]);

export function commandCatalog(raw: unknown, home = false): WorkbenchCommand[] {
  if (!Array.isArray(raw)) return [];
  const items = new Map<string, WorkbenchCommand>();
  const label = (value: unknown) => typeof value === 'string'
    ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 512) : '';
  for (const entry of raw.slice(0, 256)) {
    const name = entry?.name;
    if (typeof name !== 'string' || name.length > 96 || !WORKBENCH_COMMAND_NAME.test(name)
      || (home && entry.definitionId === '@deepseek-ai/dsh-command-compact')
      || clientCommands.has(name) || items.has(name)) continue;
    const hint = label(entry.input?.hint);
    items.set(name, {
      name, description: label(entry.description), ...(hint && { hint }),
      ...(entry.input?.attachments === true && { acceptsAttachments: true }),
    });
  }
  return [...items.values()];
}

interface Blank {
  key: string;
  current: () => boolean;
  id: Promise<string>;
}

// One home draft per active workspace and profile. DSH needs an agent to
// resolve scoped commands. A lookup alone never creates a Cowork history row.
export class PreviewCommands {
  private blank?: Blank;
  private readonly pending = new Set<string>();

  private async resolve(target: WorkbenchCommandTarget, access: Access, agentId: string = AgentId.Main) {
    const { store, bootstrap, current } = access;
    const { hostManager, previewWorkbench, localDshBindingStore } = bootstrap;
    if (!current() || !target) return;
    if (target.scope === WorkbenchCommandScope.Desktop) {
      const { sessionId } = target;
      if (typeof sessionId !== 'string' || !access.desktop?.(sessionId)) return;
      const resolve = visibleDshSession(store, bootstrap, access.desktop,
        source => !source || source === CoworkSessionSource.Desktop);
      const binding = resolve(sessionId);
      if (!binding) return;
      const valid = () => {
        const next = current() && resolve(sessionId);
        return !!next && next.id === binding.id && next.agentId === binding.agentId;
      };
      return { id: binding.id, valid, sessionId };
    }
    if (target.scope === WorkbenchCommandScope.Session) {
      const { sessionId, viewId } = target;
      if (typeof sessionId !== 'string' || typeof viewId !== 'string') return;
      const id = previewWorkbench.commandSession(viewId);
      if (!id) return;
      const valid = () => current() && previewWorkbench.commandSession(viewId) === id
        && localDshBindingStore.getByDshSessionId(id)?.coworkSessionId === sessionId;
      return valid() ? { id, valid, sessionId } : undefined;
    }
    if (target.scope !== WorkbenchCommandScope.Home) return;
    const { cwd, agentPreset } = target;
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.includes('\0')
      || (agentPreset !== undefined && (typeof agentPreset !== 'string' || agentPreset.length > 256))
      || !store.getVisibleAgent(agentId, store.remoteCreationOwner())?.enabled) return;
    const key = JSON.stringify([cwd, agentPreset, agentId]);
    if (!this.blank || this.blank.key !== key || !this.blank.current()) {
      const id = hostManager.getClient().createSession({ cwd, agentPreset }).then(value => value.sessionId);
      this.blank = { key, current, id };
    }
    const blank = this.blank;
    const id = await blank.id.catch((): undefined => undefined);
    const valid = () => !!id && this.blank === blank && blank.current() && canUsePreviewDraft(id, access)
      && !!store.getVisibleAgent(agentId, store.remoteCreationOwner())?.enabled;
    if (id && valid()) return { id, valid, cwd };
    if (this.blank === blank) this.blank = undefined;
  }

  private async homeDraft(target: HomeToolTarget, access: Access) {
    if (!target || typeof target.agentId !== 'string' || !target.agentId || target.agentId.length > 256
      || typeof target.cwd !== 'string' || !path.isAbsolute(target.cwd) || target.cwd.includes('\0')
      || !checkCoworkWorkingDirectory(target.cwd).ok
      || (target.modelOverride !== undefined && (typeof target.modelOverride !== 'string' || target.modelOverride.length > 1024))) return;
    const { cwd, agentPreset } = target;
    const draft = await this.resolve({ scope: WorkbenchCommandScope.Home, cwd, agentPreset }, access, target.agentId);
    if (draft?.valid() && !this.pending.has(draft.id)) return draft;
  }

  async homeShells(target: HomeToolTarget, access: Access) {
    const draft = await this.homeDraft(target, access);
    if (!draft) return [];
    const shells = await discoverShells({ client: access.bootstrap.hostManager.getClient(), agentId: draft.id });
    return draft.valid() ? shells : [];
  }

  // Only an explicit terminal launch binds the draft without a first message.
  async prepareHomeTool(target: HomeToolTarget, access: Access, changed: (id: string) => void) {
    const draft = await this.homeDraft(target, access);
    if (!draft || this.pending.has(draft.id)) return null;
    const blank = this.blank;
    this.pending.add(draft.id);
    try {
      const current = draft.valid;
      const check = () => { if (!current()) throw new Error(t('workbenchUnavailable')); };
      check();
      const { hostManager, runtimeAdapter } = access.bootstrap;
      await hostManager.setPermissionPreset(runtimeAdapter.getEffectivePermissionPreset(), draft.id, check);
      check();
      return await bindPreviewDraft({ ...access, current, changed }, draft.id, t('trayNewTask'), target);
    } finally {
      this.pending.delete(draft.id);
      if (this.blank === blank) this.blank = undefined;
    }
  }

  async list(target: WorkbenchCommandTarget, access: Access): Promise<WorkbenchCommand[] | null> {
    try {
      const session = await this.resolve(target, access);
      if (!session?.valid()) return null;
      const client = access.bootstrap.hostManager.getClient();
      const [raw, catalog] = await Promise.all([
        client.listCommands(session.id, AbortSignal.timeout(4_000)),
        client.listSessionSkills(session.id, AbortSignal.timeout(4_000)).catch((): null => null),
      ]);
      if (!session.valid()) return null;
      // Same precedence as the DSH composer. Skills are literal prompt
      // references. Only commands may cross the commands/execute boundary.
      const commands = commandCatalog(raw, !!session.cwd);
      const names = new Set(commands.map(item => item.name));
      const skills = commandCatalog(catalog?.skills).filter(item => !names.has(item.name));
      return [...commands, ...skills.map(item => ({ ...item, skill: true }))];
    } catch {
      return null;
    }
  }

  async allowed(target: WorkbenchCommandTarget, line: string, attachments: boolean, access: Access) {
    if (target.scope !== WorkbenchCommandScope.Session) return false;
    const name = workbenchCommandName(line);
    if (!name || this.pending.has(target.sessionId)) return false;
    const session = await this.resolve(target, access);
    if (!session?.valid() || this.pending.has(session.id)) return false;
    const client = access.bootstrap.hostManager.getClient();
    const catalog = commandCatalog(await client.listCommands(session.id, AbortSignal.timeout(4_000)));
    return session.valid() && !access.bootstrap.runtimeAdapter.isLocallyActiveTurn(target.sessionId)
      && catalog.some(entry => entry.name === name && (!attachments || entry.acceptsAttachments));
  }

  async run(target: WorkbenchCommandTarget, line: string, access: Access, files?: WorkbenchCommandFiles): Promise<WorkbenchCommandResult> {
    const unavailable = { ok: false, text: t('workbenchUnavailable') };
    const name = typeof line === 'string' && line.length <= 65536 && workbenchCommandName(line);
    if (!name) return unavailable;
    const { bootstrap } = access;
    const { hostManager, runtimeAdapter } = bootstrap;
    let locked: string | undefined;
    try {
      const session = await this.resolve(target, access);
      if (!session?.valid()) return unavailable;
      const { id } = session;
      if (this.pending.has(id)) return { ok: false, text: t('coworkSessionCommandBusy') };
      this.pending.add(id);
      locked = id;
      const client = hostManager.getClient();
      // Never treat a removed/unknown command as a model prompt.
      const commands = commandCatalog(await client.listCommands(id, AbortSignal.timeout(4_000)), !!session.cwd);
      const descriptor = commands.find(command => command.name === name);
      if (!session.valid() || !descriptor || (files && !descriptor.acceptsAttachments)) return unavailable;
      if (session.cwd) {
        // Commands alone do not make a DSH draft a conversation. Keep the
        // response on the home composer without adopting an empty history row.
        const state = await client.getSessionProjections(id, AbortSignal.timeout(4_000));
        const values = state?.values as { sessionListMetadata?: { blank?: boolean }; workingDirectory?: string };
        if (!session.valid() || values?.sessionListMetadata?.blank !== true || !values.workingDirectory
          || !(await sameWorkspace(values.workingDirectory, session.cwd)) || !session.valid()) return unavailable;
        const check = () => { if (!session.valid()) throw new Error(unavailable.text); };
        await hostManager.setPermissionPreset(runtimeAdapter.getEffectivePermissionPreset(), id, check);
        check();
      } else if (session.sessionId && runtimeAdapter.isLocallyActiveTurn(session.sessionId)) {
        return { ok: false, text: t('coworkSessionCommandBusy') };
      }
      const stages = files && access.commandStages?.();
      const submitted = files && await prepareCommandFiles(files, id, client, stages);
      if ((files && !submitted) || !session.valid()) return unavailable;
      if (files) {
        // Uploading may outlive the selected plugin version or the active turn.
        const latest = commandCatalog(await client.listCommands(id, AbortSignal.timeout(4_000)), !!session.cwd);
        if (!session.valid() || !latest.some(item => item.name === name && item.acceptsAttachments)) return unavailable;
        if (session.sessionId && runtimeAdapter.isLocallyActiveTurn(session.sessionId)) {
          return { ok: false, text: t('coworkSessionCommandBusy') };
        }
      }
      const execution = await client.executeCommand({
        agentId: id, line, ...(submitted && { submittedAttachments: submitted.attachments }),
      }, AbortSignal.timeout(120_000));
      if (!session.valid()) return unavailable;
      const result = execution?.result;
      if (result?.kind === 'success' && submitted?.consumedStageIds.length) {
        void stages?.discardMany(submitted.consumedStageIds).catch(() => {
          console.warn('[PreviewCommands] Could not release submitted stages');
        });
      }
      return {
        ok: result?.kind === 'success',
        text: result ? result.text?.slice(0, 4096) : unavailable.text,
      };
    } catch {
      return unavailable;
    } finally {
      if (locked) this.pending.delete(locked);
    }
  }
}
