import { EventEmitter } from 'node:events';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentId, AgentOwnerKind } from '../shared/agent/constants';
import { DshPermissionPreset, RetainedImPlatform } from '../shared/dshEngine/hostConstants';
import {
  OWNERSHIP_BATCH_SOURCE,
  OwnershipBatchScope,
  OwnershipBatchStatus,
  OwnershipErrorCode,
  OwnershipLegacyPromptDecision,
} from '../shared/ownership/constants';
import type { OwnershipBatchProgressEvent } from '../shared/ownership/types';
import { RemoteHistoryRestore, type RemoteOwner } from '../shared/remote/constants';
import { AgentOwnerStore } from './agentOwnership';
import type { CoworkMessage, CoworkSession } from './coworkStore';
import { DshImAttachmentKind, DshImInboundHandler } from './im/dshImInboundHandler';
import { IMStore } from './im/imStore';
import type { CoworkContinueOptions } from './libs/agentEngine/types';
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

function createFixture() {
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
  it('computes legacy summary counts, gates shouldPrompt on cloudSyncEnabled, and isolates prompt decisions per account/space', () => {
    const f = createFixture();
    const now = f.getNow();
    f.createSession('recent-main', { agentId: AgentId.Main, updatedAt: now - 5 * 86_400_000 });
    f.createSession('old-main', { agentId: AgentId.Main, updatedAt: now - 60 * 86_400_000 });
    f.createSession('recent-writer', { agentId: 'writer', updatedAt: now - 2 * 86_400_000 });
    f.createSession('already-owned', { agentId: AgentId.Main, owner: alicePersonal, updatedAt: now - 1000 });
    f.createSession('foreign-owned', { agentId: AgentId.Main, owner: bobPersonal, updatedAt: now - 1000 });

    const summary = f.service.getLegacySummary();
    expect(summary).toMatchObject({
      unassociatedSessionCount: 3,
      recent30DaysSessionCount: 2,
      unassociatedAgentCount: 2, // writer + empty-agent (main is default, not anonymous)
      decision: null,
      shouldPrompt: true,
    });

    f.setCloudSyncEnabled(false);
    expect(f.service.getLegacySummary().shouldPrompt).toBe(false);
    f.setCloudSyncEnabled(true);

    // Dismissing personal space only affects personal space, NOT enterprise space
    f.service.dismissLegacyPrompt({ accountGeneration: 'gen-1' });
    expect(f.service.getLegacySummary()).toMatchObject({
      decision: OwnershipLegacyPromptDecision.Dismissed,
      shouldPrompt: false,
    });

    f.setActor({ owner: aliceEnterprise, generation: 'gen-2', scopeLabel: 'Enterprise', isEnterpriseScope: true });
    expect(f.service.getLegacySummary()).toMatchObject({
      decision: null,
      shouldPrompt: true,
    });
  });

  it('batch-claims main agent tasks under AgentTasks scope while keeping main as Default', async () => {
    const f = createFixture();
    f.createSession('m1', { agentId: AgentId.Main });
    f.createSession('m2', { agentId: AgentId.Main });
    f.createSession('w1', { agentId: 'writer' });

    const preview = f.service.previewBatch({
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

  it('supports Recent30Days and Selected scopes cleanly', async () => {
    const f = createFixture();
    const now = f.getNow();
    f.createSession('recent-1', { agentId: AgentId.Main, updatedAt: now - 3 * 86_400_000 });
    f.createSession('old-1', { agentId: AgentId.Main, updatedAt: now - 45 * 86_400_000 });
    f.createSession('old-2', { agentId: AgentId.Main, updatedAt: now - 90 * 86_400_000 });

    const recentPreview = f.service.previewBatch({ scope: OwnershipBatchScope.Recent30Days });
    expect(recentPreview).toMatchObject({ eligible: true, eligibleSessionCount: 1 });
    const recentResult = await f.service.commitBatch({
      planId: recentPreview.planId,
      planVersion: recentPreview.planVersion,
      accountGeneration: recentPreview.accountGeneration,
      requestId: 'req-recent-1',
    });
    expect(recentResult.committedSessionIds).toEqual(['recent-1']);
    expect(f.remote.owner('old-1')).toBeNull();

    const selectedPreview = f.service.previewBatch({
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
      const preview = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
      expect(preview.eligible).toBe(true);
      expect(preview.skippedBusyCount).toBe(2);
      expect(preview.skippedIneligibleCount).toBe(1);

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

    const preview = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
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

  it('commits >25 sessions across multiple chunks, emits progress, replays idempotently, and aborts remaining chunks on account change', async () => {
    const f = createFixture();
    const now = f.getNow();
    for (let i = 1; i <= 30; i += 1) {
      f.createSession(`s-${String(i).padStart(2, '0')}`, {
        agentId: AgentId.Main,
        updatedAt: now - i * 1000,
      });
    }

    const preview = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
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
    const preview2 = f2.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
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
    const preview = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    f.remote.put(RemoteHistoryRestore.NamespaceKey, 'new-installation');
    await expect(f.service.commitBatch({ planId: preview.planId, planVersion: preview.planVersion,
      accountGeneration: preview.accountGeneration, requestId: 'before-recovery' })).rejects.toThrow(OwnershipErrorCode.PlanChanged);
    expect(f.remote.owner('old')).toBeNull();
  });

  it('rejects commitBatch when accountGeneration has changed since preview', async () => {
    const f = createFixture();
    f.createSession('m1', { agentId: AgentId.Main });
    const preview = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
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

    const summary = f.service.getLegacySummary();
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
    const preview = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy, includeItems: true });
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

    const plan = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    const result = await f.service.commitBatch({ planId: plan.planId, planVersion: plan.planVersion,
      accountGeneration: plan.accountGeneration, requestId: 'claim-im-history' });
    expect(result.committedSessionIds).toContain(sessionId);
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

    const plan = f.service.previewBatch({ scope: OwnershipBatchScope.AllLegacy });
    const result = await f.service.commitBatch({
      planId: plan.planId,
      planVersion: plan.planVersion,
      accountGeneration: plan.accountGeneration,
      requestId: `claim-im-command-${platform}`,
    });
    expect(result.committedSessionIds).toContain(sessionId);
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
