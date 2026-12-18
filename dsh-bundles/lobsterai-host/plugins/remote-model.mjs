// Only receipts recorded by this native session can settle the original model operation.
const receiptType = 'plugin:lobsterai/remote-model';
const Phase = { Pending: 'pending', Applied: 'applied', Rejected: 'known_not_applied' };

function valid(request) {
  return typeof request?.sessionId === 'string' && request.sessionId && typeof request.operationId === 'string'
    && request.operationId.length > 0 && request.operationId.length <= 160 && /^[a-f0-9]{64}$/u.test(request.targetHash);
}

function lookup(events, request) {
  const record = events.findLast(row => row.type === receiptType && row.ignorable === true && row.data.operationId === request.operationId);
  if (!record) return { exists: false, matched: false };
  const sameTarget = record.data.targetHash === request.targetHash;
  const phase = record.data.phase ?? Phase.Applied; // Older Host versions only appended success.
  return { exists: true, sameTarget, matched: sameTarget && phase === Phase.Applied,
    knownNotApplied: sameTarget && phase === Phase.Rejected, reasoningFallback: sameTarget && record.data.reasoningFallback === true };
}

export async function inspectModelOperation(ctx, request, confirmNotReceived = false) {
  if (!valid(request)) return { matched: false };
  const sessions = ctx.get('sessions');
  const live = sessions?.get(request.sessionId);
  if (live) {
    const found = lookup(live.snapshotEvents(live.inheritedEventCount), request);
    if (found.exists && !await sessions.flush(live)) throw new Error('Model receipt durability unavailable');
    return found;
  }
  const persistence = ctx.get('sessionPersistence');
  if (!persistence) throw new Error('Session persistence unavailable');
  let handle;
  try {
    // Every selection/context change first flushes Pending. Only a previous
    // process's operation can be ruled out by an exclusive, complete journal.
    if (confirmNotReceived) {
      handle = await persistence.open(request.sessionId, 'write');
      const { events } = await handle.read(0);
      if (handle.id !== request.sessionId || handle.access !== 'write' || !sessions || sessions.get(request.sessionId)
        || ctx.get('agents')?.get(request.sessionId) || !events.length || !events.every((event, index) => event.seq === index)
        || !Number.isSafeInteger(handle.inheritedEventCount) || handle.inheritedEventCount < 0 || handle.inheritedEventCount > events.length) {
        return { matched: false };
      }
      const found = lookup(events.slice(handle.inheritedEventCount), request);
      if (found.exists) return found;
      // The JSONL writer can return a contiguous prefix even when its last frame is torn.
      if (handle.state?.tornTruncateTo !== undefined || handle.state?.recoveredTail?.length) return { matched: false };
      if (events.some(row => row.type === receiptType && row.data?.operationId === request.operationId)) return { matched: false };
      return { matched: false, knownNotApplied: true };
    }
    handle = await persistence.open(request.sessionId, 'read');
    return lookup((await handle.read(handle.inheritedEventCount)).events, request);
  } catch (error) {
    if (error?.name === 'SessionPersistenceNotFoundError') return { exists: false, matched: false };
    throw error;
  } finally { await handle?.close(); }
}

export async function applyModelOperation(ctx, request, appendRecord, applyContext) {
  if (!valid(request)) throw new Error('Invalid model operation');
  const existing = await inspectModelOperation(ctx, request);
  if (existing.exists) {
    if (!existing.sameTarget) throw new Error('Model operation target mismatch');
    return existing;
  }
  const controller = ctx.get('sessionController');
  const sessions = ctx.get('sessions');
  const session = sessions.get(request.sessionId) ?? (await controller.resolveAgent(request.sessionId)).agent?.session;
  if (!session) throw new Error('Original model session unavailable');
  let reasoningFallback = false;
  const record = async phase => {
    appendRecord(session, receiptType, { operationId: request.operationId, targetHash: request.targetHash, phase, ...(reasoningFallback ? { reasoningFallback } : {}) });
    if (!await sessions.flush(session)) throw new Error('Model receipt durability unavailable');
  };

  let selection = request.selection;
  if ((!selection && !request.contextWindow) || (selection && (!selection.provider || !selection.model))) {
    await record(Phase.Rejected);
    return { matched: false, knownNotApplied: true };
  }
  if (selection) {
    // This validation cannot change the session model. A later selectModel failure is ambiguous.
    const llm = ctx.get('llm');
    try {
      try { await llm.resolveCallConfig(selection); }
      catch (error) {
        if (!request.allowReasoningFallback || !selection.reasoningEffort || error?.code !== 'UNSUPPORTED_REASONING_EFFORT') throw error;
        selection = { provider: selection.provider, model: selection.model };
        await llm.resolveCallConfig(selection);
        reasoningFallback = true;
      }
    } catch {
      await record(Phase.Rejected);
      return { matched: false, knownNotApplied: true };
    }
  }
  // A crash after this point leaves an identifiable intent. A duplicate must inspect it, never re-select.
  await record(Phase.Pending);
  if (selection) {
    const { selected } = await controller.selectModel({ sessionId: request.sessionId, ...selection });
    if (selected.provider !== selection.provider || selected.model !== selection.model || selected.reasoningEffort !== selection.reasoningEffort) {
      throw new Error('Session model selection mismatch');
    }
  }
  if (request.contextWindow) applyContext(request);
  await record(Phase.Applied);
  return { matched: true, reasoningFallback };
}
