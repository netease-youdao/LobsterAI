import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { COWORK_TEMP_DIR_NAME, COWORK_TEMP_RUN_ARTIFACTS_DIR_NAME } from '../../shared/cowork/constants';
import {
  cleanupEmptyRunArtifactsDir,
  deleteDeliveryReceiptsForSessions,
  DeliveryReceiptSource,
  DeliverySyncEligibility,
  initializeDeliveryReceipts,
  isClaimedByAnotherTask,
  MAX_RECEIPTS_PER_RUN,
  RemoteDeliveryLedger,
  resolveRunArtifactsDir,
} from './remoteDeliveryLedger';
import { LocalDispatchOrigin } from './remoteStore';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

describe('RemoteDeliveryLedger', () => {
  const disposers: Array<() => void> = [];
  afterEach(() => {
    for (const dispose of disposers.splice(0).reverse()) dispose();
  });

  function createLedger() {
    const db = new Database(':memory:');
    disposers.push(() => db.close());
    initializeDeliveryReceipts(db);
    return { db, ledger: new RemoteDeliveryLedger(db) };
  }

  function makeTempDir(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-ledger-test-')));
    disposers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  it('checks indexed and restored file keys against other sessions only', () => {
    const { db } = createLedger();
    const file = path.resolve('Work', 'Report.pptx');
    const key = process.platform === 'win32' ? file.replace(/\\/g, '/').toLowerCase() : file;
    expect(isClaimedByAnotherTask(db, 'current', file)).toBe(false);
    db.exec(`
      CREATE TABLE library_local_artifacts (id TEXT PRIMARY KEY, path_key TEXT NOT NULL UNIQUE);
      CREATE TABLE library_artifact_sessions (artifact_id TEXT, session_id TEXT);
      INSERT INTO library_artifact_sessions VALUES ('a', 'current');
    `);
    db.prepare("INSERT INTO library_local_artifacts VALUES ('a', ?)").run(key);
    expect(isClaimedByAnotherTask(db, 'current', file)).toBe(false);
    db.exec("INSERT INTO library_artifact_sessions VALUES ('a', 'other')");
    expect(isClaimedByAnotherTask(db, 'current', file)).toBe(true);
    expect(isClaimedByAnotherTask(db, 'current', path.resolve('Elsewhere', 'Report.pptx'))).toBe(false);
    db.prepare('UPDATE library_local_artifacts SET path_key=?').run(file.toLowerCase());
    expect(isClaimedByAnotherTask(db, 'current', file)).toBe(process.platform === 'win32');
  });

  it('upserts on (sessionId, runId, pathHash) and isolates owners', () => {
    const { ledger } = createLedger();
    const filePath = path.resolve('/tmp/report.pptx');
    const first = ledger.record({
      receiptId: 'r1',
      sessionId: 's1',
      runId: 'run1',
      callId: 'c1',
      ownerHash: 'owner-a',
      origin: LocalDispatchOrigin.Mobile,
      filePath,
      fileIdentity: '1:2:10:100:100',
      sizeBytes: 10,
      sha256: SHA_A,
      sourceKind: DeliveryReceiptSource.HookCreate,
      syncEligibility: DeliverySyncEligibility.Eligible,
      createdAt: 1000,
    });
    expect(first).not.toBeNull();
    expect(ledger.hasExplicitDeliveries('s1', 'run1', 'owner-a')).toBe(false);

    const updated = ledger.record({
      receiptId: 'r2',
      sessionId: 's1',
      runId: 'run1',
      callId: 'c2',
      ownerHash: 'owner-a',
      origin: LocalDispatchOrigin.Mobile,
      filePath,
      fileIdentity: '1:2:20:200:200',
      sizeBytes: 20,
      sha256: SHA_B,
      sourceKind: DeliveryReceiptSource.DeliverTool,
      syncEligibility: DeliverySyncEligibility.Eligible,
      createdAt: 2000,
    });
    expect(updated?.receiptId).toBe('r2');
    expect(ledger.hasExplicitDeliveries('s1', 'run1', 'owner-a')).toBe(true);
    expect(ledger.listForRun('s1', 'run1', 'owner-a')).toHaveLength(1);
    expect(ledger.listForRun('s1', 'run1', 'owner-b')).toEqual([]);
    expect(ledger.getByPath('s1', 'run1', 'owner-a', filePath)?.sha256).toBe(SHA_B);
    expect(ledger.getByPath('s1', 'run1', 'owner-b', filePath)).toBeNull();
  });

  it('enforces the per-run cap while allowing updates to existing paths', () => {
    const { ledger } = createLedger();
    for (let i = 0; i < MAX_RECEIPTS_PER_RUN; i++) {
      const saved = ledger.record({
        receiptId: `r-${i}`,
        sessionId: 's1',
        runId: 'run1',
        callId: `c-${i}`,
        ownerHash: 'owner-a',
        origin: LocalDispatchOrigin.Local,
        filePath: path.resolve(`/tmp/file-${i}.pptx`),
        fileIdentity: `1:${i}:10:1:1`,
        sizeBytes: 10,
        sha256: SHA_A,
        sourceKind: DeliveryReceiptSource.HookCreate,
        syncEligibility: DeliverySyncEligibility.Eligible,
      });
      expect(saved).not.toBeNull();
    }
    const overflow = ledger.record({
      receiptId: 'r-overflow',
      sessionId: 's1',
      runId: 'run1',
      callId: 'c-overflow',
      ownerHash: 'owner-a',
      origin: LocalDispatchOrigin.Local,
      filePath: path.resolve('/tmp/file-overflow.pptx'),
      fileIdentity: '1:999:10:1:1',
      sizeBytes: 10,
      sha256: SHA_A,
      sourceKind: DeliveryReceiptSource.HookCreate,
      syncEligibility: DeliverySyncEligibility.Eligible,
    });
    expect(overflow).toBeNull();

    const replacement = ledger.record({
      receiptId: 'r-replace',
      sessionId: 's1',
      runId: 'run1',
      callId: 'c-replace',
      ownerHash: 'owner-a',
      origin: LocalDispatchOrigin.Local,
      filePath: path.resolve('/tmp/file-0.pptx'),
      fileIdentity: '1:0:12:2:2',
      sizeBytes: 12,
      sha256: SHA_B,
      sourceKind: DeliveryReceiptSource.DeliverTool,
      syncEligibility: DeliverySyncEligibility.Eligible,
    });
    expect(replacement?.sha256).toBe(SHA_B);
    expect(ledger.listForRun('s1', 'run1', 'owner-a')).toHaveLength(MAX_RECEIPTS_PER_RUN);
  });

  it('deletes by run, by sessions, and prunes expired rows', () => {
    const { db, ledger } = createLedger();
    const base = {
      callId: 'c',
      ownerHash: 'o',
      origin: LocalDispatchOrigin.Local,
      filePath: path.resolve('/tmp/a.pdf'),
      fileIdentity: '1:1:1:1:1',
      sizeBytes: 1,
      sha256: SHA_A,
      sourceKind: DeliveryReceiptSource.HookCreate,
      syncEligibility: DeliverySyncEligibility.Eligible,
    };
    ledger.record({ ...base, receiptId: 'r1', sessionId: 's1', runId: 'run1', createdAt: 100 });
    ledger.record({ ...base, receiptId: 'r2', sessionId: 's1', runId: 'run2', createdAt: 500 });
    ledger.record({ ...base, receiptId: 'r3', sessionId: 's2', runId: 'run1', createdAt: 1000 });
    ledger.record({ ...base, receiptId: 'r4', sessionId: 's3', runId: 'run1', createdAt: 2000 });

    expect(ledger.pruneExpired(200)).toBe(1);
    expect(ledger.deleteForRun('s1', 'run2')).toBe(1);
    expect(deleteDeliveryReceiptsForSessions(db, ['s2'])).toBe(1);
    expect(ledger.listForRun('s3', 'run1', 'o')).toHaveLength(1);
  });

  it('removes only plain empty staging directories and rejects symlinks', async () => {
    const cwd = makeTempDir();
    const runDir = resolveRunArtifactsDir(cwd, 'run_1')!;
    fs.mkdirSync(runDir, { recursive: true });
    await cleanupEmptyRunArtifactsDir(cwd, 'run_1');
    expect(fs.existsSync(runDir)).toBe(false);
    expect(fs.existsSync(path.join(cwd, COWORK_TEMP_DIR_NAME, COWORK_TEMP_RUN_ARTIFACTS_DIR_NAME))).toBe(false);

    const nonEmptyDir = resolveRunArtifactsDir(cwd, 'run_2')!;
    fs.mkdirSync(nonEmptyDir, { recursive: true });
    fs.writeFileSync(path.join(nonEmptyDir, 'draft.pptx'), 'data');
    await cleanupEmptyRunArtifactsDir(cwd, 'run_2');
    expect(fs.existsSync(path.join(nonEmptyDir, 'draft.pptx'))).toBe(true);

    const outside = makeTempDir();
    const linkedCwd = makeTempDir();
    const artifactsRoot = path.join(linkedCwd, COWORK_TEMP_DIR_NAME, COWORK_TEMP_RUN_ARTIFACTS_DIR_NAME);
    fs.mkdirSync(artifactsRoot, { recursive: true });
    fs.symlinkSync(outside, path.join(artifactsRoot, 'run_3'));
    await cleanupEmptyRunArtifactsDir(linkedCwd, 'run_3');
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.lstatSync(path.join(artifactsRoot, 'run_3')).isSymbolicLink()).toBe(true);
  });
});
