import { randomUUID } from 'node:crypto';

import { TaskStatus } from '../../scheduledTask/constants';
import type { RunFollowUpRequest, RunFollowUpResult } from '../../scheduledTask/types';
import { AgentId } from '../../shared/agent';
import type { RemoteOwner } from '../../shared/remote/constants';
import type { CoworkStore } from '../coworkStore';
import type { AutomationHistory } from './automationHistory';
import { scheduledReport } from './automationHistoryContent';
import { scheduledAutomationSourceId } from './automationOwnership';
import { payloadHash, sameOwner } from './canonical';
import { hasPendingLocalDeletion, isCloudSyncExcludedSession } from './remoteCloudSyncPolicy';
import { remotePublicationAllowed,RemotePublicationKind } from './remotePublicationOrigins';
import type { RemoteStore } from './remoteStore';

interface Link { localId: string; submissionId: string }
interface Run {
  task_id: string; session_id: string | null; summary: string | null; started_at: string; status: string; agent_id: string;
}
export interface FollowUpDeps {
  store(): CoworkStore;
  history(): AutomationHistory | undefined;
  owner(): RemoteOwner | null;
  epoch(): string;
  cwd(agentId: string): string;
  canView(sessionId: string): boolean;
}

const linkKey = (owner: RemoteOwner | null, run: string) => 'scheduledFollowUp:' + payloadHash([owner, run]);

export function publishedFollowUp(remote: RemoteStore, owner: RemoteOwner, run: string, targetId: string): string | undefined {
  const link = remote.get<Link>(linkKey(owner, run));
  if (!link) return;
  const sync = remote.sync(link.localId);
  if (!sync || sync.migration_frozen || remote.isSyncClosed(link.localId) || !sameOwner(remote.owner(link.localId), owner)
    || !remotePublicationAllowed(remote.db, RemotePublicationKind.Session, link.localId, owner, targetId)
    || hasPendingLocalDeletion(remote.db, link.localId) || isCloudSyncExcludedSession(remote.db, link.localId)) return;
  return sync.session_id;
}

// The scheduled conversation may contain many executions and a delivery route.
// Only a single, visible report can enter a fresh ordinary conversation.
export async function resolveRunFollowUp(deps: FollowUpDeps, input: RunFollowUpRequest): Promise<RunFollowUpResult | null> {
  if (!input || typeof input.runId !== 'string' || !input.runId || input.runId.length > 128) return null;
  const { runId, question } = input;
  if (question !== undefined && (typeof question !== 'string' || !question.trim() || question.length > 4000)) return null;
  const store = deps.store(), { remote } = store;
  const epoch = deps.epoch(), owner = deps.owner(), key = linkKey(owner, runId);
  const check = () => {
    if (epoch !== deps.epoch() || store !== deps.store() || (owner ? !sameOwner(owner, deps.owner()) : !!deps.owner())) return null;
    const run = remote.db.prepare(`SELECT r.task_id,r.session_id,r.status,r.started_at,r.summary,t.agent_id
      FROM lobster_scheduled_task_runs r JOIN lobster_scheduled_tasks t ON t.id=r.task_id
      WHERE r.id=? AND r.finished_at IS NOT NULL`).get(runId) as Run | undefined;
    if (!run || run.status !== TaskStatus.Success || !remote.canUseSource(scheduledAutomationSourceId(run.task_id), owner)
      || !store.agentOwnership.canView(run.agent_id || AgentId.Main, owner)) return null;
    if (run.session_id) {
      if (!deps.canView(run.session_id) || hasPendingLocalDeletion(remote.db, run.session_id)) return null;
      remote.assertActor(run.session_id, owner);
      remote.assertNoDeletionEffect(run.session_id);
      const source = store.getSession(run.session_id, 0);
      if (!source || source.scheduledTaskId !== run.task_id || source.parentSessionId
        || source.agentId !== (run.agent_id || AgentId.Main)) return null;
    }
    return run;
  };
  const run = check();
  if (!run) return null;
  const { answer } = scheduledReport(remote, runId, run);
  if (!answer) return null;
  const inspect = (localId: string, submissionId?: string): RunFollowUpResult | null => {
    if (!deps.canView(localId) || hasPendingLocalDeletion(remote.db, localId)
      || isCloudSyncExcludedSession(remote.db, localId)) return null;
    remote.assertActor(localId, owner);
    remote.assertNoDeletionEffect(localId);
    const session = store.getSession(localId, 0);
    if (!session || session.parentSessionId || session.scheduledTaskId) return null;
    if (submissionId && !remote.db.prepare('SELECT 1 FROM cowork_messages WHERE session_id=? LIMIT 1').get(localId)) {
      return question ? { sessionId: localId, report: answer, occurredAt: run.started_at, submissionId } : {};
    }
    return { sessionId: localId };
  };
  const existing = remote.get<Link>(key);
  if (existing) return inspect(existing.localId, existing.submissionId);

  const history = deps.history();
  const reservation = owner && history ? await history.followUp(runId, owner, !!question) : null;
  const current = check();
  if (!current || history !== deps.history() || current.session_id !== run.session_id || current.task_id !== run.task_id
    || (question && scheduledReport(remote, runId, current).answer !== answer)) return null;
  const other = remote.get<Link>(key);
  if (other) return inspect(other.localId, other.submissionId);
  if (reservation && !reservation.mine) {
    const localId = remote.localSessionId(reservation.sessionId);
    if (!localId) return { pending: true };
    const ready = inspect(localId);
    if (ready && question) return { ...ready, pending: true };
    return ready;
  }
  if (!question) return {};
  return store.runSessionTransaction(() => {
    const targetAgentId = current.agent_id || AgentId.Main;
    const config = store.getConfig();
    const session = store.createSession(question.trim().slice(0, 100), deps.cwd(targetAgentId), config.systemPrompt,
      config.executionMode, [], targetAgentId, '', { owner });
    if (reservation) {
      if (!remote.sync(session.id)) throw new Error('Sync changed during follow-up');
      remote.bindRemote(session.id, reservation.sessionId, '');
    }
    const submissionId = randomUUID();
    remote.put(key, { localId: session.id, submissionId });
    return { sessionId: session.id, report: answer, occurredAt: run.started_at, submissionId };
  });
}
