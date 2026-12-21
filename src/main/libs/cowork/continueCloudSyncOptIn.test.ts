import Database from 'better-sqlite3';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { AgentOwnerKind } from '../../../shared/agent/constants';
import { OWNERSHIP_AUTO_CONTINUE_SOURCE } from '../../../shared/ownership/constants';
import type { RemoteOwner } from '../../../shared/remote/constants';
import { AgentOwnerStore } from '../../agentOwnership';
import { OwnershipAssociationStore } from '../../ownershipAssociationStore';
import { RemoteStore } from '../../remote/remoteStore';
import { ContinueCloudSyncOutcome, ensureContinuedSessionCloudSync } from './continueCloudSyncOptIn';

const alice: RemoteOwner = { userId: 'alice', scopeKey: 'personal' };
const bob: RemoteOwner = { userId: 'bob', scopeKey: 'personal' };
const databases: Database.Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });

function fixture(cloudSyncEnabled = true) {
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
    CREATE TABLE im_session_mappings(
      im_conversation_id TEXT NOT NULL,
      platform TEXT NOT NULL,
      cowork_session_id TEXT NOT NULL,
      agent_id TEXT NOT NULL DEFAULT 'main',
      PRIMARY KEY(im_conversation_id, platform, agent_id)
    );
    INSERT INTO agents(id, name) VALUES ('main', 'Main');
  `);
  const remote = new RemoteStore(db, { deferredProjection: true, restoreRuns: false });
  const agentOwnership = new AgentOwnerStore(db);
  let enabled = cloudSyncEnabled;
  const store = {
    remote,
    agentOwnership,
    runSessionTransaction: <T>(operation: () => T): T => remote.transaction(operation),
    remoteCloudSyncEnabled: (_owner: RemoteOwner | null) => enabled,
  };
  const setCloudSyncEnabled = (value: boolean) => { enabled = value; };
  const addCustomAgent = (id: string, owner: RemoteOwner | null, syncEnabled = false) => {
    agentOwnership.transaction(() => {
      db.prepare('INSERT INTO agents(id, name) VALUES (?, ?)').run(id, id);
      agentOwnership.assignNew(id, owner, { syncEnabled });
    });
  };
  return { db, remote, agentOwnership, store, setCloudSyncEnabled, addCustomAgent };
}

describe('ensureContinuedSessionCloudSync', () => {
  test('auto-enables cloud sync for a local-only owned ordinary session and its local-only custom agent', () => {
    const f = fixture(true);
    f.addCustomAgent('writer', alice, false);
    f.remote.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions(id,title,agent_id) VALUES ('old-owned','Old Owned','writer')").run();
      f.remote.assignNew('old-owned', alice, 'local_create', undefined, undefined, false);
    });
    expect(f.remote.sync('old-owned')).toBeNull();
    expect(f.agentOwnership.isLocalOnlyOwned('writer', alice)).toBe(true);

    const onCommitted = vi.fn();
    const res = ensureContinuedSessionCloudSync({ store: f.store, now: () => 5000, onCommitted }, 'old-owned', alice);
    expect(res).toEqual({
      outcome: ContinueCloudSyncOutcome.EnabledOwned,
      committedSessionIds: ['old-owned'],
      committedAgentIds: ['writer'],
    });
    expect(f.remote.sync('old-owned')).not.toBeNull();
    expect(f.agentOwnership.isLocalOnlyOwned('writer', alice)).toBe(false);
    expect(onCommitted).toHaveBeenCalledWith(['old-owned'], ['writer']);
  });

  test('auto-associates a legacy anonymous ordinary session and its anonymous custom agent with a receipt', () => {
    const f = fixture(true);
    f.addCustomAgent('researcher', null, false);
    f.remote.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions(id,title,agent_id) VALUES ('legacy-anon','Legacy','researcher')").run();
    });

    const res = ensureContinuedSessionCloudSync({ store: f.store, now: () => 9000 }, 'legacy-anon', alice);
    expect(res).toEqual({
      outcome: ContinueCloudSyncOutcome.AssociatedLegacy,
      committedSessionIds: ['legacy-anon'],
      committedAgentIds: ['researcher'],
    });
    expect(f.remote.ownershipRecord('legacy-anon')).toMatchObject({
      owner_user_id: alice.userId,
      owner_scope_key: alice.scopeKey,
      source: OWNERSHIP_AUTO_CONTINUE_SOURCE,
    });
    expect(f.remote.sync('legacy-anon')).not.toBeNull();
    expect(f.agentOwnership.get('researcher')?.ownerKind).toBe(AgentOwnerKind.Owned);

    // Receipt saved for server-side agent_ownership_claim_v1 compatibility
    const receipts = new OwnershipAssociationStore(f.remote);
    expect(receipts.list(alice).some(r => r.target_id === 'researcher')).toBe(true);
  });

  test('skips when cloud sync is off, session is already synced, or session is IM / scheduled', () => {
    const f = fixture(false);
    f.remote.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions(id,title) VALUES ('s1','Normal')").run();
    });
    expect(ensureContinuedSessionCloudSync({ store: f.store }, 's1', alice).outcome).toBe(ContinueCloudSyncOutcome.Skipped);
    expect(f.remote.sync('s1')).toBeNull();

    f.setCloudSyncEnabled(true);
    f.remote.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions(id,title,scheduled_task_id) VALUES ('cron-1','Cron','task-1')").run();
      f.db.prepare("INSERT INTO cowork_sessions(id,title) VALUES ('im-1','IM')").run();
      f.remote.assignNew('cron-1', alice, 'bound_automation', undefined, 'cron:task-1', false);
      f.remote.assignNew('im-1', alice, 'bound_automation', undefined, 'im:popo:b', false);
    });
    f.db.prepare("INSERT INTO im_session_mappings VALUES ('c','popo:b','im-1','main')").run();

    expect(ensureContinuedSessionCloudSync({ store: f.store }, 'cron-1', alice).outcome).toBe(ContinueCloudSyncOutcome.Skipped);
    expect(ensureContinuedSessionCloudSync({ store: f.store }, 'im-1', alice).outcome).toBe(ContinueCloudSyncOutcome.Skipped);
    expect(f.remote.sync('cron-1')).toBeNull();
    expect(f.remote.sync('im-1')).toBeNull();
  });

  test('fails open without throwing when a subagent ownership conflict prevents association', () => {
    const f = fixture(true);
    f.remote.transaction(() => {
      f.db.prepare("INSERT INTO cowork_sessions(id,title) VALUES ('parent','Parent')").run();
      f.db.prepare("INSERT INTO cowork_sessions(id,title,parent_session_id) VALUES ('child','Child','parent')").run();
      f.remote.assignNew('child', bob, 'local_create', undefined, undefined, true);
    });
    f.db.prepare("INSERT INTO subagent_runs(id,parent_session_id,child_cowork_session_id,agent_id,status) VALUES ('r1','parent','child','main','done')").run();

    const res = ensureContinuedSessionCloudSync({ store: f.store }, 'parent', alice);
    expect(res.outcome).toBe(ContinueCloudSyncOutcome.BlockedFailOpen);
    expect(f.remote.ownershipRecord('parent')).toBeNull();
    expect(f.remote.sync('parent')).toBeNull();
  });
});
