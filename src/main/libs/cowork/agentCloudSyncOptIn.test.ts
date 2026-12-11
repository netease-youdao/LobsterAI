import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { AgentId, AgentOwnerKind } from '../../../shared/agent/constants';
import type { RemoteOwner } from '../../../shared/remote/constants';
import { AgentOwnerStore } from '../../agentOwnership';
import { OwnershipAssociationStore } from '../../ownershipAssociationStore';
import { OwnershipOperationGate } from '../../ownershipOperationGate';
import { RemoteStore } from '../../remote/remoteStore';
import {
  AgentCloudSyncOutcome,
  enableLocalOnlyOwnedAgentsForCloudSync,
  ensureNewSessionAgentCloudSync,
} from './agentCloudSyncOptIn';

const alicePersonal: RemoteOwner = { userId: 'alice', scopeKey: 'personal' };
const aliceEnterprise: RemoteOwner = { userId: 'alice', scopeKey: 'enterprise:42' };
const bobPersonal: RemoteOwner = { userId: 'bob', scopeKey: 'personal' };
const databases: Database.Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

function fixture(options: {
  cloudSyncEnabled?: boolean;
  isEnterpriseScope?: boolean;
  isOwnershipClaimSupported?: boolean;
} = {}) {
  const db = new Database(':memory:');
  databases.push(db);
  db.exec(`
    CREATE TABLE agents(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      subagent_collaboration_mode TEXT DEFAULT 'disabled',
      subagent_allow_agent_ids TEXT DEFAULT '[]',
      created_at INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE cowork_sessions(
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      agent_id TEXT DEFAULT 'main',
      parent_session_id TEXT,
      scheduled_task_id TEXT,
      status TEXT NOT NULL DEFAULT 'idle',
      claude_session_id TEXT,
      created_at INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE cowork_messages(
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      content TEXT NOT NULL,
      metadata TEXT,
      created_at INTEGER NOT NULL DEFAULT 1,
      sequence INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE subagent_runs(
      id TEXT PRIMARY KEY,
      parent_session_id TEXT NOT NULL,
      child_cowork_session_id TEXT,
      agent_id TEXT,
      status TEXT NOT NULL DEFAULT 'done',
      session_key TEXT
    );
    INSERT INTO agents(id, name) VALUES ('main', 'Main');
  `);
  const remote = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  const agentOwnership = new AgentOwnerStore(db);
  const gate = new OwnershipOperationGate();
  let cloudSyncEnabled = options.cloudSyncEnabled ?? true;
  let enterprise = options.isEnterpriseScope ?? false;
  let claimSupported = options.isOwnershipClaimSupported ?? true;
  const onCommitted = vi.fn();

  const store = {
    remote,
    agentOwnership,
    runSessionTransaction: <T>(operation: () => T): T => remote.transaction(operation),
    remoteCloudSyncEnabled: (_owner: RemoteOwner | null) => cloudSyncEnabled,
  };

  const addAgent = (id: string, owner: RemoteOwner | null, syncEnabled = false) => {
    agentOwnership.transaction(() => {
      db.prepare('INSERT INTO agents(id, name) VALUES (?, ?)').run(id, id);
      agentOwnership.assignNew(id, owner, { syncEnabled });
    });
  };

  const addSession = (
    id: string,
    agentId: string,
    owner: RemoteOwner | null = null,
    syncEnabled = false,
    status = 'idle',
  ) => {
    remote.transaction(() => {
      db.prepare('INSERT INTO cowork_sessions(id, title, agent_id, status) VALUES (?, ?, ?, ?)')
        .run(id, id, agentId, status);
      if (owner) {
        remote.assignNew(id, owner, 'local_create', undefined, undefined, syncEnabled);
      }
    });
  };

  const deps = {
    store,
    gate,
    isEnterpriseScope: () => enterprise,
    isOwnershipClaimSupported: () => claimSupported,
    now: () => 12_345,
    onCommitted,
  };

  return {
    db,
    remote,
    agentOwnership,
    gate,
    store,
    deps,
    onCommitted,
    addAgent,
    addSession,
    setCloudSyncEnabled: (value: boolean) => { cloudSyncEnabled = value; },
    setEnterprise: (value: boolean) => { enterprise = value; },
    setClaimSupported: (value: boolean) => { claimSupported = value; },
  };
}

describe('ensureNewSessionAgentCloudSync', () => {
  test('auto-enables a local-only owned custom agent without syncing its older local sessions', () => {
    const f = fixture();
    f.addAgent('writer', alicePersonal, false);
    f.addSession('old-local', 'writer', alicePersonal, false);

    const res = ensureNewSessionAgentCloudSync(f.deps, 'writer', alicePersonal);
    expect(res).toEqual({
      outcome: AgentCloudSyncOutcome.EnabledOwned,
      committedAgentIds: ['writer'],
    });
    expect(f.agentOwnership.get('writer')?.cloudSyncEnabled).toBe(true);
    expect(f.agentOwnership.isLocalOnlyOwned('writer', alicePersonal)).toBe(false);
    expect(f.remote.sync('old-local')).toBeNull();
    expect(f.onCommitted).toHaveBeenCalledWith(['writer']);
  });

  test('auto-associates an anonymous agent in personal space without pulling its legacy sessions and saves receipt', () => {
    const f = fixture({ isEnterpriseScope: false });
    f.addAgent('researcher', null, false);
    f.addSession('legacy-s1', 'researcher', null, false);

    const res = ensureNewSessionAgentCloudSync(f.deps, 'researcher', alicePersonal);
    expect(res).toEqual({
      outcome: AgentCloudSyncOutcome.AssociatedLegacy,
      committedAgentIds: ['researcher'],
    });
    expect(f.agentOwnership.get('researcher')).toMatchObject({
      ownerKind: AgentOwnerKind.Owned,
      owner: alicePersonal,
      cloudSyncEnabled: true,
    });
    expect(f.remote.owner('legacy-s1')).toBeNull();
    expect(f.remote.sync('legacy-s1')).toBeNull();

    const receipts = new OwnershipAssociationStore(f.remote).list(alicePersonal);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].target_id).toBe('researcher');
    expect(JSON.parse(receipts[0].manifest_json)).toMatchObject({
      agentId: 'researcher',
      associatedSessionIds: [],
    });
  });

  test('in enterprise space, auto-enables enterprise-owned agents but never silently claims anonymous agents', () => {
    const f = fixture({ isEnterpriseScope: true });
    f.addAgent('corp-agent', aliceEnterprise, false);
    f.addAgent('personal-anon', null, false);

    const ownedRes = ensureNewSessionAgentCloudSync(f.deps, 'corp-agent', aliceEnterprise);
    expect(ownedRes).toEqual({
      outcome: AgentCloudSyncOutcome.EnabledOwned,
      committedAgentIds: ['corp-agent'],
    });
    expect(f.agentOwnership.get('corp-agent')?.cloudSyncEnabled).toBe(true);

    const anonRes = ensureNewSessionAgentCloudSync(f.deps, 'personal-anon', aliceEnterprise);
    expect(anonRes).toEqual({
      outcome: AgentCloudSyncOutcome.Skipped,
      committedAgentIds: [],
    });
    expect(f.agentOwnership.get('personal-anon')?.ownerKind).toBe(AgentOwnerKind.Anonymous);
  });

  test('skips main agent, signed-out, cloud-sync-off, already-synced, or unsupported claim capability', () => {
    const f = fixture();
    f.addAgent('anon-a', null, false);
    f.addAgent('synced-a', alicePersonal, true);

    expect(ensureNewSessionAgentCloudSync(f.deps, AgentId.Main, alicePersonal).outcome).toBe(AgentCloudSyncOutcome.Skipped);
    expect(ensureNewSessionAgentCloudSync(f.deps, 'anon-a', null).outcome).toBe(AgentCloudSyncOutcome.Skipped);
    expect(ensureNewSessionAgentCloudSync(f.deps, 'synced-a', alicePersonal).outcome).toBe(AgentCloudSyncOutcome.Skipped);

    f.setCloudSyncEnabled(false);
    expect(ensureNewSessionAgentCloudSync(f.deps, 'anon-a', alicePersonal).outcome).toBe(AgentCloudSyncOutcome.Skipped);

    f.setCloudSyncEnabled(true);
    f.setClaimSupported(false);
    expect(ensureNewSessionAgentCloudSync(f.deps, 'anon-a', alicePersonal).outcome).toBe(AgentCloudSyncOutcome.Skipped);
    expect(f.agentOwnership.get('anon-a')?.ownerKind).toBe(AgentOwnerKind.Anonymous);
  });

  test('fails open when agent has a running session, pending approval, or contended operation gate', () => {
    const f = fixture();
    f.addAgent('busy-running', alicePersonal, false);
    f.addSession('s-run', 'busy-running', alicePersonal, false, 'running');
    expect(ensureNewSessionAgentCloudSync(f.deps, 'busy-running', alicePersonal).outcome)
      .toBe(AgentCloudSyncOutcome.BlockedFailOpen);
    expect(f.agentOwnership.isLocalOnlyOwned('busy-running', alicePersonal)).toBe(true);

    f.addAgent('busy-approval', alicePersonal, false);
    f.addSession('s-appr', 'busy-approval', alicePersonal, false, 'idle');
    expect(
      ensureNewSessionAgentCloudSync(
        { ...f.deps, waitingApprovalSessionIds: () => new Set(['s-appr']) },
        'busy-approval',
        alicePersonal,
      ).outcome,
    ).toBe(AgentCloudSyncOutcome.BlockedFailOpen);

    f.addAgent('busy-gate', alicePersonal, false);
    const release = f.gate.beginOperation({ agentIds: ['busy-gate'], sessionIds: [] });
    expect(release).not.toBeNull();
    try {
      expect(ensureNewSessionAgentCloudSync(f.deps, 'busy-gate', alicePersonal).outcome)
        .toBe(AgentCloudSyncOutcome.BlockedFailOpen);
    } finally {
      release?.();
    }
  });

  test('exempts non-live legacy reconciling zombie runs on unselected old sessions when syncing agent config alone', () => {
    const f = fixture();
    f.addAgent('legacy-writer', null, false);
    f.addSession('zombie-old', 'legacy-writer', null, false, 'idle');
    f.remote.put('run:zombie-old', {
      runId: 'run-zombie-1',
      status: 'reconciling',
      statusVersion: '1',
    });

    const res = ensureNewSessionAgentCloudSync(f.deps, 'legacy-writer', alicePersonal);
    expect(res).toEqual({
      outcome: AgentCloudSyncOutcome.AssociatedLegacy,
      committedAgentIds: ['legacy-writer'],
    });
    expect(f.agentOwnership.get('legacy-writer')?.ownerKind).toBe(AgentOwnerKind.Owned);
    expect(f.remote.owner('zombie-old')).toBeNull();
  });
});

describe('enableLocalOnlyOwnedAgentsForCloudSync', () => {
  test('restores all idle local-only owned agents for current owner without touching anonymous or foreign agents', () => {
    const f = fixture();
    f.addAgent('owned-1', alicePersonal, false);
    f.addAgent('owned-2', alicePersonal, false);
    f.addAgent('owned-busy', alicePersonal, false);
    f.addAgent('anon-legacy', null, false);
    f.addAgent('bob-owned', bobPersonal, false);
    f.addSession('owned-1-old', 'owned-1', alicePersonal, false, 'idle');
    f.addSession('owned-busy-run', 'owned-busy', alicePersonal, false, 'running');

    const res = enableLocalOnlyOwnedAgentsForCloudSync(f.deps, alicePersonal);
    expect(res.committedAgentIds.sort()).toEqual(['owned-1', 'owned-2']);
    expect(res.skippedAgentIds).toEqual(['owned-busy']);
    expect(f.agentOwnership.get('owned-1')?.cloudSyncEnabled).toBe(true);
    expect(f.agentOwnership.get('owned-2')?.cloudSyncEnabled).toBe(true);
    expect(f.agentOwnership.get('owned-busy')?.cloudSyncEnabled).toBe(false);
    expect(f.agentOwnership.get('anon-legacy')?.ownerKind).toBe(AgentOwnerKind.Anonymous);
    expect(f.agentOwnership.get('bob-owned')?.cloudSyncEnabled).toBe(false);
    // Older local-only sessions remain unsynced
    expect(f.remote.sync('owned-1-old')).toBeNull();
    expect(f.onCommitted).toHaveBeenCalledTimes(1);
    expect(f.onCommitted.mock.calls[0][0].sort()).toEqual(['owned-1', 'owned-2']);
  });
});
