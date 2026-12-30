import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COWORK_TEMP_DIR_NAME } from '../../../shared/cowork/constants';
import { DSH_DELIVER_FILE_TOOL, DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { payloadHash } from '../../remote/canonical';
import {
  DesktopDeliveryRollout,
  EXPLICIT_DELIVERY_ENV,
} from '../../remote/desktopDeliveryEvidence';
import {
  DeliveryReceiptSource,
  DeliverySyncEligibility,
  RemoteDeliveryLedger,
  resolveRunArtifactsDir,
} from '../../remote/remoteDeliveryLedger';
import { LocalDispatchOrigin, RemoteStore } from '../../remote/remoteStore';
import {
  createDshDeliverFileProvider,
  createDshDeliveryWitnessHandler,
  type DeliverFileResult,
  isDeliverDestinationInsideWorkspace,
} from './dshDeliverFileTool';
import { evaluateDshToolApproval } from './dshHostBridgeWiring';

const owner = { userId: 'u1', scopeKey: 'personal' };
const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

describe('dshDeliverFileTool and delivery witness', () => {
  const disposers: Array<() => void> = [];
  afterEach(() => {
    for (const dispose of disposers.splice(0).reverse()) dispose();
    vi.unstubAllEnvs();
  });

  function makeDir(prefix: string): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    disposers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  function setup(options: {
    origin?: typeof LocalDispatchOrigin[keyof typeof LocalDispatchOrigin] | null;
    cloudSync?: boolean;
    permissionPreset?: DshPermissionPreset;
    denyAccess?: boolean;
    startRun?: boolean;
  } = {}) {
    const cwd = makeDir('deliver-cwd-');
    const desktop = makeDir('deliver-desktop-');
    const userDataDir = makeDir('deliver-user-data-');
    const db = new Database(':memory:');
    disposers.push(() => db.close());
    db.exec(`
      CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
      CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
      CREATE TABLE library_local_artifacts(id TEXT PRIMARY KEY,file_path TEXT,file_name TEXT,file_identity TEXT,updated_at INTEGER,extension TEXT,size_bytes INTEGER,availability TEXT,path_key TEXT);
      CREATE TABLE library_artifact_sessions(artifact_id TEXT,session_id TEXT,last_message_id TEXT,relation_kind TEXT,PRIMARY KEY(artifact_id,session_id));
    `);
    const remote = new RemoteStore(db);
    remote.setEnabledOwner(owner);
    remote.transaction(() => {
      db.exec("INSERT INTO cowork_sessions VALUES('s1','Task',1,1,'running',NULL,NULL)");
      remote.assignNew('s1', owner, 'local_create');
    });
    const origin = options.origin === undefined ? LocalDispatchOrigin.Mobile : options.origin;
    if (options.startRun !== false) {
      remote.beginRun('s1', 'run1', origin === LocalDispatchOrigin.Mobile ? 'cmd1' : null);
      if (origin !== null) {
        db.prepare('INSERT INTO local_execution_origin VALUES (?,?,?,?,?)')
          .run('s1', 'run1', origin, payloadHash(owner), '{}');
      }
      remote.markRunDispatched('s1');
    }
    const cloudSync = options.cloudSync ?? true;
    const access = options.denyAccess
      ? () => ({ assertAllowed: () => { throw new Error('blocked'); } })
      : () => ({ assertAllowed: () => undefined });
    const provider = createDshDeliverFileProvider({
      remote,
      getSessionCwd: () => cwd,
      getDesktopDir: () => desktop,
      getPermissionPreset: () => options.permissionPreset ?? DshPermissionPreset.WorkspaceWrite,
      isCloudSyncEnabled: () => cloudSync,
      userDataDir,
      access,
    });
    const witness = createDshDeliveryWitnessHandler({
      remote,
      getSessionCwd: () => cwd,
      getDesktopDir: () => desktop,
      isCloudSyncEnabled: () => cloudSync,
      access,
    });
    const ledger = new RemoteDeliveryLedger(db);
    const deliver = (args: Record<string, unknown>, callId = 'call-1') =>
      provider.execute(DSH_DELIVER_FILE_TOOL, args, {
        agentId: 'main',
        coworkSessionId: 's1',
        callId,
      }) as Promise<DeliverFileResult>;
    return { cwd, desktop, userDataDir, db, remote, provider, witness, ledger, deliver };
  }

  it('delivers from per-run staging directory as eligible and verifies sha256', async () => {
    const { cwd, deliver, ledger } = setup();
    const staging = resolveRunArtifactsDir(cwd, 'run1')!;
    fs.mkdirSync(staging, { recursive: true });
    const draft = path.join(staging, 'draft.pptx');
    const content = 'ppt-bytes-v1';
    fs.writeFileSync(draft, content);

    const result = await deliver({
      source: draft,
      destination: 'deck.pptx',
      expectedSha256: sha256(content),
    });
    expect(result.ok).toBe(true);
    expect(result.destination).toBe(path.join(cwd, 'deck.pptx'));
    expect(result.sha256).toBe(sha256(content));
    expect(result.syncEligibility).toBe(DeliverySyncEligibility.Eligible);
    expect(result.receiptId).toBeTruthy();
    expect(fs.readFileSync(result.destination, 'utf8')).toBe(content);

    const receipts = ledger.listForRun('s1', 'run1', payloadHash(owner));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      sourceKind: DeliveryReceiptSource.DeliverTool,
      syncEligibility: DeliverySyncEligibility.Eligible,
      origin: LocalDispatchOrigin.Mobile,
    });
  });

  it('marks newly created workspace file as eligible unless claimed by another task', async () => {
    const { cwd, db, deliver } = setup();
    await sleep(25);
    const fresh = path.join(cwd, '.ppt-work', 'cand.pptx');
    fs.mkdirSync(path.dirname(fresh), { recursive: true });
    fs.writeFileSync(fresh, 'fresh-bytes');

    const okResult = await deliver({ source: fresh, destination: 'fresh.pptx' }, 'c1');
    expect(okResult.syncEligibility).toBe(DeliverySyncEligibility.Eligible);

    db.prepare("INSERT INTO library_local_artifacts VALUES('a-other',?, 'cand.pptx','',1,'pptx',11,'available',?)")
      .run(fresh, fresh);
    db.exec("INSERT INTO library_artifact_sessions VALUES('a-other','other-session','m9','created')");

    const claimed = await deliver({ source: fresh, destination: 'fresh2.pptx' }, 'c2');
    expect(claimed.syncEligibility).toBe(DeliverySyncEligibility.NeedsConfirmation);
  });

  it('copies pre-existing unmodified files to disk but marks them needs_confirmation (Decision C)', async () => {
    const cwd = makeDir('deliver-old-cwd-');
    const oldFile = path.join(cwd, 'old.pptx');
    fs.writeFileSync(oldFile, 'legacy-content');
    await sleep(25);

    const db = new Database(':memory:');
    disposers.push(() => db.close());
    db.exec(`
      CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
      CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
      CREATE TABLE library_local_artifacts(id TEXT PRIMARY KEY,file_path TEXT,file_name TEXT,file_identity TEXT,updated_at INTEGER,extension TEXT,size_bytes INTEGER,availability TEXT,path_key TEXT);
      CREATE TABLE library_artifact_sessions(artifact_id TEXT,session_id TEXT,last_message_id TEXT,relation_kind TEXT,PRIMARY KEY(artifact_id,session_id));
    `);
    const remote = new RemoteStore(db);
    remote.setEnabledOwner(owner);
    remote.transaction(() => {
      db.exec("INSERT INTO cowork_sessions VALUES('s1','Task',1,1,'running',NULL,NULL)");
      remote.assignNew('s1', owner, 'local_create');
    });
    remote.beginRun('s1', 'run1', 'cmd1');
    db.prepare('INSERT INTO local_execution_origin VALUES (?,?,?,?,?)')
      .run('s1', 'run1', LocalDispatchOrigin.Mobile, payloadHash(owner), '{}');
    remote.markRunDispatched('s1');

    const provider = createDshDeliverFileProvider({
      remote,
      getSessionCwd: () => cwd,
      getDesktopDir: () => null,
      userDataDir: makeDir('deliver-user-data-old-'),
      isCloudSyncEnabled: () => true,
    });
    const res = await provider.execute(
      DSH_DELIVER_FILE_TOOL,
      { source: oldFile, destination: 'copy.pptx', expectedSha256: sha256('legacy-content') },
      { agentId: 'main', coworkSessionId: 's1', callId: 'c1' },
    ) as DeliverFileResult;
    expect(res.syncEligibility).toBe(DeliverySyncEligibility.NeedsConfirmation);
    expect(fs.readFileSync(path.join(cwd, 'copy.pptx'), 'utf8')).toBe('legacy-content');
  });

  it('promotes a witnessed pre-existing file to eligible and supports in-place registration', async () => {
    const { cwd, deliver, witness } = setup();
    const target = path.join(cwd, 'edited.pptx');
    fs.writeFileSync(target, 'updated-bytes');

    const witnessRes = await witness({
      coworkSessionId: 's1',
      agentId: 'main',
      callId: 'edit-1',
      toolName: 'mcp__lobster-ppt__ppt_edit',
      paths: [{ filePath: target, existedBefore: true }],
    });
    expect(witnessRes).toEqual({ ok: true, recorded: 1 });

    const inPlace = await deliver({ source: target }, 'deliver-1');
    expect(inPlace.destination).toBe(target);
    expect(inPlace.syncEligibility).toBe(DeliverySyncEligibility.Eligible);
  });

  it('returns disabled when cloud sync or explicit delivery is off, and downgrades on access failure', async () => {
    const off = setup({ cloudSync: false });
    await sleep(25);
    const src = path.join(off.cwd, 'a.pdf');
    fs.writeFileSync(src, 'pdf');
    const disabledRes = await off.deliver({ source: src, destination: 'b.pdf' });
    expect(disabledRes.syncEligibility).toBe(DeliverySyncEligibility.Disabled);
    expect(disabledRes.receiptId).toBe('');
    expect(fs.existsSync(path.join(off.cwd, 'b.pdf'))).toBe(true);

    vi.stubEnv(EXPLICIT_DELIVERY_ENV, DesktopDeliveryRollout.Off);
    const envOff = setup();
    const src2 = path.join(envOff.cwd, 'a.pdf');
    fs.writeFileSync(src2, 'pdf');
    expect((await envOff.deliver({ source: src2, destination: 'b.pdf' })).syncEligibility)
      .toBe(DeliverySyncEligibility.Disabled);
    expect(await envOff.witness({
      coworkSessionId: 's1',
      agentId: 'main',
      callId: 'c1',
      toolName: 'write',
      paths: [{ filePath: src2, existedBefore: false }],
    })).toEqual({ ok: true, skipped: true });
    vi.unstubAllEnvs();

    const denied = setup({ denyAccess: true });
    const staging = resolveRunArtifactsDir(denied.cwd, 'run1')!;
    fs.mkdirSync(staging, { recursive: true });
    const staged = path.join(staging, 's.pdf');
    fs.writeFileSync(staged, 'pdf');
    expect((await denied.deliver({ source: staged, destination: 'out.pdf' })).syncEligibility)
      .toBe(DeliverySyncEligibility.NeedsConfirmation);
  });

  it('enforces overwrite, sha256 mismatch rollback, read-only, and path safety checks', async () => {
    const { cwd, deliver } = setup();
    const src = path.join(cwd, 'src.pptx');
    const existing = path.join(cwd, 'existing.pptx');
    fs.writeFileSync(src, 'new-data');
    fs.writeFileSync(existing, 'old-data');

    await expect(deliver({ source: src, destination: 'existing.pptx' })).rejects.toThrow(/already exists/i);
    expect(fs.readFileSync(existing, 'utf8')).toBe('old-data');

    await deliver({ source: src, destination: 'existing.pptx', overwrite: true });
    expect(fs.readFileSync(existing, 'utf8')).toBe('new-data');

    await expect(deliver({ source: src, destination: 'bad.pptx', expectedSha256: '0'.repeat(64) }))
      .rejects.toThrow(/SHA-256 mismatch/i);
    expect(fs.existsSync(path.join(cwd, 'bad.pptx'))).toBe(false);
    expect(fs.readdirSync(cwd).some(name => name.endsWith('.tmp'))).toBe(false);

    const linkPath = path.join(cwd, 'sym.pptx');
    fs.symlinkSync(src, linkPath);
    await expect(deliver({ source: linkPath, destination: 'o1.pptx' })).rejects.toThrow(/symlink|regular/i);

    const hardPath = path.join(cwd, 'hard.pptx');
    fs.linkSync(src, hardPath);
    await expect(deliver({ source: hardPath, destination: 'o2.pptx' })).rejects.toThrow(/hard link|regular/i);
    fs.unlinkSync(hardPath);

    const envFile = path.join(cwd, '.env');
    fs.writeFileSync(envFile, 'SECRET=1');
    await expect(deliver({ source: envFile, destination: 'leak.txt' })).rejects.toThrow(/environment|credential/i);
    await expect(deliver({ source: src, destination: '.hidden/o.pptx' })).rejects.toThrow(/hidden/i);
    await expect(deliver({ source: src, destination: '../escape.pptx' })).rejects.toThrow(/inside/i);
    await expect(deliver({ source: 'https://example.com/a.pptx', destination: 'o3.pptx' })).rejects.toThrow(/URL/i);

    const empty = path.join(cwd, 'empty.pptx');
    fs.writeFileSync(empty, '');
    await expect(deliver({ source: empty, destination: 'o4.pptx' })).rejects.toThrow(/size/i);

    const ro = setup({ permissionPreset: DshPermissionPreset.ReadOnly });
    fs.writeFileSync(path.join(ro.cwd, 'a.pptx'), 'x');
    await expect(ro.deliver({ source: 'a.pptx', destination: 'b.pptx' })).rejects.toThrow(/writable/i);
  });

  it('retains the original Office file before overwrite delivery', async () => {
    const { cwd, userDataDir, deliver } = setup();
    const source = path.join(cwd, 'replacement.xlsx');
    const destination = path.join(cwd, 'report.xlsx');
    fs.writeFileSync(source, 'new-workbook');
    fs.writeFileSync(destination, 'original-workbook');

    await deliver({ source, destination: 'report.xlsx', overwrite: true });

    const originalPath = path.join(userDataDir, 'sheet-drafts', 'originals', sha256(destination) + '.xlsx');
    expect(fs.readFileSync(destination, 'utf8')).toBe('new-workbook');
    expect(fs.readFileSync(originalPath, 'utf8')).toBe('original-workbook');
  });

  it('does not overwrite an Office file when its original backup cannot be created', async () => {
    const { cwd, userDataDir, deliver } = setup();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.writeFileSync(userDataDir, 'not-a-directory');
    const source = path.join(cwd, 'replacement.xlsx');
    const destination = path.join(cwd, 'report.xlsx');
    fs.writeFileSync(source, 'new-workbook');
    fs.writeFileSync(destination, 'original-workbook');

    await expect(deliver({ source, destination: 'report.xlsx', overwrite: true })).rejects.toThrow();
    expect(fs.readFileSync(destination, 'utf8')).toBe('original-workbook');
  });

  it('filters witness requests by tool whitelist, origin, symlink, and hidden/env paths', async () => {
    const { cwd, witness, ledger } = setup();
    const okFile = path.join(cwd, 'doc.docx');
    const hiddenFile = path.join(cwd, '.secret.txt');
    const envFile = path.join(cwd, '.env.local');
    const symFile = path.join(cwd, 'sym.docx');
    fs.writeFileSync(okFile, 'doc');
    fs.writeFileSync(hiddenFile, 'h');
    fs.writeFileSync(envFile, 'E=1');
    fs.symlinkSync(okFile, symFile);

    expect(await witness({
      coworkSessionId: 's1',
      agentId: 'main',
      callId: 'c-read',
      toolName: 'read',
      paths: [{ filePath: okFile, existedBefore: true }],
    })).toEqual({ ok: true, skipped: true });

    expect(await witness({
      coworkSessionId: 's1',
      agentId: 'main',
      callId: 'c-write',
      toolName: 'write',
      paths: [
        { filePath: okFile, existedBefore: false },
        { filePath: hiddenFile, existedBefore: false },
        { filePath: envFile, existedBefore: false },
        { filePath: symFile, existedBefore: false },
      ],
    })).toEqual({ ok: true, recorded: 1 });
    expect(ledger.getByPath('s1', 'run1', payloadHash(owner), okFile)?.sourceKind)
      .toBe(DeliveryReceiptSource.HookCreate);

    const im = setup({ origin: LocalDispatchOrigin.Im });
    const imFile = path.join(im.cwd, 'im.docx');
    fs.writeFileSync(imFile, 'im');
    expect(await im.witness({
      coworkSessionId: 's1',
      agentId: 'main',
      callId: 'c-im',
      toolName: 'write',
      paths: [{ filePath: imFile, existedBefore: false }],
    })).toEqual({ ok: true, skipped: true });
  });

  it('evaluates approval rules for lobster_deliver_file', () => {
    const cwd = makeDir('deliver-approve-');
    expect(isDeliverDestinationInsideWorkspace({ source: 'a.pptx', destination: 'sub/b.pptx' }, cwd)).toBe(true);
    expect(isDeliverDestinationInsideWorkspace({ source: 'a.pptx', destination: '../b.pptx' }, cwd)).toBe(false);

    const base = {
      toolName: DSH_DELIVER_FILE_TOOL,
      agentId: 'main',
      effectiveWorkdir: cwd,
    };
    expect(evaluateDshToolApproval({ ...base, args: { source: 'a.pptx' }, permissionPreset: DshPermissionPreset.ReadOnly }).kind)
      .toBe('deny');
    expect(evaluateDshToolApproval({ ...base, args: { source: 'a.pptx', destination: '../out.pptx' }, permissionPreset: DshPermissionPreset.FullAccess }).kind)
      .toBe('allow');
    expect(evaluateDshToolApproval({ ...base, args: { source: 'a.pptx', destination: 'out.pptx' }, permissionPreset: DshPermissionPreset.WorkspaceWrite }).kind)
      .toBe('allow');
    expect(evaluateDshToolApproval({ ...base, args: { source: 'a.pptx', destination: '../out.pptx' }, permissionPreset: DshPermissionPreset.WorkspaceWrite }).kind)
      .toBe('ask');
    expect(evaluateDshToolApproval(
      { ...base, args: { source: 'a.pptx', destination: '../out.pptx' }, permissionPreset: DshPermissionPreset.WorkspaceWrite },
      { isToolAllowedAlways: () => true },
    ).kind).toBe('allow');
  });

  it('extracts mutation targets and creates guarded run-artifacts dir via delivery-witness-helpers.mjs', async () => {
    const helpers = await import(
      pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/delivery-witness-helpers.mjs')).href
    ) as {
      extractMutationTargetPaths: (tool: string, args: unknown, workdir: string) => string[];
      ensureRunArtifactsDir: (workspaceDir: string, runId: string) => string | null;
    };
    const cwd = makeDir('deliver-helpers-');
    expect(helpers.extractMutationTargetPaths('write', { file_path: 'a.md' }, cwd)).toEqual([path.join(cwd, 'a.md')]);
    expect(helpers.extractMutationTargetPaths('mcp__lobster-ppt__ppt_edit', { path: 'deck.pptx' }, cwd))
      .toEqual([path.join(cwd, 'deck.pptx')]);
    expect(helpers.extractMutationTargetPaths('apply_patch', {
      input: [
        '*** Begin Patch',
        '*** Add File: created.txt',
        '*** Update File: old.txt',
        '*** Move to: renamed.txt',
        '*** End Patch',
      ].join('\n'),
    }, cwd)).toEqual([
      path.join(cwd, 'created.txt'),
      path.join(cwd, 'old.txt'),
      path.join(cwd, 'renamed.txt'),
    ]);
    expect(helpers.extractMutationTargetPaths('bash', { command: 'touch a.txt' }, cwd)).toEqual([]);
    expect(helpers.extractMutationTargetPaths('edit', { file_path: '\\\\server\\share\\a.txt' }, cwd)).toEqual([]);

    const runDir = helpers.ensureRunArtifactsDir(cwd, 'run_42');
    expect(runDir).toBe(resolveRunArtifactsDir(cwd, 'run_42'));
    expect(fs.readFileSync(path.join(cwd, COWORK_TEMP_DIR_NAME, '.gitignore'), 'utf8')).toBe('*\n');

    const badCwd = makeDir('deliver-bad-cwd-');
    const outside = makeDir('deliver-outside-');
    fs.symlinkSync(outside, path.join(badCwd, COWORK_TEMP_DIR_NAME));
    expect(helpers.ensureRunArtifactsDir(badCwd, 'run_42')).toBeNull();
  });
});
