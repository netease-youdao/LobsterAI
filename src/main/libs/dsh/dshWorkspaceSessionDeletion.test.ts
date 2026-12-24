import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';
import { afterEach, expect, test } from 'vitest';

import { DshHostManager } from './dshHostManager';

const runtimeDir = path.resolve('vendor/dsh-runtime/current');
const hostBundleDir = path.resolve('dsh-bundles/lobsterai-host');
const runtimeTest = test.skipIf(process.platform === 'win32' || !existsSync(path.join(runtimeDir, 'lib/bin.js')));
const fixtures: Array<{ manager: DshHostManager; home: string }> = [];

function fixture() {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'lobster-workspace-delete-')));
  const manager = new DshHostManager({
    userDataDir: home, skillsDir: path.join(home, 'skills'), runtimeDir, hostBundleDir,
    executablePath: process.execPath, skipElectronRunAsNode: true, bootTimeoutMs: 45_000,
  });
  fixtures.push({ manager, home });
  const root = manager.getStatus().dshHomeDir;
  const file = path.join(root, 'storages', 'workspace.json');
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  const members = () => read().tables.workspaces.main.sessionIds;
  const seed = (sessionIds: string[], pinnedSessionIds: string[], archivedSessionIds: string[]) => {
    const timestamp = new Date().toISOString();
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, workspaceIds: ['main'], pinnedSessionIds, archivedSessionIds },
      tables: { workspaces: { main: {
        path: home, title: 'Project', sessionIds, createdAt: timestamp, updatedAt: timestamp,
      } } },
    }));
  };
  return { manager, home, root, read, members, seed };
}

afterEach(async () => {
  for (const { manager, home } of fixtures.splice(0)) {
    await manager.stop();
    rmSync(home, { force: true, recursive: true });
  }
});

test('deletion waits for a pending workspace attach and preserves concurrent additions', async () => {
  const { dsh } = JSON.parse(readFileSync('package.json', 'utf8'));
  const file = path.resolve('scripts/dsh-patches', dsh.version, 'workspace-deletions.mjs');
  const { forgetWorkspaceSessions } = await import(pathToFileURL(file).href);
  const row = { sessionIds: ['earlier'] };
  const entity = { record: row };
  const attach = Promise.resolve().then(() => row.sessionIds.push('deleted', 'newer'));
  const table = {
    host: { enqueue: (job: () => void) => attach.then(job) },
    entries: () => [['project', row]],
    update: async (_id: string, update: (current: typeof row) => typeof row) => update(row),
  };
  await forgetWorkspaceSessions({
    requireTable: () => table,
    requireState: () => ({ pinnedSessionIds: [], archivedSessionIds: [] }),
    entities: new Map([['project', entity]]),
    headers: new Map(), sessionPaths: new Map(), missingSessionPaths: new Set(), invalidSessionPaths: new Map(),
  }, new Set(['deleted']));
  expect(entity.record.sessionIds).toEqual(['earlier', 'newer']);
});

runtimeTest('a restored log under the wrong project cannot block healthy sessions or change the original', async () => {
  const { manager, home, root } = fixture();
  await manager.start();
  const { sessionId: valid } = await manager.getClient().createSession({ cwd: home });
  const { sessionId: moved } = await manager.getClient().createSession({ cwd: home });
  await manager.stop();

  const sessions = path.join(root, 'sessions');
  const project = readdirSync(sessions).find(dir => existsSync(path.join(sessions, dir, moved)))!;
  const original = path.join(sessions, project, moved);
  const other = path.join(sessions, '--other-project--');
  const misplaced = path.join(other, moved);
  mkdirSync(other);
  renameSync(original, misplaced);
  const log = path.join(misplaced, 'session.v4.jsonl.zstd');
  const bytes = readFileSync(log);
  // Restored archives carry the logs but omit the old workspace index.
  renameSync(path.join(root, 'storages'), path.join(root, 'old-storages'));
  await manager.start();
  const listed = async () => (await manager.getClient().listSessions()).items.map(item => item.sessionId);
  expect(await listed()).toContain(valid);
  expect(await listed()).not.toContain(moved);
  await manager.getClient().getSessionProjections(valid);
  const { sessionId: fresh } = await manager.getClient().createSession({ cwd: home });
  await manager.restart({ repairProfile: true });
  expect(await listed()).toContain(fresh);
  await manager.stop();
  expect(readFileSync(log).equals(bytes)).toBe(true);
  renameSync(misplaced, original);
  await manager.start();
  expect(await listed()).toEqual(expect.arrayContaining([moved, valid, fresh]));
}, 90_000);

runtimeTest('deletion detaches only the requested workspace member and stale sync cannot reattach it', async () => {
  const { manager, home, members, read, seed } = fixture();
  await manager.start();
  const { sessionId } = await manager.getClient().createSession({ cwd: home, agentPreset: 'lobsterai' });
  await manager.stop();
  seed(['offline', sessionId, 'unrelated'], [sessionId, 'unrelated'], ['offline']);
  await manager.start();
  expect((await manager.deleteSessionFiles(sessionId)).skipped).not.toBe(true);
  expect(members()).toEqual(['offline', 'unrelated']);
  expect(read().global).toMatchObject({ pinnedSessionIds: ['unrelated'], archivedSessionIds: ['offline'] });
  await manager.syncAgents([], [home], [{ sessionId, cwd: home }]);
  expect(members()).toEqual(['offline', 'unrelated']);
  const before = read();
  await manager.deleteSessionFiles(sessionId);
  await manager.restart();
  expect(read()).toEqual(before);
}, 90_000);

runtimeTest('restart repairs only completed deletions with no journal or active owner', async () => {
  const { manager, home, root, members, read, seed } = fixture();
  seed(['unknown', 'gone', 'retained', 'pending', 'active'], ['pending', 'pinned-only'], ['gone', 'unknown']);
  mkdirSync(path.join(root, 'sessions', 'project', 'retained'), { recursive: true });
  const db = new Database(path.join(home, 'lobsterai.sqlite'));
  try {
    db.exec(`
      CREATE TABLE local_dsh_session_deletions (dsh_session_id TEXT PRIMARY KEY, files_pending INTEGER);
      INSERT INTO local_dsh_session_deletions VALUES ('gone', 0), ('retained', 0), ('pending', 1), ('active', 0), ('pinned-only', 0);
      CREATE TABLE cowork_sessions (claude_session_id TEXT);
      INSERT INTO cowork_sessions VALUES ('dsh:active');
    `);
  } finally {
    db.close();
  }
  await manager.start();
  expect(members()).toEqual(['unknown', 'retained', 'pending', 'active']);
  expect(read().global).toMatchObject({ pinnedSessionIds: ['pending'], archivedSessionIds: ['unknown'] });
  const repaired = read();
  await manager.restart();
  expect(read()).toEqual(repaired);
}, 90_000);
