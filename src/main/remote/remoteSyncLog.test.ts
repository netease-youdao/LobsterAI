import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthRefreshFailureKind, AuthSessionStatus } from '../../shared/auth/constants';
import { RemoteConnectionReason } from '../../shared/remote/constants';
import { RemoteImportValidation } from '../../shared/remote/retention';
import { AuthSessionRequestError } from '../libs/authSessionManager';
import { RemoteLiveEncodingError } from './remoteLiveMetadata';
import { RemoteNetworkError } from './remoteNetworkError';
import { RemoteNetworkFailure, RemoteSocketCloseReason, RemoteSocketStage } from './remoteNetworkProtocol';
import { RemoteSecurityJournalError } from './remoteSecurityJournal';
import {
  RemoteAvailabilityDiagnosticError,
  remoteBridgeFailureMetadata,
  RemoteConnectionDiagnostic,
  remoteDiagnosticLog,
  remoteDiagnosticRoute,
  RemoteInputDiagnostic,
  remoteSyncErrorMetadata,
  remoteSyncEventMetadata,
  remoteSyncRequestId,
  remoteSyncRequestMetadata,
  remoteSyncResultMetadata,
} from './remoteSyncLog';

const logged = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('./remoteLogSink', () => ({ enqueueRemoteLog: (_level: string, _message: string, fields: Record<string, unknown>) => { logged.push(fields); } }));
beforeEach(() => { logged.length = 0; });

const requestId = '6dac1fc3-8d89-40f0-98c5-eb753c18062c';
const privateText = 'private conversation /Users/test/private.txt Bearer secret-token';

function messageEvent() {
  return { eventId: 'event-1', sourceSeq: '17', eventType: 'message.upsert', occurredAt: '2026-09-14T01:00:00Z',
    payload: { message: { messageId: 'message-1', revision: '3', ordinal: '4', runId: 'run-2', status: 'streaming',
      content: privateText, attachments: [{ path: privateText }], input: { token: privateText } } } };
}

describe('remote sync diagnostic metadata', () => {
  it('classifies the bridge failure without logging credentials, request keys or untrusted paths', () => {
    for (const [path, stage] of [['/capabilities', 'capabilities'], ['/devices/register', 'registration'],
      ['/connection-tickets', 'ticket'], ['/devices/private-host/settings', 'settings'], ['/device-connections', 'connections'],
      ['/private-host', 'request']]) {
      const meta = remoteBridgeFailureMetadata(new Error('private-host'), `1:POST:${path}?secret=private-host`);
      expect(meta.stage).toBe(stage);
      expect(JSON.stringify(meta)).not.toContain('private-host');
    }
    expect(remoteBridgeFailureMetadata({ httpStatus: 401 }, '1:POST:/connection-tickets').stage).toBe('authentication');
    expect(remoteBridgeFailureMetadata({ code: 40100 }, '1:POST:/connection-tickets').stage).toBe('authentication');
    expect(remoteBridgeFailureMetadata({ name: 'RemoteSecurityJournalError' }).stage).toBe('local_recovery');
  });
  it('separates endpoint, route epoch and local classification failures without logging URLs', () => {
    const route = remoteDiagnosticRoute('/devices/private-host/commands/unresolved?cursor=secret');
    expect(route).toBe('/devices/:deviceId/commands/unresolved');
    expect(remoteDiagnosticRoute('/devices/private-host/sync-repair-candidates?cursor=secret')).toBe('/devices/:deviceId/sync-repair-candidates');
    expect(remoteDiagnosticRoute('/device-connections?secret=hidden')).toBe('/device-connections');
    expect(remoteSyncRequestMetadata('/device-connections', {})).toMatchObject({ operation: 'connection' });
    expect(remoteSyncErrorMetadata({ data: { limitKind: 'database_admission' } })).toMatchObject({ limitKind: 'database_admission' });
    expect(remoteSyncErrorMetadata({ data: { limitKind: privateText } })).not.toHaveProperty('limitKind');
    expect(remoteSyncRequestMetadata('/devices/desktop/commands/unresolved?cursor=secret', {})).toMatchObject({ operation: 'command_poll' });
    expect(remoteDiagnosticRoute('/private/secret')).toBeNull();
    const fields = { routeEpoch: 1234, targetId: 'target-a', lane: 'control', method: 'GET', apiVersion: 4,
      routeTemplate: route, error: Object.assign(new Error('request failed'), { httpStatus: 500, code: 500 }) };
    remoteDiagnosticLog('remote.request.completed', fields, 'warn');
    remoteDiagnosticLog('remote.request.completed', fields, 'warn');
    remoteDiagnosticLog('remote.request.completed', { ...fields, routeEpoch: 1235 }, 'warn');
    remoteDiagnosticLog('remote.request.completed', { ...fields, routeTemplate: '/control/facts/batches' }, 'warn');
    remoteDiagnosticLog('remote.request.completed', { ...fields, stage: 'local_classification', localSessionId: 'deleted-task',
      error: new Error('REMOTE_DELETION_BINDING_UNRESOLVED') }, 'warn');
    expect(logged).toHaveLength(4);
    expect(logged[0]).toMatchObject({ routeEpoch: 1234, targetId: 'target-a', routeTemplate: route, method: 'GET', apiVersion: 4 });
    expect(logged[3]).toMatchObject({ stage: 'local_classification', localSessionId: 'deleted-task', error: { validation: 'REMOTE_DELETION_BINDING_UNRESOLVED' } });
    expect(JSON.stringify(logged)).not.toMatch(/private-host|cursor|secret/);
  });
  it('keeps event identities and versions while excluding conversation and tool contents', () => {
    expect(remoteSyncEventMetadata(messageEvent(), 0)).toEqual({ index: 0, eventType: 'message.upsert', eventId: 'event-1',
      sourceSeq: '17', objectId: 'message-1', revision: '3', runId: 'run-2', runStatusVersion: null,
      status: 'streaming', controlVersion: null, ordinal: '4' });
    const tool = remoteSyncEventMetadata({ eventId: 'event-2', sourceSeq: '18', eventType: 'tool.upsert',
      payload: { tool: { toolCallId: 'tool-1', revision: '2', runId: 'run-2', status: 'succeeded',
        name: privateText, input: privateText, output: privateText, path: privateText } } }, 1);
    expect(tool).toMatchObject({ eventId: 'event-2', sourceSeq: '18', objectId: 'tool-1', revision: '2', status: 'succeeded' });
    expect(JSON.stringify(tool)).not.toContain(privateText);
    expect(remoteSyncEventMetadata({ eventType: 'run.updated', payload: { run: { runId: 'run-2',
      statusVersion: '8', status: 'running', controlVersion: '9', title: privateText } } }, 2))
      .toMatchObject({ objectId: 'run-2', revision: '8', status: 'running', controlVersion: '9' });
    expect(remoteSyncEventMetadata({ eventType: 'session.upsert', payload: { session: { sessionId: 'session-1',
      title: privateText, run: { runId: 'run-2', statusVersion: '8', status: 'running' }, controlVersion: '9' } } }, 3))
      .toMatchObject({ objectId: 'session-1', runId: 'run-2', runStatusVersion: '8', controlVersion: '9' });
  });

  it('uses a bounded request field allowlist and never includes owner, tokens, bodies or paths', () => {
    const raw = { batchId: 'b'.repeat(64), deviceId: 'desktop', localSessionId: 'local', sessionId: 'session',
      mode: 'online', connectionGeneration: '12', expectedSourceSeq: '16', expectedServerSeq: '24',
      events: [messageEvent()], owner: { userId: privateText, scopeKey: privateText },
      token: privateText, credential: privateText, path: privateText, arbitrary: privateText };
    const metadata = remoteSyncRequestMetadata('/sync/batches', raw);
    expect(metadata).toMatchObject({ operation: 'batch', batchId: raw.batchId, deviceId: 'desktop',
      connectionGeneration: '12', firstSourceSeq: '17', lastSourceSeq: '17', recordCount: 1,
      eventTypes: { 'message.upsert': 1 } });
    expect(Object.keys(metadata!).sort()).toEqual(['operation', 'batchId', 'importId', 'localSessionId', 'sessionId', 'deviceId',
      'mode', 'connectionGeneration', 'baseSourceSeq', 'expectedSourceSeq', 'expectedServerSeq', 'expectedStateVersion',
      'partNo', 'partCount', 'recordCounts', 'recordCount', 'eventTypes', 'firstSourceSeq', 'lastSourceSeq', 'events'].sort());
    expect(JSON.stringify(metadata)).not.toContain(privateText);
    expect(remoteSyncRequestMetadata('/sync/imports/import-1/parts/2', { payload: { records: [messageEvent()] }, token: privateText }))
      .toMatchObject({ operation: 'import.part', importId: 'import-1', partNo: 2, recordCount: 1 });
    expect(remoteSyncRequestMetadata('/sync/imports/import-1/commit', { expectedStateVersion: '3' }))
      .toMatchObject({ operation: 'import.commit', importId: 'import-1', expectedStateVersion: '3' });
    expect(remoteSyncRequestMetadata('/devices/private-host/settings', raw)).toBeNull();
  });

  it('reports only known manifest record counts without changing the inline record count', () => {
    const metadata = remoteSyncRequestMetadata('/sync/imports', { manifest: { partCount: 2,
      recordCounts: { 'session.upsert': 0, 'message.upsert': 8, 'run.updated': Number.MAX_SAFE_INTEGER,
        'question.updated': 1, 'tool.upsert': -1, 'approval.updated': 1.5, 'message.deleted': Infinity,
        'session.deleted': Number.MAX_SAFE_INTEGER + 1, 'message.delta': 3, [privateText]: 4 },
      title: privateText, records: [messageEvent()], token: privateText } });
    expect(metadata).toMatchObject({ operation: 'import.begin', partCount: 2, recordCount: 0, eventTypes: {},
      recordCounts: { 'session.upsert': 0, 'message.upsert': 8, 'run.updated': Number.MAX_SAFE_INTEGER, 'question.updated': 1 } });
    expect(JSON.stringify(metadata)).not.toContain(privateText);
    const inherited = Object.create({ 'session.upsert': 1 });
    inherited['message.upsert'] = '8'; inherited['run.updated'] = NaN;
    for (const recordCounts of [inherited, null, [], privateText]) {
      expect(remoteSyncRequestMetadata('/sync/imports', { manifest: { recordCounts } })?.recordCounts).toEqual({});
    }
  });

  it('rejects malformed and excessive metadata and caps per-event detail', () => {
    const metadata = remoteSyncRequestMetadata('/sync/batches', { batchId: 'b'.repeat(65), sessionId: privateText,
      deviceId: 'desktop\nforged log', connectionGeneration: '1'.repeat(20), expectedSourceSeq: '-1',
      manifest: { partCount: Number.MAX_SAFE_INTEGER + 1 }, events: Array.from({ length: 1001 }, () => messageEvent()) });
    expect(metadata).toMatchObject({ batchId: null, sessionId: null, deviceId: null, connectionGeneration: null,
      expectedSourceSeq: null, partCount: null, recordCount: 1001, eventTypes: { 'message.upsert': 1000 } });
    expect(metadata!.events).toHaveLength(100);
    expect(remoteSyncEventMetadata({ eventId: 'e'.repeat(65), sourceSeq: '1'.repeat(20), eventType: privateText,
      payload: { message: { messageId: privateText, status: privateText, revision: '1.5', ordinal: '-1' } } }, 0))
      .toMatchObject({ eventType: 'unknown', eventId: null, sourceSeq: null, objectId: null, status: null, revision: null, ordinal: null });
    expect(remoteSyncRequestId(requestId)).toBe(requestId);
    for (const invalid of [null, 123, privateText, `${requestId}\n`, 'a'.repeat(128)]) expect(remoteSyncRequestId(invalid)).toBeNull();
  });

  it('logs only known validation messages and safe error codes, watermarks and request IDs', () => {
    const error = Object.assign(new Error(privateText), { code: 47025, httpStatus: 409, requestId, stack: privateText,
      data: { reason: 'RESYNC_REQUIRED', reasonDetail: 'GAP', currentSourceSeq: '16', currentServerSeq: '24',
        expectedSourceSeq: '17', activeImportId: 'import-1', request: privateText, token: privateText, message: privateText } });
    const metadata = remoteSyncErrorMetadata(error);
    expect(metadata).toEqual({ code: 47025, httpStatus: 409, reason: 'RESYNC_REQUIRED', reasonDetail: 'GAP', requestId,
      validation: null, errorType: 'Error', expectedSourceSeq: '17', currentSourceSeq: '16', currentServerSeq: '24', activeImportId: 'import-1' });
    expect(JSON.stringify(metadata)).not.toContain(privateText);
    expect(remoteSyncErrorMetadata(new Error('Remote ACK outside durable local bounds')).validation)
      .toBe('Remote ACK outside durable local bounds');
    expect(remoteSyncErrorMetadata(Object.assign(new Error(RemoteImportValidation.MissingSummary), {
      code: RemoteImportValidation.Code, httpStatus: 400, data: { reason: RemoteImportValidation.Reason },
    }))).toMatchObject({ validation: RemoteImportValidation.MissingSummary,
      code: RemoteImportValidation.Code, httpStatus: 400, reason: RemoteImportValidation.Reason });
    expect(remoteSyncErrorMetadata(new Error(`${RemoteImportValidation.MissingSummary}: ${privateText}`)).validation).toBeNull();
    expect(remoteSyncErrorMetadata({ message: privateText, name: privateText, code: -1, httpStatus: Infinity,
      requestId: privateText, data: { requestId, reason: 'R'.repeat(81), reasonDetail: privateText, currentSourceSeq: privateText } }))
      .toMatchObject({ code: null, httpStatus: null, validation: null, requestId, reason: null, reasonDetail: null, currentSourceSeq: null, errorType: 'Error' });
  });

  it('summarizes ACK results without serializing arbitrary response data', () => {
    expect(remoteSyncResultMetadata({ sessionId: 'session', deviceId: 'desktop', importId: 'import', batchId: 'batch',
      state: 'committed', stateVersion: '2', committedSourceSeq: '17', committedSeq: '24', body: privateText, token: privateText }))
      .toEqual({ sessionId: 'session', deviceId: 'desktop', importId: 'import', batchId: 'batch', state: 'committed',
        stateVersion: '2', committedSourceSeq: '17', committedSeq: '24' });
    expect(remoteSyncResultMetadata({ sessionId: privateText, state: privateText, committedSeq: '9'.repeat(20) }))
      .toMatchObject({ sessionId: null, state: null, committedSeq: null });
  });
});

describe('safe authenticated transport diagnostics', () => {
  it('retains a finite local reason hidden by the authenticated wrapper without logging its message or cause', () => {
    const cause = new RemoteNetworkError(RemoteNetworkFailure.AdmissionBusy);
    Object.assign(cause, { stack: privateText, url: privateText, token: privateText });
    const error = new AuthSessionRequestError(AuthSessionStatus.TemporarilyUnavailable, privateText,
      { failureKind: AuthRefreshFailureKind.Network, originalError: cause });
    const metadata = remoteSyncErrorMetadata(error);
    expect(metadata).toMatchObject({ errorType: 'AuthSessionRequestError', authStatus: AuthSessionStatus.TemporarilyUnavailable,
      authFailureKind: AuthRefreshFailureKind.Network, transportFailure: RemoteNetworkFailure.AdmissionBusy, transportErrorType: 'RemoteNetworkError' });
    expect(JSON.stringify(metadata)).not.toContain(privateText);
    expect(metadata).not.toHaveProperty('originalError'); expect(metadata).not.toHaveProperty('stack');
  });
  it('reports only known native error codes and never prints unknown nested properties', () => {
    const cause = Object.assign(new TypeError(privateText), { cause: { code: 'ENOTFOUND', hostname: privateText } });
    const error = new AuthSessionRequestError(AuthSessionStatus.TemporarilyUnavailable, privateText,
      { failureKind: AuthRefreshFailureKind.Network, originalError: cause });
    expect(remoteSyncErrorMetadata(error)).toMatchObject({ transportSystemCode: 'ENOTFOUND', transportErrorType: 'TypeError' });
    cause.cause.code = privateText;
    expect(remoteSyncErrorMetadata(error)).not.toHaveProperty('transportSystemCode');
    expect(JSON.stringify(remoteSyncErrorMetadata(error))).not.toContain(privateText);
  });
});


describe('local input diagnostics', () => {
  it('allows finite input stages and reasons without admitting raw errors, paths or credentials', () => {
    remoteDiagnosticLog(RemoteInputDiagnostic.Event, { preparationId: 'prep', assetId: 'asset', transportRequestId: requestId,
      stage: 'validate', result: 'failed', reason: RemoteInputDiagnostic.HashMismatch, actualBytes: 5, expectedBytes: 5, elapsedMs: 17,
      path: privateText, claimToken: privateText, body: privateText, sha256: privateText, arbitrary: privateText });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ event: RemoteInputDiagnostic.Event, preparationId: 'prep', assetId: 'asset', transportRequestId: requestId,
      stage: 'validate', result: 'failed', reason: RemoteInputDiagnostic.HashMismatch, actualBytes: 5, expectedBytes: 5, elapsedMs: 17 });
    remoteDiagnosticLog(RemoteInputDiagnostic.Event, { preparationId: privateText, assetId: privateText, transportRequestId: 'arbitrary-id',
      stage: privateText, reason: privateText, error: new Error(privateText), actualBytes: -1, expectedBytes: Infinity });
    expect(logged[1]).not.toHaveProperty('preparationId'); expect(logged[1]).not.toHaveProperty('assetId');
    expect(logged[1]).not.toHaveProperty('stage'); expect(logged[1]).not.toHaveProperty('reason');
    expect(logged[1]).not.toHaveProperty('transportRequestId'); expect(logged[1]).not.toHaveProperty('actualBytes');
    expect(JSON.stringify(logged)).not.toContain(privateText);
  });
  it('does not suppress failures for a different preparation, asset or stage', () => {
    const fields = { preparationId: 'dedup-prep', assetId: 'dedup-asset', stage: 'download', result: 'failed', reason: 'REQUEST_FAILED' };
    remoteDiagnosticLog(RemoteInputDiagnostic.Event, fields, 'warn');
    remoteDiagnosticLog(RemoteInputDiagnostic.Event, fields, 'warn');
    remoteDiagnosticLog(RemoteInputDiagnostic.Event, { ...fields, preparationId: 'dedup-other-prep' }, 'warn');
    remoteDiagnosticLog(RemoteInputDiagnostic.Event, { ...fields, assetId: 'dedup-other-asset' }, 'warn');
    remoteDiagnosticLog(RemoteInputDiagnostic.Event, { ...fields, stage: 'decode' }, 'warn');
    expect(logged).toHaveLength(4);
  });
});


describe('safe live-encoding diagnostics', () => {
  it('retains only exact encoder error codes and bounded numeric evidence', () => {
    for (const code of Object.values(RemoteLiveEncodingError)) {
      expect(remoteSyncErrorMetadata(new Error(code)).validation).toBe(code);
      expect(remoteSyncErrorMetadata(new Error(`${code}: ${privateText}`)).validation).toBeNull();
    }
    remoteDiagnosticLog('remote.record.probe', { objectId: 'metadata-object', encoderVersion: 2,
      rawMetadataBytes: 64628, normalizedMetadataBytes: 300, metadata: privateText, error: new Error(RemoteLiveEncodingError.MetadataInvalid) });
    expect(logged.at(-1)).toMatchObject({ encoderVersion: 2, rawMetadataBytes: 64628, normalizedMetadataBytes: 300,
      error: { validation: RemoteLiveEncodingError.MetadataInvalid } });
    for (const invalid of [-1, 1.5, Infinity, NaN, 1024 * 1024 * 1024 + 1, privateText]) {
      remoteDiagnosticLog('remote.record.probe', { encoderVersion: invalid, rawMetadataBytes: invalid, normalizedMetadataBytes: invalid });
      expect(logged.at(-1)).not.toHaveProperty('encoderVersion');
      expect(logged.at(-1)).not.toHaveProperty('rawMetadataBytes');
      expect(logged.at(-1)).not.toHaveProperty('normalizedMetadataBytes');
    }
    expect(JSON.stringify(logged)).not.toContain(privateText);
  });
});


it.each(['Unverified legacy session has no original mapping', 'Persisted synchronization safety block requires task review'])(
  'logs the fixed local admission failure without leaking appended context: %s', message => {
    expect(remoteSyncErrorMetadata(new Error(message)).validation).toBe(message);
    expect(remoteSyncErrorMetadata(new Error(message + ' /Users/private/file.pdf token=secret')).validation).toBeNull();
  });

describe('safe websocket connection diagnostics', () => {
  it('retains allowlisted websocket failure fields while rejecting arbitrary or private values', () => {
    remoteDiagnosticLog(RemoteConnectionDiagnostic.Event, {
      lane: 'transport', deviceId: 'desktop-ws', targetId: 'target-ws', routeEpoch: 3,
      stage: RemoteSocketStage.Connect, result: 'failed', reason: RemoteSocketCloseReason.UpgradeRejected,
      closeCode: 1006, opened: false, wasClean: false, httpStatus: 502, requestId,
      transportSystemCode: 'ECONNRESET', connectionReason: RemoteConnectionReason.ServerUnavailable,
      elapsedMs: 120, retryAfterMs: 10000, wsUrl: privateText, token: privateText, rawReason: privateText,
    }, 'warn');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      event: RemoteConnectionDiagnostic.Event, lane: 'transport', deviceId: 'desktop-ws', targetId: 'target-ws',
      routeEpoch: 3, stage: RemoteSocketStage.Connect, result: 'failed', reason: RemoteSocketCloseReason.UpgradeRejected,
      closeCode: 1006, opened: false, wasClean: false, httpStatus: 502, requestId,
      transportSystemCode: 'ECONNRESET', connectionReason: RemoteConnectionReason.ServerUnavailable,
      elapsedMs: 120, retryAfterMs: 10000,
    });
    remoteDiagnosticLog(RemoteConnectionDiagnostic.Event, {
      lane: 'transport', stage: privateText, reason: privateText, closeCode: -1,
      opened: privateText, wasClean: 'yes', transportSystemCode: privateText,
      connectionReason: privateText, requestId: privateText,
    }, 'info');
    expect(logged[1]).not.toHaveProperty('stage');
    expect(logged[1]).not.toHaveProperty('reason');
    expect(logged[1]).not.toHaveProperty('closeCode');
    expect(logged[1]).not.toHaveProperty('opened');
    expect(logged[1]).not.toHaveProperty('wasClean');
    expect(logged[1]).not.toHaveProperty('transportSystemCode');
    expect(logged[1]).not.toHaveProperty('connectionReason');
    expect(logged[1]).not.toHaveProperty('requestId');
    expect(JSON.stringify(logged)).not.toContain(privateText);
  });

  it('does not deduplicate distinct websocket close codes, HTTP statuses, or system error codes', () => {
    const base = {
      lane: 'transport', deviceId: 'desktop-dedup', targetId: 'target-dedup', routeEpoch: 1,
      stage: RemoteSocketStage.Connect, result: 'failed', reason: RemoteSocketCloseReason.TransportError,
      closeCode: 1006,
    };
    remoteDiagnosticLog(RemoteConnectionDiagnostic.Event, { ...base, transportSystemCode: 'ECONNRESET' }, 'warn');
    remoteDiagnosticLog(RemoteConnectionDiagnostic.Event, { ...base, transportSystemCode: 'ECONNRESET' }, 'warn');
    remoteDiagnosticLog(RemoteConnectionDiagnostic.Event, { ...base, transportSystemCode: 'ETIMEDOUT' }, 'warn');
    remoteDiagnosticLog(RemoteConnectionDiagnostic.Event, { ...base, reason: RemoteSocketCloseReason.UpgradeRejected, httpStatus: 502 }, 'warn');
    remoteDiagnosticLog(RemoteConnectionDiagnostic.Event, { ...base, reason: RemoteSocketCloseReason.UpgradeRejected, httpStatus: 503 }, 'warn');
    remoteDiagnosticLog(RemoteConnectionDiagnostic.Event, { ...base, stage: RemoteSocketStage.Online, closeCode: 4408, reason: RemoteSocketCloseReason.HeartbeatTimeout }, 'warn');
    expect(logged).toHaveLength(5);
  });

  it('retains distinct known rate limits for one route while dropping arbitrary details', () => {
    const report = (limitKind: unknown) => remoteDiagnosticLog('remote.request.completed', {
      deviceId: 'desktop-limited', routeTemplate: '/connection-tickets', httpStatus: 429,
      error: { code: 47011, httpStatus: 429, data: { reason: 'RATE_LIMITED', limitKind, privateText } },
    }, 'warn');
    const kinds = ['database_admission', 'device_request', 'http', 'ticket', 'credential-validation', 'history_recovery'];
    for (const kind of kinds) { report(kind); report(kind); }
    report(privateText);
    report({ name: privateText });
    expect(logged.map(row => (row.error as Record<string, unknown>).limitKind)).toEqual([...kinds, undefined]);
    expect(JSON.stringify(logged)).not.toContain(privateText);
  });

  it('retains fixed availability and control diagnostic error codes while rejecting appended private text', () => {
    for (const code of Object.values(RemoteAvailabilityDiagnosticError)) {
      expect(remoteSyncErrorMetadata(new Error(code))).toMatchObject({ validation: code });
      expect(remoteSyncErrorMetadata(new Error(`${code}: ${privateText}`))).toMatchObject({ validation: null });
    }
  });

  it('preserves RemoteSecurityJournalError class name without leaking private messages', () => {
    const metadata = remoteSyncErrorMetadata(new RemoteSecurityJournalError(privateText));
    expect(metadata).toMatchObject({ errorType: 'RemoteSecurityJournalError' });
    expect(JSON.stringify(metadata)).not.toContain(privateText);
  });
});
