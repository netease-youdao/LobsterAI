import { agentSettingsToolCallIds } from '../../../shared/cowork/agentSettingsPrivacy';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import type { CoworkMessage } from '../../coworkStore';
import { asDshReplayMessage, buildExternalDshMessageId, DshExternalMessagePartKind } from '../agentEngine/dshExternalEventTranslator';
import type { DshCoworkStorePort } from '../agentEngine/dshRuntimeAdapter';
import { dshCommittedReplyMetadata, dshToolResultMetadata } from './dshRemoteResultMetadata';
import { dshResultCallId, publicDshEventData } from './dshSettingsToolPrivacy';
import { DshChildEvent, readDshJournalMessage, record } from './dshSubagentHistory';

type Changed = (message: CoworkMessage, replaced: boolean) => void;

/** The caller commits the page and its native sequence cursor in the same transaction. */
export function applyDshTranscriptPage(store: DshCoworkStorePort, sessionId: string, storedNativeId: string,
  requestId: string, events: Record<string, unknown>[], changed: Changed): void {
  const binding = store.remote?.get<{ runId: string; localSteerIds?: string[] }>(`gatewayRun:${sessionId}`);
  // External catch-up and request recovery can see the same event in either order.
  const nativeId = storedNativeId.startsWith(DSH_SESSION_ID_PREFIX) ? storedNativeId.slice(DSH_SESSION_ID_PREFIX.length) : storedNativeId;
  const seqs = events.map(event => event.seq).filter((seq): seq is number => typeof seq === 'number' && Number.isSafeInteger(seq));
  const resultCallIds = events.filter(event => event.type === DshChildEvent.ToolResult).map(event => dshResultCallId(event.data))
    .filter((id): id is string => typeof id === 'string');
  const messages = store.getTranscriptPageRows
    ? store.getTranscriptPageRows(sessionId, requestId, seqs, binding?.localSteerIds?.length ?? 0, resultCallIds)
    : store.getSession(sessionId, Number.MAX_SAFE_INTEGER)?.messages ?? [];
  const userIndex = messages.findLastIndex(message => message.type === 'user' && message.metadata?.requestId === requestId);
  const isLinked = (id: unknown): id is string => binding?.runId === requestId && typeof id === 'string' && binding.localSteerIds?.includes(id) === true;
  if (userIndex < 0) {
    throw new Error('Cannot locate the original Cowork prompt for journal replay');
  }
  const linkedSteers = new Set<string>();
  const nextInput = messages.findIndex((message, index) => {
    if (index <= userIndex || message.type !== 'user') return false;
    const id = message.metadata?.nativeSteerId;
    if (!isLinked(id) || message.metadata?.steer !== true || message.metadata.parentRequestId !== requestId || linkedSteers.has(id)) return true;
    linkedSteers.add(id);
    return false;
  });
  const tail = messages.slice(userIndex + 1, nextInput < 0 ? undefined : nextInput);
  const privateIds = agentSettingsToolCallIds(tail);
  for (const raw of events) {
    const event = { ...raw, time: raw.time, type: raw.type, seq: raw.seq, data: publicDshEventData(raw.type, raw.data, privateIds) };
    const seq = event.seq;
    const msg = readDshJournalMessage(storedNativeId, event);
    const timestamp = msg && Number.isSafeInteger(msg.timestamp) && msg.timestamp > 0 ? msg.timestamp : undefined;
    if (!msg || typeof seq !== 'number') continue;
    if (msg.type === 'user') {
      const source = record(record(event.data).source);
      if (source.kind !== 'user' || !isLinked(source.rpcId) || tail.some(row => row.type === 'user' && row.metadata?.nativeSteerId === source.rpcId)) continue;
      if (nextInput >= 0) throw new Error('Cannot locate the original Cowork prompt for journal replay');
      const user = store.addMessage(sessionId, { type: 'user', content: msg.content,
        metadata: { steer: true, parentRequestId: requestId, nativeSteerId: source.rpcId, seq, dshSessionId: storedNativeId } }, timestamp);
      tail.push(user);
      changed(user, false);
      continue;
    }
    const metadata: NonNullable<CoworkMessage['metadata']> = { ...msg.metadata, seq, dshSessionId: storedNativeId, isStreaming: false };
    if (event.type === DshChildEvent.ToolResult) Object.assign(metadata, dshToolResultMetadata(record(event.data)));
    if (event.type === DshChildEvent.Assistant) Object.assign(metadata, dshCommittedReplyMetadata(record(event.data)));
    if (tail.some(existing => existing.type === msg.type && existing.metadata?.seq === seq && !existing.metadata?.isThinking
      && (!metadata.toolUseId || !existing.metadata.toolUseId || existing.metadata.toolUseId === metadata.toolUseId)
      && (!existing.metadata.dshSessionId || existing.metadata.dshSessionId === storedNativeId || existing.metadata.dshSessionId === nativeId))) continue;
    if (nextInput >= 0) throw new Error('Cannot locate the original Cowork prompt for journal replay');
    // An interrupted stream may have a partial assistant bubble with no committed journal seq yet.
    const partial = msg.type === 'assistant' && tail.find(existing => existing.type === msg.type
      && existing.metadata?.isStreaming && !existing.metadata?.isThinking && existing.metadata?.seq === undefined);
    if (partial) {
      store.updateMessageContent(sessionId, partial.id, msg.content, metadata);
      const updated = { ...partial, content: msg.content, metadata };
      tail[tail.indexOf(partial)] = updated;
      changed(updated, true);
    } else {
      const part = msg.type === DshExternalMessagePartKind.Assistant || msg.type === DshExternalMessagePartKind.ToolUse
        || msg.type === DshExternalMessagePartKind.ToolResult ? msg.type : undefined;
      const added = store.addMessage(sessionId, { type: msg.type, content: msg.content, metadata }, timestamp,
        part ? { id: buildExternalDshMessageId(nativeId, seq, part) } : undefined);
      tail.push(added);
      changed(asDshReplayMessage(added), false);
    }
  }
}
