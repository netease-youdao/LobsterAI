import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import { isConversationArtifactFileName } from '../../shared/artifactPreview/displayPolicy';
import { isWorkspaceEnvFileName } from '../../shared/artifactPreview/textFormats';
import { RemoteRunStatus } from '../../shared/remote/constants';
import { type DesktopDeliveryItem, DesktopDeliveryState } from '../../shared/remote/desktopDelivery';
import { type RemoteFilePolicy, RemoteFileReason, remoteFileRule } from '../../shared/remote/files';
import { payloadHash } from './canonical';
import type { RemoteStore } from './remoteStore';
import { activeRemoteSyncTargetContext } from './remoteSyncTargetStore';

export interface DesktopSource {
  id: string; file_path: string; file_name: string; file_identity: string; updated_at: number;
  message_id: string; run_id: string; session_id: string;
}
interface Selection {
  identity: string; source: DesktopSource; scope: string; expires: number;
}
const pageSize = 20;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/u.test(value);
export const manualDeliveryUnavailable = { state: DesktopDeliveryState.Unavailable } as const;

function historySources(store: RemoteStore, session: string, after: string, exact?: string): DesktopSource[] {
  // Only assistant output cards in this conversation. A command cannot provide a filesystem path.
  const rows = store.db.prepare("SELECT a.id,a.file_path,a.file_name,a.file_identity,a.updated_at,r.last_message_id AS message_id," +
    " r.session_id,CASE WHEN length(m.metadata)<=65536 AND json_valid(m.metadata) THEN json_extract(m.metadata,'$.remoteRunId') END AS run_id" +
    " FROM library_artifact_sessions r JOIN library_local_artifacts a ON a.id=r.artifact_id" +
    " JOIN cowork_messages m ON m.id=r.last_message_id AND m.session_id=r.session_id" +
    " WHERE r.session_id=? AND m.type='assistant' AND r.relation_kind IN ('created','modified','referenced')" +
    (exact ? ' AND a.id=?' : ' AND a.id>?') + ' ORDER BY a.id LIMIT ?')
    .all(session, exact ?? after, exact ? 1 : pageSize + 1) as DesktopSource[];
  return rows;
}

function eligible(store: RemoteStore, source: DesktopSource): boolean {
  const { id, file_name: name, file_path: file, session_id: session, run_id: run, message_id: message } = source;
  if (!validId(id) || !validId(run) || !validId(message) || !file || !path.isAbsolute(file) || path.basename(file) !== name
    || !isConversationArtifactFileName(name) || isWorkspaceEnvFileName(name) || file.split(path.sep).some(part => part.startsWith('.'))) return false;
  const history = store.get<{ runId: string; status: string }>('runHistory:' + session + ':' + run);
  const owner = store.owner(session);
  if (!owner) return false;
  const target = activeRemoteSyncTargetContext(store, owner);
  const runTarget = store.get<string>('syncRunTarget:' + run);
  if (runTarget && runTarget !== target?.targetId) return false;
  const foreign = store.get<{ runIds?: string[] }>('syncTargetHistory:' + session);
  return history?.runId === run && history.status === RemoteRunStatus.Succeeded
    && !foreign?.runIds?.includes(run) && store.get('runPublished:' + run) !== false;
}

async function inspect(file: string) {
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || await fs.promises.realpath(file) !== file) throw new Error(RemoteFileReason.Access);
  return {
    identity: [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'),
    libraryId: [stat.dev, stat.ino, Math.trunc(stat.birthtimeMs)].join(':'),
    size: stat.size, modified: stat.mtimeMs,
  };
}

export class DesktopDeliveryHistory {
  private readonly selections = new Map<string, Selection>();
  clear(): void { this.selections.clear(); }

  async list(store: RemoteStore, sessionId: string, scope: string, policy: RemoteFilePolicy, after: string,
    assert: () => void, access: (file: string) => void, existing: (source: DesktopSource) => DesktopDeliveryState | undefined) {
    const rows = historySources(store, sessionId, after);
    const items: DesktopDeliveryItem[] = [];
    for (const source of rows.slice(0, pageSize)) {
      assert();
      if (!eligible(store, source)) continue;
      const item: DesktopDeliveryItem = { id: source.id, name: source.file_name, size: 0, state: DesktopDeliveryState.Restricted };
      items.push(item);
      const state = existing(source);
      if (state) { item.state = state; continue; }
      try {
        const current = await inspect(source.file_path);
        assert();
        access(source.file_path);
        item.size = current.size;
        item.location = path.dirname(source.file_path);
        const reason = remoteFileRule(policy, source.file_name, String(item.size), true);
        if (reason) { item.reason = reason; continue; }
        const run = store.get<{ finishedAt: string }>('runHistory:' + sessionId + ':' + source.run_id);
        const unchanged = current.libraryId === source.file_identity && current.modified <= Date.parse(run?.finishedAt || '') + 1;
        item.state = unchanged ? DesktopDeliveryState.Available : DesktopDeliveryState.Changed;
        item.ticket = randomUUID();
        while (this.selections.size >= 128) this.selections.delete(this.selections.keys().next().value!);
        this.selections.set(item.ticket, { source, scope, identity: current.identity, expires: Date.now() + 5 * 60_000 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') item.state = DesktopDeliveryState.Missing;
      }
    }
    assert();
    return { items, ...(rows.length > pageSize ? { next: rows[pageSize - 1].id } : {}) };
  }

  async consume(store: RemoteStore, sessionId: string, scope: string, ticket: string, assert: () => void) {
    const selected = this.selections.get(ticket);
    this.selections.delete(ticket);
    if (!selected || selected.expires <= Date.now() || selected.scope !== scope || selected.source.session_id !== sessionId) return;
    const { source, identity } = selected;
    const check = () => {
      assert();
      const bound = historySources(store, sessionId, '', source.id)[0];
      if (!bound || !eligible(store, bound) || payloadHash(bound) !== payloadHash(source)) throw new Error(RemoteFileReason.Source);
    };
    check();
    const current = await inspect(source.file_path);
    check();
    if (identity !== current.identity) throw new Error(RemoteFileReason.Source);
    return { source, identity, size: current.size, check };
  }
}
