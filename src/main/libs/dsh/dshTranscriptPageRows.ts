import type Database from 'better-sqlite3';

import { CoworkSessionSource } from '../../../shared/cowork/constants';
import type { CoworkMessage } from '../../coworkStore';
import { prepareCached } from '../../remote/sqliteStmtCache';

const jsonField = (name: string): string => `CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.${name}') END`;
const request = jsonField('requestId');
const seq = jsonField('seq');
const streaming = jsonField('isStreaming');
const streamAfterSeq = jsonField('dshStreamAfterSeq');
const unconfirmed = `type='assistant' AND ${streamAfterSeq} IS NOT NULL AND ${seq} IS NULL`;
const callId = jsonField('toolUseId');
const order = 'COALESCE(sequence, created_at), created_at, rowid';
const afterAnchor = `(${order}) > (?, ?, ?)`;
const placeholderList = (values: unknown[]): string => values.map(() => '?').join(', ');

export function ensureTranscriptPageIndexes(db: Database.Database): void {
  // All indexes are additive. Malformed JSON in pre-migration rows remains readable.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_cowork_replay_request ON cowork_messages(session_id, ${request})
      WHERE type='user';
    CREATE INDEX IF NOT EXISTS idx_cowork_replay_sequence ON cowork_messages(session_id, ${seq})
      WHERE ${seq} IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_cowork_replay_stream ON cowork_messages(session_id)
      WHERE type='assistant' AND ${streaming}=1;
    CREATE INDEX IF NOT EXISTS idx_cowork_external_stream ON cowork_messages(session_id)
      WHERE ${unconfirmed};
    CREATE INDEX IF NOT EXISTS idx_cowork_replay_call ON cowork_messages(session_id, ${callId})
      WHERE ${callId} IS NOT NULL;
  `);
}

export interface ExternalStreamRow {
  id: string;
  afterSeq: number;
  thinking: boolean;
  turnStep: string | null;
}

/** A dropped transport stops the animation, but the Host may still commit either part. */
export function readExternalStreamRows(
  db: Database.Database, sessionId: string, dshSessionId: string,
): ExternalStreamRow[] {
  const rows = prepareCached(db, `SELECT id, ${streamAfterSeq} AS afterSeq, ${jsonField('isThinking')} AS thinking,
      ${jsonField('dshStreamTurnStep')} AS turnStep
    FROM cowork_messages WHERE session_id=? AND ${unconfirmed}
      AND ${jsonField('externalSource')}=? AND ${jsonField('dshSessionId')}=?`)
    .all(sessionId, CoworkSessionSource.DshExternal, dshSessionId) as Array<Omit<ExternalStreamRow, 'thinking'> & { thinking: number | null }>;
  return rows.map(row => ({ ...row, thinking: row.thinking === 1 }));
}

/** A streamed row keeps its original Cowork ID even after DSH commits its log sequence. */
export function findExternalAssistant(
  db: Database.Database, sessionId: string, dshSessionId: string, sequence: number, thinking: boolean,
): Pick<CoworkMessage, 'id' | 'content'> | undefined {
  return prepareCached(db, `SELECT id, content FROM cowork_messages
    WHERE session_id=? AND ${seq} IS NOT NULL AND ${seq}=? AND type='assistant'
      AND ${jsonField('externalSource')}=? AND ${jsonField('dshSessionId')}=?
      AND COALESCE(${jsonField('isThinking')},0)=? LIMIT 1`)
    .get(sessionId, sequence, CoworkSessionSource.DshExternal, dshSessionId, Number(thinking)) as
      Pick<CoworkMessage, 'id' | 'content'> | undefined;
}

type Row = { id: string; type: CoworkMessage['type']; metadata: string | null; created_at: number };

/** Only metadata is needed for deduplication, stream replacement, and private tool-result matching. */
export function readTranscriptPageRows(db: Database.Database, sessionId: string, requestId: string,
  seqs: number[], linkedSteerCount: number, resultCallIds: string[]): CoworkMessage[] {
  const anchor = db.prepare(`SELECT id, type, metadata, created_at, COALESCE(sequence,created_at) AS position, rowid AS ordinal
    FROM cowork_messages WHERE session_id=? AND type='user' AND ${request}=?
    ORDER BY COALESCE(sequence,created_at) DESC, created_at DESC, rowid DESC LIMIT 1`).get(sessionId, requestId) as
    (Row & { position: number; ordinal: number }) | undefined;
  if (!anchor) return [];
  const boundary = [anchor.position, anchor.created_at, anchor.ordinal];
  const columns = 'id, type, metadata, created_at';
  const queries = [`SELECT rowid FROM cowork_messages WHERE session_id=? AND type='assistant' AND ${streaming}=1`];
  const parameters: (number | string)[] = [sessionId];
  if (seqs.length) {
    queries.push(`SELECT rowid FROM cowork_messages WHERE session_id=? AND ${seq} IS NOT NULL AND ${seq} IN (${placeholderList(seqs)})`);
    parameters.push(sessionId, ...seqs);
  }
  if (resultCallIds.length) {
    // The privacy reducer also recognizes a legacy call by its local message id.
    queries.push(`SELECT rowid FROM cowork_messages WHERE session_id=? AND id IN (${placeholderList(resultCallIds)})`);
    queries.push(`SELECT rowid FROM cowork_messages WHERE session_id=? AND ${callId} IS NOT NULL AND ${callId} IN (${placeholderList(resultCallIds)})`);
    parameters.push(sessionId, ...resultCallIds, sessionId, ...resultCallIds);
  }
  // Merge both indexed lookups in conversation order so a later prompt bounds replay evidence.
  const rows = db.prepare(`WITH inputs AS (
      SELECT rowid FROM cowork_messages WHERE session_id=? AND type='user' AND ${afterAnchor}
      ORDER BY ${order} LIMIT ?
    ), candidates AS (
      SELECT rowid FROM cowork_messages WHERE rowid IN (${queries.join(' UNION ')}) AND type!='user' AND ${afterAnchor}
    )
    SELECT ${columns} FROM cowork_messages WHERE rowid IN (SELECT * FROM inputs UNION ALL SELECT * FROM candidates)
    ORDER BY ${order}`).all(sessionId, ...boundary, linkedSteerCount + 1, ...parameters, ...boundary) as Row[];
  return [anchor, ...rows].map(row => ({
    id: row.id, type: row.type, content: '', timestamp: row.created_at,
    metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
  }));
}
