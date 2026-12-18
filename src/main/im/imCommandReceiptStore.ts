import type Database from 'better-sqlite3';

import {
  DEFAULT_IM_COMMAND_RECEIPT_RETENTION_MS,
  ImCommandReceiptStatus,
  type ImSlashCommand,
} from '../../shared/im/commands';

export interface ImCommandReceiptRecord {
  receiptKey: string;
  command: ImSlashCommand | string;
  status: ImCommandReceiptStatus;
  replyText: string;
  sessionId: string | null;
  createdAt: number;
}

interface ImCommandReceiptRow {
  receipt_key: string;
  command: string;
  status: string;
  reply_text: string;
  session_id: string | null;
  created_at: number;
}

export interface ImCommandReceiptStorePort {
  get(receiptKey: string): ImCommandReceiptRecord | null;
  markPending(receiptKey: string, command: ImSlashCommand, sessionId?: string | null, now?: number): void;
  markDone(
    receiptKey: string,
    command: ImSlashCommand,
    replyText: string,
    sessionId?: string | null,
    now?: number,
  ): void;
  deletePending(receiptKey: string): void;
  pruneExpired(now?: number): number;
}

const PRUNE_THROTTLE_MS = 60_000;

export function initializeImCommandReceiptsTable(db: Database.Database): void {
  db.prepare(`
    CREATE TABLE IF NOT EXISTS im_command_receipts (
      receipt_key TEXT PRIMARY KEY,
      command TEXT NOT NULL,
      status TEXT NOT NULL,
      reply_text TEXT NOT NULL DEFAULT '',
      session_id TEXT,
      created_at INTEGER NOT NULL
    );
  `).run();
  db.prepare(`
    CREATE INDEX IF NOT EXISTS idx_im_command_receipts_created_at
      ON im_command_receipts(created_at);
  `).run();
}

export function buildImCommandReceiptKey(platform: string, instanceId: string, messageId: string): string {
  return `${platform.trim().toLowerCase()}:${instanceId.trim() || 'default'}:${messageId.trim()}`;
}

export class ImCommandReceiptStore implements ImCommandReceiptStorePort {
  private readonly db: Database.Database;
  private readonly retentionMs: number;
  private lastPrunedAt = 0;

  constructor(db: Database.Database, options?: { retentionMs?: number }) {
    this.db = db;
    this.retentionMs = Math.max(1, options?.retentionMs ?? DEFAULT_IM_COMMAND_RECEIPT_RETENTION_MS);
    initializeImCommandReceiptsTable(this.db);
    this.pruneExpired(Date.now());
  }

  get(receiptKey: string): ImCommandReceiptRecord | null {
    const row = this.db
      .prepare(
        'SELECT receipt_key, command, status, reply_text, session_id, created_at FROM im_command_receipts WHERE receipt_key = ?',
      )
      .get(receiptKey) as ImCommandReceiptRow | undefined;
    if (!row) return null;
    const status = row.status === ImCommandReceiptStatus.Pending
      ? ImCommandReceiptStatus.Pending
      : ImCommandReceiptStatus.Done;
    return {
      receiptKey: row.receipt_key,
      command: row.command,
      status,
      replyText: row.reply_text,
      sessionId: row.session_id,
      createdAt: row.created_at,
    };
  }

  markPending(
    receiptKey: string,
    command: ImSlashCommand,
    sessionId: string | null = null,
    now: number = Date.now(),
  ): void {
    this.db
      .prepare(`
        INSERT INTO im_command_receipts (receipt_key, command, status, reply_text, session_id, created_at)
        VALUES (?, ?, ?, '', ?, ?)
        ON CONFLICT(receipt_key) DO UPDATE SET
          command = excluded.command,
          status = excluded.status,
          reply_text = '',
          session_id = excluded.session_id,
          created_at = excluded.created_at
      `)
      .run(receiptKey, command, ImCommandReceiptStatus.Pending, sessionId, now);
  }

  markDone(
    receiptKey: string,
    command: ImSlashCommand,
    replyText: string,
    sessionId: string | null = null,
    now: number = Date.now(),
  ): void {
    this.db
      .prepare(`
        INSERT INTO im_command_receipts (receipt_key, command, status, reply_text, session_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(receipt_key) DO UPDATE SET
          command = excluded.command,
          status = excluded.status,
          reply_text = excluded.reply_text,
          session_id = excluded.session_id,
          created_at = excluded.created_at
      `)
      .run(receiptKey, command, ImCommandReceiptStatus.Done, replyText, sessionId, now);
    if (now - this.lastPrunedAt >= PRUNE_THROTTLE_MS) {
      this.pruneExpired(now);
    }
  }

  deletePending(receiptKey: string): void {
    this.db
      .prepare('DELETE FROM im_command_receipts WHERE receipt_key = ? AND status = ?')
      .run(receiptKey, ImCommandReceiptStatus.Pending);
  }

  pruneExpired(now: number = Date.now()): number {
    this.lastPrunedAt = now;
    const cutoff = now - this.retentionMs;
    const result = this.db
      .prepare('DELETE FROM im_command_receipts WHERE created_at < ?')
      .run(cutoff);
    return result.changes;
  }
}
