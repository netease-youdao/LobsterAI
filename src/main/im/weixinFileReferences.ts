import { lstatSync } from 'node:fs';

import type Database from 'better-sqlite3';

import type { CoworkLocalMediaAttachment } from '../libs/agentEngine/types';

export function parseWeixinFileKeys(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const keys = value.filter((key): key is string => typeof key === 'string' && /^[\da-f]{64}$/.test(key));
  return keys.length ? [...new Set(keys)] : undefined;
}

export function findWeixinQuotedFiles(db: Database.Database, sessionId: string, keys: string[]): CoworkLocalMediaAttachment[] {
  const rows = db.prepare(`
    SELECT a.value AS attachment FROM cowork_messages m,
      json_each(CASE WHEN json_valid(m.metadata) THEN m.metadata END, '$.localMediaAttachments') a
    WHERE m.session_id = ? AND m.type = 'user' AND a.type = 'object'
      AND EXISTS (
        SELECT 1 FROM json_each(a.value, '$.weixinFileKeys') k
        JOIN json_each(?) requested ON requested.value = k.value
      )
    ORDER BY m.created_at, a.key
  `).all(sessionId, JSON.stringify(keys)) as Array<{ attachment: string }>;
  const files = new Map<string, CoworkLocalMediaAttachment>();
  for (const row of rows) {
    const { localPath, name, mimeType } = JSON.parse(row.attachment) as CoworkLocalMediaAttachment;
    if (typeof localPath !== 'string' || files.has(localPath)) continue;
    try {
      if (lstatSync(localPath).isFile()) files.set(localPath, { localPath, name, mimeType });
    } catch {
      // The workspace attachment may have been removed since the original message.
    }
  }
  return [...files.values()];
}
