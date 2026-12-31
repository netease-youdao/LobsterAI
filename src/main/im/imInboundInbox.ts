import { randomUUID } from 'node:crypto';

import type Database from 'better-sqlite3';

import { ImPeerKind } from '../../shared/platform';
import type { RemoteOwner } from '../../shared/remote/constants';
import { payloadHash } from '../remote/canonical';
import type { DshImInboundEvent } from './dshImInboundHandler';

export const ImInboundPhase = {
  Queued: 'queued',
  Preparing: 'preparing',
  Submitted: 'submitted',
  Settled: 'settled',
  Declined: 'declined',
  ReplyFailed: 'reply_failed',
  Review: 'review',
} as const;

export class ImInboundSuperseded extends Error {}

export interface PendingImMessage {
  key: string;
  platform: string;
  instanceId: string;
  receivedAt: number;
  payload: string;
  sessionId: string | null;
  requestId: string | null;
}

export function inboundBot(event: Pick<DshImInboundEvent, 'instanceId'>): string {
  return event.instanceId?.trim() || 'default';
}

export function imInboundKey(event: DshImInboundEvent, owner: RemoteOwner | null): string {
  // Some channels only guarantee message IDs within a chat. A missing ID
  // cannot be inferred from text: identical alerts can be distinct jobs.
  return payloadHash([owner, event.platform.trim().toLowerCase(), inboundBot(event),
    event.chatType ?? ImPeerKind.Direct, event.chatId.trim(), event.messageId?.trim() || randomUUID()]);
}

/** Submission is a send fence. Its absence is durable proof that no prompt RPC was attempted. */
export class ImInboundInbox {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS im_inbound_inbox (
        key TEXT PRIMARY KEY, owner_hash TEXT NOT NULL, platform TEXT NOT NULL, instance_id TEXT NOT NULL,
        received_at INTEGER NOT NULL, phase TEXT NOT NULL, payload TEXT, session_id TEXT, request_id TEXT,
        native_id TEXT, user_message_id TEXT, closed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_im_inbound_pending ON im_inbound_inbox(owner_hash, phase, platform, instance_id);
      CREATE INDEX IF NOT EXISTS idx_im_inbound_session ON im_inbound_inbox(session_id) WHERE payload IS NOT NULL;
    `);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cowork_sessions'").get()) {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS im_inbound_erase_session AFTER DELETE ON cowork_sessions BEGIN
          UPDATE im_inbound_inbox SET payload=NULL, closed_at=unixepoch('subsec')*1000,
            phase=CASE WHEN phase='${ImInboundPhase.Preparing}' THEN '${ImInboundPhase.Declined}' ELSE phase END
          WHERE session_id=OLD.id AND payload IS NOT NULL;
        END;
      `);
    }
  }

  accept(key: string, event: DshImInboundEvent, owner: RemoteOwner | null, receivedAt: number, pendingReset = false): boolean {
    // Retain the compact terminal receipt even after a long outage. Channel retries
    // do not have a common upper time bound and may create external side effects.
    return this.db.prepare(`INSERT INTO im_inbound_inbox
      (key, owner_hash, platform, instance_id, received_at, phase, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`)
      .run(key, payloadHash(owner), event.platform.trim().toLowerCase(), inboundBot(event),
        receivedAt, ImInboundPhase.Queued, JSON.stringify(pendingReset ? { ...event, pendingReset } : event)).changes === 1;
  }

  // The reset itself can change the native session. A crash during that
  // operation must never cause a second reset or send the prompt to old history.
  beginReset(key: string): string {
    const requestId = randomUUID();
    const claim = this.db.prepare(`UPDATE im_inbound_inbox SET phase=?, request_id=?
      WHERE key=? AND phase=? AND request_id IS NULL AND payload IS NOT NULL`)
      .run(ImInboundPhase.Submitted, requestId, key, ImInboundPhase.Queued);
    if (!claim.changes) throw new ImInboundSuperseded('IM reset is no longer queued');
    return requestId;
  }

  finishReset(key: string, requestId: string, sessionId: string | null, prompt?: DshImInboundEvent): void {
    // Keep the original row and delivery ID so a restart preserves FIFO.
    // An argument such as "/stop" is prompt text, never another command.
    const updated = this.db.prepare(`UPDATE im_inbound_inbox
      SET phase=?, request_id=NULL, session_id=?, payload=?, closed_at=?
      WHERE key=? AND phase=? AND request_id=? AND payload IS NOT NULL`)
      .run(prompt ? ImInboundPhase.Queued : ImInboundPhase.Declined, sessionId,
        prompt ? JSON.stringify({ ...prompt, commandText: '' }) : null, prompt ? null : Date.now(),
        key, ImInboundPhase.Submitted, requestId);
    if (!updated.changes) throw new ImInboundSuperseded('IM reset identity changed');
  }

  has(key: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM im_inbound_inbox WHERE key=?').get(key);
  }

  // A permission reply belongs only to the approval that intercepted it. A
  // redelivery after restart must never be applied to a later approval.
  consumeApproval(key: string, event: DshImInboundEvent, owner: RemoteOwner | null, receivedAt: number): boolean {
    return this.db.prepare(`INSERT INTO im_inbound_inbox
      (key, owner_hash, platform, instance_id, received_at, phase, closed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`)
      .run(key, payloadHash(owner), event.platform.trim().toLowerCase(), inboundBot(event),
        receivedAt, ImInboundPhase.Settled, Date.now()).changes === 1;
  }

  pending(owner: RemoteOwner | null, platform?: string, instanceId?: string): PendingImMessage[] {
    return this.db.prepare(`SELECT key, platform, instance_id AS instanceId, received_at AS receivedAt,
        payload, session_id AS sessionId, request_id AS requestId
      FROM im_inbound_inbox WHERE owner_hash=? AND phase IN (?,?) AND payload IS NOT NULL
      AND (? IS NULL OR platform=?) AND (? IS NULL OR instance_id=?) ORDER BY rowid`)
      .all(payloadHash(owner), ImInboundPhase.Queued, ImInboundPhase.Preparing, platform ?? null, platform ?? null,
        instanceId ?? null, instanceId ?? null) as PendingImMessage[];
  }

  prepare(keys: string[], sessionId: string, requestId: string, previousRequest?: string): void {
    const claim = this.db.prepare(`UPDATE im_inbound_inbox SET phase=?, session_id=?, request_id=?
      WHERE key=? AND phase=? AND request_id IS ? AND (session_id IS NULL OR session_id=?)`);
    this.db.transaction(() => {
      for (const key of keys) {
        const phase = previousRequest ? ImInboundPhase.Preparing : ImInboundPhase.Queued;
        if (claim.run(ImInboundPhase.Preparing, sessionId, requestId, key, phase, previousRequest ?? null, sessionId).changes !== 1) {
          throw new ImInboundSuperseded('IM input was already handled');
        }
      }
    })();
  }

  // Called immediately before the prompt RPC, including retries by the same
  // adapter. Retain the input until the outcome can be verified.
  submit(keys: string[], sessionId: string, requestId: string, nativeId?: string, userMessageId?: string): void {
    const claim = this.db.prepare(`UPDATE im_inbound_inbox SET phase=?, native_id=?, user_message_id=?
      WHERE key=? AND session_id=? AND request_id=? AND (phase=? OR
        (phase=? AND native_id IS ? AND user_message_id IS ?)) AND payload IS NOT NULL`);
    this.db.transaction(() => {
      for (const key of keys) {
        if (claim.run(ImInboundPhase.Submitted, nativeId ?? null, userMessageId ?? null, key, sessionId, requestId,
          ImInboundPhase.Preparing, ImInboundPhase.Submitted, nativeId ?? null, userMessageId ?? null).changes !== 1) {
          throw new ImInboundSuperseded('IM dispatch identity changed');
        }
      }
    })();
  }

  close(keys: string[], phase: typeof ImInboundPhase.Declined | typeof ImInboundPhase.Settled | typeof ImInboundPhase.ReplyFailed,
    requestId?: string): void {
    if (!keys.length) return;
    const finish = this.db.prepare(`UPDATE im_inbound_inbox SET phase=?, payload=NULL, closed_at=?
      WHERE key=? AND phase IN (?,?) AND (? IS NULL OR request_id=?)`);
    const now = Date.now();
    const from = phase === ImInboundPhase.Declined ? ImInboundPhase.Queued : ImInboundPhase.Submitted;
    this.db.transaction(() => {
      for (const key of keys) {
        finish.run(phase, now, key, from, ImInboundPhase.Preparing, requestId ?? null, requestId ?? null);
      }
    })();
  }

  // A refusal or terminal write failed. Keep the input for inspection, but
  // never offer it as an unprocessed delivery after an explicit decision.
  review(keys: string[], requestId?: string): void {
    const hold = this.db.prepare(`UPDATE im_inbound_inbox SET phase=?
      WHERE key=? AND payload IS NOT NULL AND (phase IN (?,?) OR (phase=? AND request_id=?))
        AND (? IS NULL OR request_id=?)`);
    this.db.transaction(() => {
      for (const key of keys) {
        hold.run(ImInboundPhase.Review, key, ImInboundPhase.Queued, ImInboundPhase.Preparing,
          ImInboundPhase.Submitted, requestId ?? null, requestId ?? null, requestId ?? null);
      }
    })();
  }

  // A replacement can have the same instance ID, agent and peer. Its
  // credentials must never inherit an in-flight approval or reply.
  hasActiveRoute(key: string, requestId: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM im_inbound_inbox
      WHERE key=? AND request_id=? AND phase IN (?,?) AND payload IS NOT NULL`)
      .get(key, requestId, ImInboundPhase.Preparing, ImInboundPhase.Submitted);
  }

  archiveInstance(platform: string, instanceId: string): void {
    this.db.prepare(`UPDATE im_inbound_inbox SET phase=?
      WHERE platform=? AND instance_id=? AND phase IN (?,?,?)`)
      .run(ImInboundPhase.Review, platform, instanceId, ImInboundPhase.Queued, ImInboundPhase.Preparing, ImInboundPhase.Submitted);
  }

  removeInstance(platform: string, instanceId: string): void {
    this.db.prepare(`UPDATE im_inbound_inbox SET phase=CASE WHEN phase=? THEN ? ELSE ? END, payload=NULL, closed_at=?
      WHERE platform=? AND instance_id=? AND phase IN (?,?,?)`)
      .run(ImInboundPhase.Submitted, ImInboundPhase.Review, ImInboundPhase.Declined, Date.now(),
        platform, instanceId, ImInboundPhase.Queued, ImInboundPhase.Preparing, ImInboundPhase.Submitted);
  }
}
