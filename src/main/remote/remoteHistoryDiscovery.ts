import type Database from 'better-sqlite3';

import { replaceCoreTrigger } from './remoteCoreTriggers';
import { isLiveIdentityValid } from './remoteLiveMetadata';

export const HistoryKind = { Message: 'message', Tool: 'tool' } as const;
export type HistoryKind = typeof HistoryKind[keyof typeof HistoryKind];
export type HistorySource = { kind: HistoryKind; objectId: string; revision: number; deleted: number };
export type HistoryPosition = { position: number; created: number; id: string };
const PageSize = 32;
// A sentinel owns no content. Its sequence fences every cursor saved before the mapping was removed.
export const HistoryTracking = 'tracking';

/** Only core identities belong in the write transaction. A lost optional ledger can always rescan. */
export function initializeHistoryDiscovery(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS remote_history_changes(
    change_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, kind TEXT NOT NULL, object_id TEXT NOT NULL,
    UNIQUE(session_id,kind,object_id));
    CREATE INDEX IF NOT EXISTS idx_remote_history_changes ON remote_history_changes(session_id,change_id);
    CREATE INDEX IF NOT EXISTS idx_remote_history_seek ON cowork_messages(session_id,COALESCE(sequence,created_at),created_at,id);`);
  replaceCoreTrigger(db, `CREATE TRIGGER remote_history_stop AFTER DELETE ON remote_sync BEGIN
    DELETE FROM remote_history_changes WHERE session_id=OLD.local_id AND kind='${HistoryTracking}' AND object_id='';
  END;`);
  for (const [table, kind, column] of [
    ['remote_live_revisions', HistoryKind.Message, 'object_id'],
    ['remote_live_tools', HistoryKind.Tool, 'tool_id'],
  ] as const) {
    for (const op of ['INSERT', 'UPDATE'] as const) {
      // Coalesce repeated writes (including streamed edits) without using a wall clock, row order or a per-target ACK.
      replaceCoreTrigger(db, `CREATE TRIGGER remote_history_${kind}_${op.toLowerCase()} AFTER ${op} ON ${table}
        WHEN EXISTS(SELECT 1 FROM remote_history_changes
          WHERE session_id=NEW.session_id AND kind='${HistoryTracking}' AND object_id='') BEGIN
          INSERT INTO remote_history_changes(session_id,kind,object_id) VALUES(NEW.session_id,'${kind}',NEW.${column})
          ON CONFLICT(session_id,kind,object_id) DO UPDATE SET change_id=excluded.change_id;
        END;`);
    }
  }
}

type SourceRow = HistoryPosition & { type: string; tool_id: unknown };
type ChangeRow = { change_id: number; kind: HistoryKind; object_id: string };

function prepare(db: Database.Database) {
  const select = `SELECT id,type,COALESCE(sequence,created_at) AS position,created_at AS created,
    CASE WHEN type IN ('tool_use','tool_result') THEN CASE
      WHEN metadata IS NULL THEN id WHEN octet_length(metadata)<=32768 THEN
        CASE WHEN json_valid(metadata) THEN COALESCE(json_extract(metadata,'$.toolUseId'),json_extract(metadata,'$.toolCallId'),id) END
    END END AS tool_id FROM cowork_messages WHERE session_id=?`;
  const order = ' ORDER BY COALESCE(sequence,created_at) DESC,created_at DESC,id DESC LIMIT ?';
  const first = db.prepare(select + order);
  const next = db.prepare(select + ' AND COALESCE(sequence,created_at)<=? AND (COALESCE(sequence,created_at),created_at,id)<(?,?,?)' + order);
  const one = db.prepare(select + ' AND id=?');
  const changes = db.prepare(`SELECT change_id,kind,object_id FROM remote_history_changes
    WHERE session_id=? AND change_id>? ORDER BY change_id LIMIT ?`);
  const retired = db.prepare(`SELECT object_id FROM remote_live_revisions
    WHERE session_id=? AND deleted=1 AND object_id>? ORDER BY object_id LIMIT ?`);
  const existingTools = db.prepare(`SELECT tool_id AS object_id FROM remote_live_tools
    WHERE session_id=? AND tool_id>? ORDER BY tool_id LIMIT ?`);
  const track = db.prepare(`INSERT INTO remote_history_changes(session_id,kind,object_id)
    SELECT ?, '${HistoryTracking}', '' WHERE EXISTS(SELECT 1 FROM remote_sync WHERE local_id=?)
    ON CONFLICT(session_id,kind,object_id) DO NOTHING`);
  const latest = db.prepare(`SELECT start.change_id AS started,
    (SELECT c.change_id FROM remote_history_changes c WHERE c.session_id=start.session_id ORDER BY change_id DESC LIMIT 1) AS change_id
    FROM remote_history_changes start WHERE start.session_id=? AND start.kind='${HistoryTracking}' AND start.object_id=''`);
  const insert = db.prepare('INSERT INTO remote_live_revisions VALUES(?,?,1,0) ON CONFLICT(session_id,object_id) DO NOTHING');
  const message = db.prepare('SELECT revision,deleted FROM remote_live_revisions WHERE session_id=? AND object_id=?');
  const tool = db.prepare('SELECT revision,0 AS deleted FROM remote_live_tools WHERE session_id=? AND tool_id=?');
  const insertTool = db.prepare('INSERT INTO remote_live_tools VALUES(?,?,1) ON CONFLICT(session_id,tool_id) DO NOTHING');
  const link = db.prepare(`INSERT INTO remote_live_tool_sources VALUES(?,?,?) ON CONFLICT(session_id,message_id)
    DO UPDATE SET tool_id=excluded.tool_id WHERE tool_id<>excluded.tool_id`);
  type Version = Pick<HistorySource, 'revision' | 'deleted'>;
  const read = db.transaction((localId: string, cursor: HistoryPosition | null, scanned: boolean, watermark: number | null,
    afterRetired: string | null, afterTool: string | null) => {
    // Before the first read, the source tables suffice. Arming in this transaction avoids journaling
    // every legacy revision during admission while leaving no interval between the snapshot and edits.
    let after = watermark;
    if (after === null) {
      track.run(localId, localId);
      const active = latest.get(localId) as { change_id: number } | undefined;
      if (!active) throw new Error('REMOTE_HISTORY_MAPPING_CHANGED');
      after = active.change_id;
    }
    const page = (scanned ? [] : cursor
      ? next.all(localId, cursor.position, cursor.position, cursor.created, cursor.id, PageSize)
      : first.all(localId, PageSize)) as SourceRow[];
    const delta = changes.all(localId, after, PageSize) as ChangeRow[];
    const objects = new Map<string, HistorySource>();
    const collect = (kind: HistoryKind, objectId: string) => {
      const version = (kind === HistoryKind.Tool ? tool : message).get(localId, objectId) as Version | undefined;
      if (version) objects.set(kind + ':' + objectId, { kind, objectId, ...version });
    };
    const visit = (item: SourceRow) => {
      if (!['user', 'assistant', 'system', 'tool_use', 'tool_result'].includes(item.type)) return;
      insert.run(localId, item.id);
      collect(HistoryKind.Message, item.id);
      if (isLiveIdentityValid(item.tool_id)) {
        link.run(localId, item.id, item.tool_id);
        insertTool.run(localId, item.tool_id);
        collect(HistoryKind.Tool, item.tool_id);
      }
    };
    // Rows deleted before the change journal was installed, and tools whose sources span two pages.
    const seed = (query: Database.Statement, kind: HistoryKind, start: string | null): string | null => {
      if (start === null) return null;
      const rows = query.all(localId, start, PageSize) as { object_id: string }[];
      for (const row of rows) collect(kind, row.object_id);
      return rows.length === PageSize ? rows.at(-1)!.object_id : null;
    };
    const retiredCursor = seed(retired, HistoryKind.Message, afterRetired);
    const toolCursor = seed(existingTools, HistoryKind.Tool, afterTool);
    for (const row of page) visit(row);
    for (const row of delta) {
      if (row.kind === HistoryKind.Message) {
        const item = one.get(localId, row.object_id) as SourceRow | undefined;
        if (item) visit(item);
        else collect(HistoryKind.Message, row.object_id); // a tombstone, never a body
      } else collect(HistoryKind.Tool, row.object_id);
    }
    const last = page.at(-1);
    return {
      objects: [...objects.values()], retiredCursor, toolCursor,
      cursor: last ? { position: last.position, created: last.created, id: last.id } : cursor,
      scanned: scanned || page.length < PageSize,
      watermark: delta.at(-1)?.change_id ?? after,
      more: page.length === PageSize || delta.length === PageSize || retiredCursor !== null || toolCursor !== null,
    };
  });
  return { read, latest };
}

const readers = new WeakMap<Database.Database, ReturnType<typeof prepare>>();
export function historySource(db: Database.Database): ReturnType<typeof prepare> {
  let reader = readers.get(db);
  if (!reader) { reader = prepare(db); readers.set(db, reader); }
  return reader;
}
