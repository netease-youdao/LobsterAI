import { EventEmitter } from 'node:events';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentId, AgentOwnerKind, SubagentCollaborationMode } from '../shared/agent/constants';
import { DshPermissionPreset, RetainedImPlatform } from '../shared/dshEngine/hostConstants';
import {
  OWNERSHIP_BATCH_SOURCE,
  OwnershipBatchBusyReason,
  OwnershipBatchIneligibleReason,
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipErrorCode,
  OwnershipLegacyPromptDecision,
  OwnershipTargetKind,
} from '../shared/ownership/constants';
import type { OwnershipBatchProgressEvent } from '../shared/ownership/types';
import { RemoteHistoryRestore, type RemoteOwner, RemoteRunStatus } from '../shared/remote/constants';
import { AgentOwnerStore } from './agentOwnership';
import type { CoworkMessage, CoworkSession } from './coworkStore';
import { DshImAttachmentKind, DshImInboundHandler } from './im/dshImInboundHandler';
import { IMStore } from './im/imStore';
import type { CoworkContinueOptions } from './libs/agentEngine/types';
import { DSH_REMOTE_BINDING_VERSION } from './libs/dsh/dshRemoteTurnEvidence';
import {
  type BatchAssociationKvPort,
  type BatchOwnershipActor,
  OwnershipBatchAssociationService,
} from './ownershipBatchAssociation';
import { OwnershipOperationGate } from './ownershipOperationGate';
import { assertImCommandSessionActor, imAutomationSourceId } from './remote/automationOwnership';
import { RemoteStore } from './remote/remoteStore';
import { RemoteTaskSyncState } from './remote/remoteTaskSyncState';

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), getPath: () => '/tmp' } }));

const alicePersonal: RemoteOwner = { userId: 'alice', scopeKey: 'personal' };
const aliceEnterprise: RemoteOwner = { userId: 'alice', scopeKey: 'enterprise:42' };
const bobPersonal: RemoteOwner = { userId: 'bob', scopeKey: 'personal' };

const databases: Database.Database[] = [];
afterEach(() => {
  databases.splice(0).forEach(db => db.close());
  vi.restoreAllMocks();
});

function createFixture(options: { probeOwnershipClaimSupported?: () => Promise<boolean> } = {}) {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`
    CREATE TABLE agents(id TEXT PRIMARY KEY, name TEXT, created_at INTEGER, updated_at INTEGER, subagent_allow_agent_ids TEXT);
    CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY, title TEXT, agent_id TEXT, parent_session_id TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, cwd TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT, metadata TEXT, created_at INTEGER, sequence INTEGER);
    CREATE TABLE subagent_runs(id TEXT PRIMARY KEY, parent_session_id TEXT, child_cowork_session_id TEXT, agent_id TEXT, status TEXT, session_key TEXT, task TEXT, label TEXT, created_at INTEGER, ended_at INTEGER, messages_persisted INTEGER DEFAULT 0);
    INSERT INTO agents VALUES
      ('main', 'Main', 1, 1, '[]'),
      ('writer', 'Writer', 1, 1, '[]'),
      ('empty-agent', 'Empty Agent', 1, 1, '[]');
  `);

  const remote = new RemoteStore(db);
  const agentOwnership = new AgentOwnerStore(db);
  const gate = new OwnershipOperationGate();
  const kvMap = new Map<string, unknown>();
  const kv: BatchAssociationKvPort = {
    get: <T = unknown>(key: string) => kvMap.get(key) as T | undefined,
    set: (key: string, value: unknown) => { kvMap.set(key, value); },
  };

  let now = 1_800_000_000_000;
  let cloudSyncEnabled = true;
  let ownershipClaimSupported = true;
  let actor: BatchOwnershipActor = {
    owner: alicePersonal,
    generation: 'gen-1',
    label: 'Alice',
    scopeLabel: 'Personal',
    isEnterpriseScope: false,
  };
  const progressEvents: OwnershipBatchProgressEvent[] = [];
  const afterChunkCommit = vi.fn();
  const afterBatchCommit = vi.fn();

  const service = new OwnershipBatchAssociationService({
    store: {
      remote,
      agentOwnership,
      runSessionTransaction: <T>(op: () => T): T => remote.transaction(op),
    },
    kv,
    actor: () => actor,
    gate,
    isCloudSyncEnabled: () => cloudSyncEnabled,
    isOwnershipClaimSupported: () => ownershipClaimSupported,
    ...(options.probeOwnershipClaimSupported
      ? { probeOwnershipClaimSupported: options.probeOwnershipClaimSupported }
      : {}),
    onProgress: event => { progressEvents.push(event); },
    afterChunkCommit,
    afterBatchCommit,
    now: () => now,
  });

  const createSession = (
    id: string,
    options: {
      agentId?: string;
      owner?: RemoteOwner | null;
      parentId?: string | null;
      status?: string;
      updatedAt?: number;
      title?: string;
    } = {},
  ) => {
    const agentId = options.agentId ?? AgentId.Main;
    const owner = options.owner ?? null;
    const parentId = options.parentId ?? null;
    const status = options.status ?? 'idle';
    const updatedAt = options.updatedAt ?? now - 1000;
    const title = options.title ?? id;
    remote.transaction(() => {
      db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?,?,?,?)')
        .run(id, title, agentId, parentId, status, updatedAt - 100, updatedAt, '/workspace');
      remote.assignNew(id, owner, 'local_create');
    });
  };

  const linkSubagent = (parent: string, child: string, agentId = 'writer') => {
    db.prepare(
      'INSERT INTO subagent_runs(id,parent_session_id,child_cowork_session_id,agent_id,status,session_key) VALUES (?,?,?,?,?,?)',
    ).run(`run-${parent}-${child}`, parent, child, agentId, 'done', `key-${child}`);
  };

  return {
    db,
    remote,
    agentOwnership,
    gate,
    kv,
    service,
    progressEvents,
    afterChunkCommit,
    afterBatchCommit,
    createSession,
    linkSubagent,
    getNow: () => now,
    setNow: (value: number) => { now = value; },
    setCloudSyncEnabled: (value: boolean) => { cloudSyncEnabled = value; },
    setOwnershipClaimSupported: (value: boolean) => { ownershipClaimSupported = value; },
    setActor: (next: Partial<BatchOwnershipActor>) => { actor = { ...actor, ...next }; },
  };
}

describe('OwnershipBatchAssociationService', () => {
  it('computes legacy summary counts, gates shouldPrompt on cloudSyncEnabled, and isolates prompt decisions per account/space', async () => {
    const f = createFixture();
    const now = f.getNow();
    f.createSession('recent-main', { agentId: AgentId.Main, updatedAt: now - 5 * 86_400_000 });
    f.createSession('old-main', { agentId: AgentId.Main, updatedAt: now - 60 * 86_400_000 });
    f.createSession('recent-writer', { agentId: 'writer', updatedAt: now - 2 * 86_400_000 });
    f.createSession('already-owned', { agentId: AgentId.Main, owner: alicePersonal, updatedAt: now - 1000 });
    f.createSession('foreign-owned', { agentId: AgentId.Main, owner: bobPersonal, updatedAt: now - 1000 });

    const summary = await f.service.getLegacySummary();
    expect(summary).toMatchObject({
      unassociatedSessionCount: 3,
      recent30DaysSessionCount: 2,
      unassociatedAgentCount: 2, // writer + empty-agent (main is default, not anonymous)
      decision: null,
      shouldPrompt: true,
    });

    f.setCloudSyncEnabled(false);
    expect((await f.service.getLegacySummary()).shouldPrompt).toBe(false);
    f.setCloudSyncEnabled(true);

    // Dismissing personal space only affects personal space, NOT enterprise space
    f.service.dismissLegacyPrompt({ accountGeneration: 'gen-1' });
    expect(await f.service.getLegacySummary()).toMatchObject({
      decision: OwnershipLegacyPromptDecision.Dismissed,
      shouldPrompt: false,
    });

    f.setActor({ owner: aliceEnterprise, generation: 'gen-2', scopeLabel: 'Enterprise', isEnterpriseScope: true });
    expect(await f.service.getLegacySummary()).toMatchObject({
      decision: null,
      shouldPrompt: true,
    });
  });

  it('batch-claims main agent tasks under AgentTasks scope while keeping main as Default', async () => {
    const f = createFixture();
    f.createSession('m1', { agentId: AgentId.Main });
    f.createSession('m2', { agentId: AgentId.Main });
    f.createSession('w1', { agentId: 'writer' });

    const preview = await f.service.previewBatch({
      scope: OwnershipBatchScope.AgentTasks,
      agentId: AgentId.Main,
      includeItems: true,
    });
    expect(preview).toMatchObject({
      eligible: true,
      eligibleSessionCount: 2,
      eligibleAgentCount: 0,
    });

    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-main-1',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Completed);
    expect(result.committedSessionIds.sort()).toEqual(['m1', 'm2']);
    expect(f.remote.owner('m1')).toEqual(alicePersonal);
    expect(f.remote.owner('m2')).toEqual(alicePersonal);
    expect(f.remote.ownershipRecord('m1')?.source).toBe(OWNERSHIP_BATCH_SOURCE);
    expect(f.remote.owner('w1')).toBeNull();
    expect(f.agentOwnership.get(AgentId.Main)?.ownerKind).toBe(AgentOwnerKind.Default);
  });

  it('commits an anonymous promoted conversation under a synced root exactly once', async () => {
    const f = createFixture();
    f.createSession('parent', { owner: alicePersonal });
    const parentSync = f.remote.sync('parent');
    f.createSession('promoted');
    f.linkSubagent('parent', 'promoted', AgentId.Main);
    const scope = { scope: OwnershipBatchScope.AgentTasks, agentId: AgentId.Main };
    const preview = await f.service.previewBatch(scope);
    expect(preview).toMatchObject({ eligibleSessionCount: 1, eligibleSubtaskCount: 1 });
    expect(preview.groups?.[0].tasks).toMatchObject([{ id: 'promoted', title: 'promoted' }]);
    const selected = await f.service.previewBatch({
      scope: OwnershipBatchScope.Selected, sessionIds: preview.groups?.[0].tasks.map(task => task.id),
    });
    expect(selected.eligibleSessionCount).toBe(1);
    const request = {
      planId: preview.planId, planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration, requestId: 'repair-promoted',
    };
    const result = await f.service.commitBatch(request);
    expect(result).toMatchObject({ status: OwnershipBatchStatus.Completed, committedSessionIds: ['promoted'] });
    const promotedSync = f.remote.sync('promoted');
    expect(promotedSync?.session_id).toBeTruthy();
    expect(f.remote.owner('promoted')).toEqual(alicePersonal);
    expect(f.remote.sync('parent')).toEqual(parentSync);
    expect((await f.service.commitBatch(request)).committedSessionIds).toEqual(['promoted']);
    expect(f.remote.sync('promoted')).toEqual(promotedSync);
    const raced = await f.service.commitBatch({
      planId: selected.planId, planVersion: selected.planVersion,
      accountGeneration: selected.accountGeneration, requestId: 'already-repaired',
    });
    expect(raced).toMatchObject({ status: OwnershipBatchStatus.Completed, committedSessionIds: [] });
    expect(f.afterChunkCommit).toHaveBeenCalledTimes(1);
    expect(f.afterChunkCommit).toHaveBeenCalledWith(['promoted']);
    expect(f.remote.run('promoted')).toBeNull();
    expect((await f.service.previewBatch(scope)).eligibleSessionCount).toBe(0);
  });

  it('rechecks all planned children when the root was associated after preview', async () => {
    const f = createFixture();
    f.createSession('root');
    f.createSession('first');
    f.createSession('second');
    f.linkSubagent('root', 'first', AgentId.Main);
    f.linkSubagent('root', 'second', AgentId.Main);
    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.Selected, sessionIds: ['root'] });
    expect(preview.eligibleSessionCount).toBe(3);
    f.remote.transaction(() => f.remote.associateHistorical('root', alicePersonal, f.getNow()));
    const result = await f.service.commitBatch({
      planId: preview.planId, planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration, requestId: 'repair-siblings',
    });
    expect(result.committedSessionIds.sort()).toEqual(['first', 'second']);
  });

  it.each(['busy', 'foreign', 'expanded', 'detached'])('skips the entire promoted tree on %s drift after preview', async drift => {
    const f = createFixture();
    f.createSession('parent', { owner: alicePersonal });
    f.createSession('promoted');
    f.linkSubagent('parent', 'promoted', AgentId.Main);
    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.Selected, sessionIds: ['promoted'] });
    expect(preview.eligibleSessionCount).toBe(1);
    if (drift === 'busy') {
      f.db.prepare("UPDATE cowork_sessions SET status='running' WHERE id='parent'").run();
    } else if (drift === 'detached') {
      f.db.prepare("UPDATE subagent_runs SET child_cowork_session_id=NULL WHERE parent_session_id='parent'").run();
    } else {
      f.createSession('later', { owner: drift === 'foreign' ? bobPersonal : null });
      f.linkSubagent('parent', 'later', AgentId.Main);
    }
    const result = await f.service.commitBatch({
      planId: preview.planId, planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration, requestId: 'drift',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Partial);
    expect(result.committedSessionIds).toEqual([]);
    expect(f.remote.owner('promoted')).toBeNull();
    expect(f.remote.owner('later')).toEqual(drift === 'foreign' ? bobPersonal : null);
    expect(f.afterChunkCommit).not.toHaveBeenCalled();
  });

  it('supports Recent30Days and Selected scopes cleanly', async () => {
    const f = createFixture();
    const now = f.getNow();
    f.createSession('recent-1', { agentId: AgentId.Main, updatedAt: now - 3 * 86_400_000 });
    f.createSession('old-1', { agentId: AgentId.Main, updatedAt: now - 45 * 86_400_000 });
    f.createSession('old-2', { agentId: AgentId.Main, updatedAt: now - 90 * 86_400_000 });

    const recentPreview = await f.service.previewBatch({ scope: OwnershipBatchScope.Recent30Days });
    expect(recentPreview).toMatchObject({ eligible: true, eligibleSessionCount: 1 });
    const recentResult = await f.service.commitBatch({
      planId: recentPreview.planId,
      planVersion: recentPreview.planVersion,
      accountGeneration: recentPreview.accountGeneration,
      requestId: 'req-recent-1',
    });
    expect(recentResult.committedSessionIds).toEqual(['recent-1']);
    expect(f.remote.owner('old-1')).toBeNull();

    const selectedPreview = await f.service.previewBatch({
      scope: OwnershipBatchScope.Selected,
      sessionIds: ['old-2'],
    });
    expect(selectedPreview).toMatchObject({ eligible: true, eligibleSessionCount: 1 });
    const selectedResult = await f.service.commitBatch({
      planId: selectedPreview.planId,
      planVersion: selectedPreview.planVersion,
      accountGeneration: selectedPreview.accountGeneration,
      requestId: 'req-selected-1',
    });
    expect(selectedResult.committedSessionIds).toEqual(['old-2']);
    expect(f.remote.owner('old-2')).toEqual(alicePersonal);
    expect(f.remote.owner('old-1')).toBeNull();
  });

  it('skips running/busy sessions and ineligible orphans while committing eligible components in the same chunk', async () => {
    const f = createFixture();
    f.createSession('ok-1', { agentId: AgentId.Main });
    f.createSession('ok-2', { agentId: AgentId.Main });
    f.createSession('busy-running', { agentId: AgentId.Main, status: 'running' });
    f.createSession('busy-gated', { agentId: AgentId.Main });
    f.createSession('orphan', { agentId: AgentId.Main });
    f.db.prepare("INSERT INTO remote_sync(local_id, session_id) VALUES ('orphan', 'srv-orphan')").run();

    // Hold an external lock on busy-gated ONLY (not main!) to verify chunk fallback isolates only busy-gated.
    const release = f.gate.tryAcquire({ agentIds: [], sessionIds: ['busy-gated'] });
    expect(release).not.toBeNull();

    try {
      const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
      expect(preview.eligible).toBe(true);
      expect(preview.skippedBusyCount).toBe(2);
      expect(preview.skippedIneligibleCount).toBe(1);
      expect(preview.skippedIneligibleSessionCount).toBe(1);
      expect(preview.skippedIneligibleAgentCount).toBe(0);
      expect(preview.skippedBusyItems?.map(item => item.id).sort()).toEqual(['busy-gated', 'busy-running']);
      expect(preview.skippedIneligibleItems).toEqual([
        expect.objectContaining({
          kind: OwnershipTargetKind.Task,
          id: 'orphan',
          reason: OwnershipBatchIneligibleReason.IncompleteHistory,
        }),
      ]);

      const result = await f.service.commitBatch({
        planId: preview.planId,
        planVersion: preview.planVersion,
        accountGeneration: preview.accountGeneration,
        requestId: 'req-partial-1',
      });
      expect(result.status).toBe(OwnershipBatchStatus.Partial);
      expect(result.committedSessionIds.sort()).toEqual(['ok-1', 'ok-2']);
      expect(result.skippedBusySessionIds.sort()).toEqual(['busy-gated', 'busy-running']);
      expect(result.skippedIneligibleCount).toBe(1);
      expect(f.remote.owner('ok-1')).toEqual(alicePersonal);
      expect(f.remote.owner('ok-2')).toEqual(alicePersonal);
      expect(f.remote.owner('busy-running')).toBeNull();
      expect(f.remote.owner('busy-gated')).toBeNull();
      expect(f.remote.owner('orphan')).toBeNull();
    } finally {
      release?.();
    }
  });

  it('degrades gracefully when server does not support agent_ownership_claim_v1 by claiming tasks and deferring custom agents', async () => {
    const f = createFixture();
    f.setOwnershipClaimSupported(false);
    f.createSession('w-task-1', { agentId: 'writer' });
    f.createSession('m-task-1', { agentId: AgentId.Main });

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(preview).toMatchObject({
      eligible: true,
      eligibleSessionCount: 2,
      eligibleAgentCount: 0,
      deferredAgentCount: 2, // writer + empty-agent
    });

    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-degraded-1',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Partial);
    expect(result.committedSessionIds.sort()).toEqual(['m-task-1', 'w-task-1']);
    expect(result.committedAgentIds).toEqual([]);
    expect(result.deferredAgentIds.sort()).toEqual(['empty-agent', 'writer']);
    expect(f.remote.owner('w-task-1')).toEqual(alicePersonal);
    expect(f.agentOwnership.get('writer')?.ownerKind).toBe(AgentOwnerKind.Anonymous);
  });

  it('probes server capability during previewBatch when anonymous custom agents exist and commits them when supported', async () => {
    const probe = vi.fn(async () => true);
    const f = createFixture({ probeOwnershipClaimSupported: probe });
    f.setCloudSyncEnabled(false);
    f.setOwnershipClaimSupported(false); // sync check stale/false, async probe confirms server supports it
    f.createSession('w-task-1', { agentId: 'writer' });
    f.createSession('m-task-1', { agentId: AgentId.Main });

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(preview).toMatchObject({
      eligible: true,
      eligibleSessionCount: 2,
      eligibleAgentCount: 2, // writer + empty-agent
      deferredAgentCount: 0,
    });

    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-probed-1',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Completed);
    expect(result.deferredAgentIds).toEqual([]);
    expect(result.committedAgentIds.sort()).toEqual(['empty-agent', 'writer']);
    expect(result.committedSessionIds.sort()).toEqual(['m-task-1', 'w-task-1']);
  });

  it('skips capability probe when scope contains no anonymous custom agents', async () => {
    const probe = vi.fn(async () => true);
    const f = createFixture({ probeOwnershipClaimSupported: probe });
    f.createSession('m-task-1', { agentId: AgentId.Main });

    const preview = await f.service.previewBatch({
      scope: OwnershipBatchScope.AgentTasks,
      agentId: AgentId.Main,
    });
    expect(preview.eligible).toBe(true);
    expect(probe).not.toHaveBeenCalled();
  });

  it('aborts previewBatch with AccountChanged if actor switches while probing capability', async () => {
    let resolveProbe!: (supported: boolean) => void;
    const probe = vi.fn(() => new Promise<boolean>(resolve => { resolveProbe = resolve; }));
    const f = createFixture({ probeOwnershipClaimSupported: probe });
    f.createSession('w-task-1', { agentId: 'writer' });

    const pending = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    f.setActor({ owner: bobPersonal, generation: 'gen-2' });
    resolveProbe(true);

    const preview = await pending;
    expect(preview.eligible).toBe(false);
    expect(preview.reason).toBe(OwnershipErrorCode.AccountChanged);
  });

  it('falls back to sync claim support if probeOwnershipClaimSupported rejects', async () => {
    const probe = vi.fn(async () => { throw new Error('probe failed'); });
    const f = createFixture({ probeOwnershipClaimSupported: probe });
    f.setOwnershipClaimSupported(true);
    f.createSession('w-task-1', { agentId: 'writer' });

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(preview).toMatchObject({
      eligible: true,
      eligibleAgentCount: 2,
      deferredAgentCount: 0,
    });
  });

  it('queues 120 eligible tasks by ID across five chunks without claiming a foreign, busy or orphaned task on replay', async () => {
    const f = createFixture();
    const tasks = Array.from({ length: 120 }, (_, i) => 'task-' + i);
    for (const id of tasks) f.createSession(id, { title: 'same title' });
    f.createSession('foreign', { owner: bobPersonal });
    f.createSession('busy', { status: 'running' });
    f.createSession('orphan');
    f.db.prepare("INSERT INTO remote_sync(local_id,session_id) VALUES('orphan','srv-orphan')").run();
    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.Recent7Days, includeItems: false });
    expect(preview).toMatchObject({ eligibleSessionCount: 120, skippedBusyCount: 1, skippedIneligibleSessionCount: 1 });
    const request = { planId: preview.planId, planVersion: preview.planVersion, accountGeneration: preview.accountGeneration,
      requestId: 'one-click' };
    const result = await f.service.commitBatch(request);
    expect(result.committedSessionIds.slice().sort()).toEqual(tasks.sort());
    expect(result.skippedBusySessionIds).toEqual(['busy']);
    expect(f.remote.owner('foreign')).toEqual(bobPersonal);
    expect(f.remote.owner('busy')).toBeNull();
    expect(f.remote.owner('orphan')).toBeNull();
    expect(await f.service.commitBatch(request)).toEqual(result);
    expect(f.afterChunkCommit).toHaveBeenCalledTimes(5);
    expect(f.progressEvents.at(-1)).toMatchObject({ processedSessions: 120, totalSessions: 120, done: true });
    expect((await f.service.previewBatch({ scope: OwnershipBatchScope.Recent7Days })).eligibleSessionCount).toBe(0);
  });

  it('commits >25 sessions across multiple chunks, emits progress, replays idempotently, and aborts remaining chunks on account change', async () => {
    const f = createFixture();
    const now = f.getNow();
    for (let i = 1; i <= 30; i += 1) {
      f.createSession(`s-${String(i).padStart(2, '0')}`, {
        agentId: AgentId.Main,
        updatedAt: now - i * 1000,
      });
    }

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    expect(preview.eligibleSessionCount).toBe(30);

    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-chunked-1',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Completed);
    expect(result.committedSessionIds).toHaveLength(30);
    expect(f.afterChunkCommit).toHaveBeenCalledTimes(2);
    expect(f.progressEvents.length).toBeGreaterThanOrEqual(2);
    expect(f.progressEvents[f.progressEvents.length - 1]).toMatchObject({
      processedSessions: 30,
      totalSessions: 30,
      done: true,
    });

    // Idempotent replay with the same requestId returns cached result
    const replayed = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-chunked-1',
    });
    expect(replayed).toEqual(result);

    // Mid-batch account change aborts subsequent chunks without touching them
    const f2 = createFixture();
    for (let i = 1; i <= 30; i += 1) {
      f2.createSession(`a-${String(i).padStart(2, '0')}`, { agentId: AgentId.Main, updatedAt: now - i * 1000 });
    }
    f2.afterChunkCommit.mockImplementationOnce(() => {
      f2.setActor({ owner: bobPersonal, generation: 'gen-bob' });
    });
    const preview2 = await f2.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    const aborted = await f2.service.commitBatch({
      planId: preview2.planId,
      planVersion: preview2.planVersion,
      accountGeneration: preview2.accountGeneration,
      requestId: 'req-abort-1',
    });
    expect(aborted.status).toBe(OwnershipBatchStatus.AbortedAccountChanged);
    expect(aborted.committedSessionIds).toHaveLength(25);
    // Remaining 5 sessions stay anonymous (not assigned to Alice or Bob)
    let remainingAnonymous = 0;
    for (let i = 1; i <= 30; i += 1) {
      if (f2.remote.owner(`a-${String(i).padStart(2, '0')}`) === null) remainingAnonymous += 1;
    }
    expect(remainingAnonymous).toBe(5);
  });

  it('rejects a history plan previewed before the installation identity was detached', async () => {
    const f = createFixture();
    f.createSession('old', { agentId: AgentId.Main });
    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    f.remote.put(RemoteHistoryRestore.NamespaceKey, 'new-installation');
    await expect(f.service.commitBatch({ planId: preview.planId, planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration, requestId: 'before-recovery' })).rejects.toThrow(OwnershipErrorCode.PlanChanged);
    expect(f.remote.owner('old')).toBeNull();
  });

  it('rejects commitBatch when accountGeneration has changed since preview', async () => {
    const f = createFixture();
    f.createSession('m1', { agentId: AgentId.Main });
    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    f.setActor({ generation: 'gen-2' });
    await expect(f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-stale-gen',
    })).rejects.toThrow(OwnershipErrorCode.AccountChanged);
  });

  it('schedules recently updated sessions first across controlBindings, nextProjectionWork, and RemoteTaskSyncState', () => {
    const f = createFixture();
    f.createSession('oldest', { agentId: AgentId.Main, owner: alicePersonal, updatedAt: 1000 });
    f.createSession('middle', { agentId: AgentId.Main, owner: alicePersonal, updatedAt: 2000 });
    f.createSession('newest', { agentId: AgentId.Main, owner: alicePersonal, updatedAt: 3000 });

    const recentBindings = f.remote.controlBindings(alicePersonal, 10, 0, 'recent');
    expect(recentBindings.map(row => row.local_id)).toEqual(['newest', 'middle', 'oldest']);

    // Queue pending projection work with deferredProjection enabled (same batch dirty_at -> newest updated_at wins)
    const deferredStore = new RemoteStore(f.db, { deferredProjection: true });
    deferredStore.setEnabledOwner(alicePersonal);
    deferredStore.transaction(() => {
      for (const id of ['oldest', 'middle', 'newest']) {
        f.db.prepare("INSERT INTO cowork_messages VALUES (?,?, 'user', 'hi', '{}', 1, 1)").run(`msg-${id}`, id);
      }
    });
    deferredStore.refreshProjectionHints();
    f.db.prepare("UPDATE remote_session_revisions SET dirty_at=100 WHERE session_id IN ('oldest','middle','newest')").run();
    expect(deferredStore.nextProjectionWork()?.sessionId).toBe('newest');

    const taskSyncState = new RemoteTaskSyncState(f.db, () => 10_000);
    const context = { owner: alicePersonal, target: 'https://example.com', deviceId: 'dev-1' };
    f.db.prepare("UPDATE remote_sync SET needs_snapshot=1 WHERE local_id IN ('oldest','middle','newest')").run();
    const candidates = taskSyncState.candidates(context, 10);
    expect(candidates.map(item => item.local_id)).toEqual(['newest', 'middle', 'oldest']);
  });

  it('includes local-only owned tasks and custom agents in batch opt-in while excluding them from syncProgress until committed', async () => {
    const f = createFixture();
    const now = f.getNow();
    // Create a local-only owned custom agent (as created while cloud sync was OFF).
    f.agentOwnership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('local-agent', 'Local Agent', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('local-agent', alicePersonal, { syncEnabled: false });
      f.db.prepare("INSERT INTO agents VALUES('bob-local-agent', 'Bob Local', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('bob-local-agent', bobPersonal, { syncEnabled: false });
    });
    // Create local-only owned sessions for Alice and Bob, plus one already-synced session for Alice.
    f.remote.transaction(() => {
      f.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?,?,?,?)')
        .run('alice-local-main', 'Alice Local Main', AgentId.Main, null, 'idle', now - 2000, now - 1000, '/workspace');
      f.remote.assignNew('alice-local-main', alicePersonal, 'local_create', undefined, null, false);

      f.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?,?,?,?)')
        .run('alice-local-agent-task', 'Alice Local Agent Task', 'local-agent', null, 'idle', now - 2000, now - 1000, '/workspace');
      f.remote.assignNew('alice-local-agent-task', alicePersonal, 'local_create', undefined, null, false);

      f.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?,?,?,?)')
        .run('bob-local-task', 'Bob Local Task', AgentId.Main, null, 'idle', now - 2000, now - 1000, '/workspace');
      f.remote.assignNew('bob-local-task', bobPersonal, 'local_create', undefined, null, false);

      f.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?,?,?,?)')
        .run('alice-synced', 'Alice Synced', AgentId.Main, null, 'idle', now - 2000, now - 1000, '/workspace');
      f.remote.assignNew('alice-synced', alicePersonal, 'local_create', undefined, null, true);
    });

    const summary = await f.service.getLegacySummary();
    expect(summary).toMatchObject({
      unassociatedSessionCount: 2, // alice-local-main + alice-local-agent-task (not bob-local-task, not alice-synced)
      unassociatedAgentCount: 3, // writer + empty-agent (anonymous) + local-agent (local-only owned by Alice)
      syncProgress: {
        totalOwned: 1, // ONLY alice-synced (local-only owned tasks must not inflate totalOwned/pendingCount)
        pendingCount: 1,
      },
    });

    // Even when server does NOT support agent_ownership_claim_v1, already-owned local-only custom agents
    // can be opted into cloud sync directly, while truly anonymous agents (writer, empty-agent) stay deferred.
    f.setOwnershipClaimSupported(false);
    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(preview).toMatchObject({
      eligible: true,
      eligibleSessionCount: 2,
      eligibleAgentCount: 1, // local-agent
      deferredAgentCount: 2, // writer + empty-agent
    });

    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-local-only-batch',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Partial);
    expect(result.committedSessionIds.sort()).toEqual(['alice-local-agent-task', 'alice-local-main']);
    expect(result.committedAgentIds).toEqual(['local-agent']);
    expect(result.deferredAgentIds.sort()).toEqual(['empty-agent', 'writer']);

    expect(f.remote.sync('alice-local-main')).not.toBeNull();
    expect(f.remote.sync('alice-local-agent-task')).not.toBeNull();
    expect(f.agentOwnership.get('local-agent')).toMatchObject({
      ownerKind: AgentOwnerKind.Owned,
      owner: alicePersonal,
      cloudSyncEnabled: true,
    });
    // Bob's local-only data stays untouched.
    expect(f.remote.sync('bob-local-task')).toBeNull();
    expect(f.agentOwnership.get('bob-local-agent')?.cloudSyncEnabled).toBe(false);
  });

  it('separates ineligible agents from ineligible sessions, classifies busy approval states, and resolves cross-agent subtasks in AllLegacy', async () => {
    const f = createFixture();
    // Main root spawns a child under anonymous custom agent `writer` -> AllLegacy should elevate both!
    f.createSession('main-root', { agentId: AgentId.Main, title: 'Main Root' });
    f.createSession('writer-child', { agentId: 'writer', parentId: 'main-root', title: 'Writer Child' });
    f.linkSubagent('main-root', 'writer-child', 'writer');
    f.createSession('writer-own', { agentId: 'writer', title: 'Writer Own' });

    // A separate anonymous custom agent `broken-agent` owns a session belonging to Bob -> agent blocked with ForeignOwnership
    f.agentOwnership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('broken-agent', 'Broken Agent', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('broken-agent', null);
    });
    f.createSession('broken-bob', { agentId: 'broken-agent', owner: bobPersonal, title: 'Bob Task' });
    f.createSession('broken-anon', { agentId: 'broken-agent', title: 'Anon Under Broken' });

    // Session waiting for approval via remote_state pending approval
    f.createSession('waiting-approval', { agentId: AgentId.Main, title: 'Need Approval' });
    f.remote.put('approval:waiting-approval:req-1', { status: 'pending', runId: 'run-1' });

    // Orphan session -> IncompleteHistory
    f.createSession('orphan-1', { agentId: AgentId.Main, title: 'Orphan Task' });
    f.db.prepare("INSERT INTO remote_sync(local_id, session_id) VALUES ('orphan-1', 'srv-orphan-1')").run();

    const summary = await f.service.getLegacySummary();
    expect(summary.ineligibleSessionCount).toBe(1);
    expect(summary.ineligibleAgentCount).toBe(1);
    expect(summary.syncableSessionCount).toBe(summary.unassociatedSessionCount - 1);
    expect(summary.syncableAgentCount).toBe(summary.unassociatedAgentCount - 1);

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(preview.eligible).toBe(true);
    expect(preview.eligibleAgentCount).toBe(2); // writer (resolved via AllLegacy cross-agent) + empty-agent
    expect(preview.skippedBusyCount).toBe(1);
    expect(preview.skippedBusyItems).toEqual([
      expect.objectContaining({
        kind: OwnershipTargetKind.Task,
        id: 'waiting-approval',
        title: 'Need Approval',
        reason: OwnershipBatchBusyReason.WaitingApproval,
      }),
    ]);
    expect(preview.skippedIneligibleSessionCount).toBe(1);
    expect(preview.skippedIneligibleAgentCount).toBe(1);
    expect(preview.skippedIneligibleCount).toBe(2);
    expect(preview.skippedIneligibleItems).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: OwnershipTargetKind.Agent,
        id: 'broken-agent',
        reason: OwnershipBatchIneligibleReason.ForeignOwnership,
      }),
      expect.objectContaining({
        kind: OwnershipTargetKind.Task,
        id: 'orphan-1',
        reason: OwnershipBatchIneligibleReason.IncompleteHistory,
      }),
    ]));

    // Committing AllLegacy commits main-root + writer-child first, then elevates writer cleanly!
    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-cross-agent-1',
    });
    expect(result.committedAgentIds.sort()).toEqual(['empty-agent', 'writer']);
    expect(result.committedSessionIds).toEqual(expect.arrayContaining(['main-root', 'writer-child', 'writer-own', 'broken-anon']));
    expect(f.agentOwnership.get('writer')?.ownerKind).toBe(AgentOwnerKind.Owned);
  });

  it('does not truncate custom preview groups at 500 items and evaluates 2,000+ legacy sessions quickly with delegation allowlists', async () => {
    const f = createFixture();
    const now = f.getNow();
    const customAgents: string[] = [];
    f.agentOwnership.transaction(() => {
      for (let a = 0; a < 10; a += 1) {
        const id = `custom-${a}`;
        customAgents.push(id);
        f.db.prepare("INSERT INTO agents VALUES(?, ?, 1, 1, '[]')").run(id, `Custom ${a}`);
        f.agentOwnership.assignNew(id, null);
      }
    });
    // Main delegates to all 10 custom agents (previously caused 10 * 2000 * 2 full scans of remote_state!)
    f.db.prepare('UPDATE agents SET subagent_allow_agent_ids=? WHERE id=?')
      .run(JSON.stringify(customAgents), AgentId.Main);

    f.remote.transaction(() => {
      const insertSession = f.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?,?,?,?)');
      const insertState = f.db.prepare('INSERT INTO remote_state VALUES (?,?)');
      for (let i = 0; i < 2000; i += 1) {
        const sid = `bulk-${String(i).padStart(4, '0')}`;
        const agentId = i < 1800 ? AgentId.Main : customAgents[i % customAgents.length];
        insertSession.run(sid, `Task ${i}`, agentId, null, 'idle', now - i * 1000, now - i * 1000, '/workspace');
        if (i < 500) {
          insertState.run(`control:${sid}`, JSON.stringify({ v: 1 }));
        }
      }
    });

    const start = Date.now();
    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    const elapsedMs = Date.now() - start;

    expect(preview.eligible).toBe(true);
    expect(preview.eligibleSessionCount).toBe(2000);
    const totalListedTasks = (preview.groups ?? []).reduce((sum, group) => sum + group.tasks.length, 0);
    expect(totalListedTasks).toBe(2000);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('sets shouldPrompt to false when only permanently ineligible legacy records exist', async () => {
    const f = createFixture();
    // Remove default anonymous custom agents from fixture so only the orphan session remains
    f.agentOwnership.transaction(() => {
      f.db.prepare("UPDATE agent_ownership SET deleted_at=1 WHERE agent_id IN ('writer', 'empty-agent')").run();
    });
    f.createSession('only-orphan', { agentId: AgentId.Main });
    f.db.prepare("INSERT INTO remote_sync(local_id, session_id) VALUES ('only-orphan', 'srv-only-orphan')").run();

    const summary = await f.service.getLegacySummary();
    expect(summary.unassociatedSessionCount).toBe(1);
    expect(summary.syncableSessionCount).toBe(0);
    expect(summary.ineligibleSessionCount).toBe(1);
    expect(summary.shouldPrompt).toBe(false);
  });

  it('elevates multi-agent cross-agent chains with legacy inline subagents and flushes agent-only chunks', async () => {
    const f = createFixture();
    f.agentOwnership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('translator', 'Translator', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('translator', null);
      f.db.prepare("INSERT INTO agents VALUES('publisher', 'Publisher', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('publisher', null);
    });
    // Translator has a legacy inline subagent run (`child_cowork_session_id = NULL`, task label in `agent_id`)
    // AND spawns a cross-agent child session under `publisher`.
    f.createSession('t-root', { agentId: 'translator', title: 'Translate Article' });
    f.db.prepare(`INSERT INTO subagent_runs (id, parent_session_id, child_cowork_session_id, agent_id, status, session_key)
      VALUES ('inline-1', 't-root', NULL, 'translate_bun_part1', 'done', 'agent:translator:subagent:uuid-1')`).run();
    f.createSession('p-child', { agentId: 'publisher', parentId: 't-root', title: 'Publish Blog' });
    f.linkSubagent('t-root', 'p-child', 'publisher');

    const flushedAgents: string[] = [];
    const unsubscribe = f.agentOwnership.subscribe(agentId => flushedAgents.push(agentId));
    try {
      const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
      expect(preview.eligible).toBe(true);
      expect(preview.skippedIneligibleCount).toBe(0);
      expect(preview.eligibleAgentCount).toBe(4); // translator + publisher + writer + empty-agent

      const result = await f.service.commitBatch({
        planId: preview.planId,
        planVersion: preview.planVersion,
        accountGeneration: preview.accountGeneration,
        requestId: 'req-multi-agent-chain',
      });
      expect(result.status).toBe(OwnershipBatchStatus.Completed);
      expect(result.committedAgentIds).toEqual(expect.arrayContaining(['translator', 'publisher']));
      expect(result.committedSessionIds.sort()).toEqual(['p-child', 't-root']);
      expect(f.agentOwnership.get('translator')?.ownerKind).toBe(AgentOwnerKind.Owned);
      expect(f.agentOwnership.get('publisher')?.ownerKind).toBe(AgentOwnerKind.Owned);
      // Even though `publisher` commits in its own layer-1 chunk with 0 new sessions, flushChanges() must fire!
      expect(flushedAgents).toEqual(expect.arrayContaining(['translator', 'publisher']));
    } finally {
      unsubscribe();
    }
  });

  it('elevates custom agents scoped to Recent30Days and partial Selected sessions without pulling unselected older tasks', async () => {
    const f = createFixture();
    const now = f.getNow();
    f.createSession('w-recent', { agentId: 'writer', title: 'Recent Writer', updatedAt: now - 2 * 86_400_000 });
    f.createSession('w-old', { agentId: 'writer', title: 'Old Writer', updatedAt: now - 60 * 86_400_000 });

    const recentPreview = await f.service.previewBatch({ scope: OwnershipBatchScope.Recent30Days, includeItems: true });
    expect(recentPreview).toMatchObject({
      eligible: true,
      eligibleSessionCount: 1,
      eligibleAgentCount: 2, // writer + empty-agent elevated in personal space without pulling w-old!
    });
    const recentResult = await f.service.commitBatch({
      planId: recentPreview.planId,
      planVersion: recentPreview.planVersion,
      accountGeneration: recentPreview.accountGeneration,
      requestId: 'req-recent-scoped-agent',
    });
    expect(recentResult.committedSessionIds).toEqual(['w-recent']);
    expect(recentResult.committedAgentIds.sort()).toEqual(['empty-agent', 'writer']);
    expect(f.remote.owner('w-recent')).toEqual(alicePersonal);
    expect(f.remote.owner('w-old')).toBeNull();
    expect(f.agentOwnership.get('writer')?.ownerKind).toBe(AgentOwnerKind.Owned);
    expect(f.agentOwnership.get('empty-agent')?.ownerKind).toBe(AgentOwnerKind.Owned);

    // Partial Selected scope with a second custom agent: selecting 1 of 2 tasks elevates the agent without pulling the 2nd task
    f.agentOwnership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('designer', 'Designer', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('designer', null);
    });
    f.createSession('d-1', { agentId: 'designer', title: 'Design 1', updatedAt: now - 40 * 86_400_000 });
    f.createSession('d-2', { agentId: 'designer', title: 'Design 2', updatedAt: now - 50 * 86_400_000 });

    const selectedPreview = await f.service.previewBatch({
      scope: OwnershipBatchScope.Selected,
      sessionIds: ['d-1'],
      agentIds: ['designer'],
      includeItems: true,
    });
    expect(selectedPreview).toMatchObject({
      eligible: true,
      eligibleSessionCount: 1,
      eligibleAgentCount: 1,
    });
    const selectedResult = await f.service.commitBatch({
      planId: selectedPreview.planId,
      planVersion: selectedPreview.planVersion,
      accountGeneration: selectedPreview.accountGeneration,
      requestId: 'req-selected-scoped-agent',
    });
    expect(selectedResult.committedSessionIds).toEqual(['d-1']);
    expect(selectedResult.committedAgentIds).toEqual(['designer']);
    expect(f.remote.owner('d-1')).toEqual(alicePersonal);
    expect(f.remote.owner('d-2')).toBeNull();
    expect(f.agentOwnership.get('designer')?.ownerKind).toBe(AgentOwnerKind.Owned);
  });

  it('elevates a custom agent and its healthy sessions when an unrelated sibling session is corrupt/orphan', async () => {
    const f = createFixture();
    f.createSession('w-healthy', { agentId: 'writer', title: 'Healthy Task' });
    f.createSession('w-orphan', { agentId: 'writer', title: 'Corrupt Orphan' });
    f.db.prepare("INSERT INTO remote_sync(local_id, session_id) VALUES ('w-orphan', 'srv-w-orphan')").run();

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(preview.eligible).toBe(true);
    expect(preview.eligibleSessionCount).toBe(1);
    expect(preview.eligibleAgentCount).toBe(2); // writer + empty-agent
    expect(preview.skippedIneligibleSessionCount).toBe(1);
    expect(preview.skippedIneligibleAgentCount).toBe(0);

    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-partial-corrupt-agent',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Completed);
    expect(result.skippedIneligibleCount).toBe(1);
    expect(result.committedSessionIds).toEqual(['w-healthy']);
    expect(result.committedAgentIds.sort()).toEqual(['empty-agent', 'writer']);
    expect(f.remote.owner('w-healthy')).toEqual(alicePersonal);
    expect(f.remote.owner('w-orphan')).toBeNull();
    expect(f.agentOwnership.get('writer')?.ownerKind).toBe(AgentOwnerKind.Owned);
  });

  it('reports localOnlyOwnedSessionCount and localOnlyOwnedAgentCount in getLegacySummary', async () => {
    const f = createFixture();
    f.agentOwnership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('local-off-agent', 'Local Off Agent', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('local-off-agent', alicePersonal, { syncEnabled: false });
    });
    f.createSession('anon-task', { agentId: AgentId.Main });
    const now = f.getNow();
    f.remote.transaction(() => {
      f.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?,?,?,?)')
        .run('local-off-1', 'Local Off 1', AgentId.Main, null, 'idle', now - 1100, now - 1000, '/workspace');
      f.remote.assignNew('local-off-1', alicePersonal, 'local_create', undefined, undefined, false);
      f.db.prepare('INSERT INTO cowork_sessions VALUES (?,?,?,?,?,?,?,?)')
        .run('local-off-2', 'Local Off 2', 'local-off-agent', null, 'idle', now - 1100, now - 1000, '/workspace');
      f.remote.assignNew('local-off-2', alicePersonal, 'local_create', undefined, undefined, false);
    });

    const summary = await f.service.getLegacySummary();
    expect(summary.unassociatedSessionCount).toBe(3);
    expect(summary.localOnlyOwnedSessionCount).toBe(2);
    expect(summary.localOnlyOwnedAgentCount).toBe(1);
  });

  it('commits legacy deleted-subagent delegations and dashboard task-slug children while still blocking foreign deleted subagents', async () => {
    const f = createFixture();
    f.agentOwnership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('deleted-anon', 'Deleted Anon', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('deleted-anon', null);
      f.db.prepare("DELETE FROM agents WHERE id='deleted-anon'").run();

      f.db.prepare("INSERT INTO agents VALUES('bob-deleted', 'Bob Deleted', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('bob-deleted', bobPersonal);
      f.db.prepare("DELETE FROM agents WHERE id='bob-deleted'").run();
    });

    // 1. Pre-ownership deleted custom agent delegation under main (no row in agent_ownership)
    f.createSession('main-pre-ownership', { agentId: AgentId.Main, title: 'Pre-ownership Deleted Subagent' });
    f.db.prepare(`INSERT INTO subagent_runs (id, parent_session_id, child_cowork_session_id, agent_id, status, session_key)
      VALUES ('run-pre', 'main-pre-ownership', NULL, '13138723-1ee0-43cf-8ea8-82cbd20bcfd0', 'done', 'agent:13138723-1ee0-43cf-8ea8-82cbd20bcfd0:subagent:uuid-1')`).run();

    // 2. Post-ownership deleted anonymous custom agent delegation under main
    f.createSession('main-deleted-anon', { agentId: AgentId.Main, title: 'Deleted Anonymous Subagent' });
    f.db.prepare(`INSERT INTO subagent_runs (id, parent_session_id, child_cowork_session_id, agent_id, status, session_key)
      VALUES ('run-anon', 'main-deleted-anon', NULL, 'deleted-anon', 'done', 'agent:deleted-anon:subagent:uuid-2')`).run();

    // 3. Legacy dashboard child session whose agent_id holds a task slug under custom agent `writer`
    f.createSession('writer-parent', { agentId: 'writer', title: 'Update AI Timelines' });
    f.createSession('writer-child', { agentId: 'update-ai-timelines', parentId: 'writer-parent', title: 'Dashboard Child' });
    f.db.prepare(`INSERT INTO subagent_runs (id, parent_session_id, child_cowork_session_id, agent_id, status, session_key)
      VALUES ('run-dash', 'writer-parent', 'writer-child', 'update-ai-timelines', 'done', 'agent:writer:dashboard:uuid-3')`).run();

    // 4. Foreign deleted custom agent delegation must remain strictly blocked
    f.createSession('main-foreign-deleted', { agentId: AgentId.Main, title: 'Foreign Deleted Subagent' });
    f.db.prepare(`INSERT INTO subagent_runs (id, parent_session_id, child_cowork_session_id, agent_id, status, session_key)
      VALUES ('run-bob', 'main-foreign-deleted', NULL, 'bob-deleted', 'done', 'agent:bob-deleted:subagent:uuid-4')`).run();

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(preview.eligible).toBe(true);
    expect(preview.eligibleSessionCount).toBe(4); // main-pre-ownership, main-deleted-anon, writer-parent, writer-child
    expect(preview.eligibleAgentCount).toBe(2); // writer, empty-agent
    expect(preview.skippedIneligibleSessionCount).toBe(1);
    expect(preview.skippedIneligibleItems).toEqual([
      expect.objectContaining({
        id: 'main-foreign-deleted',
        reason: OwnershipBatchIneligibleReason.AgentUnavailable,
      }),
    ]);

    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-legacy-subagents',
    });
    // Pre-excluded ineligible records do not downgrade a clean commit of all planned items to Partial.
    expect(result.status).toBe(OwnershipBatchStatus.Completed);
    expect(result.committedSessionIds.sort()).toEqual([
      'main-deleted-anon',
      'main-pre-ownership',
      'writer-child',
      'writer-parent',
    ]);
    expect(result.skippedIneligibleCount).toBe(1);
    expect(f.remote.owner('main-foreign-deleted')).toBeNull();
  });

  it('snapshots createBusyChecker once per batch evaluation instead of repeating global busy checks per task', async () => {
    const f = createFixture();
    for (let i = 0; i < 8; i += 1) {
      f.createSession(`main-task-${i}`, { agentId: AgentId.Main });
    }
    const perCheck = vi.fn((resources: { sessionIds: string[] }) => resources.sessionIds.includes('main-task-2'));
    const createBusyChecker = vi.fn(() => perCheck);
    const liveIsBusy = vi.fn(() => false);
    const batchService = new OwnershipBatchAssociationService({
      store: {
        remote: f.remote,
        agentOwnership: f.agentOwnership,
        runSessionTransaction: <T>(op: () => T): T => f.remote.transaction(op),
      },
      kv: { get: () => undefined, set: () => undefined },
      actor: () => ({
        owner: alicePersonal,
        generation: 'gen-1',
        label: 'Alice',
        scopeLabel: 'Personal',
        isEnterpriseScope: false,
      }),
      gate: f.gate,
      isBusy: liveIsBusy,
      createBusyChecker,
      isCloudSyncEnabled: () => true,
      isOwnershipClaimSupported: () => true,
    });

    const summary = await batchService.getLegacySummary();
    expect(summary.unassociatedSessionCount).toBe(8);
    expect(summary.syncableSessionCount).toBe(8);
    expect(createBusyChecker).toHaveBeenCalledTimes(1);
    expect(liveIsBusy).not.toHaveBeenCalled();

    const preview = await batchService.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: false });
    expect(preview.eligibleSessionCount).toBe(7);
    expect(preview.skippedBusyCount).toBe(1);
    expect(createBusyChecker).toHaveBeenCalledTimes(2);
    expect(liveIsBusy).not.toHaveBeenCalled();
  });

  it('sorts zero-task custom agents by agent updatedAt and supports agent-only Selected commits', async () => {
    const f = createFixture();
    f.db.prepare('UPDATE agent_ownership SET updated_at=? WHERE agent_id=?').run(500, 'writer');
    f.db.prepare('UPDATE agent_ownership SET updated_at=? WHERE agent_id=?').run(9_000, 'empty-agent');
    f.createSession('writer-old', { agentId: 'writer', updatedAt: 1_000 });

    const allPreview = await f.service.previewBatch({
      scope: OwnershipBatchScope.AllLegacy,
      includeItems: true,
    });
    expect(allPreview.eligible).toBe(true);
    expect(allPreview.groups?.map(group => group.agentId)).toEqual(['empty-agent', 'writer']);

    // Selecting ONLY the custom agent without its unassociated tasks syncs the agent config alone
    const agentOnlyPreview = await f.service.previewBatch({
      scope: OwnershipBatchScope.Selected,
      sessionIds: [],
      agentIds: ['writer'],
      includeItems: false,
    });
    expect(agentOnlyPreview.eligible).toBe(true);
    expect(agentOnlyPreview.eligibleAgentCount).toBe(1);
    expect(agentOnlyPreview.eligibleSessionCount).toBe(0);

    const result = await f.service.commitBatch({
      planId: agentOnlyPreview.planId,
      planVersion: agentOnlyPreview.planVersion,
      accountGeneration: agentOnlyPreview.accountGeneration,
      requestId: 'req-agent-only-selected',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Completed);
    expect(result.committedAgentIds).toEqual(['writer']);
    expect(result.committedSessionIds).toEqual([]);
    expect(f.agentOwnership.get('writer')?.ownerKind).toBe(AgentOwnerKind.Owned);
    expect(f.agentOwnership.get('writer')?.cloudSyncEnabled).toBe(true);
    expect(f.remote.owner('writer-old')).toBeNull();
  });
});


it.each([RetainedImPlatform.Feishu, RetainedImPlatform.WeCom, RetainedImPlatform.Popo])(
  'resumes the original %s route after a batch claim only in its owning account and space',
  async platform => {
    const f = createFixture();
    const agentId = platform === RetainedImPlatform.Feishu ? AgentId.Main : 'writer';
    const sessionId = 'existing-im-session';
    f.createSession(sessionId, { agentId });
    const imStore = new IMStore(f.db);
    const event = { platform, instanceId: 'bot', agentId, chatId: 'peer', text: 'continue' };
    imStore.createSessionMapping('direct:peer', `${platform}:bot`, sessionId, agentId);
    const messages: CoworkMessage[] = [];
    const session: CoworkSession = {
      id: sessionId, title: 'original', cwd: '/tmp', agentId, messages, status: 'idle',
      pinned: false, systemPrompt: '', executionMode: 'auto', claudeSessionId: null,
      activeSkillIds: [], createdAt: 1, updatedAt: 1,
    };
    let actor: RemoteOwner | null = alicePersonal;
    let switchDuringTurn = false;
    const runtime = Object.assign(new EventEmitter(), {
      startSession: vi.fn(),
      continueSession: vi.fn(async (id: string, _prompt: string, options?: CoworkContinueOptions) => {
        options?.checkAccount?.();
        messages.push({ id: String(messages.length), type: 'assistant', content: 'reply', timestamp: 1 });
        if (switchDuringTurn) {
          actor = bobPersonal;
          expect(() => options?.checkAccount?.()).toThrow();
        }
        runtime.emit('complete', id);
      }),
    });
    const createSession = vi.fn();
    const sendReply = vi.fn(async () => ({}));
    const handler = new DshImInboundHandler({
      coworkStore: { remote: f.remote, remoteCreationOwner: () => actor, agentOwnership: f.agentOwnership,
        getSession: id => id === sessionId ? session : null, createSession, updateSession: vi.fn() },
      imStore, runtime, sendReply, getDefaultCwd: () => '/tmp',
      transcribeVoice: async () => {
        imStore.deleteSessionMapping('direct:peer', `${platform}:bot`, agentId);
        return 'transcribed';
      },
    });
    await handler.enqueue(event);
    expect(sendReply).toHaveBeenCalledTimes(1);

    const plan = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    expect(plan.eligibleSessionCount).toBe(0);
    f.remote.transaction(() => {
      f.remote.associateHistorical(sessionId, alicePersonal, Date.now(), OWNERSHIP_BATCH_SOURCE);
    });
    expect(f.remote.sync(sessionId)).toBeNull();
    for (actor of [bobPersonal, aliceEnterprise, null]) await handler.enqueue(event);
    expect(runtime.continueSession).toHaveBeenCalledTimes(1);
    actor = alicePersonal;
    await handler.enqueue(event);
    expect(runtime.continueSession).toHaveBeenLastCalledWith(sessionId, event.text,
      expect.objectContaining({ checkAccount: expect.any(Function) }));
    expect(sendReply).toHaveBeenCalledTimes(2);
    expect(sendReply).toHaveBeenLastCalledWith(expect.objectContaining({ chatId: event.chatId, text: 'reply' }));

    switchDuringTurn = true;
    await handler.enqueue(event);
    expect(runtime.continueSession).toHaveBeenCalledTimes(3);
    expect(sendReply).toHaveBeenCalledTimes(2);
    expect(createSession).not.toHaveBeenCalled();
    const sourceId = imAutomationSourceId(platform, event.instanceId);
    expect(f.remote.sourceOwner(sourceId)).toBeNull();
    actor = alicePersonal;
    await handler.enqueue({ ...event, text: '', attachments: [{ kind: DshImAttachmentKind.Voice, dataBase64: 'YQ==' }] });
    expect(createSession).not.toHaveBeenCalled();
    expect(runtime.continueSession).toHaveBeenCalledTimes(3);
    imStore.createSessionMapping('direct:peer', `${platform}:bot`, sessionId, agentId);
    f.remote.bindSource(sourceId, bobPersonal);
    await handler.enqueue(event);
    expect(runtime.continueSession).toHaveBeenCalledTimes(3);
    expect(sendReply).toHaveBeenCalledTimes(2);
    handler.dispose();
  },
);

it.each([
  RetainedImPlatform.Popo,
  RetainedImPlatform.WeCom,
  RetainedImPlatform.Feishu,
  RetainedImPlatform.DingTalk,
  RetainedImPlatform.QQ,
])(
  'authorizes /model and /mode commands on claimed %s sessions only for the owning account',
  async platform => {
    const f = createFixture();
    f.db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)');
    const agentId = AgentId.Main;
    const sessionId = 'claimed-im-command-session';
    f.createSession(sessionId, { agentId });
    const imStore = new IMStore(f.db);
    const baseEvent = { platform, instanceId: 'bot', agentId, chatId: 'peer', text: '' };
    imStore.createSessionMapping('direct:peer', `${platform}:bot`, sessionId, agentId);
    const session: CoworkSession = {
      id: sessionId, title: 'original', cwd: '/tmp', agentId, messages: [], status: 'idle',
      pinned: false, systemPrompt: '', executionMode: 'auto', claudeSessionId: null,
      activeSkillIds: [], createdAt: 1, updatedAt: 1,
    };

    const plan = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    expect(plan.eligibleSessionCount).toBe(0);
    f.remote.transaction(() => {
      f.remote.associateHistorical(sessionId, alicePersonal, Date.now(), OWNERSHIP_BATCH_SOURCE);
    });
    expect(f.remote.sync(sessionId)).toBeNull();
    expect(f.remote.sourceOwner(imAutomationSourceId(platform, 'bot'))).toBeNull();

    let actor: RemoteOwner | null = alicePersonal;
    let switchDuringModelPatch = false;
    const coworkStore = {
      remote: f.remote,
      remoteCreationOwner: () => actor,
      agentOwnership: f.agentOwnership,
      getSession: (id: string) => (id === sessionId ? session : null),
      createSession: vi.fn(),
      updateSession: vi.fn(),
    };
    const appliedModels: string[] = [];
    const resetCalls: string[] = [];
    const appliedPresets: DshPermissionPreset[] = [];
    const replies: string[] = [];
    const handler = new DshImInboundHandler({
      coworkStore,
      imStore,
      runtime: Object.assign(new EventEmitter(), {
        startSession: vi.fn(),
        continueSession: vi.fn(),
      }),
      sendReply: async params => {
        replies.push(params.text);
        return {};
      },
      getDefaultCwd: () => '/tmp',
      listAvailableModels: () => [
        { ref: 'lobsterai-server/yd-fast', label: '快速' },
      ],
      applyModelSelection: async (targetSessionId, entry, context) => {
        assertImCommandSessionActor(coworkStore, targetSessionId, context);
        if (switchDuringModelPatch) {
          actor = bobPersonal;
          assertImCommandSessionActor(coworkStore, targetSessionId, context);
        }
        appliedModels.push(entry.ref);
        return { displayLabel: entry.label };
      },
      resetModelToDefault: async (targetSessionId, context) => {
        assertImCommandSessionActor(coworkStore, targetSessionId, context);
        resetCalls.push(targetSessionId);
      },
      setPermissionPreset: async (preset, targetSessionId, context) => {
        assertImCommandSessionActor(coworkStore, targetSessionId, context);
        appliedPresets.push(preset);
      },
    });

    await handler.enqueue({ ...baseEvent, text: '/model yd-fast' });
    expect(appliedModels).toEqual(['lobsterai-server/yd-fast']);

    await handler.enqueue({ ...baseEvent, text: '/model default' });
    expect(resetCalls).toEqual([sessionId]);

    await handler.enqueue({ ...baseEvent, text: '/mode workspace-write' });
    expect(appliedPresets).toEqual([DshPermissionPreset.WorkspaceWrite]);

    // Switching account mid-command must reject the post-check.
    switchDuringModelPatch = true;
    await handler.enqueue({ ...baseEvent, text: '/model yd-fast' });
    expect(appliedModels).toHaveLength(1);
    expect(replies.at(-1)).toContain('IM session ownership changed');

    // Another account cannot run /model on Alice's claimed session.
    switchDuringModelPatch = false;
    actor = bobPersonal;
    await handler.enqueue({ ...baseEvent, text: '/model yd-fast' });
    expect(appliedModels).toHaveLength(1);

    handler.dispose();
  },
);

describe('legacy reconciling runs and delegation-source idle attribution', () => {
  it('does not let retired OpenClaw reconciling runs or stalled unknown inbox entries on main or retained agent sessions block custom agents', async () => {
    const f = createFixture();
    // Main delegates to writer and empty-agent, and holds an already-owned historical OpenClaw reconciling run + unknown inbox zombie.
    f.db.prepare('UPDATE agents SET subagent_allow_agent_ids=? WHERE id=?')
      .run(JSON.stringify(['writer', 'empty-agent']), AgentId.Main);
    f.createSession('legacy-main', { agentId: AgentId.Main, owner: alicePersonal, title: 'Old Main Task' });
    f.remote.beginRun('legacy-main', 'run-openclaw-main', 'cmd-openclaw-main');
    f.remote.updateRun('legacy-main', RemoteRunStatus.Reconciling);
    f.remote.put('gatewayRun:legacy-main', {
      remoteRunId: 'run-openclaw-main',
      runId: 'gateway-old',
      sessionKey: 'agent:main:lobsterai:legacy-main',
      gatewayBootId: 'openclaw-retired-boot-uuid',
    });
    f.remote.put('inbox:cmd-openclaw-main', {
      owner: alicePersonal,
      localSessionId: 'legacy-main',
      remoteSessionId: 'srv-legacy-main',
      runId: 'run-openclaw-main',
      state: 'executing',
      executionTarget: { agentId: AgentId.Main },
      command: { commandId: 'cmd-openclaw-main', status: 'unknown', statusVersion: '3' },
    });

    // Writer also has an already-owned retained session with a retired OpenClaw reconciling run.
    f.createSession('retained-writer', { agentId: 'writer', owner: alicePersonal, title: 'Retained Writer Task' });
    f.remote.beginRun('retained-writer', 'run-openclaw-writer');
    f.remote.updateRun('retained-writer', RemoteRunStatus.Reconciling);
    f.remote.put('gatewayRun:retained-writer', {
      remoteRunId: 'run-openclaw-writer',
      runId: 'gateway-writer-old',
      sessionKey: 'agent:writer:lobsterai:retained-writer',
      gatewayBootId: 'openclaw-retired-boot-uuid',
    });

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(preview.eligible).toBe(true);
    expect(preview.eligibleAgentCount).toBe(2);
    expect(preview.skippedBusyCount).toBe(0);

    const committed = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-retired-openclaw-unblocked',
    });
    expect(committed.status).toBe(OwnershipBatchStatus.Completed);
    expect(committed.committedAgentIds.sort()).toEqual(['empty-agent', 'writer']);
  });

  it('ignores stale subagent_allow_agent_ids on delegation sources whose collaboration mode is disabled', async () => {
    const f = createFixture();
    f.db.exec(`ALTER TABLE agents ADD COLUMN subagent_collaboration_mode TEXT NOT NULL DEFAULT '${SubagentCollaborationMode.All}'`);
    f.db.prepare('UPDATE agents SET subagent_allow_agent_ids=?, subagent_collaboration_mode=? WHERE id=?')
      .run(JSON.stringify(['writer', 'empty-agent']), SubagentCollaborationMode.Disabled, AgentId.Main);

    // Even with an actively running session on main, disabled collaboration means main cannot delegate to writer/empty-agent.
    f.createSession('active-main', { agentId: AgentId.Main, owner: alicePersonal, status: 'running', title: 'Live Main Task' });
    f.remote.beginRun('active-main', 'run-live-main');

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(preview.eligible).toBe(true);
    expect(preview.eligibleAgentCount).toBe(2);
    expect(preview.skippedBusyCount).toBe(0);
  });

  it('classifies live DSH reconciling runs as PendingRecovery and attributes the blocking session on blocked custom agents', async () => {
    const f = createFixture();
    f.db.prepare('UPDATE agents SET subagent_allow_agent_ids=? WHERE id=?')
      .run(JSON.stringify(['writer', 'empty-agent']), AgentId.Main);
    f.createSession('dsh-reconciling', { agentId: AgentId.Main, owner: alicePersonal, title: 'Pending DSH Task' });
    f.db.exec('ALTER TABLE cowork_sessions ADD COLUMN claude_session_id TEXT');
    f.remote.transaction(() => {
      f.db.prepare('UPDATE cowork_sessions SET claude_session_id=? WHERE id=?')
        .run('dsh:session-live-1', 'dsh-reconciling');
    });
    f.remote.beginRun('dsh-reconciling', 'run-dsh-live');
    f.remote.updateRun('dsh-reconciling', RemoteRunStatus.Reconciling);
    f.remote.put('gatewayRun:dsh-reconciling', {
      remoteRunId: 'run-dsh-live',
      runId: 'req-dsh-1',
      sessionKey: 'session-live-1',
      gatewayBootId: DSH_REMOTE_BINDING_VERSION,
    });

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
    expect(preview.eligible).toBe(false);
    expect(preview.reason).toBe(OwnershipErrorCode.ResourceBusy);
    expect(preview.skippedBusyCount).toBe(2);
    expect(preview.skippedBusyItems).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: OwnershipTargetKind.Agent,
        id: 'writer',
        reason: OwnershipBatchBusyReason.PendingRecovery,
        blockingSessionId: 'dsh-reconciling',
        blockingSessionTitle: 'Pending DSH Task',
        blockingAgentId: AgentId.Main,
      }),
      expect.objectContaining({
        kind: OwnershipTargetKind.Agent,
        id: 'empty-agent',
        reason: OwnershipBatchBusyReason.PendingRecovery,
        blockingSessionId: 'dsh-reconciling',
        blockingSessionTitle: 'Pending DSH Task',
        blockingAgentId: AgentId.Main,
      }),
    ]));
  });

  it('supports Recent7Days scope, computes recent7DaysSessionCount, and excludes scheduled and IM sessions', async () => {
    const day = 24 * 60 * 60 * 1000;
    const now = 1_800_000_000_000;
    const f = createFixture();
    f.db.exec(`CREATE TABLE IF NOT EXISTS im_session_mappings(
      im_conversation_id TEXT NOT NULL, platform TEXT NOT NULL, cowork_session_id TEXT NOT NULL, agent_id TEXT NOT NULL DEFAULT 'main',
      PRIMARY KEY(im_conversation_id, platform, agent_id)
    )`);
    f.createSession('recent-3d', { updatedAt: now - 3 * day });
    f.createSession('recent-15d', { updatedAt: now - 15 * day });
    f.createSession('old-45d', { updatedAt: now - 45 * day });
    f.createSession('cron-session', { updatedAt: now - 1 * day });
    f.createSession('im-session', { updatedAt: now - 1 * day });
    f.db.exec('ALTER TABLE cowork_sessions ADD COLUMN scheduled_task_id TEXT');
    f.remote.transaction(() => {
      f.db.prepare("UPDATE cowork_sessions SET scheduled_task_id='daily-job' WHERE id='cron-session'").run();
    });
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c','popo:b','im-session','main')").run();

    const summary = await f.service.getLegacySummary();
    expect(summary.unassociatedSessionCount).toBe(3);
    expect(summary.recent7DaysSessionCount).toBe(1);
    expect(summary.recent30DaysSessionCount).toBe(2);

    const preview7d = await f.service.previewBatch({ scope: OwnershipBatchScope.Recent7Days, includeItems: true });
    expect(preview7d.eligible).toBe(true);
    expect(preview7d.eligibleSessionCount).toBe(1);
    expect(preview7d.groups?.[0]?.tasks.map(t => t.id)).toEqual(['recent-3d']);

    const committed = await f.service.commitBatch({
      planId: preview7d.planId,
      planVersion: preview7d.planVersion,
      accountGeneration: preview7d.accountGeneration,
      requestId: 'commit-recent-7d',
    });
    expect(committed.committedSessionIds).toEqual(['recent-3d']);
    expect(f.remote.sync('recent-3d')).not.toBeNull();
    expect(f.remote.sync('recent-15d')).toBeNull();
    expect(f.remote.sync('cron-session')).toBeNull();
    expect(f.remote.sync('im-session')).toBeNull();
  });

  it('supports AgentsOnly scope in personal and enterprise spaces without pulling legacy tasks', async () => {
    const f = createFixture();
    f.agentOwnership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('corp-owned', 'Corp Owned', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('corp-owned', aliceEnterprise, { syncEnabled: false });
      f.db.prepare("INSERT INTO agents VALUES('personal-owned', 'Personal Owned', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('personal-owned', alicePersonal, { syncEnabled: false });
    });
    f.createSession('w-old', { agentId: 'writer', updatedAt: f.getNow() - 60 * 86_400_000 });
    f.createSession('corp-old', { agentId: 'corp-owned', updatedAt: f.getNow() - 60 * 86_400_000 });

    // Enterprise space: default AgentsOnly syncs ONLY enterprise-owned agents, leaving anonymous agents untouched
    f.setActor({ owner: aliceEnterprise, generation: 'gen-ent', scopeLabel: 'Enterprise', isEnterpriseScope: true });
    const entSummary = await f.service.getLegacySummary();
    expect(entSummary).toMatchObject({
      isEnterpriseScope: true,
      syncableLocalOnlyOwnedAgentCount: 1,
      syncableAnonymousAgentCount: 2,
      syncableAgentCount: 3,
    });

    const entAgentsOnly = await f.service.previewBatch({ scope: OwnershipBatchScope.AgentsOnly, includeItems: false });
    expect(entAgentsOnly).toMatchObject({
      eligible: true,
      eligibleSessionCount: 0,
      eligibleAgentCount: 1,
    });
    const entCommit = await f.service.commitBatch({
      planId: entAgentsOnly.planId,
      planVersion: entAgentsOnly.planVersion,
      accountGeneration: entAgentsOnly.accountGeneration,
      requestId: 'req-ent-agents-only',
    });
    expect(entCommit.committedAgentIds).toEqual(['corp-owned']);
    expect(entCommit.committedSessionIds).toEqual([]);
    expect(f.agentOwnership.get('corp-owned')?.cloudSyncEnabled).toBe(true);
    expect(f.agentOwnership.get('writer')?.ownerKind).toBe(AgentOwnerKind.Anonymous);
    expect(f.agentOwnership.get('empty-agent')?.ownerKind).toBe(AgentOwnerKind.Anonymous);
    expect(f.remote.owner('corp-old')).toBeNull();

    // Enterprise space Recent7Days does NOT swallow unrelated anonymous agents when includeAnonymousAgents is not set
    const entRecent7d = await f.service.previewBatch({ scope: OwnershipBatchScope.Recent7Days, includeItems: false });
    expect(entRecent7d.eligible).toBe(false);
    expect(entRecent7d.eligibleAgentCount).toBe(0);

    // Enterprise space explicit includeAnonymousAgents=true opts anonymous agents in without pulling their old tasks
    const entWithAnon = await f.service.previewBatch({
      scope: OwnershipBatchScope.AgentsOnly,
      includeAnonymousAgents: true,
      includeItems: false,
    });
    expect(entWithAnon).toMatchObject({
      eligible: true,
      eligibleSessionCount: 0,
      eligibleAgentCount: 2,
    });

    // Switch to personal space: default AgentsOnly syncs both personal-owned and anonymous agents, 0 sessions
    f.setActor({ owner: alicePersonal, generation: 'gen-pers', scopeLabel: 'Personal', isEnterpriseScope: false });
    const persSummary = await f.service.getLegacySummary();
    expect(persSummary).toMatchObject({
      isEnterpriseScope: false,
      syncableLocalOnlyOwnedAgentCount: 1,
      syncableAnonymousAgentCount: 2,
      syncableAgentCount: 3,
    });
    const persAgentsOnly = await f.service.previewBatch({ scope: OwnershipBatchScope.AgentsOnly, includeItems: false });
    expect(persAgentsOnly).toMatchObject({
      eligible: true,
      eligibleSessionCount: 0,
      eligibleAgentCount: 3,
    });
    const persCommit = await f.service.commitBatch({
      planId: persAgentsOnly.planId,
      planVersion: persAgentsOnly.planVersion,
      accountGeneration: persAgentsOnly.accountGeneration,
      requestId: 'req-pers-agents-only',
    });
    expect(persCommit.committedAgentIds.sort()).toEqual(['empty-agent', 'personal-owned', 'writer']);
    expect(persCommit.committedSessionIds).toEqual([]);
    expect(f.remote.owner('w-old')).toBeNull();
    expect(f.agentOwnership.get('writer')?.ownerKind).toBe(AgentOwnerKind.Owned);
    expect(f.agentOwnership.get('empty-agent')?.ownerKind).toBe(AgentOwnerKind.Owned);
    expect(f.agentOwnership.get('personal-owned')?.cloudSyncEnabled).toBe(true);
  });

  it('commits sessions idempotently when a planned local-only owned agent was already enabled before commitBatch', async () => {
    const f = createFixture();
    f.agentOwnership.transaction(() => {
      f.db.prepare("INSERT INTO agents VALUES('local-writer', 'Local Writer', 1, 1, '[]')").run();
      f.agentOwnership.assignNew('local-writer', alicePersonal, { syncEnabled: false });
    });
    f.remote.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions(id,title,agent_id,status,created_at,updated_at) VALUES ('lw-1','LW 1','local-writer','idle',?,?)")
        .run(f.getNow(), f.getNow());
      f.remote.assignNew('lw-1', alicePersonal, 'local_create', undefined, undefined, false);
    });

    const preview = await f.service.previewBatch({
      scope: OwnershipBatchScope.Selected,
      sessionIds: ['lw-1'],
      agentIds: ['local-writer'],
      includeItems: false,
    });
    expect(preview).toMatchObject({ eligible: true, eligibleSessionCount: 1, eligibleAgentCount: 1 });

    // Simulate enableLocalOnlyOwnedAgentsForCloudSync running right after submitEnableSettings
    f.agentOwnership.transaction(() => {
      f.agentOwnership.enableCloudSyncForOwned('local-writer', alicePersonal, f.getNow());
    });

    const result = await f.service.commitBatch({
      planId: preview.planId,
      planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration,
      requestId: 'req-idempotent-local-agent',
    });
    expect(result.status).toBe(OwnershipBatchStatus.Completed);
    expect(result.committedSessionIds).toEqual(['lw-1']);
    expect(result.committedAgentIds).toEqual(['local-writer']);
    expect(f.remote.sync('lw-1')).not.toBeNull();
  });

  it('exempts non-live legacy reconciling runs on unselected old sessions during AgentsOnly sync', async () => {
    const f = createFixture();
    f.createSession('w-zombie', { agentId: 'writer', updatedAt: f.getNow() - 60 * 86_400_000 });
    f.db.exec('ALTER TABLE cowork_sessions ADD COLUMN claude_session_id TEXT');
    f.remote.put('run:w-zombie', { runId: 'legacy-run-1', status: 'reconciling', statusVersion: '1' });

    const preview = await f.service.previewBatch({ scope: OwnershipBatchScope.AgentsOnly, includeItems: false });
    expect(preview).toMatchObject({
      eligible: true,
      eligibleSessionCount: 0,
      eligibleAgentCount: 2,
      skippedBusyCount: 0,
    });
  });
});
