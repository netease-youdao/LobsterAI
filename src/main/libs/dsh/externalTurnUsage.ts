import type Database from 'better-sqlite3';

import { CoworkSessionSource } from '../../../shared/cowork/constants';
import { getCoworkLlmTrace, getCoworkLlmTraceIds } from '../../../shared/cowork/llmTurnUsage';
import type { CoworkMessage } from '../../coworkStore';
import { prepareCached } from '../../remote/sqliteStmtCache';

// The attempt is part of the identity: a manual retry reuses the original user row.
export interface ExternalUsageTicket {
  sessionId: string;
  userMessageId: string;
  traceId: string;
  attemptId: string;
  dshSessionId: string;
  endSeq: number;
  stopped: boolean;
}

export function externalUsageTicket(
  user: CoworkMessage | null | undefined,
  sessionId: string,
  dshSessionId: string,
  endSeq: number,
  stopped: boolean,
): ExternalUsageTicket | undefined {
  const metadata = user?.metadata;
  const trace = getCoworkLlmTrace(metadata);
  if (!user || user.type !== 'user' || !trace || metadata?.externalSource !== CoworkSessionSource.DshExternal
    || metadata.dshSessionId !== dshSessionId || typeof metadata.seq !== 'number' || metadata.seq >= endSeq
    || (metadata.llmTrace?.usageContext && metadata.llmTrace.usageContext.sessionId !== sessionId)) return;
  const attemptId = getCoworkLlmTraceIds(trace).at(-1) ?? trace.traceId;
  return { sessionId, userMessageId: user.id, traceId: trace.traceId, attemptId, dshSessionId, endSeq, stopped };
}

export function matchesExternalUsage(user: CoworkMessage | null | undefined, ticket: ExternalUsageTicket): boolean {
  const pending = user?.metadata?.externalUsagePending;
  if (!pending || pending.sessionId !== ticket.sessionId || pending.userMessageId !== ticket.userMessageId
    || pending.traceId !== ticket.traceId || pending.attemptId !== ticket.attemptId
    || pending.dshSessionId !== ticket.dshSessionId || pending.endSeq !== ticket.endSeq || pending.stopped !== ticket.stopped) return false;
  const current = externalUsageTicket(user, ticket.sessionId, ticket.dshSessionId, ticket.endSeq, ticket.stopped);
  return current?.traceId === ticket.traceId && current?.attemptId === ticket.attemptId && user?.id === ticket.userMessageId;
}

// An RPC can finish after the desktop has appended a different prompt.
// Match the existing replay expression index, never the latest wall-clock timestamp.
const seq = "CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.seq') END";
export function externalUserBefore(
  db: Database.Database, sessionId: string, dshSessionId: string, beforeSeq: number,
): string | undefined {
  const row = prepareCached(db, `SELECT id FROM cowork_messages WHERE session_id=? AND type='user'
      AND ${seq} IS NOT NULL AND ${seq}<?
      AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.dshSessionId') END=?
      ORDER BY ${seq} DESC LIMIT 1`).get(sessionId, beforeSeq, dshSessionId) as { id: string } | undefined;
  return row?.id;
}

const pending = "CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.externalUsagePending.endSeq') END";
const predicate = `type='user' AND ${pending} IS NOT NULL`;

export function ensureExternalUsageIndex(db: Database.Database): void {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_cowork_external_usage_pending ON cowork_messages(session_id,id) WHERE ${predicate}`);
}

// Only explicit terminal work is eligible. An empty ledger can legitimately leave llmTrace without turnUsage.
export function pendingExternalUsage(db: Database.Database): ExternalUsageTicket[] {
  const rows = db.prepare(`SELECT session_id, id, json_extract(metadata, '$.externalUsagePending') AS ticket
    FROM cowork_messages WHERE ${predicate} AND json_valid(metadata)`).all() as
      Array<{ session_id: string; id: string; ticket: string }>;
  const tickets: ExternalUsageTicket[] = [];
  for (const row of rows) {
    const ticket = JSON.parse(row.ticket) as ExternalUsageTicket;
    if (ticket.sessionId === row.session_id && ticket.userMessageId === row.id
      && Number.isSafeInteger(ticket.endSeq) && typeof ticket.traceId === 'string'
      && typeof ticket.dshSessionId === 'string' && typeof ticket.attemptId === 'string'
      && typeof ticket.stopped === 'boolean') tickets.push(ticket);
  }
  return tickets;
}
