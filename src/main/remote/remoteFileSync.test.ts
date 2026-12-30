import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'crypto';
import { buildSync } from 'esbuild';
import { strToU8, unzipSync, unzlibSync, zipSync } from 'fflate';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';

import {
  RemoteCapability,
  type RemoteOwner,
  RemoteRunStatus,
  RemoteSyncFileIssueKind,
  RemoteSyncFileIssueReason,
  RemoteSyncFileIssueStatus,
} from '../../shared/remote/constants';
import { DesktopDeliveryAction, type DesktopDeliveryRequest, DesktopDeliveryState } from '../../shared/remote/desktopDelivery';
import { RemoteEnvironment } from '../../shared/remote/environment';
import { type RemoteFilePolicy, RemoteFileReason, remoteFileRule } from '../../shared/remote/files';
import { RemoteFileCapability } from '../../shared/remote/files';
import type { LibraryIndexedFile } from '../library/libraryLocalStore';
import { AuthSessionManager } from '../libs/authSessionManager';
import { buildBlankSlidesBytes } from '../office/blankDocuments';
import { payloadHash } from './canonical';
import {
  DesktopDeliveryRollout,
  DesktopDeliveryTool,
  EXPLICIT_DELIVERY_ENV,
  MOBILE_DELIVERY_EVIDENCE_ENV,
  observeDesktopTool,
} from './desktopDeliveryEvidence';
import { captureDesktopInput } from './desktopInputMetadata';
import { RemoteBridge } from './remoteBridge';
import {
  DeliveryReceiptSource,
  DeliverySyncEligibility,
  RemoteDeliveryLedger,
} from './remoteDeliveryLedger';
import { FILE_DELIVERY_OUTCOME_PREFIX } from './remoteDeliveryOutcome';
import * as documentPreviewOnly from './remoteDocumentPreviewOnly';
import { RemoteFileContextRequired, RemoteFileRetryPhase, RemoteFileWriterStale } from './remoteFileRetry';
import { captureRemoteFileSnapshot, remoteFileCacheDirectory, verifyRemoteFileSnapshot } from './remoteFileSnapshots';
import { RemoteFileSync } from './remoteFileSync';
import { projectLiveMessage } from './remoteLiveProjection';
import { RemoteNetworkTransport } from './remoteNetworkTransport';
import { LocalDispatchOrigin, RemoteStore } from './remoteStore';
import * as workerPaths from './remoteWorkerPath';

type LocalDispatchOriginValue = typeof LocalDispatchOrigin[keyof typeof LocalDispatchOrigin];

const owner = { userId: 'A', scopeKey: 'personal' };
const disposable: Array<() => void> = [];
afterEach(() => { for (const dispose of disposable.splice(0).reverse()) dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });
const policy: RemoteFilePolicy = { policyVersion: '1', features: { inputUpload: true, desktopInputSync: true, artifactPublish: true, artifactDownload: true },
  types: [{ category: 'text', extensions: ['md', 'txt', 'json', 'yaml', 'js'], maxFileBytes: '5242880', inputAllowed: true, artifactAutoSync: true },
    { category: 'html', extensions: ['html', 'htm'], maxFileBytes: '5242880', inputAllowed: false, artifactAutoSync: true },
    { category: 'image', extensions: ['png'], maxFileBytes: '10485760', inputAllowed: true, artifactAutoSync: true },
    { category: 'document', extensions: ['pdf', 'docx', 'pptx'], maxFileBytes: '31457280', inputAllowed: true, artifactAutoSync: true }],
  limits: { partBytes: '4194304', maxInputCount: 10, maxInputBytes: '104857600', maxImageBytes: '20971520', maxTaskArtifactCount: 20, maxTaskArtifactBytes: '209715200' } };
function folder(): string { const result = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'remote-files-test-'))); disposable.push(() => fs.rmSync(result, { recursive: true, force: true })); return result; }
const ok = (data: unknown): Response => new Response(JSON.stringify({ code: 0, data }));
function fixture(sealedProducer = true, deliveries = false, fileName = 'report.md', partBytes = 4194304,
  partTransport?: (pathname: string, init: RequestInit) => Promise<Response>,
  dispatch?: { phone: boolean; mobileSession: boolean; origin?: LocalDispatchOriginValue | null }) {
  let readable = true;
  const directory = folder(), source = path.join(directory, fileName), cache = path.join(directory, 'cache'); fs.writeFileSync(source, 'first');
  const db = new Database(':memory:'); disposable.push(() => db.close());
  db.exec(`CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
    CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
    CREATE TABLE library_local_artifacts(id TEXT PRIMARY KEY,file_path TEXT,file_name TEXT,file_identity TEXT,updated_at INTEGER,extension TEXT,size_bytes INTEGER,availability TEXT);
    CREATE TABLE library_artifact_sessions(artifact_id TEXT,session_id TEXT,last_message_id TEXT,relation_kind TEXT,PRIMARY KEY(artifact_id,session_id));`);
  const store = new RemoteStore(db); store.setEnabledOwner(owner); store.setFileProjectionSupported(true);
  store.transaction(() => { db.exec("INSERT INTO cowork_sessions VALUES('s','Task',1,1,'running',NULL,NULL)"); store.assignNew('s', owner, dispatch?.mobileSession ? 'remote_command' : 'local_create'); });
  const stat = fs.statSync(source), sourceIdentity = `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}`;
  store.beginRun('s', 'run1', dispatch?.phone ? 'command1' : null);
  if (dispatch) {
    if (!dispatch.phone) store.prepareLocalDispatch('s', { prompt: 'test' });
    else if (dispatch.origin === undefined) {
      const cmdRequest = { commandId: 'command1', type: 'send_message', payload: { prompt: 'continue' } };
      const operation = { owner, commandId: 'command1', requestHash: payloadHash(cmdRequest), sessionId: 's', runId: 'run1', phase: 'executing', inboxKey: 'inbox:command1' };
      store.transaction(() => {
        store.bindRemote('s', 'remote-s', 'pc');
        store.put(operation.inboxKey, {
          owner, localSessionId: 's', remoteSessionId: 'remote-s', runId: 'run1', state: 'executing', result: null,
          command: { commandId: 'command1', runId: 'run1', type: 'send_message', request: cmdRequest, requestHash: payloadHash(cmdRequest),
            claimId: 'claim1', claimToken: 'permit1', claimUntil: '2099-01-01T00:00:00Z' },
        });
        store.recordCommittedExecution('command1', operation, {
          version: 1, sequence: 1, operationId: 'command1', operationDigest: payloadHash(operation),
          previousDigest: '0'.repeat(64), recordDigest: 'a'.repeat(64), identityDigest: 'b'.repeat(64),
        });
      });
      expect(db.prepare("SELECT origin FROM local_execution_origin WHERE session_id='s' AND run_id='run1'").get())
        .toEqual({ origin: LocalDispatchOrigin.Mobile });
    } else if (dispatch.origin !== null) {
      db.prepare('INSERT INTO local_execution_origin VALUES (?,?,?,?,?)')
        .run('s', 'run1', dispatch.origin, payloadHash(owner), '{}');
    }
    store.markRunDispatched('s');
  }
  store.transaction(() => {
    db.prepare("INSERT INTO cowork_messages VALUES('m1','s','assistant','report',?,1,1)").run(JSON.stringify({ remoteRunId: 'run1' }));
    db.prepare("INSERT INTO library_local_artifacts VALUES('local',?,?,?,1,?,5,'available')").run(source, fileName, sourceIdentity, path.extname(fileName).slice(1));
    db.exec("INSERT INTO library_artifact_sessions VALUES('local','s','m1','created')");
  });
  let actor: RemoteOwner | null = owner, generation = '1', version = 0;
  let routeEpoch = 0, environment = 'https://example.invalid', deviceId = 'pc';
  let recordHook: (() => Promise<void>) | undefined;
  const calls: Array<{ pathname: string; body: any; headers: HeadersInit | undefined; generation: string }> = [];
  const previewUploads = new Map<string, any>();
  const uploads = new Map<string, any>(), bytes = new Map<string, Buffer>(), references: any[] = [], chunks = new Map<string, Map<number, Buffer>>();
  const latestByArtifact = new Map<string, any>(), artifactIds = new Map<string, string>();
  let responseHook: ((pathname: string) => Response | void) | undefined, loseVersionReceipt = false, manifestOverrides: Record<string, unknown> = {};
  let contextSyncedCheck: ((sessionId: string, messageId: string, runId: string) => boolean) | undefined;
  let wakeAvailabilityHook: (() => void) | undefined;
  const connection = () => ({ owner, environment, deviceId, generation, routeEpoch });
  const request = vi.fn(async (con, pathname, init) => {
    const body = init.body && init.method !== 'PUT' ? JSON.parse(String(init.body)) : null;
    calls.push({ pathname, body, headers: init.headers, generation: con.generation });
    const override = responseHook?.(pathname);
    if (override) return override;
    if (pathname.startsWith('/file-policy')) return ok(policy);
    if (pathname === '/devices/pc/artifacts') {
      const artifactId = artifactIds.get(body.localArtifactId) || (artifactIds.size ? `remote-${body.localArtifactId}` : 'remote');
      artifactIds.set(body.localArtifactId, artifactId);
      return ok({ artifactId, revision: '1', latestVersion: '0' });
    }
    const manifest = (artifactId = 'remote') => {
      const latest = latestByArtifact.get(artifactId);
      return { artifactId, sessionId: store.sync('s')!.session_id, name: fileName, revision: String(version + 1), availability: latest ? 'ready' : 'desktop_only', latest,
        latestVersion: latest?.artifactVersion || '0', lastCaptureSequence: latest ? uploads.get(latest.assetId).captureSequence : '0',
        pendingArtifactVersion: [...uploads.values()].find(item => item.artifactId === artifactId && item.publicationStatus === 'uploading')?.artifactVersion || null, ...manifestOverrides };
    };
    if (pathname.startsWith('/sessions/')) return ok(manifest(pathname.split('/').at(-1)));
    if (/^\/artifacts\/[^/]+\/versions$/.test(pathname)) {
      const artifactId = pathname.split('/')[2];
      const existing = [...uploads.values()].find(item => item.artifactId === artifactId && item.publicationId === body.publicationId);
      if (existing) return ok(existing);
      const item = { ...body, artifactId, assetId: `asset${++version}`, artifactVersion: String(version), assetVersion: '1', writerGeneration: con.generation,
        status: 'uploading', publicationStatus: 'uploading', published: false, partBytes: String(partBytes), partCount: Math.ceil(Number(body.sizeBytes) / partBytes), completedParts: [] };
      uploads.set(item.assetId, item);
      const preview = body.previewBundle || body.compatiblePreview;
      if (preview) previewUploads.set(item.assetId, { ...preview, status: 'uploading', completedParts: [], partBytes: String(partBytes),
        partCount: Math.ceil(Number(preview.sizeBytes) / partBytes) });
      if (loseVersionReceipt) { loseVersionReceipt = false; throw new Error('create receipt lost'); }
      return ok(item);
    }
    if (pathname.includes('/parts/')) {
      expect(init.method).toBe('PUT'); expect(init.body).toBeInstanceOf(ArrayBuffer);
      const headers = new Headers(init.headers), part = Buffer.from(init.body);
      if (partTransport) {
        const response = await partTransport(pathname, init);
        expect(response.status).toBe(200);
        const receipt = await response.json();
        expect(receipt.data).toMatchObject({ bytes: part.length, sha256: createHash('sha256').update(part).digest('hex'), attempts: 2 });
        expect(receipt.data.workerPid).not.toBe(process.pid);
      }
      expect(headers.has('Content-Length')).toBe(false);
      expect(headers.get('Content-Type')).toBe('application/octet-stream');
      expect(headers.get('X-Content-SHA256')).toBe(createHash('sha256').update(part).digest('hex'));
      const assetId = pathname.split('/')[2], preview = /\/(?:preview-bundle|compatible-preview)\//u.test(pathname);
      const id = preview ? assetId + '-preview' : assetId, partNo = Number(pathname.split('/').at(-1));
      const parts = chunks.get(id) || new Map<number, Buffer>(); parts.set(partNo, part); chunks.set(id, parts);
      bytes.set(id, Buffer.concat([...parts.entries()].sort(([left], [right]) => left - right).map(([, value]) => value)));
      (preview ? previewUploads : uploads).get(assetId).completedParts = [...parts.keys()]; return ok({});
    }
    if (/\/(?:preview-bundle|compatible-preview)$/u.test(pathname)) {
      const assetId = pathname.split('/')[2], preview = previewUploads.get(assetId);
      if (uploads.get(assetId).artifactPreviewVersion) return ok(preview);
      const { status, completedParts, partBytes, partCount } = preview;
      return ok({ status, completedParts, partBytes, partCount });
    }
    if (/\/(?:preview-bundle|compatible-preview)\/complete$/u.test(pathname)) {
      const id = pathname.split('/')[2], preview = previewUploads.get(id);
      expect(createHash('sha256').update(bytes.get(id + '-preview')!).digest('hex')).toBe(preview.sha256);
      preview.status = 'ready'; return ok(preview);
    }
    if (pathname.endsWith('/complete')) { const item = uploads.get(pathname.split('/')[2]); item.status = 'ready'; return ok(item); }
    if (pathname.endsWith('/resume')) { const item = uploads.get(pathname.split('/')[2]); item.writerGeneration = con.generation; return ok(item); }
    if (pathname.startsWith('/artifact-uploads/')) return ok(uploads.get(pathname.split('/')[2]));
    if (pathname.endsWith('/publish')) {
      const artifactId = pathname.split('/')[2];
      const item = [...uploads.values()].find(item => item.artifactId === artifactId && item.artifactVersion === pathname.split('/')[4]);
      if (item.previewBundle || item.compatiblePreview) expect(previewUploads.get(item.assetId).status).toBe('ready');
      item.publicationStatus = 'published'; item.published = true;
      latestByArtifact.set(artifactId, { ...(item.previewOnly ? { previewOnly: item.previewOnly, originalAvailable: false, fileName: item.fileName } : {}), artifactVersion: item.artifactVersion, assetId: item.assetId, assetVersion: '1', previewBundle: item.previewBundle, compatiblePreview: item.compatiblePreview, mimeType: item.mimeType, sizeBytes: item.sizeBytes, sha256: item.sha256 });
      return ok(manifest(artifactId));
    }
    if (pathname.endsWith('/references')) { references.push(body); return ok({}); }
    if (pathname.endsWith('/sync-state')) return ok({});
    throw new Error(`Unexpected ${pathname}`);
  });
  const deps = { store, cacheRoot: cache, owner: () => actor, environment: () => connection().environment, enabled: () => true,
    access: () => ({ assertAllowed: () => { if (actor !== owner || !readable) throw new Error('hidden'); } }), request,
    isMessageContextSynced: (sessionId: string, messageId: string, runId: string) => contextSyncedCheck ? contextSyncedCheck(sessionId, messageId, runId) : true,
    wakeAvailability: () => { wakeAvailabilityHook?.(); },
    recordArtifact: deliveries ? async (candidate: { filePath: string; messageId?: string; relationKind?: string }, _owner: RemoteOwner, assert: () => void, validate: (file: LibraryIndexedFile) => void) => {
      assert();
      const stat = fs.statSync(candidate.filePath);
      const identity = `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}`;
      validate({ filePath: candidate.filePath, fileIdentity: identity, sizeBytes: stat.size, fileMtimeMs: Math.trunc(stat.mtimeMs) } as LibraryIndexedFile);
      await recordHook?.();
      assert();
      const indexed = db.prepare('SELECT id FROM library_local_artifacts WHERE file_path=?').get(candidate.filePath) as { id: string } | undefined;
      if (!indexed) return false;
      db.prepare('UPDATE library_local_artifacts SET file_identity=?,size_bytes=?,updated_at=? WHERE id=?').run(identity, stat.size, Date.now(), indexed.id);
      db.prepare("INSERT INTO library_artifact_sessions VALUES(?,'s',?,?) ON CONFLICT(artifact_id,session_id) DO UPDATE SET last_message_id=excluded.last_message_id,relation_kind=excluded.relation_kind")
        .run(indexed.id, candidate.messageId, candidate.relationKind ?? 'modified');
      return true;
    } : undefined,
    // Simulates an engine that already sealed bytes before reporting its terminal event.
    terminalSnapshot: sealedProducer ? (item: { run_id: string; id: string }) => {
      const directory = remoteFileCacheDirectory(cache, owner); fs.mkdirSync(directory, { recursive: true });
      const target = path.join(directory, randomUUID()); fs.copyFileSync(source, target);
      const file = fs.statSync(target), original = fs.statSync(source);
      const identity = (value: fs.Stats) => `${value.dev}:${value.ino}:${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
      return { runId: item.run_id, artifactId: item.id, producerRevision: `revision-${item.run_id}`,
        snapshot: { path: target, sizeBytes: String(file.size), sha256: createHash('sha256').update(fs.readFileSync(target)).digest('hex'), identity: identity(original), cacheIdentity: identity(file) } };
    } : undefined };
  let sync = new RemoteFileSync(deps); sync.configure(true);
  const ack = (): void => { store.snapshot('s'); db.prepare("UPDATE remote_sync SET device_id='pc',ack_seq=source_seq,needs_snapshot=0 WHERE local_id='s'").run(); };
  const tick = async (): Promise<void> => { ack(); sync.tick(connection()); await sync.settled(); };
  const nextRun = (number: number, text: string): void => {
    fs.writeFileSync(source, text); store.beginRun('s', `run${number}`);
    store.transaction(() => {
      db.prepare("INSERT INTO cowork_messages VALUES(?,'s','assistant','report',?,1,?)").run(`m${number}`, JSON.stringify({ remoteRunId: `run${number}` }), number);
      db.prepare("UPDATE library_artifact_sessions SET last_message_id=? WHERE artifact_id='local'").run(`m${number}`);
      db.prepare("UPDATE library_local_artifacts SET updated_at=? WHERE id='local'").run(number);
    });
  };
  return { delivery: (input: DesktopDeliveryRequest) => sync.desktopDelivery(input, () => true), store, db, source, cache, calls, bytes, references, uploads, tick, nextRun, health: () => sync.health(), issueSummary: () => sync.issueSummary(), retryAll: () => sync.retryAll(),
    tickUnacknowledged: async () => { sync.tick(connection()); await sync.settled(); },
    prepareDelivery: (validEpoch = () => true) => sync.prepareRun('s', [fs.realpathSync(directory)], validEpoch),
    disableCloudSync: () => sync.configure(false),
    rotateConnection: () => { generation = String(Number(generation) + 1); },
    changeRouteEpoch: () => { routeEpoch++; },
    changeEnvironment: () => { environment = 'https://other.invalid'; },
    changeDevice: () => { deviceId = 'other-device'; },
    pause: () => sync.pause(),
    recordHook: (hook?: () => Promise<void>) => { recordHook = hook; },
    setReadable: (value: boolean) => { readable = value; },
    switchOwner: () => { actor = { userId: 'B', scopeKey: 'personal' }; },
    hook: (hook?: typeof responseHook) => { responseHook = hook; },
    loseVersionReceipt: () => { loseVersionReceipt = true; },
    expireUpload: () => { const item = uploads.get('asset1'); item.status = 'deleted'; item.publicationStatus = 'deleted'; },
    manifestOverride: (values: Record<string, unknown>) => { manifestOverrides = values; },
    reconnect: () => { generation = String(Number(generation) + 1); sync = new RemoteFileSync(deps); sync.configure(true); },
    setContextSyncedCheck: (check?: (sessionId: string, messageId: string, runId: string) => boolean) => { contextSyncedCheck = check; },
    setWakeAvailability: (hook?: () => void) => { wakeAvailabilityHook = hook; },
    wake: async () => { sync.wake(); await sync.settled(); },
    jobs: () => store.entries<any>('fileOutput:').map(row => row.value) };
}
describe('Word PDF companions', () => {
  it.each([true, false])('retains the original when the server accepts a PDF: %s', async accepts => {
    const f = fixture(false, false, 'report.docx');
    const original = Buffer.from('Word fixture');
    const pdf = documentPreviewOnly.documentRasterPdf([]);
    fs.writeFileSync(f.source, original);
    const companion = path.join(folder(), 'preview.pdf');
    fs.writeFileSync(companion, pdf);
    const capture = vi.spyOn(documentPreviewOnly, 'captureDocumentPreviewOnly').mockImplementation((_name, _snapshot, context) => {
      expect(context.complexOnly).toBe(true);
      return captureRemoteFileSnapshot(companion, context.cacheRoot, context.owner, pdf.length, context.assert);
    });
    let rejected = false;
    f.hook(route => {
      if (route.startsWith('/file-policy')) return ok({ ...policy, artifactPreview: {
        version: '1', compatiblePreview: true,
        types: [{ previewKind: 'document', extensions: ['docx', 'pdf'], maxFileBytes: '31457280' }],
      } });
      if (!accepts && !rejected && route === '/artifacts/remote/versions') {
        rejected = true;
        return new Response(JSON.stringify({ code: 'FILE_TYPE_NOT_ALLOWED' }), { status: 415 });
      }
    });
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.tick();
    now += 2100;
    await f.tick();
    await f.tick();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(f.bytes.get('asset1')).toEqual(original);
    expect(f.uploads.get('asset1')).toMatchObject({ published: true, fileName: 'report.docx' });
    if (accepts) {
      expect(f.bytes.get('asset1-preview')).toEqual(pdf);
      expect(f.jobs()[0].references.m1.latest.compatiblePreview).toMatchObject({ mimeType: 'application/pdf' });
      capture.mockResolvedValue(undefined);
      f.store.updateRun('s', 'succeeded');
      await f.tick();
      f.nextRun(2, original.toString());
      f.store.updateRun('s', 'succeeded');
      await f.tick();
      expect(f.jobs()[0].references.m2.latest.compatiblePreview).toMatchObject({ mimeType: 'application/pdf' });
      expect(f.uploads.size).toBe(1);
    } else {
      expect(f.uploads.get('asset1')).not.toHaveProperty('compatiblePreview');
    }
  });
});

describe('video artifact uploads', () => {
  // One 16x16 frame per container. The MP4/MOV samples use MPEG-4 Part 2 and the WebM sample uses VP8.
  const clips = Buffer.from(unzlibSync(Buffer.from(
    'eNrNVF1IFFEUvndWS0pxrU0lxLYyCCuoKCmislU3izYl03oIYtyZ/cG5u9PM3c2CaEdXXbGgl6DMivDJFDFCoSSIUrAefYme' +
    'CozqISLqoYhqO3d2tp1dzH4erLNz99xz5sw5373nfhchZPfQU7JfDRKEOMQ0jAoYm4m8ZRP4PpJgMIwQkkjYJ6A0sbzWFdaf' +
    'lOD0qEy7Es0pHDylVOFbYH6Mtug1LXNk/7O6VmMgfJcIfh4mdiJkriuBsHFCVxt8gqQk34T9gmiObAI7WMsHBElkMVgk/oAH' +
    'JrYw0ZOaIZQJiXclgiJ6TBBzQ4pkN7ZxjUqbJZg/VakqmGIeQTPCP90AK/xqQdcmIxYd4MNuO5FF75bZt6o4Hof/OlEVVL2R' +
    'kUhkFyTOAr3RXqC78irZyAZPKWQcYehGu5cmymM7mjgfQ3koytncCyAEcwyGzKuyAZANWzNVKDIlYzEqpaoZOizUbbJtYJ/O' +
    'XJ5K3UGTvZaExVbWOaroGplqmmVnSKCsw1uJqGsmK83dhBOg8LIsmT/K8UsqAy3DsWddshKPz9yJo3A0mb+MJvzbU4UtRcbR' +
    'seGEx0Y9As1AVUyVUAB0tvFdK5fwlxCBh7r4NrIuBDVWmF1cT9qmSvPhXRXxKGwB6yhonH4KMtJbirBeHGAryT2rYlAYy09Q' +
    'u50RzNDT/4DZFfPA7OlfMftsPJ3ZxCcpmczOTac2PjMHs9cnEwmQyGDzD1lczVM+dUX8zi1QYNwCkxm3wGjmLeB0uur1fWXj' +
    'P70F5pPxf0Fa7uW/Jy33chbSLq951n/d0alhx0cY77Usxwctx9EWPSk2E0eXxjk6NK64IeLF8YQUuK7QQdd4T8NgdNm+AU/D' +
    'kHYjYRUeHm4Ba9w1fg6sJYcfehuG2nDOGwOED82TMFQXy5/cas93VLoiUTicniN7dMUQTg0beHY/0bA6GUvuVJ+GVo32tYcC' +
    'QkxDnR1Nx5vqt7VrePVMe3RH72P0/MKIZr2rWXs1rnEk2nhHw2yBQ6o64L7f406l8U5dqunvqjlYVVddc6i6q0enhuRvDsut' +
    'K6rGQg9eaaj/noZQ5B2HruJyxiW0N6ejI3Y5GuM4LnTT8snymctzvUXfvgY+xF8EZ14541Mz8S/7r810g3JGvgNyeHMC', 'base64')));
  const videos = [
    { fileName: 'clip.mp4', mimeType: 'video/mp4', original: clips.subarray(0, 998) },
    { fileName: 'clip.mov', mimeType: 'video/quicktime', original: clips.subarray(998, 1947) },
    { fileName: 'clip.webm', mimeType: 'video/webm', original: clips.subarray(1947) },
  ];

  function runningVideo(video: typeof videos[number]) {
    const f = fixture(false, false, video.fileName, 256);
    fs.writeFileSync(f.source, video.original);
    // An older server can still advertise MP4 sidecars to a desktop sending originals.
    f.hook(route => route.startsWith('/file-policy') ? ok({ ...policy,
      artifactPreview: { version: '1', compatiblePreview: true, types: [
        { previewKind: 'video', extensions: ['mp4', 'mov', 'webm'], maxFileBytes: '209715200' },
      ] },
    }) : undefined);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    return { f, sha256: createHash('sha256').update(video.original).digest('hex'), observe: async () => {
      await f.tick(); now += 2_100; await f.tick();
    } };
  }

  it.each(videos)('publishes the original $fileName bytes, MIME type and digest without a companion', async video => {
    const { f, sha256, observe } = runningVideo(video);
    await observe();
    for (let part = 1; part < Math.ceil(video.original.length / 256); part++) await f.tick();

    const creates = f.calls.filter(call => call.pathname === '/artifacts/remote/versions');
    expect(creates).toHaveLength(1);
    const metadata = { fileName: video.fileName, mimeType: video.mimeType, sizeBytes: String(video.original.length), sha256 };
    expect(creates[0].body).toMatchObject({ ...metadata, artifactPreviewVersion: '1' });
    expect(creates[0].body).not.toHaveProperty('compatiblePreview');
    expect(f.calls.some(call => call.pathname.includes('/compatible-preview'))).toBe(false);
    expect(f.bytes.get('asset1')).toEqual(video.original);
    expect(f.uploads.get('asset1')).toMatchObject({ ...metadata, published: true });
    expect(f.jobs()[0].references.m1.latest).toMatchObject({ assetId: 'asset1', mimeType: video.mimeType, sha256 });
  });

  it('reuses an unchanged WebM original from a version with a historical MP4 companion', async () => {
    const video = videos[2];
    const { f, sha256, observe } = runningVideo(video);
    f.manifestOverride({ latestVersion: '7', lastCaptureSequence: '6', availability: 'ready', latest: {
      artifactVersion: '7', assetId: 'existing-video', assetVersion: '1', fileName: video.fileName,
      mimeType: video.mimeType, sizeBytes: String(video.original.length), sha256,
      compatiblePreview: { mimeType: 'video/mp4', sizeBytes: '128', sha256: 'b'.repeat(64) },
    } });
    await observe();

    expect(f.jobs()[0].references.m1.latest).toMatchObject({ assetId: 'existing-video', artifactVersion: '7', mimeType: video.mimeType, sha256 });
    expect(f.jobs()[0].queue).toEqual([]);
    expect(f.calls.some(call => call.pathname === '/artifacts/remote/versions' || call.pathname.startsWith('/artifact-uploads/'))).toBe(false);
  });
});

describe('remote files policy and immutable snapshots', () => {
  it('seals HTML and referenced resources, resumes the upload, and publishes dependency-only changes', async () => {
    const f = fixture(false, false, 'page.HTM', 128), directory = path.dirname(f.source);
    const entry = '<link rel="stylesheet" href="assets/app.css"><script type="module">import "./main.mjs"</script><a href="private.json">notes</a>';
    fs.writeFileSync(f.source, entry);
    fs.mkdirSync(path.join(directory, 'assets'));
    fs.writeFileSync(path.join(directory, 'assets', 'app.css'), 'body{color:red}');
    fs.writeFileSync(path.join(directory, 'main.mjs'), 'fetch("./data.json");');
    fs.writeFileSync(path.join(directory, 'data.json'), '{"version":1}');
    fs.writeFileSync(path.join(directory, 'private.json'), '{}');
    const deployed = { ...policy, features: { ...policy.features, htmlPreviewBundle: true }, artifactPreview: { version: '1', types: [{ previewKind: 'html', extensions: ['html', 'htm'], maxFileBytes: '5242880' }] } };
    let interrupted = false;
    const hook = (route: string) => {
      if (route.startsWith('/file-policy')) return ok(deployed);
      if (!interrupted && route === '/artifact-uploads/asset1/preview-bundle/parts/2') {
        interrupted = true;
        throw new Error('offline');
      }
      return undefined;
    };
    f.hook(hook);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    for (let tick = 0; tick < 6 && !f.uploads.has('asset1'); tick++) { await f.tick(); now += 2100; }
    expect(f.uploads.has('asset1')).toBe(true);
    expect(f.uploads.get('asset1').previewBundle.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(f.jobs()[0].queue[0].previewBundle.cacheIdentity).toBeTruthy();
    fs.writeFileSync(path.join(directory, 'data.json'), '{"version":2}');
    f.reconnect(); f.hook(hook); now += 61_000;
    for (let i = 0; i < 24 && f.jobs()[0]?.latest?.assetId !== 'asset1'; i++) await f.tick();
    const first = unzipSync(f.bytes.get('asset1-preview')!);
    expect(Object.keys(first).sort()).toEqual(['assets/app.css', 'data.json', 'main.mjs', 'page.HTM']);
    expect(Buffer.from(first['data.json']).toString()).toBe('{"version":1}');
    expect(Buffer.from(first['page.HTM'])).toEqual(f.bytes.get('asset1'));
    now += 2300; await f.tick();
    for (let i = 0; i < 24 && f.jobs()[0]?.latest?.assetId !== 'asset2'; i++) { now += 2300; await f.tick(); }
    expect(f.bytes.get('asset2')).toEqual(f.bytes.get('asset1'));
    expect(Buffer.from(unzipSync(f.bytes.get('asset2-preview')!)['data.json']).toString()).toBe('{"version":2}');
    expect(f.jobs()[0].latest.artifactVersion).toBe('2');
  });

  it.each([['previewBundle', 'preview-bundle', 'page.html'], ['compatiblePreview', 'compatible-preview', 'image.bmp']] as const)(
    'retries the immutable original alone after the server rejects its %s and releases that reservation', async (field, route, fileName) => {
      const f = fixture(true, false, fileName);
      const deployed = { ...policy, artifactPreview: { version: '1', types: [
        { previewKind: 'html', extensions: ['html'], maxFileBytes: '5242880' },
        { previewKind: 'image', extensions: ['bmp'], maxFileBytes: '5242880' },
      ] } };
      f.hook(url => {
        if (url.startsWith('/file-policy')) return ok(deployed);
        if (url === `/artifact-uploads/asset1/${route}/complete`) {
          f.expireUpload();
          f.uploads.get('asset1').rejection = { reason: 'FILE_CONTENT_INVALID', representation: route };
          return new Response(JSON.stringify({ code: 47104, data: { reason: 'FILE_CONTENT_INVALID' } }), { status: 415 });
        }
      });
      let now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      await f.tick();
      f.store.updateRun('s', 'succeeded');
      const row = f.store.entries<any>('fileOutput:')[0], pending = row.value.queue[0];
      // Seed an already sealed companion as it would be persisted immediately before a process restart.
      const source = path.join(path.dirname(f.source), 'companion');
      fs.writeFileSync(source, 'server will reject these companion bytes');
      const sidecar = await captureRemoteFileSnapshot(source, f.cache, owner, 4096, () => {});
      pending[field] = sidecar;
      f.store.put(row.key, row.value);
      f.reconnect();
      for (let i = 0; i < 10 && f.jobs()[0]?.latest?.assetId !== 'asset2'; i++) { now += 86_461_000; await f.tick(); }
      const [first, replay] = [...f.uploads.values()];
      expect(first[field].sha256).toBe(sidecar.sha256);
      expect(replay).toMatchObject({ sha256: pending.snapshot.sha256, sizeBytes: pending.snapshot.sizeBytes,
        fileName, expectedLatestVersion: '0', published: true });
      expect(replay[field]).toBeUndefined();
      expect(replay.publicationId).not.toBe(first.publicationId);
      expect(BigInt(replay.captureSequence)).toBeGreaterThan(BigInt(first.captureSequence));
      expect(f.bytes.get('asset2')).toEqual(f.bytes.get('asset1'));
      expect(fs.existsSync(sidecar.path)).toBe(false);
    });

  it.each([['xlsx', false], ['xlsx', true], ['xls', false]] as const)('publishes only cached %s workbook values after a verified original rejection (lost reply=%s)', async (extension, lostReply) => {
    const originalName = 'linked.' + extension;
    const f = fixture(true, false, originalName);
    const worker = path.join(folder(), 'workbook.cjs');
    buildSync({ entryPoints: [path.join(__dirname, 'remoteWorkbookPreviewWorker.ts')], outfile: worker, bundle: true, platform: 'node', format: 'cjs' });
    const originalPath = workerPaths.remoteWorkerPath;
    vi.spyOn(workerPaths, 'remoteWorkerPath').mockImplementation((name, directory) =>
      name === workerPaths.RemoteWorkerFile.WorkbookPreview ? worker : originalPath(name, directory));
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['点此', 8]]);
    sheet.A1.l = { Target: 'https://example.invalid/resource' };
    sheet.B1.f = '4+4';
    XLSX.utils.book_append_sheet(book, sheet, '第一表');
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['第二表的数据']]), '第二表');
    const original = XLSX.write(book, { bookType: extension === 'xls' ? 'biff8' : 'xlsx', type: 'buffer' });
    fs.writeFileSync(f.source, original);
    const advertised = { ...policy, artifactPreview: { version: '1', previewOnly: true,
      types: [{ previewKind: 'document', extensions: ['xlsx', 'xls'], maxFileBytes: '209715200' }] } };
    f.hook(route => {
      if (route.startsWith('/file-policy')) return ok(advertised);
      if (route === '/artifact-uploads/asset1/complete') {
        Object.assign(f.uploads.get('asset1'), { status: 'expired', publicationStatus: 'expired',
          rejection: { reason: 'FILE_CONTENT_INVALID', representation: 'original' } });
        if (lostReply) throw new Error('response lost');
        return new Response(JSON.stringify({ code: 47104, data: { reason: 'FILE_CONTENT_INVALID' } }), { status: 415 });
      }
    });
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.tick(); f.store.updateRun('s', 'succeeded');
    for (let index = 0; index < 7 && !f.uploads.get('asset2')?.published; index++) { now += 120_000; await f.tick(); }
    const first = f.uploads.get('asset1'), replacement = f.uploads.get('asset2');
    expect(replacement).toMatchObject({ artifactId: first.artifactId, fileName: 'linked.preview.xlsx', published: true,
      previewOnly: { originalName, originalSha256: createHash('sha256').update(original).digest('hex') } });
    expect(replacement.publicationId).not.toBe(first.publicationId);
    expect(BigInt(replacement.captureSequence)).toBeGreaterThan(BigInt(first.captureSequence));
    expect(first.published).toBe(false);
    const safe = XLSX.read(f.bytes.get('asset2'), { type: 'buffer' });
    expect(safe.SheetNames).toEqual(['第一表', '第二表']);
    expect(safe.Sheets['第一表'].A1.v).toBe('点此');
    expect(safe.Sheets['第一表'].A1.l).toBeUndefined();
    expect(safe.Sheets['第一表'].B1).toMatchObject({ t: 'n', v: 8 });
    expect(safe.Sheets['第一表'].B1.f).toBeUndefined();
    expect(safe.Sheets['第二表'].A1.v).toBe('第二表的数据');
    expect(f.jobs()[0].references.m1).toMatchObject({ pinned: false, latest: { originalAvailable: false, fileName: 'linked.preview.xlsx' } });
  });

  it('retains a proved rejection on its message and publishes the next corrected version of the same artifact', async () => {
    const f = fixture();
    f.hook(route => {
      if (route === '/artifact-uploads/asset2/complete') {
        Object.assign(f.uploads.get('asset2'), { status: 'expired', publicationStatus: 'expired',
          rejection: { reason: 'FILE_CONTENT_INVALID', representation: 'original' } });
        return new Response(JSON.stringify({ code: 47104, data: { reason: 'FILE_CONTENT_INVALID' } }), { status: 415 });
      }
    });
    await f.tick(); f.store.updateRun('s', 'succeeded'); await f.tick();
    f.nextRun(2, 'rejected'); await f.tick(); f.store.updateRun('s', 'succeeded');
    f.nextRun(3, 'fixed'); await f.tick(); f.store.updateRun('s', 'succeeded');
    for (let i = 0; i < 6; i++) await f.tick();
    const job = f.jobs()[0];
    expect(job.queue).toEqual([]);
    expect(job.references.m1.latest.assetId).toBe('asset1');
    expect(job.rejectedMessages.m2).toMatchObject({ name: 'report.md', reason: 'FILE_CONTENT_INVALID' });
    expect(job.references.m3.latest.assetId).toBe('asset3');
    expect(f.bytes.get('asset3')?.toString()).toBe('fixed');
    const refused = f.store.snapshot('s').records.find(record => record.payload.message?.messageId === 'm2')!.payload.message;
    expect(refused.blocks).toContainEqual(expect.objectContaining({ type: 'artifact', name: 'report.md', availability: 'desktop_only', reason: 'FILE_CONTENT_INVALID' }));
  });

  it('drops only an optional companion when its size reservation is refused before version allocation', async () => {
    const f = fixture(true, false, 'page.html');
    let creates = 0;
    f.hook(route => {
      if (route === '/artifacts/remote/versions' && ++creates === 1)
        return new Response(JSON.stringify({ code: 47104, data: { reason: 'TASK_FILE_QUOTA_EXCEEDED' } }), { status: 413 });
    });
    await f.tick(); f.store.updateRun('s', 'succeeded');
    const entry = f.store.entries<any>('fileOutput:')[0], pending = entry.value.queue[0];
    const sidecar = await captureRemoteFileSnapshot(f.source, f.cache, owner, 4096, () => {});
    pending.previewBundle = sidecar; f.store.put(entry.key, entry.value);
    for (let i = 0; i < 5; i++) await f.tick();
    const attempts = f.calls.filter(call => call.pathname === '/artifacts/remote/versions');
    expect(attempts).toHaveLength(2);
    expect(attempts[0].body.previewBundle.sha256).toBe(sidecar.sha256);
    expect(attempts[1].body.previewBundle).toBeUndefined();
    expect(attempts[1].body.publicationId).not.toBe(attempts[0].body.publicationId);
    expect(f.jobs()[0].latest.sha256).toBe(pending.snapshot.sha256);
    expect(fs.existsSync(sidecar.path)).toBe(false);
  });

  it.each([false, true])('resumes a PDF once its server context arrives (legacy isolation=%s)', async legacy => {
    const f = fixture(true, false, 'worksheet.pdf');
    await f.tick();
    f.hook(route => route === '/devices/pc/artifacts'
      ? new Response(JSON.stringify({ code: 47100, data: { reason: RemoteFileContextRequired } }), { status: 403 }) : undefined);
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.uploads.size).toBe(0);
    expect(f.jobs()[0].retry.phase).toBe(RemoteFileRetryPhase.Backoff);
    if (legacy) {
      const entry = f.store.entries<any>('fileOutput:')[0];
      entry.value.retry = { ...entry.value.retry, phase: RemoteFileRetryPhase.Isolated, nextRetryAt: 0 };
      f.store.put(entry.key, entry.value);
      f.reconnect(); await f.tick();
    }
    const blocked = f.jobs()[0], requests = f.calls.length;
    await f.tick(); expect(f.calls).toHaveLength(requests);
    expect(f.jobs()[0].retry).toEqual(blocked.retry);
    f.hook(undefined);
    vi.spyOn(Date, 'now').mockReturnValue(blocked.retry.nextRetryAt);
    await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(f.jobs()[0].queue).toHaveLength(0);
    expect(f.jobs()[0].latest.artifactVersion).toBe('1');
    await f.tick(); expect(f.uploads.size).toBe(1);
  });
  it('keeps a forbidden PDF isolated after reconnect instead of treating it as a missing context', async () => {
    const f = fixture(true, false, 'worksheet.pdf'); await f.tick();
    f.hook(route => route === '/devices/pc/artifacts'
      ? new Response(JSON.stringify({ code: 47100, data: { reason: 'FILE_ACCESS_DENIED' } }), { status: 403 }) : undefined);
    f.store.updateRun('s', 'succeeded'); await f.tick();
    expect(f.jobs()[0].retry.phase).toBe(RemoteFileRetryPhase.Isolated);
    const attempts = () => f.calls.filter(call => call.pathname === '/devices/pc/artifacts').length;
    const count = attempts(); f.reconnect(); await f.tick();
    expect(attempts()).toBe(count); expect(f.uploads.size).toBe(0);
  });
  it('publishes a binary PDF through authenticated network IPC after a 401 retry', async () => {
    const directory = folder(), worker = path.join(directory, 'network.cjs'), bootstrap = path.join(directory, 'bootstrap.cjs');
    buildSync({ entryPoints: [path.join(__dirname, 'remoteNetworkWorker.ts')], outfile: worker, bundle: true, platform: 'node', format: 'cjs' });
    fs.writeFileSync(bootstrap, `
      const { createHash } = require('crypto');
      let attempts = 0;
      global.fetch = async (url, init) => {
        if (!String(url).includes('/artifact-uploads/') || init.method !== 'PUT' || !Buffer.isBuffer(init.body)) throw new Error('Invalid part transport');
        const headers = new Headers(init.headers), sha256 = createHash('sha256').update(init.body).digest('hex');
        if (headers.get('content-type') !== 'application/octet-stream' || headers.get('x-content-sha256') !== sha256) throw new Error('Invalid part bytes');
        attempts++;
        if (headers.get('authorization') === 'Bearer access-old') return new Response(JSON.stringify({code:401}), {status:401});
        if (headers.get('authorization') !== 'Bearer access-new') throw new Error('Missing refreshed auth');
        return new Response(JSON.stringify({code:0,data:{bytes:init.body.length,sha256,attempts,workerPid:process.pid}}));
      };
      require(${JSON.stringify(worker)});
    `);
    const transport = new RemoteNetworkTransport(undefined, bootstrap);
    disposable.push(() => transport.dispose());
    let tokens = { accessToken: 'access-old', refreshToken: 'refresh' };
    const refresh = vi.fn(async () => ok({ accessToken: 'access-new', refreshToken: 'refresh-new' }));
    const auth = new AuthSessionManager({ getTokens: () => tokens, getSessionKey: () => 'same-owner', saveTokens: value => { tokens = value; },
      fetch: refresh, getRefreshUrl: () => 'https://example.invalid/api/auth/refresh', buildRefreshRequestBody: token => JSON.stringify({ refreshToken: token }) });
    const f = fixture(true, false, 'worksheet.pdf', 4194304, (pathname, init) =>
      auth.fetchWithAuth(`https://example.invalid/api/remote/v1${pathname}`, init, transport.queuedFetch));
    const pdf = Buffer.alloc(133604);
    for (let index = 0; index < pdf.length; index++) pdf[index] = index % 256;
    pdf.write('%PDF-1.7\n%'); fs.writeFileSync(f.source, pdf);
    f.db.prepare('UPDATE library_local_artifacts SET size_bytes=? WHERE id=?').run(pdf.length, 'local');
    await f.tick(); // Register the live run before its terminal snapshot boundary.
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.jobs()[0]?.reason).toBeUndefined();
    expect(f.bytes.get('asset1')).toEqual(pdf);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(f.uploads.get('asset1')).toMatchObject({ status: 'ready', publicationStatus: 'published', published: true });
    expect(f.jobs()[0]).toMatchObject({ latest: { sizeBytes: String(pdf.length), sha256: createHash('sha256').update(pdf).digest('hex') }, queue: [] });
    const steps = f.calls.map(call => call.pathname);
    expect(steps.indexOf('/artifact-uploads/asset1/complete')).toBeGreaterThan(steps.indexOf('/artifact-uploads/asset1/parts/1'));
    expect(steps.indexOf('/artifacts/remote/versions/1/publish')).toBeGreaterThan(steps.indexOf('/artifact-uploads/asset1/complete'));
    expect(f.references).toHaveLength(1);
    const message = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === 'm1');
    expect(message?.payload.message.blocks.at(-1)).toMatchObject({ name: 'worksheet.pdf', mimeType: 'application/pdf', availability: 'ready' });
  });

  it('publishes a nested MEDIA image through upload, complete and live projection without duplicating it', async () => {
    const f = fixture(false, true, 'preview.png');
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    const nested = path.join(path.dirname(f.source), 'sealion06'); fs.mkdirSync(nested);
    const source = path.join(nested, 'preview.png'); fs.renameSync(f.source, source);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(source, png);
    f.db.prepare("UPDATE library_local_artifacts SET file_path=?,size_bytes=? WHERE id='local'").run(source, png.length);
    await f.tick(); await f.prepareDelivery();
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content=? WHERE id='m1'").run(`MEDIA:${source}`));
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2);
    try { f.store.updateRun('s', 'succeeded'); } finally { now.mockRestore(); }
    await f.tick(); await f.tick();
    expect(f.uploads.size).toBe(1);
    expect(f.bytes.get('asset1')).toEqual(png);
    expect(f.uploads.get('asset1')).toMatchObject({ publicationStatus: 'published', sha256: createHash('sha256').update(png).digest('hex') });
    const revision = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const live = projectLiveMessage(f.db, { database: '', localId: 's', sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc', owner, objectId: 'm1', revision: String(revision.revision), environment: 'https://example.invalid' });
    expect(live?.payload.blocks.filter((block: { type: string }) => block.type === 'artifact')).toEqual([
      expect.objectContaining({ name: 'preview.png', mimeType: 'image/png', availability: 'ready', artifactVersion: '1' }),
    ]);
    await f.tick(); expect(f.uploads.size).toBe(1);
  });

  it('publishes only explicitly sent unchanged PDFs and projects both files for legacy and live readers', async () => {
    const f = fixture(false, true, '口算100题_2026-10-09.pdf');
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    const second = path.join(path.dirname(f.source), '口算练习题_100道.pdf');
    fs.writeFileSync(second, '%PDF-existing-second');
    const stat = fs.statSync(second);
    f.db.prepare("INSERT INTO library_local_artifacts VALUES('local2',?,?,?,1,'pdf',?,'available')")
      .run(second, path.basename(second), `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}`, stat.size);
    f.db.prepare("INSERT INTO library_artifact_sessions VALUES('local2','s','m1','referenced')").run();
    // Existing unrelated references before the target sort keys must not consume the exact-delivery lookup page.
    for (let index = 0; index < 70; index++) {
      const id = `aaa${index}`;
      f.db.prepare("INSERT INTO library_local_artifacts VALUES(?,?,?,?,1,'pdf',1,'available')")
        .run(id, path.join(path.dirname(f.source), `${id}.pdf`), `${id}.pdf`, 'unread');
      f.db.prepare("INSERT INTO library_artifact_sessions VALUES(?,'s','m1','referenced')").run(id);
    }
    await f.tick(); await f.prepareDelivery();
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content=? WHERE id='m1'")
        .run(`Both files exist — sending them now:\n\nMEDIA:${f.source}\nMEDIA:${second}\n\n两个口算PDF。`);
    });
    f.store.updateRun('s', 'succeeded');
    await f.tick(); await f.tick();
    expect(f.uploads.size).toBe(2);
    expect([...f.bytes.values()].map(value => value.toString()).sort()).toEqual(['%PDF-existing-second', 'first'].sort());
    expect(f.jobs()).toHaveLength(2); expect(f.jobs().every(job => job.queue.length === 0 && job.latest)).toBe(true);
    const records = f.store.snapshot('s').records;
    const message = records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === 'm1');
    const ready = (message?.payload.message.blocks || []).filter((block: any) => block.type === 'artifact' && block.availability === 'ready');
    expect(ready.map((block: any) => block.name).sort()).toEqual([path.basename(f.source), path.basename(second)].sort());
    expect(f.db.prepare("SELECT relation_kind FROM library_artifact_sessions WHERE artifact_id IN ('local','local2')").all())
      .toEqual([{ relation_kind: 'referenced' }, { relation_kind: 'referenced' }]);
    expect(f.references).toHaveLength(0); // A current delivery is not a fabricated historical terminal snapshot.
    const revision = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const live = projectLiveMessage(f.db, { database: '', localId: 's', sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc', owner, objectId: 'm1', revision: String(revision.revision), environment: 'https://example.invalid' });
    expect(live?.payload.blocks.filter((block: any) => block.type === 'artifact' && block.availability === 'ready')).toHaveLength(2);
  });

  it('uploads an unchanged Word document declared after a sentence and replaces desktop-only cards with ready references', async () => {
    const f = fixture(false, true, '工作简报.docx');
    const document = Buffer.from(zipSync({
      '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>工作简报</w:t></w:r></w:p></w:body></w:document>'),
    }));
    fs.writeFileSync(f.source, document);
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    await f.tick(); await f.prepareDelivery();
    const before = f.store.snapshot('s').records.find(row => row.payload.message?.messageId === 'm1')!.payload.message;
    expect(before.blocks).toContainEqual(expect.objectContaining({ name: '工作简报.docx', availability: 'desktop_only' }));
    expect(f.uploads.size).toBe(0);
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content=? WHERE id='m1'")
        .run(`文件在下面，点开就能下载，然后在手机上用 WPS 或 Word 打开。 MEDIA:${f.source}`);
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2);
    f.store.updateRun('s', 'succeeded'); clock.mockRestore();
    await f.tick(); await f.tick();
    expect(f.uploads.size).toBe(1);
    expect(f.bytes.get('asset1')).toEqual(document);
    expect(f.calls.map(call => call.pathname)).toEqual(expect.arrayContaining([
      '/artifacts/remote/versions', '/artifact-uploads/asset1/parts/1', '/artifact-uploads/asset1/complete', '/artifacts/remote/versions/1/publish',
    ]));
    const message = f.store.snapshot('s').records.find(row => row.payload.message?.messageId === 'm1')!.payload.message;
    const revision = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const live = projectLiveMessage(f.db, { database: '', localId: 's', sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc', owner, objectId: 'm1', revision: String(revision.revision), environment: 'https://example.invalid' });
    for (const blocks of [message.blocks, live?.payload.blocks]) expect(blocks.filter((block: any) => block.type === 'artifact')).toEqual([
      expect.objectContaining({ name: '工作简报.docx', availability: 'ready', assetId: 'asset1', assetVersion: '1', artifactVersion: '1', referenceMode: 'latest',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    ]);
    expect(f.references).toHaveLength(0);
  });

  it('bounds a session artifact discovery and excludes oversized provenance metadata', async () => {
    const oversized = fixture();
    oversized.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='m1'").run(JSON.stringify({ remoteRunId: 'run1', padding: 'x'.repeat(32768) }));
    await oversized.tickUnacknowledged(); expect(oversized.store.isTaskAdmitted('s')).toBe(true); expect(oversized.jobs()).toHaveLength(0);
    const f = fixture(); await f.tick();
    const original = f.db.prepare("SELECT * FROM library_local_artifacts WHERE id='local'").get() as any;
    for (let index = 0; index < 80; index++) {
      const id = `file${String(index).padStart(3, '0')}`;
      f.db.prepare("INSERT INTO library_local_artifacts VALUES(?,?,?,?,1,'md',5,'available')")
        .run(id, original.file_path, original.file_name, original.file_identity);
      f.db.prepare("INSERT INTO library_artifact_sessions VALUES(?,'s','m1','created')").run(id);
    }
    await f.tickUnacknowledged(); expect(f.jobs()).toHaveLength(policy.limits.maxTaskArtifactCount + 1);
    expect(f.jobs().every(job => job.messageId === 'm1')).toBe(true);
  });
  it.each(['row-size', 'row-count', 'archive-size'])('preserves unknown cache references when cleanup exceeds its %s budget while verified uploads continue', async budget => {
    const f = fixture();
    const directory = remoteFileCacheDirectory(f.cache, owner); fs.mkdirSync(directory, { recursive: true });
    const retained = path.join(directory, randomUUID()); fs.writeFileSync(retained, 'old retained evidence');
    const old = new Date(Date.now() - 2 * 86_400_000); fs.utimesSync(retained, old, old);
    if (budget === 'archive-size') {
      f.db.exec('CREATE TABLE IF NOT EXISTS remote_sync_target_archives(target_id TEXT,table_name TEXT,row_key INTEGER,row_json TEXT)');
      f.db.prepare('INSERT INTO remote_sync_target_archives VALUES(?,?,?,?)').run('archived', 'remote_state', 1,
        JSON.stringify({ value: JSON.stringify({ path: retained, padding: 'x'.repeat(256 * 1024) }) }));
    } else {
      const count = budget === 'row-count' ? 1025 : 1;
      for (let index = 0; index < count; index++) f.store.put(`desktopInputRun:budget-${index}`, {
        owner, attachments: [{ snapshot: { path: retained } }], padding: budget === 'row-size' ? 'x'.repeat(256 * 1024) : '',
      });
    }
    await f.tick();
    expect(fs.readFileSync(retained, 'utf8')).toBe('old retained evidence');
    expect(f.health().degraded).toBe(false);
    f.store.updateRun('s', 'succeeded'); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(fs.existsSync(retained)).toBe(true);
    await f.tick(); expect(f.health()).toEqual({ degraded: false, pending: 0 });
  });
  it('intersects server types and limits with local deny-by-default rules', () => {
    expect(remoteFileRule(policy, 'report.md', '5242880', true)).toBeNull();
    expect(remoteFileRule(policy, 'report.md', '5242881', true)).toBe(RemoteFileReason.Size);
    expect(remoteFileRule(policy, 'index.html', '5242880', true)).toBeNull();
    expect(remoteFileRule(policy, 'index.HTM', '5242881', true)).toBe(RemoteFileReason.Size);
    expect(remoteFileRule(policy, 'index.htm', '1', false)).toBe(RemoteFileReason.Type);
    const oldPolicy = { ...policy, types: policy.types.filter(type => type.category !== 'html') };
    expect(remoteFileRule(oldPolicy, 'index.html', '1', true)).toBe(RemoteFileReason.Type);
    expect(remoteFileRule(policy, 'archive.zip', '1', false)).toBe(RemoteFileReason.Type);
    expect(remoteFileRule(policy, 'video.mp4', '1', true)).toBe(RemoteFileReason.Type);
  });
  it('admits a negotiated original at 100 MiB with an older server advertising 200 MiB', () => {
    const extended: RemoteFilePolicy = { ...policy, artifactPreview: { version: '1',
      types: [{ previewKind: 'video', extensions: ['mp4'], maxFileBytes: '209715200' }] } };
    expect(remoteFileRule(extended, 'movie.mp4', '104857600', true)).toBeNull();
    expect(remoteFileRule(extended, 'movie.mp4', '104857601', true)).toBe(RemoteFileReason.Size);
  });
  it('uses the immutable image bytes passed to the engine instead of a later mutable file version', async () => {
    const root = folder(), source = path.join(root, 'input.txt'); fs.writeFileSync(source, 'original');
    const input = await captureDesktopInput({ text: 'read', attachments: [] }, [{ name: 'input.png', mimeType: 'image/png', base64Data: Buffer.from('original').toString('base64') }],
      { owner, cacheRoot: path.join(root, 'cache'), captureSnapshot: true, fallbackText: 'read', current: () => true, access: () => ({ assertAllowed: () => undefined }) });
    fs.writeFileSync(source, 'modified');
    expect(fs.readFileSync(input!.attachments[0].snapshot!.path, 'utf8')).toBe('original');
  });
  it('captures and verifies a video above the former 50 MiB worker ceiling only under output negotiation', async () => {
    const size = 50 * 1024 * 1024 + 1;
    const mediaPolicy: RemoteFilePolicy = { ...policy, artifactPreview: { version: '1',
      types: [{ previewKind: 'video', extensions: ['mp4'], maxFileBytes: String(size) }] } };
    expect(remoteFileRule(policy, 'movie.mp4', String(size), true)).toBe(RemoteFileReason.Type);
    expect(remoteFileRule(mediaPolicy, 'movie.mp4', String(size), false)).toBe(RemoteFileReason.Type);
    expect(remoteFileRule(mediaPolicy, 'movie.mp4', String(size + 1), true)).toBe(RemoteFileReason.Size);
    expect(remoteFileRule(mediaPolicy, 'movie.mp4', String(size), true)).toBeNull();
    const directory = folder(), source = path.join(directory, 'movie.mp4');
    fs.writeFileSync(source, 'size fixture'); fs.truncateSync(source, size);
    const snapshot = await captureRemoteFileSnapshot(source, path.join(directory, 'cache'), owner, size, () => {});
    expect(snapshot.sizeBytes).toBe(String(size));
    expect(await verifyRemoteFileSnapshot(snapshot, () => true)).toBe(snapshot.sha256);
  });

  it('rejects symlinks, per-file excess, and account-cache overflow before upload', async () => {
    const root = folder(), source = path.join(root, 'a.md'), cache = path.join(root, 'cache'); fs.writeFileSync(source, 'value');
    const link = path.join(root, 'link'); fs.symlinkSync(source, link);
    await expect(captureRemoteFileSnapshot(link, cache, owner, 10, () => undefined)).rejects.toThrow(RemoteFileReason.Source);
    await expect(captureRemoteFileSnapshot(source, cache, owner, 4, () => undefined)).rejects.toThrow(RemoteFileReason.Size);
    const bucket = remoteFileCacheDirectory(cache, owner); fs.mkdirSync(bucket, { recursive: true });
    const full = fs.openSync(path.join(bucket, 'full'), 'w'); fs.ftruncateSync(full, 200 * 1024 * 1024); fs.closeSync(full);
    await expect(captureRemoteFileSnapshot(source, cache, owner, 10, () => undefined)).rejects.toThrow(RemoteFileReason.Final);
  });
  it('bounds total private snapshots across accounts without deleting source files', async () => {
    const root = folder(), cache = path.join(root, 'cache'), source = path.join(root, 'a.md'); fs.writeFileSync(source, 'value');
    for (let index = 0; index < 6; index++) {
      const bucket = remoteFileCacheDirectory(cache, { userId: `previous-${index}`, scopeKey: 'personal' }); fs.mkdirSync(bucket, { recursive: true });
      const descriptor = fs.openSync(path.join(bucket, 'full'), 'w');
      fs.ftruncateSync(descriptor, 180 * 1024 * 1024); fs.closeSync(descriptor);
    }
    await expect(captureRemoteFileSnapshot(source, cache, owner, 10, () => undefined)).rejects.toThrow(RemoteFileReason.Final);
    expect(fs.readFileSync(source, 'utf8')).toBe('value');
  });
  it('detects snapshot corruption even when size stays unchanged', async () => {
    const root = folder(), source = path.join(root, 'a.md'); fs.writeFileSync(source, 'first');
    const copy = await captureRemoteFileSnapshot(source, path.join(root, 'cache'), owner, 10, () => undefined); fs.writeFileSync(copy.path, 'other');
    await expect(verifyRemoteFileSnapshot(copy, () => true)).rejects.toThrow(RemoteFileReason.Source);
  });
  it('counts cached snapshots across spaces of the same account', async () => {
    const root = folder(), cache = path.join(root, 'cache'), source = path.join(root, 'a.md'); fs.writeFileSync(source, 'value');
    const bucket = remoteFileCacheDirectory(cache, { ...owner, scopeKey: 'team:2' }); fs.mkdirSync(bucket, { recursive: true });
    const descriptor = fs.openSync(path.join(bucket, 'full'), 'w'); fs.ftruncateSync(descriptor, 200 * 1024 * 1024); fs.closeSync(descriptor);
    await expect(captureRemoteFileSnapshot(source, cache, owner, 10, () => undefined)).rejects.toThrow(RemoteFileReason.Final);
  });
});
describe('artifact sync durable boundaries and protocol', () => {
  it.each([false, true])('publishes an exec-delivered Markdown reference through the existing HTTP protocol (relative=%s)', async relative => {
    const f = fixture(false, true);
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    await f.tick();
    await f.prepareDelivery();
    fs.writeFileSync(f.source, '100 new arithmetic problems');
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content=?,sequence=3 WHERE id='m1'").run(`Delivered [report](${relative ? './report.md' : f.source})`);
      f.db.prepare("INSERT INTO cowork_messages VALUES('tool','s','tool_use','',?,1,1)").run(JSON.stringify({ remoteRunId: 'run1', toolName: 'exec', toolUseId: 't' }));
      f.db.prepare("INSERT INTO cowork_messages VALUES('result','s','tool_result','',?,1,2)").run(JSON.stringify({ remoteRunId: 'run1', toolUseId: 't', isFinal: true, toolResultDetails: { exitCode: 0 } }));
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2);
    f.store.updateRun('s', 'succeeded'); clock.mockRestore();
    await f.tick(); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('100 new arithmetic problems');
    expect(f.references).toHaveLength(0);
    expect(f.jobs()[0].reason).toBeUndefined();
    expect(f.jobs()[0].references.m1).toMatchObject({ pinned: false, latest: { artifactVersion: '1' } });
    const message = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === 'm1');
    expect(message?.payload.message.blocks.at(-1)).toMatchObject({ availability: 'ready', referenceMode: 'latest' });
  });
  it.each([
    { pinned: true, related: true, current: 'report.docx', snapshot: 'make_docx.js', visible: false },
    { pinned: true, related: true, current: 'make_docx.js', snapshot: 'report.docx', visible: true },
    { pinned: true, related: false, current: 'report.docx', snapshot: 'make_docx.js', visible: true },
    { pinned: false, related: true, current: 'make_docx.js', snapshot: undefined, visible: false },
    { pinned: false, related: false, current: 'make_docx.js', snapshot: undefined, visible: true },
  ])('does not revive hidden versions or suppress unrelated fallback ($pinned/$related/$current)', async sample => {
    const f = fixture(false);
    await f.tick();
    const entry = f.store.entries<any>('fileOutput:')[0], targetMessage = sample.related ? 'm1' : 'other';
    const job = { ...entry.value, ...(sample.pinned ? { artifactId: 'remote' } : {}), name: sample.current, messageId: targetMessage,
      reason: RemoteFileReason.Type, references: sample.pinned ? { [targetMessage]: { pinned: true, latest: {
        artifactVersion: '1', assetId: 'asset1', assetVersion: '1', fileName: sample.snapshot,
        mimeType: 'application/octet-stream', sizeBytes: '5', sha256: 'a'.repeat(64),
      } } } : {} };
    const original = structuredClone(job);
    f.store.transaction(() => {
      f.store.put(entry.key, job);
      f.db.exec("UPDATE library_local_artifacts SET file_name='report.docx',extension='docx' WHERE id='local'");
      f.store.markFilesDirty('s');
    });
    const history = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === 'm1');
    const revision = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const live = projectLiveMessage(f.db, { database: '', localId: 's', sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc', owner, objectId: 'm1', revision: String(revision.revision), environment: 'https://example.invalid' });
    for (const blocks of [history?.payload.message.blocks, live?.payload.blocks]) {
      expect(blocks).not.toContain(null);
      const cards = blocks.filter((block: any) => block.type === 'artifact');
      expect(cards).toHaveLength(sample.visible ? 1 : 0);
      if (sample.visible) expect(cards[0]).toMatchObject({ name: 'report.docx', availability: sample.related ? 'ready' : 'desktop_only' });
    }
    expect(f.store.get(entry.key)).toEqual(original);
  });
  it('omits code output cards from live library fallback while preserving user-selected code attachments', async () => {
    const f = fixture(false, false, 'make_docx.js');
    await f.tick();
    f.store.updateRun('s', 'succeeded'); f.store.remove('fileTerminalBoundary:s:run1'); await f.tick();
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Final); expect(f.uploads.size).toBe(0);
    expect(f.health()).toEqual({ degraded: false, pending: 0 });
    f.store.transaction(() => {
      f.db.prepare("INSERT INTO library_local_artifacts VALUES ('document',?,'工作简报.docx','identity',1,'docx',42,'available')")
        .run(path.join(path.dirname(f.source), '工作简报.docx'));
      f.db.exec("INSERT INTO library_artifact_sessions VALUES ('document','s','m1','created')");
      f.db.prepare("INSERT INTO cowork_messages VALUES('input','s','user','Analyze',?,1,2)").run(JSON.stringify({ remoteRunId: 'run1' }));
    });
    f.store.put('desktopInputRun:run1', { owner, text: 'Analyze', attachments: [{ path: f.source,
      fileName: 'make_docx.js', mimeType: 'text/javascript', sizeBytes: '5', intent: 'file' }] });
    const project = (objectId: string) => {
      const revision = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id=?").get(objectId) as { revision: number };
      return projectLiveMessage(f.db, { database: '', localId: 's', sessionId: f.store.sync('s')!.session_id,
        deviceId: 'pc', owner, objectId, revision: String(revision.revision), environment: 'https://example.invalid' });
    };
    expect(project('m1')?.payload.blocks.filter((block: any) => block.type === 'artifact')).toEqual([
      expect.objectContaining({ artifactId: 'document', name: '工作简报.docx', availability: 'desktop_only' }),
    ]);
    expect(project('input')?.payload.blocks).toContainEqual(expect.objectContaining({ name: 'make_docx.js', availability: 'desktop_only' }));
  });
  it('publishes a newly delivered website directory with only its embedded resources', async () => {
    const f = fixture(false, true);
    f.hook(route => route.startsWith('/file-policy') ? ok({ ...policy, features: { ...policy.features, htmlPreviewBundle: true } }) : undefined);
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    await f.tick();
    // Capture the baseline ahead of Linux CLOCK_REALTIME_COARSE file birthtimes so a
    // website directory created immediately afterward never falls behind scannedAt.
    const beforeDelivery = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 50);
    try { await f.prepareDelivery(); } finally { beforeDelivery.mockRestore(); }
    const site = path.join(path.dirname(f.source), 'resume-site'), entry = path.join(site, 'index.html');
    fs.mkdirSync(path.join(site, 'assets'), { recursive: true });
    const html = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="assets/theme.css"><button id="open" onclick="document.title=\'已展开\'">展开</button><img src="assets/logo.png"><script src="assets/chart.js"></script>';
    fs.writeFileSync(entry, html);
    fs.writeFileSync(path.join(site, 'assets/theme.css'), 'button{color:rgb(12, 34, 56)}');
    fs.writeFileSync(path.join(site, 'assets/chart.js'), "document.title='周报';");
    fs.writeFileSync(path.join(site, 'assets/logo.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC', 'base64'));
    fs.writeFileSync(path.join(site, 'private.json'), '{}');
    f.store.transaction(() => {
      f.db.prepare("UPDATE library_local_artifacts SET file_name='index.html', file_path=?").run(entry);
      f.db.prepare("UPDATE cowork_messages SET content=?,sequence=3 WHERE id='m1'").run(`[网站](${site})`);
      f.db.prepare("INSERT INTO cowork_messages VALUES('tool','s','tool_use','',?,1,1)").run(JSON.stringify({ remoteRunId: 'run1', toolName: 'exec', toolUseId: 't' }));
      f.db.prepare("INSERT INTO cowork_messages VALUES('result','s','tool_result','',?,1,2)").run(JSON.stringify({ remoteRunId: 'run1', toolUseId: 't', isFinal: true, toolResultDetails: { exitCode: 0 } }));
    });
    const entryStat = fs.statSync(entry);
    const finishAt = Math.max(Date.now(), Math.ceil(entryStat.mtimeMs), Math.ceil(entryStat.ctimeMs), Math.ceil(entryStat.birthtimeMs)) + 5;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(finishAt);
    try { f.store.updateRun('s', 'succeeded'); } finally { clock.mockRestore(); }
    await f.tick(); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe(html);
    const bundle = f.bytes.get('asset1-preview')!;
    const files = unzipSync(bundle);
    expect(Object.keys(files).sort()).toEqual(['assets/chart.js', 'assets/logo.png', 'assets/theme.css', 'index.html']);
    expect(Buffer.from(files['index.html']).toString()).toBe(html);
    expect(f.uploads.get('asset1').previewBundle.sha256).toBe(createHash('sha256').update(bundle).digest('hex'));
    expect(f.uploads.get('asset1').published).toBe(true);

    f.nextRun(2, 'second delivery');
    await f.prepareDelivery();
    fs.writeFileSync(path.join(site, 'assets/theme.css'), 'button{color:green}');
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content=?,sequence=4 WHERE id='m2'").run(`MEDIA:${entry}`);
    });
    const secondFinish = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2);
    f.store.updateRun('s', 'succeeded'); secondFinish.mockRestore();
    await f.tick(); await f.tick(); await f.tick();
    expect(f.bytes.get('asset2')?.toString()).toBe(html);
    expect(f.uploads.get('asset2').previewBundle.sha256).not.toBe(f.uploads.get('asset1').previewBundle.sha256);
    expect(f.uploads.get('asset2').published).toBe(true);

  });
  it.each([
    { fileName: 'make_docx.js', bytes: Buffer.from('console.log("document generated");'), mimeType: 'text/plain', image: false },
    { fileName: 'result.json', bytes: Buffer.from('{"answer":42}'), mimeType: 'application/json', image: false },
    { fileName: 'page.html', bytes: Buffer.from('<!doctype html><title>Report</title>'), mimeType: 'text/html', image: false },
    { fileName: 'linked-style.html', bytes: Buffer.from('<link rel="stylesheet" href="linked.css">'), mimeType: 'text/html', image: false },
    { fileName: 'missing-style.html', bytes: Buffer.from('<link rel="stylesheet" href="missing.css">'), mimeType: 'text/html', image: false },
    { fileName: 'page.HTM', bytes: Buffer.from('<p>Result</p>'), mimeType: 'text/html', image: false },
    { fileName: 'result.yaml', bytes: Buffer.from('answer: 42\n'), mimeType: 'text/plain', image: false },
    { fileName: 'result.png', bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=', 'base64'), mimeType: 'image/png', image: true },
  ])('publishes $fileName as a ready version without reading a remote URL', async sample => {
    const f = fixture(false, true, sample.fileName);
    if (['missing-style.html', 'linked-style.html'].includes(sample.fileName)) f.hook(route => route.startsWith('/file-policy') ? ok({ ...policy, features: { ...policy.features, htmlPreviewBundle: true } }) : undefined);
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    await f.tick(); await f.prepareDelivery();
    fs.writeFileSync(f.source, sample.bytes);
    if (sample.fileName === 'linked-style.html') {
      const css = path.join(path.dirname(f.source), 'theme.css');
      fs.writeFileSync(css, 'body{color:green}');
      fs.linkSync(css, path.join(path.dirname(f.source), 'linked.css'));
    }
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content=?,sequence=3 WHERE id='m1'")
        .run(`Delivered ${sample.image ? '!' : ''}[result](${f.source})`);
      f.db.prepare("INSERT INTO cowork_messages VALUES('tool','s','tool_use','',?,1,1)")
        .run(JSON.stringify({ remoteRunId: 'run1', toolName: 'exec', toolUseId: 't' }));
      f.db.prepare("INSERT INTO cowork_messages VALUES('result','s','tool_result','',?,1,2)")
        .run(JSON.stringify({ remoteRunId: 'run1', toolUseId: 't', isFinal: true, toolResultDetails: { exitCode: 0 } }));
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2);
    f.store.updateRun('s', 'succeeded'); clock.mockRestore();
    await f.tick(); await f.tick();
    expect(f.bytes.get('asset1')).toEqual(sample.bytes);
    if (sample.fileName === 'linked-style.html') expect(f.uploads.get('asset1').previewBundle).toBeUndefined();
    expect(f.calls.find(call => call.pathname === '/artifacts/remote/versions')?.body).toMatchObject({ mimeType: sample.mimeType });
    const message = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === 'm1');
    const cards = message?.payload.message.blocks.filter((block: any) => block.type === 'artifact');
    const expectedCards = sample.image || sample.mimeType === 'text/html'
      ? [expect.objectContaining({ name: sample.fileName, availability: 'ready', referenceMode: 'latest', artifactVersion: '1', mimeType: sample.mimeType })]
      : [];
    expect(cards).toEqual(expectedCards);
    const revision = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const live = projectLiveMessage(f.db, { database: '', localId: 's', sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc', owner, objectId: 'm1', revision: String(revision.revision), environment: 'https://example.invalid' });
    expect(live?.payload.blocks.filter((block: any) => block.type === 'artifact')).toEqual(expectedCards);
    expect(f.jobs()[0].latest).toMatchObject({ assetId: 'asset1', mimeType: sample.mimeType });
    expect(JSON.stringify(f.calls)).not.toContain(f.source);
  });
  it('binds identical current bytes to a new message without fabricating terminal history', async () => {
    const f = fixture(false); await f.tick(); f.store.updateRun('s', 'succeeded'); await f.tick();
    f.nextRun(2, 'first'); await f.tick(); f.store.updateRun('s', 'succeeded'); await f.tick();
    expect(f.uploads.size).toBe(1);
    expect(f.jobs()[0].references.m2).toMatchObject({ runId: 'run2', pinned: false, latest: { artifactVersion: '1' } });
    expect(f.references).toHaveLength(0);
  });
  it('publishes a generated file despite stale history ACK and advances its live message revision', async () => {
    const f = fixture(); await f.tick(); f.store.setIndependentControlReady(() => true); f.store.setTaskProjectionEligibility(() => false);
    f.db.prepare("UPDATE remote_sync SET source_seq=100,ack_seq=0,needs_snapshot=1 WHERE local_id='s'").run();
    const revision = (): number => (f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number }).revision;
    const before = revision(); f.store.updateRun('s','succeeded'); await f.tickUnacknowledged();
    expect(f.bytes.get('asset1')?.toString()).toBe('first'); expect(revision()).toBeGreaterThan(before);
    expect(f.store.sync('s')).toMatchObject({ source_seq: 100,ack_seq: 0,needs_snapshot: 1 });
    const live = projectLiveMessage(f.db,{ database: f.db.name,localId: 's',sessionId: f.store.controlBinding('s')!.session_id,
      deviceId: 'pc',owner,objectId: 'm1',revision: String(revision()),environment: 'https://example.invalid' });
    expect(live?.payload.blocks.some((block: any) => block.type === 'artifact' && block.availability === 'ready')).toBe(true);
  });
  it('active control commits skip optional producer file work and keep the next run usable', async () => {
    const f = fixture(); await f.tick(); f.store.setIndependentControlReady(() => true);
    const before = f.jobs()[0].queue.length;
    const copy = vi.spyOn(fs,'copyFileSync').mockImplementation(() => { throw new Error('optional producer IO unavailable'); });
    expect(() => f.store.updateRun('s','succeeded')).not.toThrow();
    expect(copy).not.toHaveBeenCalled(); expect(f.jobs()[0].queue).toHaveLength(before);
    expect(() => f.nextRun(2,'next turn remains usable')).not.toThrow();
    expect(f.store.run('s')?.runId).toBe('run2'); expect(f.references).toHaveLength(0);
  });
  it('does not pin a mutable file as the past terminal version or delay starting the next run', async () => {
    const f = fixture(false); await f.tick(); f.store.updateRun('s', 'succeeded');
    expect(f.jobs()[0].queue).toHaveLength(0);
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Final);
    await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(f.references).toHaveLength(0);
    expect(f.jobs()[0].references.m1.pinned).toBe(false);
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Final);
    await f.tick(); expect(f.health()).toEqual({ degraded: false, pending: 0 });
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Final);
  });
  it('retains the file warning when the same message has a readable old version but its changed source cannot be captured', async () => {
    const f = fixture(false), now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now); await f.tick();
    vi.mocked(Date.now).mockReturnValue(now + 2100); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(f.jobs()[0].queue).toHaveLength(0); expect(f.jobs()[0].dirtyAt).toBeUndefined();
    const published = structuredClone(f.jobs()[0].references.m1);

    // Replacing the source invalidates its recorded identity; the old remote receipt remains valid only for v1.
    fs.renameSync(f.source, `${f.source}.old`); fs.writeFileSync(f.source, 'second version');
    vi.mocked(Date.now).mockReturnValue(now + 2200); f.store.updateRun('s', 'succeeded'); await f.tick();
    const job = f.jobs()[0];
    expect(job.reason).toBe(RemoteFileReason.Final); expect(job.dirtyAt).toBe(now + 2200);
    expect(job.queue).toHaveLength(0); expect(job.references.m1).toEqual(published);
    expect(f.uploads.size).toBe(1); expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(f.health()).toEqual({ degraded: true, pending: 0 });
  });
  it('never attributes the next run bytes to an uncaptured older run', async () => {
    const f = fixture(false); await f.tick(); f.store.updateRun('s', 'succeeded');
    f.nextRun(2, 'second'); await f.tick();
    expect(f.references).toHaveLength(0);
    expect(f.jobs()[0].queue.some((item: { runId: string }) => item.runId === 'run1')).toBe(false);
  });

  it('publishes producer-sealed final bytes, pins the actual run, and projects no local path', async () => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded'); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first'); expect(f.references).toMatchObject([{ runId: 'run1', messageId: 'm1', kind: 'terminal', artifactVersion: '1' }]);
    const record = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert')!;
    expect(record.payload.message.blocks.at(-1)).toMatchObject({ artifactId: 'remote', availability: 'ready', artifactVersion: '1', referenceMode: 'pinned' });
    expect(JSON.stringify(f.calls)).not.toContain(f.source); expect(f.jobs()[0].queue).toHaveLength(0);
  });
  it('uploads exact immutable artifact bytes without manually setting Content-Length', async () => {
    const f = fixture(), original = Buffer.alloc(9327, ' '); Buffer.from('# 成语表格\n').copy(original);
    fs.writeFileSync(f.source, original);
    await f.tick(); f.store.updateRun('s', 'succeeded');
    fs.writeFileSync(f.source, 'later edits must not replace the captured content');
    await f.tick();
    expect(f.bytes.get('asset1')).toEqual(original);
    expect(f.uploads.get('asset1')).toMatchObject({ sizeBytes: '9327', sha256: createHash('sha256').update(original).digest('hex'), publicationStatus: 'published' });
    expect(f.calls.filter(call => call.pathname === '/artifact-uploads/asset1/parts/1')).toHaveLength(1);
    expect(f.references[0]).toMatchObject({ runId: 'run1', kind: 'terminal', artifactVersion: '1' });
  });
  it('does not let an unrelated corrupt artifact poison this task projection or upload', async () => {
    const f = fixture(); await f.tick();
    const key = f.store.entries('fileOutput:')[0].key.replace(/:s:local$/u, ':other:broken');
    f.db.prepare('INSERT INTO remote_state VALUES (?,?)').run(key, '{broken');
    f.store.updateRun('s', 'succeeded'); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(f.db.prepare('SELECT value FROM remote_state WHERE key=?').get(key)).toEqual({ value: '{broken' });
    expect(f.db.prepare('SELECT value FROM remote_corrupt_state WHERE key=?').get(key)).toEqual({ value: '{broken' });
  });
  it('uploads multipart artifacts continuously in one cycle and resumes interrupted publications after restart', async () => {
    const continuous = fixture(true, false, 'report.md', 2);
    await continuous.tick(); continuous.store.updateRun('s', 'succeeded'); await continuous.tick();
    expect(continuous.calls.filter(call => call.pathname.includes('/parts/')).map(call => call.pathname)).toEqual([
      '/artifact-uploads/asset1/parts/1', '/artifact-uploads/asset1/parts/2', '/artifact-uploads/asset1/parts/3',
    ]);
    expect(continuous.calls.some(call => call.pathname.endsWith('/complete'))).toBe(true);
    expect(continuous.bytes.get('asset1')?.toString()).toBe('first');
    expect(continuous.jobs()[0].queue).toHaveLength(0);

    const f = fixture(true, false, 'report.md', 2);
    let failed = false;
    f.hook(pathname => { if (pathname === '/artifact-uploads/asset1/parts/2' && !failed) { failed = true; throw new Error('offline'); } });
    await f.tick(); f.store.updateRun('s', 'succeeded'); await f.tick();
    const original = f.jobs()[0].queue[0];
    expect(f.calls.filter(call => call.pathname.includes('/parts/')).map(call => call.pathname)).toEqual([
      '/artifact-uploads/asset1/parts/1', '/artifact-uploads/asset1/parts/2',
    ]);
    expect(f.calls.some(call => call.pathname.endsWith('/complete'))).toBe(false);
    f.hook(); f.reconnect();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    await f.tick();
    expect(f.calls.filter(call => call.pathname.includes('/parts/')).map(call => call.pathname)).toEqual([
      '/artifact-uploads/asset1/parts/1', '/artifact-uploads/asset1/parts/2', '/artifact-uploads/asset1/parts/2', '/artifact-uploads/asset1/parts/3',
    ]);
    expect(f.references[0].requestId).toBe(original.publicationId);
    expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(f.jobs()[0].queue).toHaveLength(0);
    expect(f.uploads.size).toBe(1);
  });
  it('keeps two final snapshots in capture order while the later run overwrites the source', async () => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded'); f.nextRun(2, 'second'); f.store.updateRun('s', 'succeeded');
    expect(f.jobs()[0].queue).toHaveLength(2); await f.tick(); await f.tick();
    expect([...f.bytes.values()].map(value => value.toString())).toEqual(['first', 'second']);
    expect(f.references.map(item => item.runId)).toEqual(['run1', 'run2']);
  });
  it('does not lose a terminal snapshot captured while another upload is awaiting a response', async () => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded'); let queued = false;
    f.hook(pathname => { if (pathname.includes('/parts/') && !queued) { queued = true; f.nextRun(2, 'second'); f.store.updateRun('s', 'succeeded'); } });
    await f.tick(); f.hook(); expect(f.jobs()[0].queue).toHaveLength(1); await f.tick();
    expect(f.references.map(item => item.runId)).toEqual(['run1', 'run2']);
  });
  it('resumes the same publication on a new connection after a lost complete response', async () => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded'); let failed = false;
    f.hook(pathname => { if (pathname.endsWith('/complete') && !failed) { failed = true; throw new Error('offline'); } });
    await f.tick(); const request = f.calls.find(item => item.pathname === '/artifacts/remote/versions')!.body;
    expect(f.health()).toEqual({ degraded: true, pending: 1 });
    f.hook(); f.reconnect(); vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000); await f.tick();
    expect(f.calls.some(item => item.pathname === '/artifact-uploads/asset1/resume')).toBe(true);
    expect(f.uploads.size).toBe(1); expect(f.references[0].requestId).toBe(request.publicationId);
    await f.tick(); expect(f.health()).toEqual({ degraded: false, pending: 0 });
  });
  it('pins unchanged final content for a new run without allocating another content asset', async () => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded'); await f.tick();
    f.nextRun(2, 'first'); f.store.updateRun('s', 'succeeded'); await f.tick();
    expect(f.uploads.size).toBe(1); expect(f.references.map(item => [item.runId, item.artifactVersion])).toEqual([['run1', '1'], ['run2', '1']]);
  });
  it('resumes an old-generation idempotent CREATE when the original allocation response was lost', async () => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded'); f.loseVersionReceipt(); await f.tick();
    expect(f.jobs()[0].queue[0].assetId).toBeUndefined(); expect(f.uploads.size).toBe(1);
    f.reconnect(); vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000); await f.tick();
    const resume = f.calls.findIndex(item => item.pathname === '/artifact-uploads/asset1/resume');
    const part = f.calls.findIndex(item => item.pathname.includes('/parts/'));
    expect(resume).toBeGreaterThan(-1); expect(part).toBeGreaterThan(resume);
    expect(f.uploads.size).toBe(1); expect(f.references[0]).toMatchObject({ runId: 'run1', artifactVersion: '1' });
  });
  it.each([false, true])('replaces a confirmed expired upload using the original snapshot and CAS (lost CREATE receipt: %s)', async lostReceipt => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded');
    if (lostReceipt) f.loseVersionReceipt(); else f.hook(pathname => { if (pathname.endsWith('/complete')) throw new Error('offline'); });
    await f.tick(); const original = f.jobs()[0].queue[0]; f.hook(); f.expireUpload(); f.reconnect();
    // A later task may change the source; only the already captured run1 bytes can be recovered.
    f.nextRun(2, 'second'); vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_461_000); await f.tick();
    const requests = f.calls.filter(item => item.pathname === '/artifacts/remote/versions').map(item => item.body);
    expect(new Set(requests.map(item => item.publicationId)).size).toBe(2);
    expect(requests.at(-1)).toMatchObject({ expectedLatestVersion: original.expectedLatestVersion, captureSequence: original.captureSequence,
      messageId: original.messageId, runId: original.runId, sha256: original.snapshot.sha256 });
    expect(f.bytes.get('asset2')?.toString()).toBe('first'); expect(f.references[0]).toMatchObject({ runId: 'run1', artifactVersion: '2' });
    expect(f.jobs()[0].queue).toHaveLength(0); expect(f.jobs()[0].completedPublications).toContain(original.publicationId);
    const oldState = f.calls.findLastIndex(item => item.pathname === '/artifact-uploads/asset1'
      || item.pathname === '/artifacts/remote/versions' && item.body.publicationId === original.publicationId);
    expect(f.calls.slice(oldState + 1).find(item => item.pathname.startsWith('/sessions/'))).toBeDefined();
    expect(f.calls.some(item => item.pathname === '/artifact-uploads/asset1/resume')).toBe(false);
  });
  it.each(['pending', 'missing-pending', 'newer-latest', 'advanced-capture', 'unknown-state', 'unknown-manifest', 'different-receipt', 'published'])(
    'does not replace an expired upload when reconciliation is unsafe: %s', async reason => {
      const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded');
      f.hook(pathname => { if (pathname.endsWith('/complete')) throw new Error('offline'); }); await f.tick();
      const original = f.jobs()[0].queue[0]; f.hook(); f.expireUpload(); f.reconnect();
      if (reason === 'different-receipt') f.uploads.get('asset1').sha256 = '0'.repeat(64);
      if (reason === 'published') f.uploads.get('asset1').published = true;
      let readOldState = false;
      f.hook(pathname => {
        if (pathname === '/artifact-uploads/asset1') {
          if (reason === 'unknown-state') throw new Error('offline');
          readOldState = true;
          // Change only after the initial manifest was read: recovery must fetch a fresh manifest.
          if (reason === 'pending') f.manifestOverride({ pendingArtifactVersion: '1' });
          if (reason === 'missing-pending') f.manifestOverride({ pendingArtifactVersion: undefined });
          if (reason === 'newer-latest') f.manifestOverride({ latestVersion: '9', latest: { artifactVersion: '9', sha256: 'other' } });
          if (reason === 'advanced-capture') f.manifestOverride({ lastCaptureSequence: original.captureSequence });
        }
        if (reason === 'unknown-manifest' && readOldState && pathname.startsWith('/sessions/')) throw new Error('offline');
      });
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_461_000); await f.tick();
      expect(f.uploads.size).toBe(1); expect(f.references).toHaveLength(0);
      expect(f.jobs()[0].queue[0]).toMatchObject({ publicationId: original.publicationId, captureSequence: original.captureSequence,
        expectedLatestVersion: original.expectedLatestVersion, snapshot: original.snapshot });
    });
  it.each(['replaced-cache', 'changed-message-run', 'missing-run', 'account-switch'])(
    'keeps an expired upload blocked when the local snapshot or context changed: %s', async reason => {
      const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded');
      f.hook(pathname => { if (pathname.endsWith('/complete')) throw new Error('offline'); }); await f.tick();
      const original = f.jobs()[0].queue[0]; f.hook(); f.expireUpload(); f.reconnect();
      if (reason === 'replaced-cache') { fs.renameSync(original.snapshot.path, `${original.snapshot.path}.old`); fs.writeFileSync(original.snapshot.path, 'first'); }
      if (reason === 'changed-message-run') f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='m1'").run(JSON.stringify({ remoteRunId: 'run2' }));
      if (reason === 'missing-run') f.store.remove('runHistory:s:run1');
      if (reason === 'account-switch') f.hook(pathname => { if (pathname === '/artifact-uploads/asset1') f.switchOwner(); });
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_461_000); await f.tick();
      expect(f.uploads.size).toBe(1); expect(f.references).toHaveLength(0); expect(f.jobs()[0].queue[0].publicationId).toBe(original.publicationId);
    });
  it('stops the publish chain on account switch and preserves pending snapshots', async () => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded');
    f.hook(pathname => { if (pathname.includes('/parts/')) f.switchOwner(); }); await f.tick();
    expect(f.calls.some(item => item.pathname.endsWith('/publish'))).toBe(false); expect(f.jobs()[0].queue).toHaveLength(1);
  });
  it('does not upload referenced-only files or substitute new bytes for a missed final boundary', async () => {
    const f = fixture(); f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run(); await f.tick();
    expect(f.jobs()).toHaveLength(0); f.store.updateRun('s', 'succeeded'); f.store.remove('fileTerminalBoundary:s:run1');
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='created'").run(); await f.tick();
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Final); expect(f.uploads.size).toBe(0);
    expect(f.health()).toEqual({ degraded: true, pending: 0 });
  });
  it.each(['allowed', 'denied', 'modified', 'next run', 'paused', 'cancelled'] as const)(
    'honors a completion before the first file policy response (%s)', async change => {
      const f = fixture(false, false, 'report.pptx');
      f.hook(route => {
        if (!route.startsWith('/file-policy')) return;
        if (change === 'cancelled') f.store.updateRun('s', 'cancelling');
        f.store.updateRun('s', change === 'cancelled' ? 'cancelled' : 'succeeded');
        f.store.expireApprovals();
        if (change === 'denied') return ok({ ...policy, features: { ...policy.features, artifactPublish: false } });
        if (change === 'modified') {
          const later = Date.parse(f.store.run('s')!.finishedAt!) / 1000 + 5;
          fs.writeFileSync(f.source, 'changed');
          fs.utimesSync(f.source, later, later);
        }
        if (change === 'next run') f.nextRun(2, 'other bytes');
        if (change === 'paused') f.pause();
      });
      await f.tick();
      f.hook();
      await f.tick(); await f.tick();
      expect(f.uploads.size).toBe(change === 'allowed' ? 1 : 0);
      if (change === 'allowed') {
        expect(f.bytes.get('asset1')?.toString()).toBe('first');
        expect(f.jobs()[0].references.m1).toMatchObject({ runId: 'run1', pinned: false });
      } else if (change === 'cancelled') {
        expect(f.store.get('fileTerminalBoundary:s:run1')).toMatchObject({ userStopped: true });
      } else if (change !== 'modified') expect(f.store.get('fileTerminalBoundary:s:run1')).toBeNull();
      expect(f.references).toHaveLength(0);
    },
  );
  it.each(['restored', 'legacy', 'manual', 'wrong device', 'unchanged', 'forbidden', 'other code'] as const)(
    'rechecks only an isolated file capability registration after policy refresh (%s)', async change => {
      const f = fixture(false, false, 'report.pptx');
      let now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      let attempts = 0;
      f.hook(route => {
        if (route !== '/devices/pc/artifacts') return;
        attempts++;
        if (attempts === 1 || change === 'unchanged') return new Response(JSON.stringify({
          code: change === 'other code' ? 47003 : 47017, data: { reason: 'CAPABILITY_UNSUPPORTED' },
        }), { status: change === 'forbidden' ? 403 : 409 });
      });
      await f.tick();
      f.store.updateRun('s', 'succeeded');
      await f.tick(); await f.tick();
      expect(attempts).toBe(1);
      const queued = f.store.entries<any>('fileOutput:')[0];
      expect(queued.value.retry.phase).toBe(RemoteFileRetryPhase.Isolated);
      const id = queued.value.queue[0].publicationId;
      if (change === 'legacy') delete queued.value.queue[0].capabilityRejectedAt;
      if (change === 'manual') queued.value.queue[0].manual = true;
      if (change === 'wrong device') queued.value.deviceId = 'previous-pc';
      f.store.put(queued.key, queued.value);
      for (let i = 0; i < 3; i++) {
        now += 1_000;
        f.reconnect(); await f.tick(); await f.tick();
      }
      const success = change === 'restored' || change === 'legacy' || change === 'manual';
      expect(attempts).toBe(success || change === 'unchanged' ? 2 : 1);
      if (change === 'wrong device') expect(f.jobs()[0].retry.phase).toBe(RemoteFileRetryPhase.Isolated);
      expect(f.uploads.size).toBe(success ? 1 : 0);
      if (success) {
        expect(f.uploads.get('asset1').publicationId).toBe(id);
        expect(f.bytes.get('asset1')?.toString()).toBe('first');
      }
    },
  );
  it('captures a late renderer registration only while the same admitted run remains terminal', async () => {
    const f = fixture(); f.db.prepare("DELETE FROM library_artifact_sessions").run(); await f.tick(); f.store.updateRun('s', 'succeeded');
    f.db.prepare("INSERT INTO library_artifact_sessions VALUES('local','s','m1','created')").run(); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first'); expect(f.references[0]).toMatchObject({ runId: 'run1', kind: 'terminal' });
  });
  it('rejects late capture after file modification or a later persistent run ordinal', async () => {
    for (const change of ['modified', 'ordinal', 'next-run']) {
      const f = fixture(); f.db.prepare("DELETE FROM library_artifact_sessions").run(); await f.tick(); f.store.updateRun('s', 'succeeded');
      if (change === 'modified') { const after = Date.parse(f.store.run('s')!.finishedAt!) / 1000 + 5; fs.writeFileSync(f.source, 'changed'); fs.utimesSync(f.source, after, after); }
      if (change === 'ordinal') f.store.put('fileRunOrdinal:s', '2');
      if (change === 'next-run') f.store.beginRun('s', 'run2');
      f.db.prepare("INSERT INTO library_artifact_sessions VALUES('local','s','m1','created')").run(); await f.tick();
      expect(f.uploads.size).toBe(0); expect(f.jobs()[0].reason).toBe(RemoteFileReason.Final);
    }
  });
  it('keeps at most three protected final snapshots and never replaces them with a fourth run', async () => {
    const f = fixture(); await f.tick(); f.store.updateRun('s', 'succeeded');
    for (let i = 2; i <= 4; i++) { f.nextRun(i, `run${i}`); f.store.updateRun('s', 'succeeded'); }
    expect(f.jobs()[0].queue.map((item: any) => item.runId)).toEqual(['run1', 'run2', 'run3']);
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Final);
  });
  it('debounces ordinary writes and freezes a phase only after the delay', async () => {
    const f = fixture(), now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now); await f.tick();
    expect(f.uploads.size).toBe(0); vi.mocked(Date.now).mockReturnValue(now + 2100); await f.tick();
    expect(f.uploads.size).toBe(1); expect(f.references).toHaveLength(0);
    expect(f.jobs()[0].references.m1.pinned).toBe(false);
  });
  it('discovers capabilities with v1 even after the previous successful negotiation used v3', async () => {
    const f = fixture(), requests: RequestInit[] = [];
    const bridge: any = new RemoteBridge({ store: f.store, identity: { installationId: 'i', deviceKey: 'k', databaseId: 'd' },
      files: { cacheRoot: f.cache, access: () => ({ assertAllowed: () => undefined }) },
      getOwner: () => owner, getEnvironment: () => RemoteEnvironment.Test, getApiBaseUrl: () => 'https://example.invalid', runSessionTransaction: fn => f.store.transaction(fn),
      metadata: { name: 'pc', hostName: 'pc', instanceLabel: 'default', platform: 'macos', appVersion: '1' }, prepare: vi.fn(), execute: vi.fn(), onAccountChange: vi.fn(),
      request: async (_owner, _pathname, init) => { requests.push(init); return ok({ enabled: true, protocolVersions: [1], projectionVersions: [1, 2, 3], capabilities: [RemoteCapability.SameAccountAccess, ...Object.values(RemoteFileCapability)] }); },
    });
    bridge.owner = owner; bridge.registration = { deviceId: 'pc', ...owner, metadataVersion: '1' }; bridge.targetId = RemoteEnvironment.Test;
    await bridge.refreshCapabilities(); await bridge.refreshCapabilities();
    expect(bridge.projectionVersion).toBe(3);
    expect(requests.every(init => !new Headers(init.headers).has('X-Remote-Projection-Version'))).toBe(true);
    // File sync can be enabled while the separate Agent/model-selection rollout remains off.
    expect(bridge.inputCapabilities).toEqual([]);
    f.store.put('inputRun:run1', { input: { text: 'Read the attachment', attachments: [{ assetId: 'input-asset', version: '1', fileName: 'input.txt', mimeType: 'text/plain', sizeBytes: '5', intent: 'file' }] }, inputModel: null });
    f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES('input-message','s','user','Read',?,1,2)").run(JSON.stringify({ remoteRunId: 'run1' })));
    const message = f.store.snapshot('s').records.find(record => record.eventType === 'message.upsert' && record.payload.message.messageId === 'input-message')!;
    expect(message.payload.message.blocks[1]).toMatchObject({ type: 'attachment', assetId: 'input-asset', availability: 'ready' }); bridge.stop();
  });
});


/** Run discovery must outlive transport churn without reviving authority or old run bytes. */
describe('artifact delivery across transport reconnections', () => {
  async function prepared(fileName = 'report.pptx') {
    const f = fixture(false, true, fileName);
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    await f.tick();
    const beforeDelivery = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 50);
    try { await f.prepareDelivery(); } finally { beforeDelivery.mockRestore(); }
    return f;
  }
  function complete(f: ReturnType<typeof fixture>) {
    fs.writeFileSync(f.source, 'generated document bytes');
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content=?,sequence=3 WHERE id='m1'").run(`Delivered [document](${f.source})`);
      f.db.prepare("INSERT INTO cowork_messages VALUES('tool','s','tool_use','',?,1,1)")
        .run(JSON.stringify({ remoteRunId: 'run1', toolName: 'exec', toolUseId: 't' }));
      f.db.prepare("INSERT INTO cowork_messages VALUES('result','s','tool_result','',?,1,2)")
        .run(JSON.stringify({ remoteRunId: 'run1', toolUseId: 't', isFinal: true, toolResultDetails: { exitCode: 0 } }));
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5);
    try { f.store.updateRun('s', 'succeeded'); } finally { clock.mockRestore(); }
  }
  function card(f: ReturnType<typeof fixture>, messageId = 'm1') {
    const message = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === messageId);
    return message?.payload.message.blocks.find((block: { type: string }) => block.type === 'artifact');
  }

  it.each([
    { summary: true, reconnect: false, earlierLink: false },
    { summary: false, reconnect: true, earlierLink: false },
    { summary: true, reconnect: true, earlierLink: true },
  ])('publishes a completed write at manual stop (summary=$summary, reconnect=$reconnect, earlierLink=$earlierLink)', async ({ summary, reconnect, earlierLink }) => {
    const f = fixture(false, true, 'report.md', 4194304, undefined, { phone: true, mobileSession: true });
    f.db.exec("UPDATE library_artifact_sessions SET relation_kind='referenced'");
    await f.tick();
    await f.prepareDelivery();
    const content = 'finished before approval';
    fs.writeFileSync(f.source, content);
    const insert = f.db.prepare("INSERT INTO cowork_messages VALUES(?,'s',?,'',?,1,?)");
    const meta = { remoteRunId: 'run1', toolUseId: 'w' };
    f.store.transaction(() => {
      insert.run('call', DesktopDeliveryTool.Call, JSON.stringify({ ...meta, toolName: 'write', toolInput: { file_path: 'report.md', content } }), 2);
      insert.run('result', DesktopDeliveryTool.Result, JSON.stringify({ ...meta, isFinal: true }), 3);
      if (earlierLink) f.db.exec("UPDATE cowork_messages SET content='[plan](plan.md)',sequence=1 WHERE id='m1'");
      else if (summary) f.db.exec("UPDATE cowork_messages SET content='[report](report.md)',sequence=4 WHERE id='m1'");
      else f.db.exec("DELETE FROM cowork_messages WHERE id='m1'");
      f.store.updateRun('s', RemoteRunStatus.WaitingLocal);
      f.store.updateRun('s', RemoteRunStatus.Cancelling);
      insert.run('dismissed', DesktopDeliveryTool.Result, JSON.stringify({ remoteRunId: 'run1', toolUseId: 'approval', isFinal: true, isCancelled: true }), 5);
    });
    f.store.updateRun('s', RemoteRunStatus.Cancelled);
    if (reconnect) f.reconnect();
    await f.tick();
    await f.tick();
    expect(f.store.run('s')?.status).toBe(RemoteRunStatus.Cancelled);
    expect(f.bytes.get('asset1')?.toString()).toBe(content);
    expect(f.uploads.size).toBe(1);
    const messageId = summary ? 'm1' : 'result';
    const expected = { availability: 'ready', referenceMode: 'latest', assetId: 'asset1' };
    expect(card(f, messageId)).toMatchObject(expected);
    const revision = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id=?")
      .pluck().get(messageId);
    const live = projectLiveMessage(f.db, {
      database: '', localId: 's', sessionId: f.store.sync('s')!.session_id, deviceId: 'pc', owner,
      objectId: messageId, revision: String(revision), environment: 'https://example.invalid',
    });
    expect(live?.payload.blocks.filter((block: { type: string }) => block.type === 'artifact'))
      .toEqual([
        expect.objectContaining(expected),
        ...(earlierLink ? [expect.objectContaining({ name: 'plan.md', availability: 'desktop_only' })] : []),
      ]);
  });

  it.each([
    { cancelled: true, bytes: 'complete' },
    { cancelled: false, bytes: 'partial' },
    { cancelled: true, bytes: 'partial' },
  ])('rejects a cancelled write or mismatched bytes on manual stop ($cancelled, $bytes)', async ({ cancelled, bytes }) => {
    const f = fixture(false, true);
    f.db.exec("UPDATE library_artifact_sessions SET relation_kind='referenced'");
    await f.tick();
    await f.prepareDelivery();
    fs.writeFileSync(f.source, bytes);
    const insert = f.db.prepare("INSERT INTO cowork_messages VALUES(?,'s',?,'',?,1,?)");
    const meta = { remoteRunId: 'run1', toolUseId: 'w' };
    f.store.transaction(() => {
      // A separate command may finish successfully while the selected file is still being written.
      insert.run('other-call', DesktopDeliveryTool.Call, JSON.stringify({
        remoteRunId: 'run1', toolUseId: 'other', toolName: DesktopDeliveryTool.Exec, toolInput: { command: 'pwd' },
      }), 0);
      insert.run('other-result', DesktopDeliveryTool.Result, JSON.stringify({
        remoteRunId: 'run1', toolUseId: 'other', isFinal: true, toolResultDetails: { exitCode: 0 },
      }), 1);
      insert.run('call', DesktopDeliveryTool.Call, JSON.stringify({ ...meta, toolName: 'write', toolInput: { file_path: f.source, content: 'complete' } }), 2);
      insert.run('result', DesktopDeliveryTool.Result, JSON.stringify({ ...meta, isFinal: true, isCancelled: cancelled }), 3);
      f.db.exec("UPDATE cowork_messages SET content='[report](report.md)',sequence=4 WHERE id='m1'");
      f.store.updateRun('s', RemoteRunStatus.Cancelling);
    });
    f.store.updateRun('s', RemoteRunStatus.Cancelled);
    await f.tick();
    await f.tick();
    expect(f.uploads.size).toBe(0);
  });

  it('keeps a partial file local when the library already indexed it before manual stop', async () => {
    const f = fixture(false, true);
    await f.tick();
    await f.prepareDelivery();
    fs.writeFileSync(f.source, 'partial');
    f.store.transaction(() => {
      f.db.exec("UPDATE library_artifact_sessions SET relation_kind='modified'");
      f.db.exec("UPDATE cowork_messages SET content='[report](report.md)',sequence=4 WHERE id='m1'");
      f.store.updateRun('s', RemoteRunStatus.Cancelling);
    });
    f.store.updateRun('s', RemoteRunStatus.Cancelled);
    await f.tick();
    await f.tick();
    expect(f.uploads.size).toBe(0);
    expect(f.jobs().flatMap(job => job.queue)).toEqual([]);
  });

  it.each(['index.html', 'report.md'])('syncs only the completed nested %s after a manual stop and edit', async name => {
    const f = fixture(false, true, name, 4194304, undefined, { phone: true, mobileSession: true });
    f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT');
    await f.tick();
    await f.prepareDelivery();
    const folder = path.join(path.dirname(f.source), 'output');
    fs.mkdirSync(folder);
    const file = path.join(folder, name);
    fs.writeFileSync(file, 'partial');
    f.store.transaction(() => {
      f.db.prepare('UPDATE library_local_artifacts SET file_path=?,path_key=?').run(file, file);
      f.db.exec("UPDATE library_artifact_sessions SET relation_kind='modified'");
      f.store.updateRun('s', RemoteRunStatus.Cancelling);
    });
    f.store.updateRun('s', RemoteRunStatus.Cancelled);
    await f.tick();
    expect(f.uploads.size).toBe(0);

    f.store.beginRun('s', 'run2');
    await new Promise(resolve => setTimeout(resolve, 20));
    await f.prepareDelivery();
    await new Promise(resolve => setTimeout(resolve, 20));
    fs.writeFileSync(file, 'complete');
    const meta = { remoteRunId: 'run2', toolUseId: 'finish' };
    const insert = f.db.prepare("INSERT INTO cowork_messages VALUES(?,'s',?,?,?,1,?)");
    f.store.transaction(() => {
      insert.run('call', 'tool_use', '', JSON.stringify({ ...meta, toolName: 'edit',
        toolInput: { file_path: file, old_string: 'partial', new_string: 'complete' } }), 2);
      insert.run('result', 'tool_result', '', JSON.stringify({ ...meta, isFinal: true }), 3);
      insert.run('m2', 'assistant', '[open](output/' + name + ')', JSON.stringify({ remoteRunId: 'run2' }), 4);
    });
    f.store.updateRun('s', RemoteRunStatus.Succeeded);
    await f.tick();
    await f.tick();
    expect(card(f, 'm2')).toMatchObject({ name, availability: 'ready', artifactVersion: '1' });
    expect(f.uploads.size).toBe(1);
    expect(f.bytes.get('asset1')?.toString()).toBe('complete');
  });

  it('reuses an already synced file linked while waiting for approval at manual stop', async () => {
    const f = await prepared('report.md');
    f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT');
    complete(f);
    await f.tick();
    await f.tick();
    expect(card(f)).toMatchObject({ availability: 'ready', assetId: 'asset1' });
    f.store.beginRun('s', 'run2');
    await f.prepareDelivery();
    f.store.transaction(() => {
      f.db.prepare("INSERT INTO cowork_messages VALUES('m2','s','assistant','[report](report.md)',?,1,4)")
        .run(JSON.stringify({ remoteRunId: 'run2' }));
      f.store.updateRun('s', RemoteRunStatus.WaitingLocal);
      f.store.put('desktopStop:s', { runId: 'run2' });
      f.store.updateRun('s', RemoteRunStatus.Cancelled);
      f.store.remove('desktopStop:s');
    });
    await f.tick();
    await f.tick();
    expect(f.uploads.size).toBe(1);
    expect(card(f, 'm2')).toMatchObject({ availability: 'ready', assetId: 'asset1' });
  });

  it.each(['valid', 'replaced', 'wrong digest', 'confirmation'] as const)(
    'rechecks an interrupted write in a large directory on continuation (%s)', async scenario => {
      const f = fixture(false, true, 'report.pdf', 4194304, undefined, { phone: true, mobileSession: true });
      f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; DELETE FROM library_artifact_sessions');
      for (let i = 0; i < 257; i++) fs.writeFileSync(path.join(path.dirname(f.source), String(i)), '');
      await f.tick();
      await f.prepareDelivery();
      fs.writeFileSync(f.source, 'updated');
      const stat = fs.statSync(f.source);
      const ledger = new RemoteDeliveryLedger(f.db);
      const confirm = scenario === 'confirmation';
      ledger.record({
        receiptId: 'receipt', sessionId: 's', runId: 'run1', callId: 'edit', ownerHash: payloadHash(owner),
        origin: LocalDispatchOrigin.Mobile, filePath: f.source, sizeBytes: stat.size,
        fileIdentity: [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'),
        sha256: createHash('sha256').update(scenario === 'wrong digest' ? 'draft' : 'updated').digest('hex'),
        sourceKind: confirm ? DeliveryReceiptSource.DeliverTool : DeliveryReceiptSource.HookEdit,
        syncEligibility: confirm ? DeliverySyncEligibility.NeedsConfirmation : DeliverySyncEligibility.Eligible,
      });
      f.store.updateRun('s', RemoteRunStatus.Interrupted);
      await f.tick();
      expect(ledger.listForRun('s', 'run1', payloadHash(owner))).toEqual([]);
      if (scenario === 'replaced') {
        fs.renameSync(f.source, f.source + '.bak');
        fs.writeFileSync(f.source, 'updated');
      }
      for (const turn of [2, 3]) {
        const runId = 'run' + turn;
        f.store.beginRun('s', runId);
        f.store.prepareLocalDispatch('s', { prompt: 'continue' });
        f.store.markRunDispatched('s');
        await f.prepareDelivery();
        f.store.transaction(() => {
          f.db.prepare("INSERT INTO cowork_messages VALUES(?,'s','assistant','[open](report.pdf)',?,1,?)")
            .run('m' + turn, JSON.stringify({ remoteRunId: runId }), turn);
        });
        f.store.updateRun('s', RemoteRunStatus.Succeeded);
        await f.tick();
        await f.tick();
        expect(f.uploads.size).toBe(scenario === 'valid' ? 1 : 0);
        if (scenario === 'valid') expect(card(f, 'm' + turn)).toMatchObject({ availability: 'ready', assetId: 'asset1' });
      }
    });

  it.each(['xinjiang-travel.html', 'report.md'])('delivers %s after a stop, a follow-up link and an edit', async name => {
    const f = fixture(false, true, name, 4194304, undefined, { phone: true, mobileSession: true });
    f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; DELETE FROM library_artifact_sessions');
    fs.unlinkSync(f.source);
    await f.tick();
    await f.prepareDelivery();
    const insert = f.db.prepare("INSERT INTO cowork_messages VALUES(?,'s',?,?,?,1,?)");
    const change = (runId: string, toolName: string, content: string, seq: number) => {
      const meta = { remoteRunId: runId, toolUseId: runId };
      insert.run('call-' + runId, 'tool_use', '', JSON.stringify({ ...meta, toolName, toolInput: { file_path: name, content } }), seq);
      fs.writeFileSync(f.source, content);
      insert.run('result-' + runId, 'tool_result', '', JSON.stringify({ ...meta, isFinal: true }), seq + 1);
    };
    f.store.transaction(() => change('run1', 'write', 'original', 2));
    f.store.updateRun('s', RemoteRunStatus.Cancelled);
    await f.tick();
    expect(f.uploads.size).toBe(0);

    for (const turn of [2, 3, 4]) {
      const runId = 'run' + turn;
      f.store.beginRun('s', runId);
      await f.prepareDelivery();
      f.store.transaction(() => {
        if (turn === 4) change(runId, 'edit', 'revised', turn * 3);
        insert.run('m' + turn, 'assistant', '[open](' + name + ')', JSON.stringify({ remoteRunId: runId }), turn * 3 + 2);
      });
      f.store.updateRun('s', RemoteRunStatus.Succeeded);
      // Each previous latest reference is pinned in its own cycle before publishing the edit.
      for (let cycle = 0; cycle < 5; cycle++) {
        await f.tick();
        if (card(f, 'm' + turn)?.availability === 'ready') break;
      }
      const version = turn === 4 ? '2' : '1';
      expect(card(f, 'm' + turn)).toMatchObject({ name, availability: 'ready', artifactVersion: version });
      expect(f.uploads.size).toBe(Number(version));
    }
    expect(f.bytes.get('asset1')?.toString()).toBe('original');
    expect(f.bytes.get('asset2')?.toString()).toBe('revised');
    expect(card(f, 'm2')).toMatchObject({ referenceMode: 'pinned', artifactVersion: '1' });
  });

  it.each(['汇报.pptx', '海报.png'])('publishes the nested generated file %s and replaces its desktop-only card', async name => {
    const f = await prepared(name);
    expect(card(f)).toMatchObject({ name, availability: 'desktop_only' });
    const isImage = name.endsWith('.png');
    const bytes = isImage
      ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64')
      : Buffer.from(buildBlankSlidesBytes());
    const folder = path.join(path.dirname(f.source), '项目输出');
    const file = path.join(folder, name);
    fs.mkdirSync(folder);
    fs.writeFileSync(file, bytes);
    f.store.transaction(() => {
      f.db.prepare("UPDATE library_local_artifacts SET file_path=? WHERE id='local'").run(file);
      f.db.prepare("UPDATE cowork_messages SET content=?,sequence=3 WHERE id='m1'").run(`[下载](./项目输出/${name})`);
      const insert = f.db.prepare("INSERT INTO cowork_messages VALUES(?,'s',?,'',?,1,?)");
      insert.run('tool', 'tool_use', JSON.stringify({ remoteRunId: 'run1', toolUseId: 't',
        toolName: isImage ? 'lobsterai_image_generate' : 'bash', toolInput: isImage ? { action: 'generate' } : { command: 'generate deck' } }), 1);
      const details = isImage ? { status: 'succeeded', deliveryStatus: 'saved', assets: [{ type: 'image', filePath: file }] } : { exitCode: 0 };
      insert.run('result', 'tool_result', JSON.stringify({ remoteRunId: 'run1', toolUseId: 't', isFinal: true, toolResultDetails: details }), 2);
    });
    const fileStat = fs.statSync(file);
    const finishAt = Math.max(Date.now(), Math.ceil(fileStat.mtimeMs), Math.ceil(fileStat.ctimeMs), Math.ceil(fileStat.birthtimeMs)) + 5;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(finishAt);
    try { f.store.updateRun('s', 'succeeded'); } finally { clock.mockRestore(); }
    await f.tick(); await f.tick();
    expect(f.bytes.get('asset1')).toEqual(bytes);
    expect(f.uploads.get('asset1')).toMatchObject({ published: true, sha256: createHash('sha256').update(bytes).digest('hex') });
    const expected = { name, availability: 'ready', artifactId: 'remote', artifactVersion: '1', assetId: 'asset1', assetVersion: '1' };
    expect(card(f)).toMatchObject(expected);
    const { revision } = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const live = projectLiveMessage(f.db, { database: '', localId: 's', sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc', owner, objectId: 'm1', revision: String(revision), environment: 'https://example.invalid' });
    expect(live?.payload.blocks.filter((block: { type: string }) => block.type === 'artifact')).toEqual([expect.objectContaining(expected)]);
    await f.tick();
    expect(f.uploads.size).toBe(1);
  });

  it.each(['build.gradle', 'Dockerfile', 'notes.custom'])('publishes a declared UTF-8 file and its ready card for %s', async name => {
    const f = fixture(false, true, name);
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    f.hook(pathname => pathname.startsWith('/file-policy') ? ok({ ...policy, artifactPreview: { version: '1',
      types: [{ previewKind: 'code', extensions: ['gradle'], maxFileBytes: '209715200' }],
      codeFileNames: ['dockerfile'], utf8TextFallback: { previewKind: 'text', maxFileBytes: '209715200', excludedExtensions: ['zip'] },
    } }) : undefined);
    await f.tick(); await f.prepareDelivery();
    complete(f); await f.tick(); await f.tick();

    expect(f.calls.find(call => call.pathname.endsWith('/versions'))?.body).toMatchObject({ fileName: name, artifactPreviewVersion: '1' });
    expect(f.bytes.get('asset1')?.toString()).toBe('generated document bytes');
    expect(card(f)).toMatchObject({ availability: 'ready', referenceMode: 'latest', name });
  });

  it.each(['report.pptx', 'report.pdf'])('publishes %s once after repeated generation changes', async fileName => {
    const f = await prepared(fileName);
    for (let i = 0; i < 3; i++) { f.rotateConnection(); await f.tick(); }
    complete(f);
    f.rotateConnection(); await f.tick(); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('generated document bytes');
    expect(card(f)).toMatchObject({ availability: 'ready', referenceMode: 'latest' });
    expect(f.jobs()[0].queue).toHaveLength(0);
    expect(f.references).toHaveLength(0);
    f.rotateConnection(); await f.tick();
    expect(f.uploads.size).toBe(1);
  });

  it('retains the pre-run baseline instead of treating an old unchanged link as a delivery', async () => {
    const f = await prepared();
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content=? WHERE id='m1'").run(`Delivered [document](${f.source})`);
      f.db.prepare("INSERT INTO cowork_messages VALUES('tool','s','tool_use','',?,1,2)")
        .run(JSON.stringify({ remoteRunId: 'run1', toolName: 'write', toolUseId: 't' }));
      f.db.prepare("INSERT INTO cowork_messages VALUES('result','s','tool_result','',?,1,3)")
        .run(JSON.stringify({ remoteRunId: 'run1', toolUseId: 't', isFinal: true }));
    });
    f.rotateConnection(); await f.tick();
    f.store.updateRun('s', 'succeeded'); await f.tick();
    expect(f.uploads.size).toBe(0);
    expect(card(f)?.availability).toBe('desktop_only');
  });

  it('retries with the new connection when it changes during file indexing', async () => {
    const f = await prepared(); complete(f);
    let release!: () => void, entered!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    f.recordHook(async () => { entered(); await waiting; });
    const oldCycle = f.tick(); await started;
    f.rotateConnection(); const reboundCycle = f.tick();
    release(); await Promise.all([oldCycle, reboundCycle]);
    expect(f.uploads.size).toBe(0);
    f.recordHook(); await f.tick(); await f.tick();
    expect(f.uploads.size).toBe(1);
    expect(card(f)?.availability).toBe('ready');
    expect(f.calls.filter(call => call.pathname === '/devices/pc/artifacts').every(call => call.generation === '2')).toBe(true);
  });

  const invalidations = {
    'route epoch': (f: ReturnType<typeof fixture>) => f.changeRouteEpoch(),
    environment: (f: ReturnType<typeof fixture>) => f.changeEnvironment(),
    device: (f: ReturnType<typeof fixture>) => f.changeDevice(),
    pause: (f: ReturnType<typeof fixture>) => f.pause(),
  };
  for (const [name, invalidate] of Object.entries(invalidations)) it(`discards discovery on ${name} change`, async () => {
    const f = await prepared();
    invalidate(f); f.rotateConnection(); await f.tick();
    complete(f); await f.tick();
    expect(f.uploads.size).toBe(0);
    expect(f.jobs()).toHaveLength(0);
  });

  it('does not reuse discovery after the caller revokes its account epoch', async () => {
    const f = fixture(false, true, 'report.pptx');
    f.db.prepare("UPDATE library_artifact_sessions SET relation_kind='referenced'").run();
    await f.tick(); let allowed = true; await f.prepareDelivery(() => allowed);
    allowed = false; f.rotateConnection(); complete(f); await f.tick();
    expect(f.uploads.size).toBe(0);
  });

  it('does not revive discovery after task admission is revoked and restored', async () => {
    const f = await prepared();
    f.store.setTaskAdmission(() => false); f.rotateConnection(); await f.tick();
    f.store.setTaskAdmission(() => true); complete(f); await f.tick();
    expect(f.uploads.size).toBe(0);
  });

  it('rejects bytes changed after the original completion boundary following reconnect', async () => {
    const f = await prepared(); complete(f);
    // Set a later mtime deterministically without relying on filesystem timer resolution.
    const later = new Date(Date.now() + 10_000);
    fs.writeFileSync(f.source, 'replaced after completion'); fs.utimesSync(f.source, later, later);
    f.rotateConnection(); await f.tick();
    expect(f.uploads.size).toBe(0);
    expect(card(f)).toMatchObject({ availability: 'desktop_only', reason: RemoteFileReason.Final });
  });

  it.each(['unchanged', 'next run', 'edited', 'revoked', 'changed reply', 'missing boundary'] as const)('recovers a committed delivery before initial capture (%s)', async change => {
    const f = await prepared('report.md');
    complete(f);
    expect(f.store.entries('fileDelivery:')).toHaveLength(1);
    if (change === 'revoked') f.pause();
    if (change === 'next run') f.store.beginRun('s', 'run2');
    f.reconnect();
    if (change === 'edited') {
      fs.writeFileSync(f.source, 'new content');
      const later = new Date(Date.now() + 50_000);
      fs.utimesSync(f.source, later, later);
    }
    if (change === 'changed reply') f.db.prepare("UPDATE cowork_messages SET content=content||' changed' WHERE id='m1'").run();
    if (change === 'missing boundary') f.store.remove('fileTerminalBoundary:s:run1');
    await f.tick(); await f.tick();
    expect(f.uploads.size).toBe(change === 'unchanged' || change === 'next run' ? 1 : 0);
    expect(f.store.entries('fileDelivery:')).toHaveLength(0);
  });

  it('clears discovery across an explicit pause even if the same scope reconnects', async () => {
    const f = await prepared();
    f.pause(); f.rotateConnection(); await f.tick(); complete(f); await f.tick();
    expect(f.uploads.size).toBe(0);
  });

  it('does not reuse discovery from an earlier run', async () => {
    const f = await prepared();
    f.store.updateRun('s', 'succeeded');
    f.nextRun(2, 'later run bytes'); f.rotateConnection(); await f.tick();
    f.store.updateRun('s', 'succeeded'); await f.tick();
    expect(f.uploads.size).toBe(0);
  });
});

describe('file sync health stability and direct retry', () => {
  it.each([['report.ppt', RemoteFileReason.Type], ['report.pptx', RemoteFileReason.Size]] as const)(
    'preserves a permanent capture restriction for %s on reconnect', async (name, reason) => {
      const f = fixture(false, false, name);
      if (reason === RemoteFileReason.Size) fs.truncateSync(f.source, 31_457_281);
      await f.tick();
      f.store.updateRun('s', 'succeeded');
      await f.tick();
      f.reconnect();
      await f.tick();
      expect(f.uploads.size).toBe(0);
      expect(f.jobs()[0]).toMatchObject({ reason, captureSequence: '0' });
      expect(f.jobs()[0].terminalCaptureRetries).toBeUndefined();
    });

  function invalidHtml(bytes: number[]) {
    const f = fixture(false, false, 'page.html');
    f.hook(pathname => pathname.startsWith('/file-policy') ? ok({ ...policy, artifactPreview: {
      version: '1', types: [{ previewKind: 'html', extensions: ['html'], maxFileBytes: '5242880' }],
    } }) : undefined);
    fs.writeFileSync(f.source, Buffer.from(bytes));
    return f;
  }

  it.each([[0xff], [0], [0xe4, 0xb8]])('isolates invalid HTML at completion without retrying on reconnect (%i)', async (...bytes) => {
    const f = invalidHtml(bytes);
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    await f.tick(); f.reconnect(); await f.tick();
    const reason = RemoteSyncFileIssueReason.ContentInvalid;
    expect(f.jobs()[0]).toMatchObject({ reason, captureSequence: '0', terminalRuns: ['run1'] });
    expect(f.jobs()[0].terminalCaptureRetries).toBeUndefined();
    expect(f.uploads.size).toBe(0);
    expect(f.issueSummary()).toMatchObject({ issues: [{ reason, retryable: false, fileName: 'page.html' }] });
    const message = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === 'm1');
    expect(message?.payload.message.blocks).toContainEqual(expect.objectContaining({ type: 'artifact', availability: 'desktop_only', reason }));
    expect(JSON.stringify(message?.payload.message.blocks)).not.toContain(f.source);
  });

  it('rechecks invalid HTML during an active run only after the file changes', async () => {
    const f = invalidHtml([0xff]), now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    await f.tick();
    clock.mockReturnValue(now + 2100); await f.tick();
    expect(f.jobs()[0].reason).toBe(RemoteSyncFileIssueReason.ContentInvalid);
    expect(f.jobs()[0].dirtyAt).toBeUndefined();
    fs.writeFileSync(f.source, '<p>fixed</p>');
    clock.mockReturnValue(now + 2300); await f.tick();
    clock.mockReturnValue(now + 4500); await f.tick(); await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('<p>fixed</p>');
    expect(f.uploads.size).toBe(1);
  });

  it.each(['unchanged', 'denied', 'edited', 'no boundary', 'superseded', 'changed reply', 'over budget'] as const)(
    'rechecks an unpublished terminal capture after reconnect (%s)', async condition => {
      const f = fixture(false);
      await f.tick();
      f.setReadable(false);
      f.store.updateRun('s', 'succeeded');
      await f.tick();
      expect(f.uploads.size).toBe(0);
      expect(f.jobs()[0]).toMatchObject({ reason: RemoteFileReason.Final, captureSequence: '0', terminalRuns: ['run1'] });
      if (condition === 'edited') {
        fs.writeFileSync(f.source, 'different bytes');
        const later = new Date(Date.now() + 5_000);
        fs.utimesSync(f.source, later, later);
      }
      if (condition === 'no boundary') f.store.remove('fileTerminalBoundary:s:run1');
      if (condition === 'superseded') f.store.beginRun('s', 'run2');
      if (condition === 'changed reply') {
        f.db.prepare("UPDATE cowork_messages SET id='new' WHERE id='m1'").run();
        f.db.prepare("UPDATE library_artifact_sessions SET last_message_id='new'").run();
      }
      if (condition === 'over budget') {
        for (let i = 0; i < 3; i++) { f.reconnect(); await f.tick(); }
      }
      f.setReadable(condition !== 'denied');
      for (let i = 0; i < 2; i++) { f.reconnect(); await f.tick(); }
      expect(f.uploads.size).toBe(condition === 'unchanged' ? 1 : 0);
      expect(f.jobs()[0].terminalRuns).toEqual(['run1']);
      if (condition === 'unchanged') {
        expect(f.jobs()[0].captureSequence).toBe('1');
        expect(f.jobs()[0].references.m1.pinned).toBe(false);
      }
    });

  it('treats an initial fallback artifact upload as pending rather than degraded while uploading', async () => {
    const f = fixture(false);
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    let observedDuringUpload: { degraded: boolean; pending: number | null } | undefined;
    f.hook(pathname => {
      if (pathname.includes('/parts/')) observedDuringUpload = f.health();
    });
    await f.tick();
    expect(observedDuringUpload).toEqual({ degraded: false, pending: 1 });
    expect(f.health()).toEqual({ degraded: false, pending: 0 });
  });

  it('keeps degraded health steady across subsequent cycles instead of resetting to false mid-scan, and retryAll wakes backoff jobs', async () => {
    const f = fixture();
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    f.hook(pathname => {
      if (pathname.endsWith('/complete')) throw new Error('offline');
    });
    await f.tick();
    expect(f.health()).toEqual({ degraded: true, pending: 1 });

    // Start another cycle while the job is in backoff; health must never drop to degraded=false mid-cycle.
    let midCycleHealth: { degraded: boolean; pending: number | null } | undefined;
    const originalSessions = f.store.sessions.bind(f.store);
    vi.spyOn(f.store, 'sessions').mockImplementation(ownerArg => {
      midCycleHealth = f.health();
      return originalSessions(ownerArg);
    });
    await f.tick();
    expect(midCycleHealth).toEqual({ degraded: true, pending: 1 });
    expect(f.health()).toEqual({ degraded: true, pending: 1 });

    // Direct retryAll immediately wakes backoff jobs without disconnecting.
    f.hook();
    expect(f.issueSummary()).toMatchObject({
      total: 1,
      truncated: false,
      issues: [expect.objectContaining({
        kind: RemoteSyncFileIssueKind.Artifact,
        localSessionId: 's',
        sessionTitle: 'Task',
        fileName: 'report.md',
        status: RemoteSyncFileIssueStatus.Retrying,
        reason: RemoteSyncFileIssueReason.TransferBusy,
        retryable: true,
      })],
    });
    expect(f.retryAll()).toBe(true);
    expect(f.retryAll()).toBe(false);
    await f.tick();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });
    expect(f.issueSummary()).toEqual({ issues: [], total: 0, truncated: false });
  });

  it('ignores library re-indexing updated_at bumps and post-terminal local edits on an already published fallback artifact', async () => {
    const f = fixture(false);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Final);
    expect(f.jobs()[0].dirtyAt).toBeUndefined();

    // Simulate a legacy updated_at-prefixed signature and a subsequent library re-index.
    const prefix = f.store.entries<any>('fileOutput:')[0];
    f.store.put(prefix.key, { ...prefix.value, signature: `1:${prefix.value.signature}` });
    f.db.prepare("UPDATE library_local_artifacts SET updated_at=? WHERE id='local'").run(now + 10_000);
    now += 65_000;
    await f.tick();
    expect(f.jobs()[0].dirtyAt).toBeUndefined();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });

    // A later manual local edit after the run already terminated must not poison file sync health.
    fs.writeFileSync(f.source, 'edited locally after run completed');
    now += 65_000;
    await f.tick();
    expect(f.jobs()[0].dirtyAt).toBeUndefined();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });
    expect(f.issueSummary()).toEqual({ issues: [], total: 0, truncated: false });
  });

  it('self-heals persisted stale dirtyAt when disk bytes still match the published artifact, but retains warning when bytes differ', async () => {
    const f = fixture(false);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });

    // Seed the persisted stale-dirty shape produced by older clients after library_local_artifacts.updated_at changed.
    const entry = f.store.entries<any>('fileOutput:')[0];
    f.store.put(entry.key, {
      ...entry.value,
      signature: `999999:${entry.value.signature}`,
      dirtyAt: now - 5_000,
      changedAt: now - 5_000,
    });
    now += 65_000;
    await f.tick();
    expect(f.jobs()[0].dirtyAt).toBeUndefined();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });
    expect(f.issueSummary()).toEqual({ issues: [], total: 0, truncated: false });

    // If the persisted dirtyAt corresponds to genuinely different bytes on disk, keep it degraded and non-retryable.
    fs.writeFileSync(f.source, 'genuinely changed bytes');
    const latestEntry = f.store.entries<any>('fileOutput:')[0];
    f.store.put(latestEntry.key, {
      ...latestEntry.value,
      dirtyAt: now,
      changedAt: now,
    });
    now += 65_000;
    await f.tick();
    expect(f.jobs()[0].dirtyAt).toBe(now - 65_000);
    expect(f.health()).toEqual({ degraded: true, pending: 0 });
    expect(f.issueSummary()).toMatchObject({
      total: 1,
      truncated: false,
      issues: [expect.objectContaining({
        kind: RemoteSyncFileIssueKind.Artifact,
        localSessionId: 's',
        sessionTitle: 'Task',
        fileName: 'report.md',
        status: RemoteSyncFileIssueStatus.Isolated,
        reason: RemoteSyncFileIssueReason.FinalSnapshotUnavailable,
        retryable: false,
      })],
    });
    expect(f.retryAll()).toBe(false);
  });

  it('does not mark an already published terminal artifact degraded if the local file is later removed', async () => {
    const f = fixture(false);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });

    fs.rmSync(f.source, { force: true });
    now += 65_000;
    await f.tick();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });
    expect(f.issueSummary()).toEqual({ issues: [], total: 0, truncated: false });
  });

  it('retires a rejected PPTX with FILE_CONTENT_INVALID when preview-only PDF conversion yields nothing', async () => {
    const f = fixture(true, false, 'deck.pptx');
    vi.spyOn(documentPreviewOnly, 'captureDocumentPreviewOnly').mockResolvedValue(undefined);
    const advertised = {
      ...policy,
      artifactPreview: {
        version: '1',
        previewOnly: true,
        types: [{ previewKind: 'document', extensions: ['pptx', 'pdf'], maxFileBytes: '31457280' }],
      },
    };
    f.hook(route => {
      if (route.startsWith('/file-policy')) return ok(advertised);
      if (route === '/artifact-uploads/asset1/complete') {
        Object.assign(f.uploads.get('asset1'), {
          status: 'expired',
          publicationStatus: 'expired',
          rejection: { reason: RemoteSyncFileIssueReason.ContentInvalid, representation: 'original' },
        });
        return new Response(JSON.stringify({ code: 47104, data: { reason: RemoteSyncFileIssueReason.ContentInvalid } }), { status: 415 });
      }
    });
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    for (let index = 0; index < 4; index++) {
      now += 120_000;
      await f.tick();
    }
    const job = f.jobs()[0];
    expect(job.queue).toEqual([]);
    expect(job.retry).toBeUndefined();
    expect(job.rejectedMessages.m1).toMatchObject({ name: 'deck.pptx', reason: RemoteSyncFileIssueReason.ContentInvalid });
    const refused = f.store.snapshot('s').records.find(record => record.payload.message?.messageId === 'm1')!.payload.message;
    expect(refused.blocks).toContainEqual(expect.objectContaining({
      type: 'artifact',
      name: 'deck.pptx',
      availability: 'desktop_only',
      reason: RemoteSyncFileIssueReason.ContentInvalid,
    }));
  });

  it('preserves an existing queued failure reason instead of overwriting it with FINAL_SNAPSHOT_UNAVAILABLE on run completion', async () => {
    const f = fixture(false);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.tick();
    f.hook(route => route === '/devices/pc/artifacts'
      ? new Response(JSON.stringify({ code: 50000 }), { status: 500 })
      : undefined);
    // Trigger mid-run capture so the publication is queued and hits a transfer retry error before run1 finishes.
    now += 2_500;
    await f.tick();
    expect(f.jobs()[0].queue).toHaveLength(1);
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Transfer);

    f.store.updateRun('s', 'succeeded');
    now += 1_000;
    await f.tick();
    expect(f.jobs()[0].queue).toHaveLength(1);
    expect(f.jobs()[0].reason).toBe(RemoteFileReason.Transfer);
  });

  it('defers artifact registration until message context is synced, wakes on ACK, and falls back after 15s', async () => {
    const f = fixture(false);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(f.store, 'isIndependentControlReady').mockReturnValue(true);
    let synced = false;
    const wakeAvailability = vi.fn();
    f.setContextSyncedCheck(() => synced);
    f.setWakeAvailability(wakeAvailability);
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.calls.some(call => call.pathname === '/devices/pc/artifacts')).toBe(false);
    expect(wakeAvailability).toHaveBeenCalled();

    synced = true;
    await f.wake();
    expect(f.calls.some(call => call.pathname === '/devices/pc/artifacts')).toBe(true);
    expect(f.bytes.get('asset1')?.toString()).toBe('first');

    // Verify 15s safety-valve fallback when context check never flips true.
    vi.restoreAllMocks();
    const fallback = fixture(false);
    let fallbackNow = Date.now() + 5_000;
    vi.spyOn(Date, 'now').mockImplementation(() => fallbackNow);
    vi.spyOn(fallback.store, 'isIndependentControlReady').mockReturnValue(true);
    fallback.setContextSyncedCheck(() => false);
    await fallback.tick();
    fallback.store.updateRun('s', 'succeeded');
    await fallback.tick();
    expect(fallback.calls.some(call => call.pathname === '/devices/pc/artifacts')).toBe(false);
    fallbackNow += 15_001;
    await fallback.tick();
    expect(fallback.calls.some(call => call.pathname === '/devices/pc/artifacts')).toBe(true);
  });

  it('prioritizes newly queued pending artifacts ahead of >50 historical fileOutput rows', async () => {
    const f = fixture();
    await f.tick();
    const realEntry = f.store.entries<any>('fileOutput:')[0];
    const prefix = realEntry.key.slice(0, realEntry.key.indexOf(':s:local') + 1);
    // Seed 65 idle historical rows that sort lexicographically before `s:local`.
    f.store.transaction(() => {
      for (let index = 0; index < 65; index++) {
        const key = `${prefix}aaa-old-${String(index).padStart(3, '0')}:old`;
        f.store.put(key, {
          ...realEntry.value,
          localSessionId: `aaa-old-${String(index).padStart(3, '0')}`,
          localArtifactId: 'old',
          queue: [],
          references: {},
          terminalRuns: [],
        });
      }
    });
    f.store.updateRun('s', 'succeeded');
    // Without pendingArtifactKeys priority, `fileEntriesPage` LIMIT 50 would scan only `aaa-old-000..049` on tick 1.
    await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(f.jobs().find(job => job.localSessionId === 's')?.queue).toEqual([]);
  });

  it('clears FILE_WRITER_STALE backoff immediately on connection_rebound', async () => {
    const f = fixture();
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    let staleOnce = true;
    f.hook(pathname => {
      if (pathname.includes('/parts/') && staleOnce) {
        staleOnce = false;
        return new Response(JSON.stringify({ code: 47003, data: { reason: RemoteFileWriterStale } }), { status: 403 });
      }
      return undefined;
    });
    await f.tick();
    expect(f.jobs()[0].reason).toBe(RemoteFileWriterStale);
    expect(f.jobs()[0].retry?.phase).toBe(RemoteFileRetryPhase.Backoff);
    expect(f.jobs()[0].retry!.nextRetryAt).toBeGreaterThan(now);

    // Same scope with rotated transport generation triggers connection_rebound and clears FILE_WRITER_STALE backoff immediately.
    f.rotateConnection();
    await f.tick();
    expect(f.bytes.get('asset1')?.toString()).toBe('first');
    expect(f.jobs()[0].queue).toEqual([]);
  });

  it.each([RemoteFileReason.Final, 'Document preview timed out'])(
    'restores a legacy isolated PPTX preview-fallback publication (reason=%s) and publishes preview-only PDF',
    async legacyReason => {
      const f = fixture(true, false, 'deck.pptx');
      const advertised = {
        ...policy,
        artifactPreview: {
          version: '1',
          previewOnly: true,
          types: [{ previewKind: 'document', extensions: ['pptx', 'pdf'], maxFileBytes: '31457280' }],
        },
      };
      // First simulate the pre-fix crash: upload rejected with FILE_CONTENT_INVALID while preview throws a raw Error.
      const previewSpy = vi.spyOn(documentPreviewOnly, 'captureDocumentPreviewOnly')
        .mockRejectedValueOnce(new Error('Cannot read properties of undefined (reading slideMaster2)'));
      f.hook(route => {
        if (route.startsWith('/file-policy')) return ok(advertised);
        if (route === '/artifact-uploads/asset1/complete') {
          Object.assign(f.uploads.get('asset1'), {
            status: 'expired',
            publicationStatus: 'expired',
            rejection: { reason: RemoteSyncFileIssueReason.ContentInvalid, representation: 'original' },
          });
          return new Response(JSON.stringify({ code: 47104, data: { reason: RemoteSyncFileIssueReason.ContentInvalid } }), { status: 415 });
        }
      });
      await f.tick();
      f.store.updateRun('s', 'succeeded');
      await f.tick();
      expect(f.jobs()[0].retry.phase).toBe(RemoteFileRetryPhase.Isolated);
      expect(f.jobs()[0].queue).toHaveLength(1);
      expect(f.jobs()[0].queue[0].assetId).toBe('asset1');

      // Seed the persisted legacy shape (including stale dirtyAt and optional FINAL_SNAPSHOT_UNAVAILABLE overwrite).
      const entry = f.store.entries<any>('fileOutput:')[0];
      f.store.put(entry.key, {
        ...entry.value,
        reason: legacyReason,
        dirtyAt: Date.now() - 5_000,
      });

      // After upgrade, preview-only conversion succeeds and returns a sealed PDF snapshot in the cache.
      const pdfSource = path.join(path.dirname(f.source), 'rendered.preview.pdf');
      fs.writeFileSync(pdfSource, '%PDF-1.4\npreview\n%%EOF\n');
      previewSpy.mockImplementation(async (_name, _snapshot, context) =>
        captureRemoteFileSnapshot(pdfSource, context.cacheRoot, context.owner, 1024 * 1024, context.assert));

      // Tick 1 restores legacy isolation (clearing job.reason updates the pending-registered
      // artifact projection, advancing source_seq in legacy sync mode); tick 2 converts to
      // preview-only PDF; tick 3 uploads and publishes deck.preview.pdf.
      f.reconnect();
      await f.tick();
      await f.tick();
      await f.tick();

      const job = f.jobs()[0];
      expect(job.queue).toEqual([]);
      expect(job.retry).toBeUndefined();
      expect(job.reason).toBeUndefined();
      expect(job.latest).toMatchObject({
        fileName: 'deck.preview.pdf',
        originalAvailable: false,
        previewOnly: {
          originalName: 'deck.pptx',
          originalSha256: createHash('sha256').update('first').digest('hex'),
        },
      });
      expect(f.health()).toEqual({ degraded: false, pending: 0 });
      expect(f.issueSummary()).toEqual({ issues: [], total: 0, truncated: false });
    },
  );

  it('retires a restored legacy isolated PPTX with FILE_CONTENT_INVALID when preview conversion returns nothing', async () => {
    const f = fixture(true, false, 'deck.pptx');
    const advertised = {
      ...policy,
      artifactPreview: {
        version: '1',
        previewOnly: true,
        types: [{ previewKind: 'document', extensions: ['pptx', 'pdf'], maxFileBytes: '31457280' }],
      },
    };
    const previewSpy = vi.spyOn(documentPreviewOnly, 'captureDocumentPreviewOnly')
      .mockRejectedValueOnce(new Error('Document preview timed out'));
    f.hook(route => {
      if (route.startsWith('/file-policy')) return ok(advertised);
      if (route === '/artifact-uploads/asset1/complete') {
        Object.assign(f.uploads.get('asset1'), {
          status: 'expired',
          publicationStatus: 'expired',
          rejection: { reason: RemoteSyncFileIssueReason.ContentInvalid, representation: 'original' },
        });
        return new Response(JSON.stringify({ code: 47104, data: { reason: RemoteSyncFileIssueReason.ContentInvalid } }), { status: 415 });
      }
    });
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.jobs()[0].retry.phase).toBe(RemoteFileRetryPhase.Isolated);

    previewSpy.mockResolvedValue(undefined);
    f.reconnect();
    await f.tick();
    await f.tick();

    const job = f.jobs()[0];
    expect(job.queue).toEqual([]);
    expect(job.retry).toBeUndefined();
    expect(job.reason).toBe(RemoteSyncFileIssueReason.ContentInvalid);
    expect(job.rejectedMessages.m1).toMatchObject({ name: 'deck.pptx', reason: RemoteSyncFileIssueReason.ContentInvalid });
    expect(f.issueSummary()).toMatchObject({
      total: 1,
      issues: [expect.objectContaining({
        fileName: 'deck.pptx',
        status: RemoteSyncFileIssueStatus.Isolated,
        reason: RemoteSyncFileIssueReason.ContentInvalid,
        retryable: false,
      })],
    });
  });

  it('restores a legacy isolated preview-fallback publication at most once if publish keeps failing', async () => {
    const f = fixture(true, false, 'deck.pptx');
    const advertised = {
      ...policy,
      artifactPreview: {
        version: '1',
        previewOnly: true,
        types: [{ previewKind: 'document', extensions: ['pptx', 'pdf'], maxFileBytes: '31457280' }],
      },
    };
    vi.spyOn(documentPreviewOnly, 'captureDocumentPreviewOnly')
      .mockRejectedValueOnce(new Error('Document preview timed out'));
    let statusCalls = 0;
    f.hook(route => {
      if (route.startsWith('/file-policy')) return ok(advertised);
      if (route === '/artifact-uploads/asset1/complete') {
        Object.assign(f.uploads.get('asset1'), {
          status: 'expired',
          publicationStatus: 'expired',
          rejection: { reason: RemoteSyncFileIssueReason.ContentInvalid, representation: 'original' },
        });
        return new Response(JSON.stringify({ code: 47104, data: { reason: RemoteSyncFileIssueReason.ContentInvalid } }), { status: 415 });
      }
      if (route === '/artifact-uploads/asset1') {
        statusCalls++;
        if (statusCalls >= 2) {
          return new Response(JSON.stringify({ code: 40000, data: { reason: 'UNEXPECTED_PERMANENT_ERROR' } }), { status: 400 });
        }
      }
    });
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.jobs()[0].retry.phase).toBe(RemoteFileRetryPhase.Isolated);

    // Reconnect triggers the single legacy recovery attempt; tick 1 restores and projects the
    // cleared error state, and tick 2 hits 400 and stays isolated with previewRecoveryAttempted=true.
    f.reconnect();
    await f.tick();
    await f.tick();
    expect(statusCalls).toBe(2);
    expect(f.jobs()[0].retry.phase).toBe(RemoteFileRetryPhase.Isolated);
    expect(f.jobs()[0].queue[0].previewRecoveryAttempted).toBe(true);

    // Subsequent ticks and reconnects must not retry again.
    await f.tick();
    f.reconnect();
    await f.tick();
    await f.tick();
    expect(statusCalls).toBe(2);
  });

  it.each([RemoteFileReason.Access, RemoteFileReason.Source])(
    'keeps legitimately isolated PPTX publications isolated (reason=%s)',
    async terminalReason => {
      const f = fixture(true, false, 'deck.pptx');
      const advertised = {
        ...policy,
        artifactPreview: {
          version: '1',
          previewOnly: true,
          types: [{ previewKind: 'document', extensions: ['pptx', 'pdf'], maxFileBytes: '31457280' }],
        },
      };
      f.hook(route => {
        if (route.startsWith('/file-policy')) return ok(advertised);
        if (route === '/artifact-uploads/asset1/complete') {
          return new Response(JSON.stringify({ code: 47100, data: { reason: terminalReason } }), { status: 403 });
        }
      });
      await f.tick();
      f.store.updateRun('s', 'succeeded');
      await f.tick();
      expect(f.jobs()[0].retry.phase).toBe(RemoteFileRetryPhase.Isolated);
      expect(f.jobs()[0].reason).toBe(terminalReason);

      const uploadCallsBefore = f.calls.filter(call => call.pathname === '/artifact-uploads/asset1').length;
      f.reconnect();
      await f.tick();
      expect(f.calls.filter(call => call.pathname === '/artifact-uploads/asset1')).toHaveLength(uploadCallsBefore);
      expect(f.jobs()[0].queue[0].previewRecoveryAttempted).toBeUndefined();
    },
  );

  it('keeps fileScheduleCursor in memory so idle ticks perform no SQLite writes', async () => {
    const f = fixture();
    await f.tick();
    f.store.updateRun('s', 'succeeded');
    await f.tick();
    expect(f.health()).toEqual({ degraded: false, pending: 0 });

    const changesStmt = f.db.prepare('SELECT total_changes()').pluck();
    const before = changesStmt.get() as number;
    for (let i = 0; i < 5; i++) await f.tickUnacknowledged();
    expect(changesStmt.get()).toBe(before);
    expect(f.db.prepare("SELECT key FROM remote_state WHERE key LIKE 'fileScheduleCursor:%'").all()).toEqual([]);
  });
});

describe('desktop file delivery stays scoped to the current turn', () => {
  const request = { expectedAccountEpoch: 'account-a', sessionId: 's' };
  const list = { ...request, action: DesktopDeliveryAction.List } as const;

  async function run(options: { phone?: boolean; mobileSession?: boolean; origin?: LocalDispatchOriginValue | null;
    wrongOriginOwner?: boolean; cloudOff?: boolean; script?: boolean;
    alreadyExists?: boolean; fakeDigest?: boolean; late?: boolean; omitLive?: boolean; count?: number;
    reconnect?: boolean; followUp?: boolean; afterWrite?: 'mutate' | 'link' | 'revoke' | 'edit-call' | 'other-task' | 'long';
    partBytes?: number; failed?: boolean; unselected?: boolean; manualStop?: boolean } = {}) {
    const f = fixture(false, true, 'final.pptx', options.partBytes ?? 4194304, undefined,
      { phone: !!options.phone, mobileSession: !!options.mobileSession, origin: options.origin });
    const { db, store, source } = f;
    if (options.wrongOriginOwner) {
      db.prepare("UPDATE local_execution_origin SET owner_hash=? WHERE session_id='s' AND run_id='run1'")
        .run(payloadHash({ userId: 'B', scopeKey: 'personal' }));
    }
    db.exec("ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; UPDATE library_artifact_sessions SET relation_kind='referenced'");
    if (options.late) db.exec('DELETE FROM library_artifact_sessions');
    const bytes = Buffer.from(buildBlankSlidesBytes());
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (!options.alreadyExists) fs.unlinkSync(source);
    else fs.writeFileSync(source, bytes);
    await f.tick();
    if (options.cloudOff) f.disableCloudSync();
    const root = path.dirname(source);
    for (let i = fs.readdirSync(root).length; i < (options.count ?? 257); i++) fs.writeFileSync(path.join(root, 'temp' + i), '');
    await f.prepareDelivery();
    const call = { remoteRunId: 'run1', seq: undefined, toolName: DesktopDeliveryTool.Bash, toolUseId: 'create', toolInput: {
      command: options.script ? 'python3 create.py --output "' + source + '"'
        : 'node "/opt/SKILLs/pptx/dist/presentation.cjs" deliver "draft.pptx" "' + source + '" --sha256 "' + (options.fakeDigest ? '1'.repeat(64) : digest) + '"',
    } };
    const result = { remoteRunId: 'run1', seq: undefined, toolUseId: 'create', isFinal: true, toolResultDetails: { exitCode: options.failed ? 1 : 0 } };
    const emit = async (id: string, type: string, metadata: Record<string, unknown>, content = '') => {
      store.transaction(() => db.prepare("INSERT INTO cowork_messages VALUES(?,'s',?,?,?,1,?)")
        .run(id, type, content, JSON.stringify(metadata), id === 'call' ? 1 : 2));
      if (!options.omitLive) await observeDesktopTool(store, 's', 'run1', id, type, metadata);
    };
    await emit('call', DesktopDeliveryTool.Call, call);
    await new Promise(resolve => setTimeout(resolve, 15));
    if (!options.alreadyExists) fs.writeFileSync(source, bytes);
    const stat = fs.statSync(source);
    db.prepare("UPDATE library_local_artifacts SET path_key=?,file_identity=?,size_bytes=? WHERE id='local'")
      .run(source, [stat.dev, stat.ino, Math.trunc(stat.birthtimeMs)].join(':'), bytes.length);
    await emit('result', DesktopDeliveryTool.Result, result, JSON.stringify({ output: source, sha256: digest }));
    if (options.afterWrite === 'mutate') fs.writeFileSync(source, 'not the original');
    if (options.afterWrite === 'link') fs.linkSync(source, source + '.second');
    if (options.afterWrite === 'revoke') f.disableCloudSync();
    if (options.afterWrite === 'other-task') db.exec("INSERT INTO library_artifact_sessions VALUES('local','other','m2','referenced')");
    store.transaction(() => {
      if (options.afterWrite === 'edit-call') db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='call'")
        .run(JSON.stringify({ ...call, toolInput: {} }));
      if (options.afterWrite === 'long') {
        const add = db.prepare("INSERT INTO cowork_messages VALUES(?,'s','tool_result','',?,1,?)");
        for (let i = 0; i < 170; i++) add.run('extra' + i, JSON.stringify({ remoteRunId: 'run1' }), 3 + i);
      }
      db.prepare("UPDATE cowork_messages SET content=?,sequence=200 WHERE id='m1'").run(options.unselected ? 'done' : '[slides](./final.pptx)');
    });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10);
    try {
      if (options.manualStop) store.updateRun('s', RemoteRunStatus.Cancelling);
      store.updateRun('s', options.manualStop ? RemoteRunStatus.Cancelled : RemoteRunStatus.Succeeded);
    } finally { clock.mockRestore(); }
    if (options.followUp) { store.beginRun('s', 'run2', 'phone-cmd'); store.markRunDispatched('s'); }
    if (options.reconnect) f.reconnect();
    await f.tick(); await f.tick();
    if (options.late) db.exec("INSERT OR IGNORE INTO library_artifact_sessions VALUES('local','s','m1','referenced')");
    await f.tick(); await f.tick();
    return { f, bytes };
  }

  it.each([{ manualStop: true, count: 10 }, { manualStop: true, phone: true, reconnect: true, followUp: true },
    { late: true }, { mobileSession: true }, { count: 256 }, { script: true }, { count: 10000 },
    { reconnect: true }, { followUp: true }, { afterWrite: 'long' as const }, { phone: true },
    { phone: true, mobileSession: true }, { phone: true, mobileSession: true, late: true }, { phone: true, script: true },
    { phone: true, count: 256 }, { phone: true, count: 10000 }, { phone: true, reconnect: true }, { phone: true, followUp: true }])(
    'delivers only once under the existing cloud sync setting %j', async options => {
      const { f, bytes } = await run(options);
      expect(f.uploads.size).toBe(1);
      expect(f.bytes.get('asset1')).toEqual(bytes);
      expect(f.jobs()[0].completedPublications).toHaveLength(1);
      expect(f.jobs()[0].references.m1.runId).toBe('run1');
    });
  it.each([{ manualStop: true, count: 10, afterWrite: 'mutate' as const }, { manualStop: true, count: 10, failed: true },
    { phone: true, origin: null }, { phone: true, origin: LocalDispatchOrigin.Im },
    { phone: true, origin: LocalDispatchOrigin.Cron }, { phone: true, origin: LocalDispatchOrigin.Unknown },
    { phone: true, wrongOriginOwner: true }, { alreadyExists: true }, { cloudOff: true },
    { omitLive: true }, { fakeDigest: true }, { afterWrite: 'mutate' as const }, { afterWrite: 'link' as const },
    { afterWrite: 'edit-call' as const }, { afterWrite: 'revoke' as const }, { afterWrite: 'other-task' as const },
    { failed: true }, { unselected: true }])('does not expand admission for %j', async options => {
    expect((await run(options)).f.uploads.size).toBe(0);
  });
  it.each(Object.values(DesktopDeliveryRollout).flatMap(mode => [{ mode, phone: false }, { mode, phone: true }]))(
    'keeps the operational rollback mode %j independent of settings', async ({ mode, phone }) => {
      vi.stubEnv('LOBSTERAI_DESKTOP_DELIVERY', mode);
      try { expect((await run({ phone, mobileSession: phone })).f.uploads.size).toBe(0); }
      finally { vi.unstubAllEnvs(); }
    });
  it.each([false, true])('preserves the phone report and four charts in a phone-created session %s', async mobileSession => {
    const f = fixture(false, true, 'report.md', 4194304, undefined, { phone: true, mobileSession });
    const root = path.dirname(f.source);
    fs.unlinkSync(f.source);
    f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; DELETE FROM library_artifact_sessions');
    for (let i = 0; i < 257; i++) fs.writeFileSync(path.join(root, String(i)), '');
    await f.tick();
    await f.prepareDelivery();
    const names = ['revenue', 'costs', 'earnings', 'margin'].map(name => name + '.png');
    const images = names.map(name => '![' + name + '](./charts/' + name + ')').join('\n');
    const report = '# Results\n' + images;
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SAAAAABJRU5ErkJggg==', 'base64');
    const emit = async (seq: number, type: string, data: Record<string, unknown>) => {
      const id = 'step' + seq;
      const metadata = { remoteRunId: 'run1', ...data };
      f.store.transaction(() => f.db.prepare("INSERT INTO cowork_messages VALUES(?,'s',?,'',?,1,?)")
        .run(id, type, JSON.stringify(metadata), seq));
      await observeDesktopTool(f.store, 's', 'run1', id, type, metadata);
    };
    await emit(1, DesktopDeliveryTool.Call, { toolUseId: 'charts', toolName: DesktopDeliveryTool.Bash,
      toolInput: { command: 'python3 charts.py --output charts/revenue.png' } });
    await new Promise(resolve => setTimeout(resolve, 16));
    fs.mkdirSync(path.join(root, 'charts'));
    for (const name of names) {
      const file = path.join(root, 'charts', name);
      fs.writeFileSync(file, png);
      f.db.prepare("INSERT INTO library_local_artifacts VALUES(?,?,?,'',1,'png',?,'available',?)")
        .run(path.parse(name).name, file, name, png.length, file);
    }
    await emit(2, DesktopDeliveryTool.Result, { toolUseId: 'charts', isFinal: true, toolResultDetails: { exitCode: 0 } });
    await emit(3, DesktopDeliveryTool.Call, { toolUseId: 'report', toolName: 'write', toolInput: { file_path: f.source, content: report } });
    fs.writeFileSync(f.source, report);
    await emit(4, DesktopDeliveryTool.Result, { toolUseId: 'report', isFinal: true });
    f.store.transaction(() => f.db.prepare("UPDATE cowork_messages SET content=?,sequence=5 WHERE id='m1'")
      .run('[Report](./report.md)\n' + images));
    await new Promise(resolve => setTimeout(resolve, 16));
    f.store.updateRun('s', 'succeeded');
    for (let i = 0; i < 4; i++) await f.tick();
    expect(f.uploads.size).toBe(5);
    expect(f.jobs()).toHaveLength(5);
    for (const job of f.jobs()) {
      expect(job.references.m1.runId).toBe('run1');
      expect(job.completedPublications).toHaveLength(1);
      expect(f.bytes.get(job.references.m1.latest.assetId)).toEqual(job.localArtifactId === 'local' ? Buffer.from(report) : png);
    }
  });
  it.each([false, true])('retains an explanation for late cards and lets the owner explicitly send the current version once (phone=%s)', async phone => {
    const { f, bytes } = await run({ phone, mobileSession: phone, omitLive: true, late: true });
    expect(f.jobs()[0]?.rejectedMessages?.m1?.reason).toBe(RemoteFileReason.Final);
    const ticket = (await f.delivery(list)).items?.[0]?.ticket;
    expect(ticket).toBeTruthy();
    const send = { ...request, action: DesktopDeliveryAction.Send, ticket: ticket! } as const;
    expect((await f.delivery(send)).state).toBe(DesktopDeliveryState.Queued);
    await f.delivery(send);
    await f.tick(); await f.tick();
    expect(f.uploads.size).toBe(1);
    expect(f.bytes.get('asset1')).toEqual(bytes);
    expect(f.jobs()[0].references.m1.pinned).toBe(false);
    expect(f.jobs()[0].rejectedMessages?.m1).toBeUndefined();
  });
  it.each([[403, DesktopDeliveryState.Failed], [503, DesktopDeliveryState.Retrying]] as const)(
    'shows the actual file status after a publication error (%i)', async (status, state) => {
      const { f } = await run({ omitLive: true });
      const ticket = (await f.delivery(list)).items?.[0]?.ticket;
      expect(ticket).toBeTruthy();
      f.hook(route => route === '/devices/pc/artifacts'
        ? new Response(JSON.stringify({ code: status, data: {} }), { status }) : undefined);
      await f.delivery({ ...request, action: DesktopDeliveryAction.Send, ticket: ticket! });
      await f.tick(); await f.tick();
      const item = (await f.delivery(list)).items?.[0];
      expect(item?.state).toBe(state);
      expect(item?.ticket).toBeUndefined();
      expect(f.uploads.size).toBe(0);
    });
  it('resumes a manual publication by upload ID after yielding to live work', async () => {
    const { f, bytes } = await run({ omitLive: true, partBytes: 1024 });
    const ticket = (await f.delivery(list)).items?.[0]?.ticket;
    expect(ticket).toBeTruthy();
    let yielded = false;
    f.hook(pathname => {
      if (!yielded && pathname.endsWith('/parts/1')) {
        yielded = true;
        void f.wake();
      }
    });
    await f.delivery({ ...request, action: DesktopDeliveryAction.Send, ticket: ticket! });
    for (let i = 0; i < 6; i++) await f.tick();
    expect(yielded).toBe(true);
    expect(f.uploads.size).toBe(1);
    expect(f.calls.filter(call => call.pathname.endsWith('/parts/1'))).toHaveLength(1);
    expect(f.bytes.get('asset1')).toEqual(bytes);
    expect(f.jobs()[0].completedPublications).toHaveLength(1);
  });
  it.each(['replace', 'switch', 'unbound', 'expired', 'route', 'epoch', 'run-target', 'sync-target', 'disabled'] as const)('rechecks the selection on submit (%s)', async scenario => {
    const { f } = await run({ omitLive: true });
    const ticket = (await f.delivery(list)).items?.[0]?.ticket;
    expect(ticket).toBeTruthy();
    if (scenario === 'replace') fs.writeFileSync(f.source, 'changed');
    if (scenario === 'switch') f.switchOwner();
    if (scenario === 'disabled') f.disableCloudSync();
    if (scenario === 'unbound') f.db.exec('DELETE FROM library_artifact_sessions');
    if (scenario === 'run-target') f.store.put('syncRunTarget:run1', 'another-target');
    if (scenario === 'sync-target') f.db.exec("UPDATE remote_sync SET sync_environment='https://different.invalid'");
    if (scenario === 'route') { f.rotateConnection(); await f.tick(); }
    if (scenario === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301_000);
    const expectedAccountEpoch = scenario === 'epoch' ? 'changed' : request.expectedAccountEpoch;
    expect((await f.delivery({ ...request, expectedAccountEpoch, action: DesktopDeliveryAction.Send, ticket: ticket! })).state)
      .not.toBe(DesktopDeliveryState.Queued);
    await f.tick(); expect(f.uploads.size).toBe(0);
  });

  it.each(Object.values(DesktopDeliveryRollout))(
    'blocks mobile evidence only when LOBSTERAI_MOBILE_DELIVERY_EVIDENCE=%s', async mode => {
      vi.stubEnv(MOBILE_DELIVERY_EVIDENCE_ENV, mode);
      try {
        expect((await run({ phone: true, mobileSession: true })).f.uploads.size).toBe(0);
        expect((await run({ phone: false, mobileSession: false })).f.uploads.size).toBe(1);
      } finally {
        vi.unstubAllEnvs();
      }
    });

  it.each([
    ['bundle.ZIP', 'unindexed'], ['draft.doc', 'indexed'], ['slides.ppt', 'unindexed'],
    ['mismatch.zip', 'digest'], ['replaced.zip', 'identity'], ['private.zip', 'denied'],
    ['unclaimed.zip', 'no receipt'], ['.hidden.zip', 'hidden'], ['program.exe', 'other exclusion'],
    ['inactive.zip', 'wrong owner'], ['origin.zip', 'wrong origin'], ['alias.zip', 'hard link'],
  ] as const)('explains a verified explicit delivery without uploading %s (%s)', async (name, condition) => {
    const f = fixture(false, true, name, 4194304, undefined, { phone: true, mobileSession: true });
    f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; DELETE FROM library_artifact_sessions');
    fs.unlinkSync(f.source);
    await f.tick(); await f.prepareDelivery();
    const bytes = Buffer.from('local only');
    fs.writeFileSync(f.source, bytes);
    const stat = fs.statSync(f.source);
    const identity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    if (condition === 'indexed') {
      // A stale catalog label must not replace the verified basename with a private path.
      f.db.prepare('UPDATE library_local_artifacts SET file_name=?,file_identity=?').run(f.source, `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}`);
      f.db.exec("INSERT INTO library_artifact_sessions VALUES('local','s','m1','created')");
    }
    if (condition === 'hard link') fs.linkSync(f.source, f.source + '.link');
    if (condition !== 'no receipt') new RemoteDeliveryLedger(f.db).record({
      receiptId: 'rec-1', sessionId: 's', runId: 'run1', callId: 'c-deliver',
      ownerHash: condition === 'wrong owner' ? payloadHash({ ...owner, userId: 'other' }) : payloadHash(owner),
      origin: condition === 'wrong origin' ? LocalDispatchOrigin.Local : LocalDispatchOrigin.Mobile, filePath: f.source,
      fileIdentity: condition === 'identity' ? 'stale' : identity, sizeBytes: bytes.length,
      sha256: condition === 'digest' ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex'),
      sourceKind: DeliveryReceiptSource.DeliverTool, syncEligibility: DeliverySyncEligibility.Eligible,
    });
    if (condition === 'denied') f.setReadable(false);
    f.store.updateRun('s', 'succeeded');
    await f.tick(); await f.tick(); f.reconnect(); await f.tick();
    const message = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === 'm1');
    const cards = message?.payload.message.blocks.filter((block: { type: string }) => block.type === 'artifact');
    const { revision } = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const live = projectLiveMessage(f.db, { database: '', localId: 's', sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc', owner, objectId: 'm1', revision: String(revision), environment: 'https://example.invalid' });
    expect(live?.payload.blocks.filter((block: { type: string }) => block.type === 'artifact')).toEqual(cards);
    if (condition === 'indexed' || condition === 'unindexed') {
      expect(cards).toEqual([expect.objectContaining({ name, availability: 'desktop_only', reason: RemoteFileReason.Type, sizeBytes: String(bytes.length) })]);
      expect(cards[0]).not.toHaveProperty('assetId');
      expect(JSON.stringify(cards)).not.toContain(f.source);
    } else expect(cards).toEqual([]);
    expect(f.uploads.size).toBe(0);
    expect(f.calls.some(call => call.pathname.includes('/artifacts'))).toBe(false);
  });

  it('publishes an eligible deliver_tool receipt in a >256 directory without a markdown link', async () => {
    const f = fixture(false, true, 'deck.pptx', 4194304, undefined, { phone: true, mobileSession: true });
    f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; DELETE FROM library_artifact_sessions');
    const root = path.dirname(f.source);
    const bytes = Buffer.from(buildBlankSlidesBytes());
    fs.unlinkSync(f.source);
    for (let i = fs.readdirSync(root).length; i < 257; i++) fs.writeFileSync(path.join(root, 'n' + i), '');
    await f.tick();
    await f.prepareDelivery();
    await new Promise(resolve => setTimeout(resolve, 20));
    fs.writeFileSync(f.source, bytes);
    const stat = fs.statSync(f.source);
    const identity = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const ledger = new RemoteDeliveryLedger(f.db);
    ledger.record({
      receiptId: 'rec-1',
      sessionId: 's',
      runId: 'run1',
      callId: 'c-deliver',
      ownerHash: payloadHash(owner),
      origin: LocalDispatchOrigin.Mobile,
      filePath: f.source,
      fileIdentity: identity,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sourceKind: DeliveryReceiptSource.DeliverTool,
      syncEligibility: DeliverySyncEligibility.Eligible,
    });
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content='Finished without link',sequence=10 WHERE id='m1'").run();
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    f.store.updateRun('s', 'succeeded');
    await f.tick(); await f.tick();
    expect(f.uploads.size).toBe(1);
    expect(f.bytes.get('asset1')).toEqual(bytes);
    expect(ledger.listForRun('s', 'run1', payloadHash(owner))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32').each([true, false])(
    'rechecks an explicit HTML delivery after chmod (matching digest: %s)', async matchingDigest => {
      const f = fixture(false, true, 'resume.html', 4194304, undefined, { phone: true, mobileSession: true });
      f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; DELETE FROM library_artifact_sessions');
      fs.unlinkSync(f.source);
      await f.tick();
      await f.prepareDelivery();
      const bytes = Buffer.from('<!doctype html><title>Resume</title>');
      fs.writeFileSync(f.source, bytes, { mode: 0o600 });
      const stat = fs.statSync(f.source);
      new RemoteDeliveryLedger(f.db).record({
        receiptId: 'rec-html', sessionId: 's', runId: 'run1', callId: 'deliver-html',
        ownerHash: payloadHash(owner), origin: LocalDispatchOrigin.Mobile, filePath: f.source,
        fileIdentity: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(matchingDigest ? bytes : Buffer.alloc(bytes.length)).digest('hex'),
        sourceKind: DeliveryReceiptSource.DeliverTool, syncEligibility: DeliverySyncEligibility.Eligible,
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      fs.chmodSync(f.source, 0o644);
      expect(fs.statSync(f.source).ctimeMs).not.toBe(stat.ctimeMs);
      f.store.transaction(() => {
        f.db.prepare("UPDATE cowork_messages SET content='[Resume](./resume.html)',sequence=10 WHERE id='m1'").run();
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      f.store.updateRun('s', 'succeeded');
      await f.tick(); await f.tick();
      expect(f.uploads.size).toBe(matchingDigest ? 1 : 0);
      const message = f.store.snapshot('s').records.find(row => row.eventType === 'message.upsert' && row.payload.message.messageId === 'm1');
      const card = message?.payload.message.blocks.find((block: { type: string }) => block.type === 'artifact');
      if (matchingDigest) {
        expect(f.bytes.get('asset1')).toEqual(bytes);
        expect(card).toMatchObject({ availability: 'ready', mimeType: 'text/html', artifactVersion: '1' });
      } else {
        expect(card).toMatchObject({ availability: 'desktop_only', reason: RemoteFileReason.Source });
      }
    },
  );

  it('does not auto-upload a needs_confirmation deliver_tool receipt even in a <=256 directory', async () => {
    const f = fixture(false, true, 'copy.pptx', 4194304, undefined, { phone: true, mobileSession: true });
    f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; DELETE FROM library_artifact_sessions');
    const bytes = Buffer.from(buildBlankSlidesBytes());
    fs.unlinkSync(f.source);
    await f.tick();
    await f.prepareDelivery();
    await new Promise(resolve => setTimeout(resolve, 20));
    fs.writeFileSync(f.source, bytes);
    const stat = fs.statSync(f.source);
    const ledger = new RemoteDeliveryLedger(f.db);
    ledger.record({
      receiptId: 'rec-nc',
      sessionId: 's',
      runId: 'run1',
      callId: 'c-deliver',
      ownerHash: payloadHash(owner),
      origin: LocalDispatchOrigin.Mobile,
      filePath: f.source,
      fileIdentity: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      sourceKind: DeliveryReceiptSource.DeliverTool,
      syncEligibility: DeliverySyncEligibility.NeedsConfirmation,
    });
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content='[copy](./copy.pptx)',sequence=10 WHERE id='m1'").run();
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    f.store.updateRun('s', 'succeeded');
    await f.tick(); await f.tick();
    expect(f.uploads.size).toBe(0);
    const rev = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const live = projectLiveMessage(f.db, {
      database: '',
      localId: 's',
      sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc',
      owner,
      objectId: 'm1',
      revision: String(rev.revision),
      environment: 'https://example.invalid',
    });
    const blocks = live?.payload.blocks.filter((block: { type: string }) => block.type === 'artifact') ?? [];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ name: 'copy.pptx', availability: 'desktop_only' });
    expect('reason' in blocks[0]).toBe(false);
  });

  it('publishes an edited pre-existing file via hook_edit in a >256 directory and honors LOBSTERAI_EXPLICIT_DELIVERY=off', async () => {
    const runHookEdit = async () => {
      const f = fixture(false, true, 'existing.pptx', 4194304, undefined, { phone: true, mobileSession: true });
      f.db.exec("ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; UPDATE library_artifact_sessions SET relation_kind='referenced'");
      const root = path.dirname(f.source);
      const initial = Buffer.from(buildBlankSlidesBytes());
      fs.writeFileSync(f.source, initial);
      for (let i = fs.readdirSync(root).length; i < 257; i++) fs.writeFileSync(path.join(root, 'e' + i), '');
      await f.tick();
      await f.prepareDelivery();
      await new Promise(resolve => setTimeout(resolve, 20));
      const updated = Buffer.concat([initial, Buffer.from('v2')]);
      fs.writeFileSync(f.source, updated);
      const stat = fs.statSync(f.source);
      new RemoteDeliveryLedger(f.db).record({
        receiptId: 'rec-edit',
        sessionId: 's',
        runId: 'run1',
        callId: 'c-edit',
        ownerHash: payloadHash(owner),
        origin: LocalDispatchOrigin.Mobile,
        filePath: f.source,
        fileIdentity: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
        sizeBytes: updated.length,
        sha256: createHash('sha256').update(updated).digest('hex'),
        sourceKind: DeliveryReceiptSource.HookEdit,
        syncEligibility: DeliverySyncEligibility.Eligible,
      });
      f.store.transaction(() => {
        // The edit receipt seals the final version, superseding the initial write.
        const insert = f.db.prepare("INSERT INTO cowork_messages VALUES(?,'s',?,'',?,1,?)");
        const meta = { remoteRunId: 'run1', toolUseId: 'draft' };
        insert.run('draft-call', 'tool_use', JSON.stringify({ ...meta, toolName: 'write',
          toolInput: { file_path: f.source, content: 'draft' } }), 2);
        insert.run('draft-result', 'tool_result', JSON.stringify({ ...meta, isFinal: true }), 3);
        f.db.prepare("UPDATE cowork_messages SET content='[deck](./existing.pptx)',sequence=10 WHERE id='m1'").run();
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      f.store.updateRun('s', 'succeeded');
      await f.tick(); await f.tick();
      return { f, updated };
    };

    const enabled = await runHookEdit();
    expect(enabled.f.uploads.size).toBe(1);
    expect(enabled.f.bytes.get('asset1')).toEqual(enabled.updated);

    vi.stubEnv(EXPLICIT_DELIVERY_ENV, DesktopDeliveryRollout.Off);
    try {
      expect((await runHookEdit()).f.uploads.size).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('projects blocked unindexed outcomes immediately and reconciles after restart without duplicates', async () => {
    const f = fixture(false, true, 'late.pptx', 4194304, undefined, { phone: true, mobileSession: true });
    f.db.exec('ALTER TABLE library_local_artifacts ADD COLUMN path_key TEXT; DELETE FROM library_artifact_sessions');
    const root = path.dirname(f.source);
    const bytes = Buffer.from(buildBlankSlidesBytes());
    fs.unlinkSync(f.source);
    for (let i = fs.readdirSync(root).length; i < 257; i++) fs.writeFileSync(path.join(root, 'l' + i), '');
    await f.tick();
    await f.prepareDelivery();
    await new Promise(resolve => setTimeout(resolve, 20));
    fs.writeFileSync(f.source, bytes);
    const stat = fs.statSync(f.source);
    f.db.prepare("UPDATE library_local_artifacts SET path_key=?,file_identity=?,size_bytes=? WHERE id='local'")
      .run(f.source, `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}`, bytes.length);
    f.store.transaction(() => {
      f.db.prepare("UPDATE cowork_messages SET content='[slides](./late.pptx)',sequence=10 WHERE id='m1'").run();
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    f.store.updateRun('s', 'succeeded');
    await f.tick(); await f.tick();

    expect(f.store.entries(FILE_DELIVERY_OUTCOME_PREFIX)).toHaveLength(1);
    const revBefore = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const beforeIndex = projectLiveMessage(f.db, {
      database: '',
      localId: 's',
      sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc',
      owner,
      objectId: 'm1',
      revision: String(revBefore.revision),
      environment: 'https://example.invalid',
    });
    expect(beforeIndex?.payload.blocks.filter((b: { type: string }) => b.type === 'artifact')).toEqual([
      expect.objectContaining({ name: 'late.pptx', availability: 'desktop_only', reason: RemoteFileReason.Final }),
    ]);

    // Drop in-memory waiting map via reconnect, then let library_artifact_sessions arrive late.
    f.reconnect();
    f.db.exec("INSERT OR IGNORE INTO library_artifact_sessions VALUES('local','s','m1','referenced')");
    await f.tick(); await f.tick();
    expect(f.store.entries(FILE_DELIVERY_OUTCOME_PREFIX)).toHaveLength(0);
    expect(f.jobs()[0]?.rejectedMessages?.m1?.reason).toBe(RemoteFileReason.Final);
    const revAfter = f.db.prepare("SELECT revision FROM remote_live_revisions WHERE session_id='s' AND object_id='m1'").get() as { revision: number };
    const afterIndex = projectLiveMessage(f.db, {
      database: '',
      localId: 's',
      sessionId: f.store.sync('s')!.session_id,
      deviceId: 'pc',
      owner,
      objectId: 'm1',
      revision: String(revAfter.revision),
      environment: 'https://example.invalid',
    });
    expect(afterIndex?.payload.blocks.filter((b: { type: string }) => b.type === 'artifact')).toHaveLength(1);
  });
});
