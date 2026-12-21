import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

import { DshImageMediaType, DshPersistedAttachmentKind } from '../../../shared/attachments/constants';
import type { CoworkStagedAttachmentInput, DshFileAttachmentRef, DshImageAttachmentRef } from '../../../shared/attachments/types';
import type { CoworkImageAttachmentPreview } from '../../../shared/cowork/imageAttachments';
import type { RecoveredSteer } from '../../../shared/cowork/steer';
import { DshOpsAction } from '../../../shared/dshEngine/hostConstants';
import type { RemoteStore } from '../../remote/remoteStore';
import type { PrepareMessageEditDeps } from '../agentEngine/prepareMessageEdit';
import type { DshTypertClient } from './dshTypertClient';

const Part = { ...DshPersistedAttachmentKind, Text: 'text' } as const;
type Attachment = { type: typeof Part.Image; attachment: DshImageAttachmentRef }
  | { type: typeof Part.File; attachment: DshFileAttachmentRef };
type Receipt = { id: string; rpcId: string };
type NativeSteer = Receipt & { content: Array<{ type: typeof Part.Text; text: string } | Attachment> };
export interface SteerEvidence { stranded?: NativeSteer[]; discardedSteers?: NativeSteer[] }
interface DraftRow { id: string; payload: string }
type DraftStore = Pick<RemoteStore, 'db' | 'afterCommit'>;

// 0 is a hidden reservation, 1 a confirmed unsent draft, -1 a content-free
// receipt. Transfer ownership to the user message in its INSERT transaction.
export function ensureRecoveredSteersTable(db: RemoteStore['db']): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cowork_recovered_steers (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES cowork_sessions(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,
      steer_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      ready INTEGER NOT NULL DEFAULT 0,
      UNIQUE(session_id, steer_id)
    );
    CREATE TRIGGER IF NOT EXISTS consume_recovered_steer AFTER INSERT ON cowork_messages
    WHEN NEW.type = 'user'
    BEGIN
      UPDATE cowork_recovered_steers SET ready=-1,payload='' WHERE session_id = NEW.session_id AND id = NEW.id AND ready = 1;
    END;
  `);
}

const changes = new EventEmitter();
const CHANGED = 'changed';
export function onRecoveredSteersChanged(listener: (sessionId: string, clientIds: string[]) => void): void {
  changes.on(CHANGED, listener);
}

function decode(item: NativeSteer) {
  if (!item?.id || !item.rpcId || !Array.isArray(item.content)) throw new Error('Invalid native steer');
  const attachments: Attachment[] = [];
  const texts: string[] = [];
  for (const part of item.content) {
    if (part.type === Part.Text && typeof part.text === 'string') texts.push(part.text);
    else if ((part.type === Part.Image || part.type === Part.File)
      && /^sha256:[0-9a-f]{64}$/u.test(part.attachment?.attachmentId)
      && Number.isSafeInteger(part.attachment.bytes) && part.attachment.bytes > 0
      && (part.type === Part.Image ? Object.values(DshImageMediaType).includes(part.attachment.mediaType)
        : typeof part.attachment.name === 'string' && part.attachment.name.length > 0)) attachments.push(part);
    else throw new Error('Unsupported native steer content');
  }
  const text = texts.join('\n');
  if (!attachments.length && !text.trim()) throw new Error('Empty native steer');
  return { text, attachments };
}

// The hidden row precedes the native discard. On a crash at either boundary,
// re-use the same submission ID and require confirmation for the whole batch.
export async function recoverDesktopSteers(store: DraftStore, client: DshTypertClient, sessionId: string,
  binding: { sessionKey: string; runId: string; localSteerIds?: string[]; localSteerClients?: Record<string, string> },
  evidence: SteerEvidence, check: () => void,
  restoreDisposed = false): Promise<boolean> {
  check();
  const { db } = store;
  const { runId, localSteerIds } = binding;
  const rows = db.transaction(() => {
    const disposed = restoreDisposed ? evidence.discardedSteers ?? [] : [];
    for (const item of [...(evidence.stranded ?? []), ...disposed]) {
      if (!localSteerIds?.includes(item.rpcId)) throw new Error('Unlinked desktop steer');
      decode(item);
      db.prepare(`INSERT INTO cowork_recovered_steers(id,session_id,request_id,steer_id,payload)
        VALUES(?,?,?,?,?) ON CONFLICT(session_id,steer_id) DO NOTHING`)
        .run(randomUUID(), sessionId, runId, item.rpcId, JSON.stringify(item));
    }
    return db.prepare(`SELECT id,payload FROM cowork_recovered_steers
      WHERE session_id=? AND request_id=? AND ready=0 ORDER BY rowid`).all(sessionId, runId) as DraftRow[];
  })();
  if (!rows.length) return false;
  const expected: NativeSteer[] = rows.map(row => JSON.parse(row.payload));
  const result = await client.callOps<boolean>(DshOpsAction.RecoverDesktopSteers, {
    sessionId: binding.sessionKey, requestId: runId, localSteerIds, expected,
  }, AbortSignal.timeout(4000), check);
  check();
  if (result !== true) throw new Error('Native steer recovery not confirmed');
  const changed = db.transaction(() => {
    const update = db.prepare('UPDATE cowork_recovered_steers SET ready=1 WHERE id=? AND session_id=? AND ready=0');
    return rows.reduce((count, row) => count + update.run(row.id, sessionId).changes, 0);
  })();
  const clientIds = expected.map(item => binding.localSteerClients?.[item.rpcId]).filter(id => typeof id === 'string');
  if (changed) store.afterCommit(() => {
    console.info('[DshRecoveredSteers] Confirmed unsent desktop drafts', { sessionId, count: changed, restoreDisposed });
    changes.emit(CHANGED, sessionId, clientIds);
  });
  return true;
}

const attachmentName = (part: Attachment) => part.type === Part.File ? part.attachment.name
  : part.attachment.name || 'image.' + part.attachment.mediaType.split('/')[1];

export function listRecoveredSteers({ db }: DraftStore, sessionId: string): RecoveredSteer[] {
  const rows = db.prepare('SELECT id,payload FROM cowork_recovered_steers WHERE session_id=? AND ready=1 ORDER BY rowid')
    .all(sessionId) as DraftRow[];
  return rows.map(row => {
    const { text, attachments } = decode(JSON.parse(row.payload));
    return { id: row.id, text, attachments: attachments.map(part => ({ name: attachmentName(part),
      ...(part.type === Part.Image ? { image: part.attachment } : {}) })) };
  });
}

export function deleteRecoveredSteer(store: DraftStore, sessionId: string, id: string): void {
  // Keep a content-free receipt so an older journal cannot resurrect the draft.
  store.db.prepare("UPDATE cowork_recovered_steers SET ready=-1,payload='' WHERE session_id=? AND id=? AND ready=1").run(sessionId, id);
  store.afterCommit(() => changes.emit(CHANGED, sessionId, []));
}

// A failed manual resend may not have reached DSH's upload yet. Carry the
// existing durable references onto the normal unsent row for its retry path.
export function recoveredSteerMetadata(store: DraftStore | undefined, sessionId: string, id: string | undefined,
  previews?: CoworkImageAttachmentPreview[]) {
  if (!id || !store) return;
  const row = store.db.prepare('SELECT payload FROM cowork_recovered_steers WHERE session_id=? AND id=? AND ready=1')
    .get(sessionId, id) as DraftRow | undefined;
  if (!row) return;
  const { attachments } = decode(JSON.parse(row.payload));
  const images = attachments.filter(part => part.type === Part.Image);
  return {
    dshAttachments: attachments.map(part => ({ kind: part.type, ...part.attachment })),
    imageAttachmentPreviews: images.map(({ attachment }, index) => ({
      name: attachment.name, mimeType: attachment.mediaType, originalMimeType: attachment.mediaType,
      originalSizeBytes: attachment.bytes, base64Data: '', isPreview: true, ...previews?.[index], dshAttachmentRef: attachment,
    })),
  };
}

export type SteerAttachmentDeps = Pick<PrepareMessageEditDeps, 'readDurableImage' | 'readDurableFile' | 'stageRestoredBytes'> & {
  discard: (ids: string[]) => Promise<void>;
};

export async function prepareRecoveredSteer({ db }: DraftStore, sessionId: string, id: string,
  deps: SteerAttachmentDeps, check: () => void): Promise<CoworkStagedAttachmentInput[]> {
  const get = () => {
    check();
    const row = db.prepare('SELECT payload FROM cowork_recovered_steers WHERE session_id=? AND id=? AND ready=1')
      .get(sessionId, id) as DraftRow | undefined;
    if (!row) throw new Error('No pending steer');
    return row;
  };
  const { attachments } = decode(JSON.parse(get().payload));
  const staged: CoworkStagedAttachmentInput[] = [];
  try {
    for (const part of attachments) {
      const bytes = part.type === Part.Image
        ? Buffer.from((await deps.readDurableImage?.(sessionId, part.attachment))?.data ?? '', 'base64')
        : await deps.readDurableFile?.(part.attachment);
      if (!bytes || bytes.length !== part.attachment.bytes
        || 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== part.attachment.attachmentId) {
        throw new Error('Missing or changed steer attachment');
      }
      check();
      const input = await deps.stageRestoredBytes?.({ bytes, fileName: attachmentName(part), isImage: part.type === Part.Image,
        mimeType: part.type === Part.Image ? part.attachment.mediaType : undefined });
      if (!input) throw new Error('Cannot stage steer attachment');
      staged.push(input);
      get();
    }
    return staged;
  } catch (error) {
    await deps.discard(staged.map(item => item.stageId));
    throw error;
  }
}
