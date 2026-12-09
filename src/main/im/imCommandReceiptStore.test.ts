import Database from 'better-sqlite3';
import { describe, expect, test } from 'vitest';

import { ImCommandReceiptStatus, ImSlashCommand } from '../../shared/im/commands';
import { buildImCommandReceiptKey, ImCommandReceiptStore } from './imCommandReceiptStore';
import { IMStore } from './imStore';

describe('ImCommandReceiptStore', () => {
  test('persists two-phase pending -> done receipts and prunes expired rows', () => {
    const db = new Database(':memory:');
    try {
      const store = new ImCommandReceiptStore(db, { retentionMs: 1_000 });
      const key = buildImCommandReceiptKey('Feishu', 'bot-1', 'msg-1');
      expect(key).toBe('feishu:bot-1:msg-1');
      expect(store.get(key)).toBeNull();

      store.markPending(key, ImSlashCommand.New, null, 10_000);
      expect(store.get(key)).toEqual({
        receiptKey: key,
        command: ImSlashCommand.New,
        status: ImCommandReceiptStatus.Pending,
        replyText: '',
        sessionId: null,
        createdAt: 10_000,
      });

      store.markDone(key, ImSlashCommand.New, 'Started new session', 'sess-2', 10_200);
      expect(store.get(key)).toEqual({
        receiptKey: key,
        command: ImSlashCommand.New,
        status: ImCommandReceiptStatus.Done,
        replyText: 'Started new session',
        sessionId: 'sess-2',
        createdAt: 10_200,
      });

      const key2 = buildImCommandReceiptKey('weixin', '', 'msg-2');
      store.markPending(key2, ImSlashCommand.Compact, 'sess-2', 11_000);
      store.deletePending(key2);
      expect(store.get(key2)).toBeNull();

      // Advance past retentionMs and verify pruneExpired removes key1.
      const pruned = store.pruneExpired(12_000);
      expect(pruned).toBe(1);
      expect(store.get(key)).toBeNull();
    } finally {
      db.close();
    }
  });
});

describe('IMStore command integration', () => {
  test('initializes im_command_receipts and exposes getCommandReceiptStore', () => {
    const db = new Database(':memory:');
    try {
      const store = new IMStore(db);
      const receipts = store.getCommandReceiptStore();
      receipts.markDone('feishu:bot-a:m1', ImSlashCommand.Help, 'ok', 'sess-1', 1_000);
      expect(receipts.get('feishu:bot-a:m1')?.replyText).toBe('ok');
      expect(store.getCommandReceiptStore()).toBe(receipts);
    } finally {
      db.close();
    }
  });
});
