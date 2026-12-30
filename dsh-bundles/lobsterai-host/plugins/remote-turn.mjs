import { createHash } from 'node:crypto';
import { foregroundCommands } from './desktop-commands.mjs';
import { completedLegacyCuaTurn, CUA_ACTIVITY, isCuaNotice, isPtcResetNotice, PTC_MODE } from './cua-activity.mjs';
import { CHILD_RETURN_REASON, confirmDesktopChildren } from './desktop-child-recovery.mjs';
import { INTERRUPTED_TURN, isInterruptedTurnNotice } from './interrupted-turn-context.mjs';
import { PAGE_SIZE, replayPage, WINDOW_SIZE } from './remote-transcript-cache.mjs';
import { confirmReturnedDesktopInput, flushDesktopInput, hasUnflushedDesktopInput } from './returned-desktop-input.mjs';

// Session-local durable evidence. Inherited input belongs to the original request's session.
const UNKNOWN = 'unknown';
const CANCELLED = 'cancelled';
const TODO_REMINDER = 'todo-reminder';
const MAX_DIAGNOSTIC_FOREIGN_SOURCE_KINDS = 8;

export const REMOTE_TURN_UNKNOWN_REASON = {
  InvalidPayload: 'invalid_payload',
  PersistenceUnavailable: 'persistence_unavailable',
  SessionMissing: 'session_missing',
  RevisionChanged: 'revision_changed',
  JournalInvalid: 'journal_invalid',
  SubagentActivationAmbiguous: 'subagent_activation_ambiguous',
  NotAccepted: 'not_accepted',
  ...CHILD_RETURN_REASON,
  SharedTurnUnowned: 'shared_turn_unowned',
  UnrecognizedEndReason: 'unrecognized_end_reason',
  ColdRunning: 'cold_running',
  ColdQueued: 'cold_queued',
};

function diagnosticSourceKind(message) {
  const kind = message?.source?.kind;
  return typeof kind === 'string' && /^[A-Za-z0-9._:/-]{1,64}$/u.test(kind) ? kind : 'unspecified';
}

function recordForeignSource(kinds, message) {
  if (kinds.size < MAX_DIAGNOSTIC_FOREIGN_SOURCE_KINDS) {
    kinds.add(diagnosticSourceKind(message));
  }
}

// DSH writes each compaction replacement immediately after its pricing record.
// These update earlier history, even when written inside the turn being inspected.
function isCompactionReplacement(event, previous) {
  const op = event.surfaceOp;
  if (op?.op !== 'replace' || previous?.seq !== event.seq - 1) return false;
  const range = previous.data?.shadowedRange;
  if (!Number.isSafeInteger(range?.start) || !Number.isSafeInteger(range.end)
    || op.startSeq !== range.start || op.endSeq !== range.end) return false;
  const refs = event.sourceEventSeqs;
  const shadowed = previous.data.shadowedSeqs;
  if (!Array.isArray(refs) || !Array.isArray(shadowed) || shadowed[0] !== range.start
    || shadowed.at(-1) !== range.end) return false;
  if (event.type === 'tool/result' && previous.type === 'compaction/prune') {
    return shadowed.length === 1 && refs.length === 1 && refs[0] === range.start;
  }
  const source = event.data?.source;
  return event.type === 'user/message' && previous.type === 'compaction/summary'
    && event.data?.role === 'user' && source?.kind === 'compact-checkpoint' && source.rpcId === undefined
    && typeof source.compactionId === 'string' && source.compactionId.length > 0
    && source.compactionId === previous.data.compactionId
    && source.sourceCommandId === undefined && previous.data.sourceCommandId === undefined
    && refs[1] === previous.seq && refs.length === shadowed.length + 2
    && shadowed.every((seq, i) => seq === refs[i + 2]);
}

// DSH journals its own step context as user/message rows alongside the real input.
// Only skip these native projections; inbox admissions and unknown message sources
// can carry a competing command, even when they have no RPC ID.
function isStepContext(message, ids) {
  const source = message?.source;
  if (!source || source.rpcId !== undefined) return false;
  // macOS CUA adds window activity directly in agent/pre-step. Require the
  // native producer's receipt and never extend this exception to the inbox.
  if (source.kind === CUA_ACTIVITY) return ids.get(message.id) === source.kind && isCuaNotice(message);
  if (source.kind === PTC_MODE) return ids.get(message.id) === source.kind && isPtcResetNotice(message);
  if (source.kind === INTERRUPTED_TURN) return ids.get(message.id) === source.kind && isInterruptedTurnNotice(message);
  // todo_write reminders are injected directly at pre-step, never through the inbox.
  if (source.kind === TODO_REMINDER) {
    const section = source.sections?.[0];
    return ids.get(message.id) === TODO_REMINDER && message.role === 'user'
      && source.form === 'snapshot' && source.sourceCommandId === undefined && message.sourceCommandId === undefined
      && Array.isArray(source.sections) && source.sections.length === 1 && section?.name === TODO_REMINDER
      && typeof section.text === 'string' && section.text.length > 0
      && Array.isArray(message.content) && message.content.length === 1
      && message.content[0]?.type === 'text' && message.content[0].text === section.text;
  }
  if (source.kind === 'agent-instructions') return source.form === 'instructions' && Array.isArray(source.changes);
  return (source.kind === 'runtime-context' || source.kind === 'time-context')
    && source.form === 'snapshot' && Array.isArray(source.sections);
}

const PASSIVE_CONTEXT = 'plugin:lobsterai/passive-context';

function rememberContext(event, ids, requestId) {
  if (event.type === PASSIVE_CONTEXT && event.ignorable === true && typeof event.data?.id === 'string') {
    ids.set(event.data.id, event.data.kind);
  } else if (event.type === 'plugin:lobsterai/quiet-job-receipt' && event.ignorable === true
    && typeof event.data?.id === 'string' && /^bash-[a-f0-9]{16}$/u.test(event.data.jobId)) {
    ids.set(event.data.id, { jobId: event.data.jobId });
  } else if (event.type === 'plugin:lobsterai/skill-invocation' && event.ignorable === true
    && typeof requestId === 'string' && event.data?.requestId === requestId && typeof event.data.id === 'string') {
    ids.set(event.data.id, { name: event.data.name, inputId: event.data.inputId });
  }
}

function attestedContext(message, ids, originalInputs) {
  const source = message?.source;
  if (!source || source.rpcId !== undefined || !ids.has(message.id)) return false;
  const origin = ids.get(message.id);
  if (source.kind === 'tool-jobs' && origin?.jobId) {
    const receipt = 'Background job settled: ' + origin.jobId;
    return source.form === 'notice' && source.summary === receipt && message.role === 'user'
      && message.content?.length === 1 && message.content[0]?.type === 'text' && message.content[0].text === receipt;
  }
  if (source.kind === 'skill-invocation') return source.form === 'instructions' && typeof source.name === 'string'
    && origin?.name === source.name && originalInputs?.has(origin.inputId) === true;
  if (origin !== source.kind) return false;
  switch (source.kind) {
    case 'skill-catalog': return source.form === 'catalog' && Array.isArray(source.entries);
    case 'working-directory': return true;
    case 'model-selection':
    case 'repeat-tool-reminder':
    // Older DSH sessions used this name for the same progress reminder.
    case 'latest-reminder': return source.form === 'notice' && typeof source.summary === 'string';
    case 'lobsterai-output-continuation': return message.role === 'user' && typeof source.withoutText === 'boolean';
    default: return false;
  }
}

// A fresh locally admitted send_message can resume a previously mobile child.
// Its tool permissions apply only in the one native turn consuming that relay.
export function ownsLocalChildRelay(agent, parentId, messageIds) {
  if (!messageIds?.size || agent?.status !== 'running' || agent.inbox?.hasPending
    || agent.session.header?.origin !== 'subagent' || agent.session.header.parentSession !== parentId) return false;
  const session = agent.session;
  const windowStart = Math.max(session.inheritedEventCount, session.seq - 1024);
  const ids = new Map();
  let open = false, linked = false, foreign = false;
  for (const event of session.snapshotEvents(windowStart)) {
    rememberContext(event, ids);
    if (event.type === 'turn/start') { open = true; linked = false; foreign = false; }
    if (event.type === 'turn/end') open = false;
    if (!open || event.type !== 'user/message') continue;
    const message = event.data;
    if (attestedContext(message, ids) || isStepContext(message, ids)) continue;
    if (message.source?.kind === 'agent-message' && message.source.form === 'relay' && message.source.rpcId === undefined
      && message.source.senderSessionId === parentId && messageIds.has(message.id)) linked = true;
    else foreign = true;
  }
  return open && linked && !foreign;
}

// dsh-user-approval.setPolicy synchronously appends approval/policy and injects
// exactly one next-step notice. This pair is also present in older journals.
const approvalPolicyNames = new Map([['ask', 'ask the user for approval'], ['never', 'never ask the user for approval']]);
function matchesPolicyNotice(message, text) {
  return typeof text === 'string' && typeof message?.id === 'string' && message.id.length > 0 && message.role === 'user'
    && message.source?.kind === 'user-approval' && message.source.rpcId === undefined
    && message.content?.length === 1 && message.content[0]?.type === 'text' && message.content[0].text === text;
}

// dsh-plan-mode narrates a user switch either via an immediate next-step
// injection (idle) or directly in the next accepted pre-step (running).
function matchesPlanNotice(message, active) {
  const text = active ? 'The user switched this session to plan mode.'
    : 'The user switched this session back to the default mode.';
  return typeof active === 'boolean' && typeof message?.id === 'string' && message.id.length > 0
    && message.role === 'user' && message.source?.kind === 'plan-mode' && message.source.form === 'notice'
    && message.source.rpcId === undefined && message.source.summary === text
    && message.content?.length === 1 && message.content[0]?.type === 'text' && message.content[0].text === text;
}

// dsh-tool-jobs synchronously appends job/settled and injects one tool-jobs notice
// for a previously registered background job (e.g. pwsh/bash completing while idle).
function matchesJobNotice(message, jobId) {
  return typeof jobId === 'string' && jobId.length > 0 && typeof message?.id === 'string' && message.id.length > 0
    && message.role === 'user' && message.source?.kind === 'tool-jobs' && message.source.form === 'notice'
    && message.source.rpcId === undefined && typeof message.source.summary === 'string'
    && message.content?.length === 1 && message.content[0]?.type === 'text'
    && typeof message.content[0].text === 'string' && message.content[0].text.includes(jobId);
}

// 17-continue-truncated-step.cjs synchronously injects one next-step notice
// immediately after a max-tokens assistant/message. Older journals wrote it
// before plugin:lobsterai/passive-context attestation was added.
const OUTPUT_CONTINUATION_TEXT = 'Your previous response reached its output limit. Continue the original task from the cutoff. '
  + 'Use existing results, avoid repeating text or completed actions, and give the answer or take the next concrete step.';

function hasMaxTokensFinish(data) {
  if (data?.interrupted || !Array.isArray(data?.stream)) return false;
  let lastFinish;
  for (const record of data.stream) {
    if (record?.type === 'chunk' && record.chunk?.type === 'finish') lastFinish = record.chunk.reason?.kind;
  }
  return lastFinish === 'max-tokens';
}

function assistantMessageWithoutText(data) {
  const content = data?.message?.content;
  if (!Array.isArray(content)) return undefined;
  return !content.some(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0);
}

function matchesContinuationNotice(message, withoutText) {
  return typeof withoutText === 'boolean' && typeof message?.id === 'string' && message.id.length > 0
    && message.role === 'user' && message.source?.kind === 'lobsterai-output-continuation'
    && message.source.rpcId === undefined && message.source.withoutText === withoutText
    && message.content?.length === 1 && message.content[0]?.type === 'text'
    && message.content[0].text === OUTPUT_CONTINUATION_TEXT;
}

function isVerifiedContinuation(message, continuationNotices) {
  return typeof message?.id === 'string' && continuationNotices.has(message.id)
    && matchesContinuationNotice(message, continuationNotices.get(message.id));
}

function parseSendMessageTarget(raw) {
  let args = raw;
  if (typeof raw === 'string') {
    try { args = JSON.parse(raw); } catch { return undefined; }
  }
  return args && typeof args === 'object' && typeof args.agent === 'string' && args.agent.trim() ? args.agent.trim() : undefined;
}

export function inspectRemoteTurn(events, inheritedCount, requestId, afterSeq, interaction, localSteerIds, desktopStop = false, recordLimit = PAGE_SIZE) {
  const linkedSteers = new Set(Array.isArray(localSteerIds) ? localSteerIds : []);
  const replay = Number.isSafeInteger(afterSeq) && afterSeq >= -1;
  const records = [];
  let turnRecords = [];
  let hasMore = false;
  const queues = { 'next-turn': [], 'next-step': [] };
  const inheritedIds = new Set();
  const passiveIds = new Map();
  const policyNotices = new Map();
  const planNotices = new Map();
  let stepPlanMode;
  const registeredJobs = new Set();
  const jobNotices = new Map();
  const continuationNotices = new Map();
  let policyName, expectedNotice, expectedJobNotice, expectedContinuation;
  let policyNoticeInTurn = false;
  let localOnlyNoticeInTurn = false;
  const pendingPolicyMessages = new Set();
  const activeChildren = new Set();
  const queuedSettlements = new Map();
  const queuedRelays = new Map();
  const externalChildren = new Set();
  const pendingCalls = new Map();
  const pendingSendMessages = new Map();
  const claimedMessages = new Set();
  const originalInputs = new Set();
  let accepted = false;
  let openTurn = null;
  let ownedTurn = null;
  let sharedTurn = false;
  let foreignInput = false;
  let consumedOwnMessage = false;
  let consumedLocalSteer = false;
  // A linked ID alone could be a later wake or a batch of next-turn inputs.
  // Track native next-step admission, removal and consumption separately.
  const stepSteers = new Map();
  const carriedSteps = new Map();
  let claimedCarriedStep = false;
  let settlementWake;
  const claimedSteers = new Set();
  const admissions = new Set();
  const duplicateSteers = new Set();
  const deliveredSteers = new Set();
  const discardedSteers = [];
  let onlyLinkedSteps = true;
  let lastTurn;
  let ambiguousChildren = false;
  let turnChildren = new Set();
  const turnCatalogChildren = new Set();
  const catalogByName = new Map();
  const sessionCatalogById = new Map();
  const sessionCatalogByName = new Map();
  let status = UNKNOWN;
  let childDiscardSeq;
  let parentTerminal = null;
  let turnForeignSources = new Set();
  let unknownReason;
  let unknownForeignSources;
  const sourceId = message => ['user', 'retry'].includes(message?.source?.kind) ? message.source.rpcId : undefined;
  const owns = message => !inheritedIds.has(message.id) && sourceId(message) === requestId;
  const hasMessageId = message => typeof message?.id === 'string' && message.id.length > 0;
  const isAuthorizedSettlement = (message, fromInbox) => !inheritedIds.has(message?.id)
    && message?.source?.kind === 'subagent-settled' && message.source.rpcId === undefined
    && (fromInbox
      ? hasMessageId(message) && queuedSettlements.get(message.id) === message.source.senderSessionId
      : activeChildren.has(message.source.senderSessionId));
  const isAuthorizedRelay = (message, fromInbox) => !inheritedIds.has(message?.id)
    && message?.source?.kind === 'agent-message' && message.source.rpcId === undefined
    && (fromInbox
      ? hasMessageId(message) && queuedRelays.get(message.id) === message.source.senderSessionId
      : activeChildren.has(message.source.senderSessionId));
  const linkedStepTurn = (interrupted = false) => sharedTurn && onlyLinkedSteps && !foreignInput && consumedLocalSteer
    && claimedSteers.size === 0 && ownedTurn === lastTurn && !ambiguousChildren
    && (!claimedCarriedStep || interrupted && !originalInputs.size && !turnChildren.size && !registeredJobs.size
      && [...carriedSteps.values()].every(id => !duplicateSteers.has(id)))
    && [...turnChildren].every(id => turnCatalogChildren.has(id) && !externalChildren.has(id));
  // A user abort keeps the inbox. A second child may have posted its notice
  // during the turn woken by the first. Only the original stop can discard it.
  const onlyStoppedNotices = items => accepted && parentTerminal === CANCELLED && status === 'running'
    && openTurn === null && ownedTurn === lastTurn && !ambiguousChildren && !foreignInput
    && !activeChildren.size && !registeredJobs.size && !pendingCalls.size && !claimedSteers.size
    && items.length > 0 && !queues['next-turn'].length && items.length === queuedSettlements.size + queuedRelays.size
    && new Set(items.map(item => item.id)).size === items.length
    && items.every(message => !externalChildren.has(message.source?.senderSessionId)
      && (isAuthorizedSettlement(message, true) && message.source.form === 'notice'
        || isAuthorizedRelay(message, true) && message.source.form === 'relay'
          && [...queuedSettlements.values()].includes(message.source.senderSessionId)));
  const claim = (message, inboxTarget) => {
    if (openTurn === null || attestedContext(message, passiveIds, originalInputs)) return;
    const notice = planNotices.get(message.id);
    if (notice && matchesPlanNotice(message, notice.active)) {
      if (inboxTarget === 'next-step' && !notice.consumed) {
        notice.consumed = true;
        return;
      }
      if (!inboxTarget && notice.consumed) {
        planNotices.delete(message.id);
        return;
      }
    }
    const policy = policyNotices.get(message.id);
    if (policy) {
      if (matchesPolicyNotice(message, policy.text)) {
        policyNoticeInTurn = true;
        if (!policy.idle) localOnlyNoticeInTurn = true;
        if (inboxTarget === 'next-step' && !pendingPolicyMessages.has(message.id)) {
          pendingPolicyMessages.add(message.id);
          return;
        }
        if (!inboxTarget && pendingPolicyMessages.delete(message.id)) {
          policyNotices.delete(message.id);
          return;
        }
      }
      sharedTurn = true;
      foreignInput = true;
      recordForeignSource(turnForeignSources, message);
    }
    if (jobNotices.has(message.id)) {
      if (matchesJobNotice(message, jobNotices.get(message.id))) {
        localOnlyNoticeInTurn = true;
        return;
      }
      sharedTurn = true;
      foreignInput = true;
      recordForeignSource(turnForeignSources, message);
    }
    if (continuationNotices.has(message.id)) {
      if (matchesContinuationNotice(message, continuationNotices.get(message.id))) return;
      sharedTurn = true;
      foreignInput = true;
      recordForeignSource(turnForeignSources, message);
    }
    if (claimedMessages.has(message.id)) return;
    claimedMessages.add(message.id);
    if (owns(message)) {
      originalInputs.add(message.id);
      ownedTurn = openTurn;
      status = 'running';
      parentTerminal = null;
      unknownReason = undefined;
      unknownForeignSources = undefined;
    } else if (!ambiguousChildren && isAuthorizedSettlement(message, inboxTarget)) {
      const sender = message.source.senderSessionId;
      if (carriedSteps.size && inboxTarget === 'next-turn' && sender && !externalChildren.has(sender)) {
        settlementWake = { id: message.id, sender, consumed: false };
      }
      ownedTurn = openTurn;
      status = 'running';
      parentTerminal = null;
      unknownReason = undefined;
      unknownForeignSources = undefined;
      if (inboxTarget) queuedSettlements.delete(message.id);
      else activeChildren.delete(message.source.senderSessionId);
    } else if (!ambiguousChildren && (!sharedTurn || onlyLinkedSteps && !claimedCarriedStep && !foreignInput) && isAuthorizedRelay(message, inboxTarget)) {
      ownedTurn = openTurn;
      status = 'running';
      parentTerminal = null;
      unknownReason = undefined;
      unknownForeignSources = undefined;
      if (inboxTarget) queuedRelays.delete(message.id);
    } else {
      sharedTurn = true;
      if (inheritedIds.has(message.id) || message.source?.kind !== 'user' || !linkedSteers.has(sourceId(message))) {
        foreignInput = true;
        recordForeignSource(turnForeignSources, message);
      } else if (inboxTarget === 'next-step' && stepSteers.get(message.id) === sourceId(message)) {
        claimedSteers.add(message.id);
      } else if (inboxTarget === 'next-step' && settlementWake?.consumed && carriedSteps.get(message.id) === sourceId(message)
        && !deliveredSteers.has(sourceId(message))) {
        claimedCarriedStep = true;
        claimedSteers.add(message.id);
      } else {
        onlyLinkedSteps = false;
      }
    }
  };
  let previous;
  for (const event of events) {
    const { type, seq, data } = event;
    const inherited = seq < inheritedCount;
    const transition = previous?.type === 'plan/mode' && previous.seq + 1 === seq && !inherited
      ? previous.data?.active : undefined;
    if (type === 'agent/inbox/spliced' && data.target === 'next-step' && !data.removedCount
      && data.inserted?.length === 1 && matchesPlanNotice(data.inserted[0], transition)
      && !inheritedIds.has(data.inserted[0].id) && !planNotices.has(data.inserted[0].id)) {
      planNotices.set(data.inserted[0].id, { active: transition, consumed: false });
    }
    if (type === 'step/start' && openTurn !== null && data.turn === openTurn) {
      stepPlanMode = transition;
    } else if (type !== 'system/message' && type !== 'user/message') {
      stepPlanMode = undefined;
    }
    if (!inherited && expectedNotice && expectedNotice.seq === seq && type === 'agent/inbox/spliced' && data.target === 'next-step'
      && !data.removedCount && data.inserted?.length === 1 && matchesPolicyNotice(data.inserted[0], expectedNotice.text)) {
      const id = data.inserted[0].id;
      if (!inheritedIds.has(id) && !policyNotices.has(id)) {
        policyNotices.set(id, { text: expectedNotice.text, idle: openTurn === null });
      }
    }
    expectedNotice = undefined;
    if (!inherited && expectedJobNotice && expectedJobNotice.seq === seq && type === 'agent/inbox/spliced'
      && (data.target === 'next-step' || data.target === 'next-turn')
      && !data.removedCount && data.inserted?.length === 1 && matchesJobNotice(data.inserted[0], expectedJobNotice.jobId)) {
      jobNotices.set(data.inserted[0].id, expectedJobNotice.jobId);
    }
    expectedJobNotice = undefined;
    if (!inherited && expectedContinuation && expectedContinuation.seq === seq && type === 'agent/inbox/spliced'
      && data.target === 'next-step' && !data.removedCount && data.inserted?.length === 1
      && matchesContinuationNotice(data.inserted[0], expectedContinuation.withoutText)) {
      continuationNotices.set(data.inserted[0].id, expectedContinuation.withoutText);
    }
    expectedContinuation = undefined;
    if (type === 'approval/policy') {
      const next = approvalPolicyNames.get(data.policy);
      if (!inherited && policyName && next && next !== policyName) {
        expectedNotice = { seq: seq + 1, text: `The user changed the approval policy from "${policyName}" to "${next}".` };
      }
      policyName = next;
    } else if (type === 'job/registered' && typeof data?.jobId === 'string' && data.jobId.length > 0) {
      registeredJobs.add(data.jobId);
    } else if (type === 'job/settled' && typeof data?.jobId === 'string' && registeredJobs.has(data.jobId)) {
      registeredJobs.delete(data.jobId);
      if (!inherited) expectedJobNotice = { seq: seq + 1, jobId: data.jobId };
    } else if (!inherited && openTurn !== null && type === 'assistant/message' && data?.turn === openTurn && hasMaxTokensFinish(data)) {
      const withoutText = assistantMessageWithoutText(data);
      if (typeof withoutText === 'boolean') expectedContinuation = { seq: seq + 1, withoutText };
    }
    const replacement = isCompactionReplacement(event, previous);
    previous = inherited ? undefined : event;
    if (replacement) continue;
    if (!inherited) rememberContext(event, passiveIds, requestId);
    if (type === 'turn/start') { pendingCalls.clear(); pendingSendMessages.clear(); }
    if (!inherited && type === 'subagent/catalog' && typeof data?.childId === 'string' && data.childId) {
      sessionCatalogById.set(data.childId, { mode: data.mode });
      if (typeof data.name === 'string' && data.name) {
        const previousId = sessionCatalogByName.get(data.name);
        sessionCatalogByName.set(data.name, previousId === undefined || previousId === data.childId ? data.childId : null);
      }
    }
    if (!inherited && openTurn !== null && (ownedTurn === openTurn || consumedLocalSteer)
      && (type === 'subagent/catalog' || type === 'tool/result' && data.meta?.kind === 'activation')) {
      const childId = data.childId ?? data.meta?.childId;
      if (type === 'tool/result' && childId === undefined) {
        // Native DSH reports only the child's name in the tool result. Its earlier
        // catalog event already registered the child and owns its lifecycle.
        if (!catalogByName.get(data.meta.name)) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.SubagentActivationAmbiguous };
      } else {
        if (typeof childId !== 'string' || !childId) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.SubagentActivationAmbiguous };
        if (type === 'subagent/catalog') {
          if (typeof data.name === 'string' && data.name) {
            const previousId = catalogByName.get(data.name);
            catalogByName.set(data.name, previousId === undefined || previousId === childId ? childId : null);
          }
          if (ownedTurn === openTurn) activeChildren.add(childId);
          turnChildren.add(childId);
          turnCatalogChildren.add(childId);
          if (data.mode === 'external') externalChildren.add(childId);
        } else if (!turnCatalogChildren.has(childId)) {
          if (ownedTurn === openTurn) activeChildren.add(childId);
          turnChildren.add(childId);
          if (data.mode === 'external') externalChildren.add(childId);
        }
      }
    }
    if (!inherited && openTurn !== null && ownedTurn === openTurn && type === 'tool/call') pendingCalls.set(data.callId, data.name);
    if (!inherited && openTurn !== null && (ownedTurn === openTurn || consumedLocalSteer) && type === 'tool/call'
      && data.name === 'send_message' && typeof data.callId === 'string' && data.callId) {
      const target = parseSendMessageTarget(data.arguments);
      if (target) pendingSendMessages.set(data.callId, target);
    }
    if (type === 'tool/result') {
      const resultCallId = data.callId ?? data.message?.toolCallId ?? data.message?.callId;
      pendingCalls.delete(resultCallId);
      const sendTarget = pendingSendMessages.get(resultCallId);
      if (sendTarget !== undefined) {
        pendingSendMessages.delete(resultCallId);
        const isError = Boolean(data.isError || data.message?.isError || data.error || data.meta?.lobsterToolResult?.isError);
        if (!inherited && !isError && openTurn !== null && (ownedTurn === openTurn || consumedLocalSteer)) {
          const childId = sessionCatalogByName.has(sendTarget)
            ? sessionCatalogByName.get(sendTarget)
            : (sessionCatalogById.has(sendTarget) ? sendTarget : null);
          if (childId) {
            if (ownedTurn === openTurn) activeChildren.add(childId);
            turnChildren.add(childId);
            if (sessionCatalogById.get(childId)?.mode === 'external') externalChildren.add(childId);
          }
        }
      }
    }
    if (type === 'agent/inbox/spliced') {
      const queue = queues[data.target];
      const count = data.removedCount ?? 0;
      if (!queue || !Array.isArray(data.inserted) || !Number.isSafeInteger(data.start)
        || !Number.isSafeInteger(count) || count < 0 || data.start < 0
        || data.start + count > queue.length) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.JournalInvalid };
      const removed = queue.splice(data.start, count, ...data.inserted);
      if (inherited) { for (const message of data.inserted) inheritedIds.add(message.id); continue; }
      if (data.target === 'next-step' && data.outcome === 'canceled' && !queue.length && onlyStoppedNotices(removed)) {
        if (removed.some(item => item.source.kind === 'agent-message')) childDiscardSeq = seq;
        status = CANCELLED;
      }
      if (data.outcome === 'canceled' && removed.some(owns)) { status = CANCELLED; unknownReason = undefined; unknownForeignSources = undefined; }
      else if (!data.outcome) for (const message of removed) claim(message, data.target);
      for (const message of removed) {
        if (typeof message?.id === 'string') {
          queuedSettlements.delete(message.id);
          queuedRelays.delete(message.id);
          // DSH also clears the pending inbox when disposing an idle agent.
          // A post-terminal discard has no user/message. Preserve the original
          // content for a previous desktop that died before it could save it.
          if (data.outcome === 'canceled' && !data.inserted.length && data.target === 'next-step' && openTurn === null
            && stepSteers.has(message.id) && stepSteers.get(message.id) === sourceId(message)) {
            discardedSteers.push({ id: message.id, rpcId: sourceId(message), content: message.content });
          }
          if (data.outcome) stepSteers.delete(message.id);
        }
      }
      for (const message of data.inserted) {
        if (linkedSteers.has(sourceId(message))) {
          if (admissions.has(sourceId(message))) duplicateSteers.add(sourceId(message));
          admissions.add(sourceId(message));
        }
        if (data.target === 'next-step' && openTurn !== null && ownedTurn === openTurn && hasMessageId(message)
          && message.source?.kind === 'user' && linkedSteers.has(sourceId(message)) && !inheritedIds.has(message.id)) {
          stepSteers.set(message.id, sourceId(message));
        }
        if (!ambiguousChildren && hasMessageId(message) && !inheritedIds.has(message.id)
          && !claimedMessages.has(message.id) && !queuedSettlements.has(message.id)
          && !queuedRelays.has(message.id) && message.source?.rpcId === undefined) {
          const senderId = message.source.senderSessionId;
          if (message.source.kind === 'subagent-settled' && activeChildren.has(senderId)) {
            activeChildren.delete(senderId);
            queuedSettlements.set(message.id, senderId);
          } else if (message.source.kind === 'agent-message' && activeChildren.has(senderId)) {
            queuedRelays.set(message.id, senderId);
          }
        }
      }
      if (data.inserted.some(owns)) { accepted = true; status = 'queued'; unknownReason = undefined; unknownForeignSources = undefined; }
    } else if (type === 'user/message') {
      if (linkedSteers.has(sourceId(data))) {
        if (carriedSteps.has(data.id) && deliveredSteers.has(sourceId(data))) duplicateSteers.add(sourceId(data));
        deliveredSteers.add(sourceId(data));
      }
      if (!inherited && !inheritedIds.has(data.id) && !planNotices.has(data.id)
        && matchesPlanNotice(data, stepPlanMode)) {
        stepPlanMode = undefined;
        continue;
      }
      if (isStepContext(data, passiveIds) || attestedContext(data, passiveIds, originalInputs)) continue;
      if (inherited) inheritedIds.add(data.id);
      else {
        if (settlementWake && data.id === settlementWake.id && data.source?.kind === 'subagent-settled'
          && data.source.senderSessionId === settlementWake.sender && data.source.rpcId === undefined) {
          settlementWake.consumed = true;
        }
        if (owns(data)) { accepted = true; consumedOwnMessage = true; }
        claim(data);
        if (openTurn !== null && !inheritedIds.has(data.id) && data.source?.kind === 'user' && linkedSteers.has(sourceId(data))) {
          consumedLocalSteer = true;
          if (stepSteers.get(data.id) === sourceId(data) || carriedSteps.get(data.id) === sourceId(data)) {
            claimedSteers.delete(data.id);
          }
        }
        if (replay && openTurn !== null && (ownedTurn === openTurn || consumedLocalSteer) && seq > afterSeq && turnRecords.length <= recordLimit
          && data.source?.kind === 'user' && linkedSteers.has(sourceId(data))) turnRecords.push(event);
      }
    } else if (!inherited && type === 'turn/start') {
      if (!Number.isSafeInteger(data.turn)) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.JournalInvalid };
      // A child can wake the next turn while a previous next-step steer is still queued.
      // Carry only that admission, for interruption proof after an independently owned wake.
      carriedSteps.clear();
      if (stepSteers.size && openTurn === null && ownedTurn === lastTurn && data.turn === lastTurn + 1
        && parentTerminal === 'succeeded' && !ambiguousChildren && (!sharedTurn || linkedStepTurn())) {
        for (const item of queues['next-step']) {
          const rpcId = stepSteers.get(item.id);
          if (rpcId && rpcId === sourceId(item) && !claimedMessages.has(item.id) && !duplicateSteers.has(rpcId)) {
            carriedSteps.set(item.id, rpcId);
          }
        }
      }
      claimedCarriedStep = false;
      settlementWake = undefined;
      turnRecords = [];
      originalInputs.clear();
      openTurn = data.turn;
      lastTurn = openTurn;
      stepSteers.clear();
      discardedSteers.length = 0;
      claimedSteers.clear();
      onlyLinkedSteps = true;
      policyNoticeInTurn = false;
      localOnlyNoticeInTurn = false;
      pendingPolicyMessages.clear();
      sharedTurn = false;
      foreignInput = false;
      consumedOwnMessage = false;
      consumedLocalSteer = false;
      turnForeignSources = new Set();
      turnChildren = new Set();
      turnCatalogChildren.clear();
      catalogByName.clear();
    } else if (replay && !inherited && openTurn !== null && (ownedTurn === openTurn || consumedLocalSteer)
      && seq > afterSeq && ['assistant/message', 'tool/call', 'tool/result'].includes(type)) {
      if (turnRecords.length <= recordLimit) turnRecords.push(event);
    } else if (!inherited && type === 'turn/end' && openTurn !== null) {
      if (data.turn !== openTurn) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.JournalInvalid };
      const localSteps = linkedStepTurn(data.reason?.kind === 'interrupted');
      if (replay && (ownedTurn === openTurn || consumedLocalSteer)
        && (!sharedTurn || localSteps || !foreignInput && (ownedTurn === openTurn ? consumedOwnMessage : consumedLocalSteer) && !turnChildren.size && !ambiguousChildren)) {
        for (const row of turnRecords) {
          if (records.length === recordLimit) { hasMore = true; break; }
          records.push(row);
        }
      }
      if (ownedTurn === openTurn || desktopStop && accepted && consumedLocalSteer && !foreignInput) {
        const reason = data.reason?.kind;
        const hasPendingChildren = activeChildren.size > 0 || queuedSettlements.size > 0 || queuedRelays.size > 0;
        if (sharedTurn && turnChildren.size && !localSteps) ambiguousChildren = true;
        if (ambiguousChildren || sharedTurn && !localSteps && (foreignInput || !consumedOwnMessage && !(desktopStop && consumedLocalSteer))) {
          status = UNKNOWN;
          parentTerminal = null;
          if (ambiguousChildren) {
            unknownReason = REMOTE_TURN_UNKNOWN_REASON.AmbiguousChildren;
            unknownForeignSources = turnForeignSources.size ? [...turnForeignSources] : undefined;
          } else if (foreignInput) {
            unknownReason = REMOTE_TURN_UNKNOWN_REASON.ForeignInput;
            unknownForeignSources = turnForeignSources.size ? [...turnForeignSources] : undefined;
          } else {
            unknownReason = REMOTE_TURN_UNKNOWN_REASON.SharedTurnUnowned;
            unknownForeignSources = undefined;
          }
        } else if (reason === 'completed' || reason === 'max-tokens') {
          parentTerminal = 'succeeded'; status = hasPendingChildren ? 'running' : 'succeeded';
          unknownReason = undefined; unknownForeignSources = undefined;
        } else if (reason === 'error' || reason === 'blocked') {
          parentTerminal = null; status = 'failed';
          unknownReason = undefined; unknownForeignSources = undefined;
        } else if (reason === 'aborted' && data.reason?.reason?.kind === 'user') {
          parentTerminal = CANCELLED; status = hasPendingChildren ? 'running' : CANCELLED;
          unknownReason = undefined; unknownForeignSources = undefined;
        } else if (reason === 'interrupted' || reason === 'aborted') {
          parentTerminal = null; status = 'interrupted';
          unknownReason = undefined; unknownForeignSources = undefined;
        } else {
          parentTerminal = null; status = UNKNOWN;
          unknownReason = REMOTE_TURN_UNKNOWN_REASON.UnrecognizedEndReason;
          unknownForeignSources = undefined;
        }
      }
      openTurn = null;
    }
  }
  const queued = [...queues['next-turn'], ...queues['next-step']];
  const pending = queued.filter(owns);
  // An idle preset switch contributes only a fixed notice to the next prompt.
  // Require its complete inbox/message pair and the original root input before
  // attributing a pending call. Background jobs and mid-turn switches stay local.
  const restrictedNotice = policyNoticeInTurn || localOnlyNoticeInTurn;
  const interactionOwned = !!interaction && !localOnlyNoticeInTurn
    && (!policyNoticeInTurn || !interaction.childId && consumedOwnMessage && pendingPolicyMessages.size === 0)
    && (interaction.childId
    ? !ambiguousChildren && !sharedTurn && !externalChildren.has(interaction.childId) && activeChildren.has(interaction.childId) && status === 'running'
    : !ambiguousChildren && openTurn !== null && ownedTurn === openTurn && !sharedTurn && !!interaction.callId
      && pendingCalls.get(interaction.callId) === interaction.toolName);
  // Applying the desktop permission preset can inject a verified policy notice
  // before the prompt is consumed. The same local request still owns its stop.
  const localSteps = linkedStepTurn();
  const localTurn = desktopStop && accepted && openTurn !== null && !ambiguousChildren && !foreignInput
    && (ownedTurn === openTurn || consumedLocalSteer) && (!sharedTurn || !turnChildren.size || localSteps);
  const mayCancelChildren = (!restrictedNotice || localTurn) && !ambiguousChildren && (!sharedTurn || desktopStop && localSteps)
    && (openTurn === null || openTurn === ownedTurn)
    && !queued.some(message => !attestedContext(message, passiveIds, originalInputs)
      && !isVerifiedContinuation(message, continuationNotices)
      && !owns(message)
      && !isAuthorizedSettlement(message, true)
      && !isAuthorizedRelay(message, true));
  const unsettledChildren = !localTurn && openTurn === null && queued.length === 0 && !ambiguousChildren && (!sharedTurn || localSteps)
    && parentTerminal !== null && activeChildren.size > 0 && ![...activeChildren].some(id => externalChildren.has(id))
    ? [...activeChildren] : undefined;
  const passive = item => hasMessageId(item) && !inheritedIds.has(item.id) && !claimedMessages.has(item.id)
    && (matchesPlanNotice(item, planNotices.get(item.id)?.active)
      || matchesPolicyNotice(item, policyNotices.get(item.id)?.text)
      || matchesJobNotice(item, jobNotices.get(item.id))
      || isVerifiedContinuation(item, continuationNotices)
      || ['working-directory', 'skill-catalog', 'model-selection', 'repeat-tool-reminder', 'latest-reminder', 'tool-jobs', 'lobsterai-output-continuation'].includes(item.source?.kind)
        && attestedContext(item, passiveIds, originalInputs));
  const unused = item => !duplicateSteers.has(item.rpcId) && !deliveredSteers.has(item.rpcId) && !claimedMessages.has(item.id);
  const isRecoverableSteer = item => {
    const rpcId = sourceId(item);
    return Boolean(rpcId) && item.source?.kind === 'user' && stepSteers.get(item.id) === rpcId && unused({ id: item.id, rpcId });
  };
  const repairableQueue = queued.length === 0
    || (consumedOwnMessage && ownedTurn === lastTurn && !queues['next-turn'].length
      && !queuedSettlements.size && !queuedRelays.size && !registeredJobs.size
      && !claimedSteers.size && !pendingPolicyMessages.size
      && new Set(queued.map(item => item.id)).size === queued.length
      && queued.every(item => passive(item) || isRecoverableSteer(item)));
  const mayRepair = accepted && status === 'running' && !ambiguousChildren && !foreignInput && (!sharedTurn || linkedStepTurn(true))
    && ownedTurn !== null && ownedTurn === openTurn && !activeChildren.size && repairableQueue;
  const stoppedNotices = desktopStop && onlyStoppedNotices(queued);
  const finalStatus = localTurn ? 'running' : status;
  // A failed parent can leave a next-step input behind indefinitely. Only a
  // consumed root and the last, closed turn can prove that it was never used.
  const failedTurn = ['failed', 'interrupted', CANCELLED].includes(finalStatus);
  const closed = accepted && consumedOwnMessage && openTurn === null && ownedTurn !== null && ownedTurn === lastTurn
    && !ambiguousChildren && !foreignInput && (!sharedTurn || localSteps) && !queues['next-turn'].length
    && !activeChildren.size && !queuedSettlements.size && !queuedRelays.size && !pendingCalls.size
    && !registeredJobs.size && !claimedSteers.size && !pendingPolicyMessages.size
    && (failedTurn || finalStatus === 'succeeded');
  const stranded = [];
  const recoverable = closed && new Set(queued.map(item => item.id)).size === queued.length && queued.every(item => {
    if (passive(item)) return true;
    const rpcId = sourceId(item);
    if (!failedTurn || !isRecoverableSteer(item)) return false;
    stranded.push({ id: item.id, rpcId, content: item.content });
    return true;
  });
  const passiveOnly = recoverable && queued.length > 0 && !stranded.length;
  const resolvedUnknownReason = finalStatus === UNKNOWN
    ? (unknownReason ?? (!accepted ? REMOTE_TURN_UNKNOWN_REASON.NotAccepted : undefined))
    : undefined;
  const resolvedForeignSources = finalStatus === UNKNOWN && unknownForeignSources?.length
    ? unknownForeignSources
    : desktopStop && finalStatus === 'running' && openTurn === ownedTurn && foreignInput && turnForeignSources.size
      ? [...turnForeignSources] : undefined;
  return { status: finalStatus, accepted, ...(resolvedUnknownReason ? { unknownReason: resolvedUnknownReason } : {}), ...(resolvedForeignSources ? { foreignSourceKinds: resolvedForeignSources } : {}), ...(interaction ? { interactionOwned } : {}), ...(replay ? { records, hasMore } : {}), pendingItem: pending.length === 1 ? pending[0].id : undefined, turn: ownedTurn,
    hasActiveRun: openTurn !== null || queued.length > 0 && !passiveOnly || activeChildren.size > 0,
    ...(queued.length || activeChildren.size ? { activity: { nextTurn: queues['next-turn'].length,
      nextStep: queues['next-step'].length, children: activeChildren.size, linkedSteps: recoverable ? stranded.length : 0 } } : {}),
    ...(recoverable && queued.length ? { _closedQueue: queued } : {}),
    ...(recoverable && stranded.length ? { stranded } : {}),
    ...(failedTurn && recoverable && discardedSteers.length ? { discardedSteers: discardedSteers.filter(unused) } : {}),
    canCancel: (localTurn || !restrictedNotice && !ambiguousChildren && ownedTurn !== null && ownedTurn === openTurn && !sharedTurn)
      && (!activeChildren.size || mayCancelChildren && ![...activeChildren].some(id => externalChildren.has(id))),
    cancellableChildren: mayCancelChildren ? [...activeChildren].filter(id => !externalChildren.has(id)) : [],
    ...(stoppedNotices ? { _stoppedNotices: queued } : {}),
    ...(childDiscardSeq !== undefined && finalStatus === CANCELLED ? { _childDiscardSeq: childDiscardSeq } : {}),
    ...(unsettledChildren ? { _pendingChildren: unsettledChildren, _parentTerminal: parentTerminal } : {}),
    ...(mayRepair ? { _mayRepair: true } : {}) };
}

// A continued child can have the same session id and a different owner.
function inspectChildJournal(events, header, parentId, { interaction, inheritedCount = 0, trackQueues = false, desktopStop = false } = {}) {
  if (header?.origin !== 'subagent' || header.parentSession !== parentId) return null;
  let activation;
  let parentRelay;
  let spawned = false;
  let open = false;
  let started = false;
  let continuation = false, receivedSettlement = false;
  let pendingCall = false;
  const children = new Set();
  const contextIds = new Map();
  const continuationNotices = new Map();
  const queues = { 'next-turn': [], 'next-step': [] };
  let expectedContinuation;
  for (const event of events) {
    if (trackQueues && event.type === 'agent/inbox/spliced') {
      const queue = queues[event.data.target];
      const count = event.data.removedCount ?? 0;
      if (!queue || !Array.isArray(event.data.inserted) || !Number.isSafeInteger(event.data.start)
        || !Number.isSafeInteger(count) || count < 0 || event.data.start < 0
        || event.data.start + count > queue.length) return null;
      queue.splice(event.data.start, count, ...event.data.inserted);
    }
    if (typeof event.seq === 'number' && event.seq < inheritedCount) continue;
    if (event.type === 'subagent/descriptor' && !started && !activation) {
      spawned = event.data?.provider === 'spawn' && ['continuable', 'one-shot'].includes(event.data.mode);
    }
    if (expectedContinuation && event.seq === expectedContinuation.seq && event.type === 'agent/inbox/spliced'
      && event.data.target === 'next-step' && !event.data.removedCount && event.data.inserted?.length === 1
      && matchesContinuationNotice(event.data.inserted[0], expectedContinuation.withoutText)) {
      continuationNotices.set(event.data.inserted[0].id, expectedContinuation.withoutText);
    }
    expectedContinuation = undefined;
    rememberContext(event, contextIds);
    if (event.type === 'turn/start') {
      if (open || continuation && !receivedSettlement) return null;
      continuation = started;
      open = true; started = true; receivedSettlement = false; pendingCall = false;
    }
    if (event.type === 'turn/end') open = false;
    if (open && event.type === 'assistant/message' && typeof event.seq === 'number' && hasMaxTokensFinish(event.data)) {
      const withoutText = assistantMessageWithoutText(event.data);
      if (typeof withoutText === 'boolean') expectedContinuation = { seq: event.seq + 1, withoutText };
    }
    if (event.type === 'subagent/catalog') {
      if (!open || event.data.mode === 'external' || typeof event.data.childId !== 'string') return null;
      children.add(event.data.childId);
    }
    if (interaction?.callId && event.type === 'tool/call' && event.data.callId === interaction.callId) {
      pendingCall = open && event.data.name === interaction.toolName;
    }
    if (interaction && event.type === 'tool/result'
      && (event.data.callId ?? event.data.message?.toolCallId ?? event.data.message?.callId) === interaction.callId) pendingCall = false;
    const messages = event.type === 'agent/inbox/spliced' ? event.data.inserted : event.type === 'user/message' ? [event.data] : [];
    for (const message of messages) {
      if (attestedContext(message, contextIds) || isVerifiedContinuation(message, continuationNotices)
        || event.type === 'user/message' && isStepContext(message, contextIds)) continue;
      if (message.source?.kind === 'subagent-settled' && children.has(message.source.senderSessionId)) {
        if (open && event.type === 'user/message') receivedSettlement = true;
        continue;
      }
      if (!message.id || message.source?.rpcId !== undefined || activation && activation !== message.id) return null;
      // DSH also delivers a spawned child's initial task as a relay. Only a
      // desktop stop may use it, with both its admission and parent attested.
      if (desktopStop && spawned && message.source?.kind === 'agent-message'
        && message.source.form === 'relay' && message.source.senderSessionId === parentId) {
        if (!activation && !started && event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn') parentRelay = message.id;
        if (parentRelay !== message.id || continuation) return null;
      } else if (parentRelay || message.source?.kind !== 'user') return null;
      activation = message.id;
    }
  }
  if (!activation || !started || continuation && !receivedSettlement || (interaction && (!open || !pendingCall))) return null;
  const hasQueued = trackQueues && (queues['next-turn'].length > 0 || queues['next-step'].length > 0);
  return { children, open, hasQueued };
}

function originalChild(child, parentId, options) {
  const session = child?.session;
  if (!session) return null;
  const state = inspectChildJournal(session.snapshotEvents(session.inheritedEventCount), session.header, parentId, options);
  if (!state) return null;
  return { children: state.children, active: state.open && child.status === 'running',
    ended: !state.open && child.status !== 'running' && !child.inbox?.hasPending };
}

async function allChildrenEnded(ctx, parentId, childIds, desktopStop = false, depth = 1) {
  if (!childIds?.length || depth > 4) return false;
  const agents = ctx.get('agents');
  const persistence = ctx.get('sessionPersistence');
  for (const id of childIds) {
    const live = agents?.get(id);
    if (live) {
      const state = originalChild(live, parentId, { desktopStop });
      if (!state?.ended) return false;
      if (state.children.size && !await allChildrenEnded(ctx, id, [...state.children], desktopStop, depth + 1)) return false;
      continue;
    }
    if (!persistence) return false;
    const handle = await openForInspection(persistence, id);
    if (!handle) return false;
    let state;
    try {
      if (handle.header?.origin !== 'subagent' || handle.header.parentSession !== parentId) return false;
      const { events } = await handle.read(0);
      state = inspectChildJournal(events, handle.header, parentId, { inheritedCount: handle.inheritedEventCount, trackQueues: true, desktopStop });
    } finally {
      await handle.close();
    }
    if (!state || state.open || state.hasQueued) return false;
    if (state.children.size && !await allChildrenEnded(ctx, id, [...state.children], desktopStop, depth + 1)) return false;
  }
  return true;
}

function stripInternal(evidence) {
  if (!evidence || (!evidence._pendingChildren && !evidence._parentTerminal && !evidence._mayRepair && !evidence._stoppedNotices && !evidence._closedQueue)) return evidence;
  const { _pendingChildren, _parentTerminal, _mayRepair, _stoppedNotices, _closedQueue, ...clean } = evidence;
  return clean;
}

function cancelOriginalChildren(ctx, rootId, root, childIds, desktopStop) {
  const agents = ctx.get('agents');
  const subagents = ctx.get('subagents');
  if (!subagents?.interrupt) return false;
  const visit = (parentId, id, depth) => {
    const state = originalChild(agents?.get(id), parentId, { desktopStop });
    if (!state || depth > 4) return false;
    // Evaluate each sibling even when an earlier sibling has gone cold or was reused.
    let verified = true;
    for (const next of state.children) if (!visit(id, next, depth + 1)) verified = false;
    if (state.active && verified) subagents.interrupt(id, { kind: 'ancestor', agent: root });
    return verified && (state.active || state.ended);
  };
  let verified = true;
  for (const id of childIds) if (!visit(rootId, id, 1)) verified = false;
  return verified;
}

function* liveReplayEvents(session, revision) {
  // eventAt reads the immutable prefix without allocating a second full session array.
  for (let seq = 0; seq < revision; ++seq) yield session.eventAt(seq);
}

async function openForInspection(persistence, sessionId, access = 'read') {
  try { return await persistence.open(sessionId, access); }
  catch (error) {
    if (error?.name === 'SessionPersistenceNotFoundError' || access === 'write' && error?.name === 'SessionAlreadyOwnedError') return null;
    throw error;
  }
}

// Older desktops did not record the source of an overflow rollback. A seeded
// session has no parent ID. Require its exact copied prefix and the failed
// request at the cut before attributing a historical turn across this fork.
function prefixHash(events, cut) {
  const hash = createHash('sha256');
  for (let i = 0; i < cut; i++) hash.update(JSON.stringify(events[i])).update('\n');
  return hash.digest('hex');
}

async function rejectedPrefix(source, cut, requestId) {
  const { events } = await source.read(0);
  const admission = events[cut];
  const input = admission?.data?.inserted;
  if (admission?.type !== 'agent/inbox/spliced' || input?.length !== 1
    || input[0].source?.kind !== 'user' || input[0].source.rpcId !== requestId) return;
  const { status, turn, hasActiveRun } = inspectRemoteTurn(events, source.inheritedEventCount, requestId);
  if (status !== 'failed' || hasActiveRun !== false) return;
  const start = events.findIndex((event, i) => i > cut && event.type === 'turn/start');
  const end = events.findIndex((event, i) => i > start && event.type === 'turn/end');
  if (start < 0 || end < 0 || events[start].data.turn !== turn || events[end].data.turn !== turn
    || events[end].data.reason?.error?.code !== 'CONTEXT_WINDOW_EXCEEDED'
    || events.slice(start + 1, end).some(e => e.type === 'assistant/message' || e.type === 'tool/call')) return;
  return prefixHash(events, cut);
}

async function matchesOverflowRollback(source, successor, requestId) {
  const cut = successor.inheritedEventCount;
  if (!Number.isSafeInteger(cut) || cut <= source.inheritedEventCount) return false;
  // The bundled JSONL backend decodes its entire log on each read. Read each
  // session once and retain only the source digest while loading its successor.
  const expected = await rejectedPrefix(source, cut, requestId);
  if (!expected) return false;
  const { events } = await successor.read(0);
  return events.length === cut + 1 && events[cut]?.type === 'session/end-seed'
    && events[cut].data?.inherited === true && prefixHash(events, cut) === expected;
}

async function inspectOverflowRollback(ctx, sessionId, successorId, requestId) {
  const persistence = ctx.get('sessionPersistence');
  if (!persistence || typeof successorId !== 'string' || !successorId || successorId === sessionId) return { status: UNKNOWN };
  const source = await openForInspection(persistence, sessionId);
  if (!source) return { status: UNKNOWN };
  try {
    const successor = await openForInspection(persistence, successorId);
    if (!successor) return { status: UNKNOWN };
    try {
      return await matchesOverflowRollback(source, successor, requestId)
        && ctx.get('agents')?.get(sessionId)?.status !== 'running' && ctx.get('agents')?.get(successorId)?.status !== 'running'
        ? { status: 'failed', hasActiveRun: false, overflowRollbackSession: successorId } : { status: UNKNOWN };
    } finally { await successor.close(); }
  } finally { await source.close(); }
}

function recoverCompletedStop(events, inheritedCount, payload, evidence, cancel) {
  const source = evidence.foreignSourceKinds?.[0];
  if (payload.recoverCompletedCua !== true || payload.interaction || payload.afterSeq !== undefined
    || inheritedCount !== 0 || !payload.requestId.startsWith('desktop-') || evidence.status !== UNKNOWN
    || !evidence.accepted || evidence.hasActiveRun !== false || evidence.unknownReason !== REMOTE_TURN_UNKNOWN_REASON.ForeignInput
    || evidence.foreignSourceKinds?.length !== 1 || !(source === PTC_MODE || cancel && source === CUA_ACTIVITY)) return evidence;
  const idle = analyzeSessionEventsIdle(events);
  if (!idle.valid || idle.openTurn !== null || idle.hasQueued || idle.hasUnsettledJobs || idle.ambiguousChildren
    || idle.hasActiveExternalChildren || idle.activeInternalChildren.length
    || !completedLegacyCuaTurn(events, payload.requestId, evidence.turn)) return evidence;
  return { status: 'succeeded', turn: evidence.turn, accepted: true, hasActiveRun: false, canCancel: false, recoveredCompletedCua: true };
}

function matchesClosedQueue(agent, evidence) {
  return agent.status === 'idle' && agent.inbox?.nextTurn?.length === 0
    && JSON.stringify(agent.inbox.nextStep) === JSON.stringify(evidence._closedQueue);
}

// The desktop has either reserved these drafts or recorded an explicit stop.
// Re-read without the replay cache under exclusive ownership. Never wake a
// cold agent, cancel a turn, or change a next-turn input.
export async function recoverDesktopSteers(ctx, payload) {
  const { sessionId, requestId, localSteerIds, expected } = payload ?? {};
  if (typeof sessionId !== 'string' || !sessionId || typeof requestId !== 'string' || !requestId
    || !Array.isArray(expected) || !expected.length || !Array.isArray(localSteerIds)
    || expected.some(item => !item?.id || !item.rpcId || !localSteerIds.includes(item.rpcId) || !Array.isArray(item.content))) return false;
  const sessions = ctx.get('sessions');
  const agents = ctx.get('agents');
  const agent = agents?.get(sessionId);
  const plan = (events, inherited) => {
    if (!events.length || !Number.isSafeInteger(inherited) || inherited < 0 || inherited > events.length
      || !events.every((row, index) => row.seq === index) || !Number.isFinite(events.at(-1).time)) return;
    const inspect = rows => inspectRemoteTurn(rows, inherited, requestId, undefined, undefined, localSteerIds);
    const proof = inspect(events);
    // A lost reply or a crash between two live removals can leave all or part
    // of a prepared batch already discarded. Require each durable receipt.
    const pending = expected.filter(item => !proof.discardedSteers?.some(row => JSON.stringify(row) === JSON.stringify(item)));
    if (JSON.stringify(proof.stranded ?? []) !== JSON.stringify(pending)) return;
    const changes = [];
    for (const item of [...pending].reverse()) {
      const start = proof._closedQueue.findIndex(message => message.id === item.id);
      changes.push({ type: 'agent/inbox/spliced', seq: events.length + changes.length, time: events.at(-1).time,
        data: { target: 'next-step', start, inserted: [], removedCount: 1, outcome: 'canceled' } });
    }
    const after = inspect(events.concat(changes));
    if (after.hasActiveRun !== false || after.status !== proof.status ||
      !expected.every(item => after.discardedSteers?.some(row => row.id === item.id && row.rpcId === item.rpcId))) return;
    return { proof, changes, pending };
  };
  if (agent) {
    if (agent.status !== 'idle' || !agent.runMaintenance || !sessions?.flush) return false;
    return agent.runMaintenance(async signal => {
      const seq = agent.session.seq;
      const events = agent.session.snapshotEvents(0);
      if (seq !== events.length) return false;
      const batch = plan(events, agent.session.inheritedEventCount);
      if (!batch || signal.aborted || agents.get(sessionId) !== agent || agent.session.seq !== seq
        || (batch.proof._closedQueue ? !matchesClosedQueue(agent, batch.proof) : agent.inbox.hasPending)) return false;
      for (const item of [...batch.pending].reverse()) {
        if (!agent.inbox.remove(item.id)) return false;
        ctx.get('fileUploads')?.retirePrompt(agent, item.rpcId);
      }
      return await sessions.flush(agent.session) === true && !signal.aborted && agents.get(sessionId) === agent;
    });
  }
  const persistence = ctx.get('sessionPersistence');
  if (!persistence || !sessions || !agents) return false;
  const handle = await persistence.open(sessionId, 'write');
  try {
    const { events } = await handle.read(0);
    if (handle.id !== sessionId || handle.access !== 'write' || sessions.get(sessionId) || agents.get(sessionId)
      || handle.state?.tornTruncateTo !== undefined || handle.state?.recoveredTail?.length) return false;
    const batch = plan(events, handle.inheritedEventCount);
    if (!batch) return false;
    if (batch.changes.length) await handle.append(batch.changes);
    await handle.flush();
    return true;
  } finally {
    await handle.close();
  }
}

// Weak keys prevent a receipt from surviving replacement of a live agent.
const desktopReceipts = new WeakMap();

export async function remoteTurnOperation(ctx, payload, cancel, desktopStop = false) {
  const result = await readRemoteTurn(ctx, payload, cancel, desktopStop);
  if (result._childDiscardSeq === undefined) return result;
  // The parent journal records removal, not child inactivity. Recheck even
  // on cache hits and after a lost reply, once the reader has been closed.
  const { _childDiscardSeq, ...evidence } = result;
  if (evidence.hasActiveRun !== false) return { status: UNKNOWN, hasActiveRun: true };
  const proof = await confirmDesktopChildren(ctx, {
    sessionId: payload.sessionId, requestId: payload.requestId, confirmChildren: { turn: evidence.turn },
  }, false, inspectRemoteTurn, analyzeSessionEventsIdle, inspectChildJournal, _childDiscardSeq);
  return proof.childDiscardConfirmed ? { ...evidence, childDiscardConfirmed: true } : { status: UNKNOWN, hasActiveRun: true };
}

async function readRemoteTurn(ctx, payload, cancel, desktopStop) {
  const { sessionId, requestId } = payload ?? {};
  if (typeof sessionId !== 'string' || !sessionId || typeof requestId !== 'string' || !requestId) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.InvalidPayload };
  if (payload.confirmChildren !== undefined) {
    if (!desktopStop || payload.confirmReturnedInput !== undefined) return { status: UNKNOWN };
    return confirmDesktopChildren(ctx, payload, cancel, inspectRemoteTurn, analyzeSessionEventsIdle, inspectChildJournal);
  }
  if (payload.confirmReturnedInput !== undefined) {
    if (!desktopStop || !cancel || !payload.confirmReturnedInput) return { status: UNKNOWN };
    return confirmReturnedDesktopInput(ctx, payload, inspectRemoteTurn, analyzeSessionEventsIdle);
  }
  if ((payload.confirmNotReceived === true || payload.confirmContinuation === true) && !cancel && !desktopStop) {
    // A normal read may race another Host's writer or reuse a replay window.
    // Only attest absence in the complete log while holding the sole writer.
    const persistence = ctx.get('sessionPersistence');
    if (!persistence || ctx.get('agents')?.get(sessionId)) return { status: UNKNOWN };
    let writer;
    try {
      writer = await persistence.open(sessionId, 'write');
      const { events } = await writer.read(0);
      if (ctx.get('agents')?.get(sessionId) || writer.id !== sessionId || writer.access !== 'write'
        || !events.length || !events.every((event, index) => event.seq === index)
        || events.some(({ type, data }) => type === 'user/message' && data?.source?.rpcId === requestId
          || type === 'agent/inbox/spliced' && data.inserted?.some(item => item.source?.rpcId === requestId))) return { status: UNKNOWN };
      const evidence = inspectRemoteTurn(events, writer.inheritedEventCount, requestId);
      if (payload.confirmContinuation === true) {
        // Fork only from a closed native turn. Outstanding background work or
        // delegated sessions need separate lifecycle proof.
        if (evidence.status !== UNKNOWN || evidence.accepted !== false || evidence.hasActiveRun !== false
          || events.some(event => event.type === 'subagent/catalog')) return { status: UNKNOWN };
        const jobs = new Set();
        for (const event of events) {
          if (event.type === 'job/registered') jobs.add(event.data.jobId);
          if (event.type === 'job/settled') jobs.delete(event.data.jobId);
        }
        const end = events.findLast(event => event.type === 'turn/end');
        if (jobs.size || !end || end.data.reason?.kind !== 'completed') return { status: UNKNOWN };
        return { status: UNKNOWN, continuationBoundary: end.seq, journalRevision: prefixHash(events, events.length) };
      }
      return { status: UNKNOWN, requestNotReceived: evidence.status === UNKNOWN && evidence.accepted === false
        && evidence.turn === null && evidence.hasActiveRun === false };
    } catch (error) {
      if (error?.name === 'SessionAlreadyOwnedError' || error?.name === 'SessionPersistenceNotFoundError') return { status: UNKNOWN };
      throw error;
    } finally {
      await writer?.close();
    }
  }
  if (payload.overflowRollbackSession !== undefined) {
    if (cancel || desktopStop || payload.afterSeq !== undefined || payload.interaction) return { status: UNKNOWN };
    return inspectOverflowRollback(ctx, sessionId, payload.overflowRollbackSession, requestId);
  }
  const replay = !cancel && !desktopStop && !payload.interaction && Number.isSafeInteger(payload.afterSeq) && payload.afterSeq >= -1;
  const recoverCua = desktopStop && payload.recoverCompletedCua === true;
  const key = replay ? JSON.stringify([sessionId, requestId, payload.localSteerIds ?? null]) : undefined;
  const agent = ctx.get('agents')?.get(sessionId);
  if (agent) {
    if (hasUnflushedDesktopInput(agent) && (!desktopStop || !cancel || !await flushDesktopInput(ctx, agent)
      || ctx.get('agents')?.get(sessionId) !== agent)) return { status: UNKNOWN, hasActiveRun: true };
    const inspect = () => {
      const revision = replay && Number.isSafeInteger(agent.session.seq) ? agent.session.seq : undefined;
      let evidence = replay && replayPage(agent.session, key, revision, payload.afterSeq);
      if (!evidence) {
        const events = revision !== undefined && agent.session.eventAt ? liveReplayEvents(agent.session, revision) : agent.session.snapshotEvents(0);
        evidence = inspectRemoteTurn(events, agent.session.inheritedEventCount,
          requestId, cancel ? undefined : payload.afterSeq, payload.interaction, (!cancel || desktopStop) && !payload.interaction ? payload.localSteerIds : undefined,
          desktopStop, revision !== undefined ? WINDOW_SIZE : PAGE_SIZE);
        if (recoverCua && agent.status === 'idle' && agent.inbox?.hasPending === false) {
          evidence = recoverCompletedStop(events, agent.session.inheritedEventCount, payload, evidence, cancel);
        }
        if (revision !== undefined) evidence = replayPage(agent.session, key, revision, payload.afterSeq, evidence);
      }
      if (evidence.interactionOwned && payload.interaction?.childId) {
        evidence.interactionOwned = originalChild(ctx.get('agents')?.get(payload.interaction.childId), sessionId, { interaction: payload.interaction })?.active === true;
      }
      if (agent.status === 'running' || (evidence._closedQueue ? !matchesClosedQueue(agent, evidence) : agent.inbox?.hasPending)) {
        return { ...evidence, hasActiveRun: true, stranded: undefined, discardedSteers: undefined,
          activity: { ...evidence.activity, agentRunning: agent.status === 'running' } };
      }
      return evidence;
    };
    let evidence = inspect();
    if (evidence._stoppedNotices && agent.status === 'idle') {
      if (evidence._stoppedNotices.some(item => item.source.kind === 'agent-message')) {
        return { ...stripInternal(evidence), canFinalizeChildren: true };
      }
      if (!cancel) return { ...stripInternal(evidence), canFinalizeStop: true };
      const notices = evidence._stoppedNotices;
      const seq = agent.session.seq;
      if (Number.isSafeInteger(seq) && await allChildrenEnded(ctx, sessionId, notices.map(item => item.source.senderSessionId), desktopStop)
        && ctx.get('agents')?.get(sessionId) === agent && agent.status === 'idle' && agent.session.seq === seq
        && agent.inbox?.nextTurn.length === 0 && agent.inbox.nextStep.length === notices.length
        && notices.every((item, index) => agent.inbox.nextStep[index].id === item.id)) {
        agent.inbox.splice('next-step', 0, notices.length, []);
        const sessions = ctx.get('sessions');
        if (sessions?.flush && !await sessions.flush(agent.session)) throw new Error('Desktop stop durability unavailable');
        if (ctx.get('agents')?.get(sessionId) !== agent) return { status: UNKNOWN };
      }
      return stripInternal(inspect());
    }
    if (desktopStop && cancel && evidence.accepted && evidence.status === 'running' && Array.isArray(payload.localSteerIds) && agent.inbox) {
      const linked = new Set(payload.localSteerIds);
      for (const item of [...agent.inbox.nextTurn, ...agent.inbox.nextStep]) {
        if (item.source?.kind === 'user' && linked.has(item.source.rpcId)) agent.inbox.remove(item.id);
      }
      evidence = inspect();
    }
    if (cancel && evidence.status === 'queued' && evidence.pendingItem) {
      const item = [...agent.inbox.nextTurn, ...agent.inbox.nextStep].find(message => message.id === evidence.pendingItem);
      if (item?.source?.rpcId === requestId) agent.inbox.remove(item.id);
      return stripInternal(inspect());
    }
    const settleEndedChildrenLive = async (current) => {
      if (!payload.interaction && current.status === 'running'
        && current._parentTerminal && current._pendingChildren?.length
        && agent.status !== 'running' && !agent.inbox?.hasPending) {
        const seqBefore = agent.session.seq;
        if (await allChildrenEnded(ctx, sessionId, current._pendingChildren, desktopStop)) {
          const liveNow = ctx.get('agents')?.get(sessionId);
          if (agent.status !== 'running' && !agent.inbox?.hasPending && agent.session.seq === seqBefore
            && (!liveNow || (liveNow.status !== 'running' && !liveNow.inbox?.hasPending && liveNow.session.seq === seqBefore))) {
            return { ...current, status: current._parentTerminal, hasActiveRun: false, canCancel: false, cancellableChildren: [] };
          }
        }
      }
      return current;
    };
    if (cancel && evidence.status === 'running' && evidence.cancellableChildren?.length) {
      if (!cancelOriginalChildren(ctx, sessionId, agent, evidence.cancellableChildren, desktopStop)) {
        const settled = await settleEndedChildrenLive(evidence);
        return stripInternal(settled !== evidence ? settled : { ...evidence, canCancel: false });
      }
    }
    const stopId = desktopStop && typeof payload.stopId === 'string' && payload.stopId;
    const receipt = stopId && desktopReceipts.get(agent);
    let requested = !!receipt && receipt.stopId === stopId && receipt.requestId === requestId && receipt.turn === evidence.turn;
    if (cancel && evidence.canCancel && evidence.status === 'running' && !requested) {
      // No await between the conditional proof and cancellation on the host event loop.
      agent.cancel({ kind: 'user' }, { keepInbox: true });
      if (stopId) {
        requested = true;
        desktopReceipts.set(agent, { stopId, requestId, turn: evidence.turn });
      }
    }
    const foreground = requested ? foregroundCommands(ctx, sessionId, agent, evidence.turn, true) : 0;
    const result = await settleEndedChildrenLive(cancel ? inspect() : evidence);
    if (!stopId) return stripInternal(result);
    return { ...stripInternal(result), stopId, cancelRequested: requested, seq: agent.session.seq, foreground,
      ...(foreground ? { status: 'running', hasActiveRun: true } : {}) };
  }
  const persistence = ctx.get('sessionPersistence');
  if (!persistence) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.PersistenceUnavailable };
  // Read durable data directly. The standard cold presentation adds synthetic interruption events.
  const revision = replay && persistence.stat ? (await persistence.stat(sessionId))?.revision : undefined;
  if (revision !== undefined) {
    const cached = replayPage(persistence, key, revision, payload.afterSeq);
    if (cached) return stripInternal(cached);
  }
  const handle = await openForInspection(persistence, sessionId, desktopStop && (cancel || recoverCua) ? 'write' : 'read');
  if (!handle) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.SessionMissing };
  try {
    const { events } = await handle.read(0);
    let evidence = inspectRemoteTurn(events, handle.inheritedEventCount, requestId, cancel ? undefined : payload.afterSeq,
      payload.interaction, (!cancel || desktopStop) && !payload.interaction ? payload.localSteerIds : undefined, desktopStop,
      revision !== undefined ? WINDOW_SIZE : PAGE_SIZE);
    if (recoverCua && handle.access === 'write' && handle.id === sessionId && !ctx.get('agents')?.get(sessionId)) {
      evidence = recoverCompletedStop(events, handle.inheritedEventCount, payload, evidence, cancel);
    }
    if (evidence._stoppedNotices?.some(item => item.source.kind === 'agent-message')) {
      return { ...stripInternal(evidence), canFinalizeChildren: true, canCancel: false };
    }
    if (evidence._stoppedNotices && cancel && handle.access === 'write' && handle.id === sessionId
      && events.every((event, index) => event.seq === index) && Number.isFinite(events.at(-1)?.time)
      && await allChildrenEnded(ctx, sessionId, evidence._stoppedNotices.map(item => item.source.senderSessionId), desktopStop)
      && !ctx.get('agents')?.get(sessionId)) {
      // Same durable discard as DSH inbox.splice, under the exclusive writer;
      // never activate the cold session or replay its prompt to drain the inbox.
      const discard = { type: 'agent/inbox/spliced', seq: events.length, time: events.at(-1).time,
        data: { target: 'next-step', start: 0, inserted: [], removedCount: evidence._stoppedNotices.length, outcome: 'canceled' } };
      const repaired = inspectRemoteTurn([...events, discard], handle.inheritedEventCount, requestId, undefined, undefined, payload.localSteerIds);
      if (repaired.status === CANCELLED && !repaired.hasActiveRun) {
        await handle.append([discard]);
        await handle.flush();
        evidence = repaired;
      }
    }
    if (!payload.interaction && evidence.status === 'running'
      && evidence._parentTerminal && evidence._pendingChildren?.length
      && await allChildrenEnded(ctx, sessionId, evidence._pendingChildren, desktopStop)
      && !ctx.get('agents')?.get(sessionId)) {
      evidence = { ...evidence, status: evidence._parentTerminal, hasActiveRun: false, canCancel: false, cancellableChildren: [] };
    }
    // A cold log cannot attest current ownership of a live tool/turn.
    const cold = stripInternal({ ...evidence, canCancel: false });
    if (evidence._mayRepair) cold.mayRepairInterruptedTurn = true;
    if (cold.status === 'running' || cold.status === 'queued') {
      cold.unknownReason = cold.status === 'queued'
        ? REMOTE_TURN_UNKNOWN_REASON.ColdQueued
        : REMOTE_TURN_UNKNOWN_REASON.ColdRunning;
      cold.status = UNKNOWN;
      cold.interactionOwned = false;
    }
    if (revision === undefined) return cold;
    if ((await persistence.stat(sessionId))?.revision !== revision) return { status: UNKNOWN, unknownReason: REMOTE_TURN_UNKNOWN_REASON.RevisionChanged };
    return stripInternal(replayPage(persistence, key, revision, payload.afterSeq, cold));
  } finally {
    await handle.close();
  }
}

// Only DSH's exclusive writer can establish that an open journal tail lost its owner.
export async function repairInterruptedRemoteTurn(ctx, payload, interruptedTurnClosers) {
  const { sessionId, requestId, localSteerIds } = payload ?? {};
  if (typeof sessionId !== 'string' || !sessionId || typeof requestId !== 'string' || !requestId
    || (localSteerIds !== undefined && (!Array.isArray(localSteerIds) || localSteerIds.some(id => typeof id !== 'string' || !id)))
    || ctx.get('agents')?.get(sessionId) || ctx.get('sessions')?.get(sessionId)) return false;
  const persistence = ctx.get('sessionPersistence');
  if (!persistence) return false;
  let writer;
  try {
    writer = await persistence.open(sessionId, 'write');
  } catch (error) {
    if (error?.name === 'SessionAlreadyOwnedError' || error?.name === 'SessionPersistenceNotFoundError') return false;
    throw error;
  }
  try {
    if (ctx.get('agents')?.get(sessionId) || ctx.get('sessions')?.get(sessionId)) return false;
    const { events } = await writer.read(0);
    const steers = Array.isArray(localSteerIds) && localSteerIds.length ? localSteerIds : undefined;
    const inspect = rows => inspectRemoteTurn(rows, writer.inheritedEventCount, requestId, undefined, undefined, steers);
    const current = inspect(events);
    if (!current._mayRepair) return false;
    // Use the same tool-result and turn closers as native resume, without activating an agent.
    const closers = interruptedTurnClosers(events);
    if (!closers.length) return false;
    const repaired = inspect([...events, ...closers]);
    const onlyRecoverableSteers = Boolean(steers && repaired._closedQueue && repaired.stranded?.length);
    if (repaired.status !== 'interrupted' || (repaired.hasActiveRun && !onlyRecoverableSteers)) return false;
    await writer.append(closers);
    await writer.flush();
    return true;
  } finally {
    await writer.close();
  }
}

export const SESSION_IDLE_REASON = {
  InvalidPayload: 'invalid_payload',
  AgentActive: 'agent_active',
  PersistenceUnavailable: 'persistence_unavailable',
  SessionMissing: 'session_missing',
  OwnedElsewhere: 'owned_elsewhere',
  JournalInvalid: 'journal_invalid',
  InboxPending: 'inbox_pending',
  JobPending: 'job_pending',
  ExternalChild: 'external_child',
  ChildrenActive: 'children_active',
  OpenTurn: 'open_turn',
  ColdOrphanedTurn: 'cold_orphaned_turn',
  SessionEmpty: 'session_empty',
  JournalIdle: 'journal_idle',
};

export function analyzeSessionEventsIdle(events, inheritedCount = 0) {
  if (!Array.isArray(events)) return { valid: false, reason: SESSION_IDLE_REASON.JournalInvalid };
  const queues = { 'next-turn': [], 'next-step': [] };
  const jobs = new Set();
  const catalogById = new Map();
  const catalogByName = new Map();
  const activeChildren = new Set();
  const externalChildren = new Set();
  const pendingSendMessages = new Map();
  const queuedSettlements = new Map();
  let openTurn = null;
  let lastTurnEndAt = null;
  let ambiguousChildren = false;
  let previous;
  for (let index = 0; index < events.length; index++) {
    const event = events[index];
    if (!event || typeof event !== 'object' || event.seq !== index) {
      return { valid: false, reason: SESSION_IDLE_REASON.JournalInvalid };
    }
    const { type, seq, data } = event;
    const inherited = seq < inheritedCount;
    const replacement = isCompactionReplacement(event, previous);
    previous = inherited ? undefined : event;
    if (replacement) continue;
    if (type === 'agent/inbox/spliced') {
      const queue = queues[data?.target];
      const count = data?.removedCount ?? 0;
      if (!queue || !Array.isArray(data.inserted) || !Number.isSafeInteger(data.start)
        || !Number.isSafeInteger(count) || count < 0 || data.start < 0
        || data.start + count > queue.length) {
        return { valid: false, reason: SESSION_IDLE_REASON.JournalInvalid };
      }
      const removed = queue.splice(data.start, count, ...data.inserted);
      if (inherited) continue;
      for (const message of removed) {
        if (typeof message?.id === 'string') {
          const settledChild = queuedSettlements.get(message.id);
          queuedSettlements.delete(message.id);
          if (!data.outcome && settledChild) activeChildren.delete(settledChild);
        }
        if (!data.outcome && message?.source?.kind === 'subagent-settled' && message.source.rpcId === undefined) {
          activeChildren.delete(message.source.senderSessionId);
        }
      }
      for (const message of data.inserted) {
        if (message?.source?.kind === 'subagent-settled' && message.source.rpcId === undefined
          && typeof message.id === 'string' && activeChildren.has(message.source.senderSessionId)) {
          activeChildren.delete(message.source.senderSessionId);
          queuedSettlements.set(message.id, message.source.senderSessionId);
        }
      }
      continue;
    }
    if (inherited) continue;
    if (type === 'turn/start') {
      if (!Number.isSafeInteger(data?.turn) || openTurn !== null) {
        return { valid: false, reason: SESSION_IDLE_REASON.JournalInvalid };
      }
      openTurn = data.turn;
      pendingSendMessages.clear();
    } else if (type === 'turn/end') {
      if (openTurn === null || data?.turn !== openTurn) {
        return { valid: false, reason: SESSION_IDLE_REASON.JournalInvalid };
      }
      openTurn = null;
      const endedAt = typeof event.time === 'number' && Number.isFinite(event.time)
        ? event.time
        : typeof event.timestamp === 'number' && Number.isFinite(event.timestamp)
          ? event.timestamp
          : null;
      if (endedAt !== null) lastTurnEndAt = endedAt;
    } else if (type === 'job/registered' && typeof data?.jobId === 'string' && data.jobId.length > 0) {
      jobs.add(data.jobId);
    } else if (type === 'job/settled' && typeof data?.jobId === 'string') {
      jobs.delete(data.jobId);
    } else if (type === 'subagent/catalog' && typeof data?.childId === 'string' && data.childId) {
      catalogById.set(data.childId, { mode: data.mode });
      if (typeof data.name === 'string' && data.name) {
        const previousId = catalogByName.get(data.name);
        catalogByName.set(data.name, previousId === undefined || previousId === data.childId ? data.childId : null);
      }
      activeChildren.add(data.childId);
      if (data.mode === 'external') externalChildren.add(data.childId);
    } else if (type === 'tool/call' && data?.name === 'send_message' && typeof data.callId === 'string' && data.callId) {
      const target = parseSendMessageTarget(data.arguments);
      if (target) pendingSendMessages.set(data.callId, target);
    } else if (type === 'tool/result') {
      const resultCallId = data?.callId ?? data?.message?.toolCallId ?? data?.message?.callId;
      const sendTarget = pendingSendMessages.get(resultCallId);
      if (sendTarget !== undefined) {
        pendingSendMessages.delete(resultCallId);
        const isError = Boolean(data.isError || data.message?.isError || data.error || data.meta?.lobsterToolResult?.isError);
        if (!isError) {
          const childId = catalogByName.has(sendTarget)
            ? catalogByName.get(sendTarget)
            : (catalogById.has(sendTarget) ? sendTarget : undefined);
          if (childId === null) {
            ambiguousChildren = true;
          } else if (typeof childId === 'string' && childId) {
            activeChildren.add(childId);
            if (catalogById.get(childId)?.mode === 'external') externalChildren.add(childId);
          }
        }
      }
    } else if (type === 'user/message' && data?.source?.kind === 'subagent-settled' && data.source.rpcId === undefined) {
      activeChildren.delete(data.source.senderSessionId);
    }
  }
  const hasQueued = queues['next-turn'].length > 0 || queues['next-step'].length > 0;
  const activeInternalChildren = [];
  let hasActiveExternalChildren = false;
  for (const childId of activeChildren) {
    if (externalChildren.has(childId)) hasActiveExternalChildren = true;
    else activeInternalChildren.push(childId);
  }
  return {
    valid: true,
    empty: events.length === 0,
    openTurn,
    hasQueued,
    hasUnsettledJobs: jobs.size > 0,
    ambiguousChildren,
    hasActiveExternalChildren,
    activeInternalChildren,
    lastTurnEndAt,
  };
}

// Read-only / exclusive-lock idle proof for unbound reconciling runs without a requestId.
// Never activates an agent or mutates the session journal.
export async function inspectSessionIdle(ctx, payload) {
  const { sessionId, allowOrphanedOpenTurn = false } = payload ?? {};
  if (typeof sessionId !== 'string' || !sessionId) {
    return { idle: false, reason: SESSION_IDLE_REASON.InvalidPayload, lastTurnEndAt: null };
  }
  const agents = ctx.get('agents');
  const liveAgent = agents?.get(sessionId);
  if (liveAgent) {
    if (liveAgent.status === 'running' || liveAgent.inbox?.hasPending) {
      return { idle: false, reason: SESSION_IDLE_REASON.AgentActive, lastTurnEndAt: null };
    }
    const events = liveAgent.session.snapshotEvents(0);
    const summary = analyzeSessionEventsIdle(events, liveAgent.session.inheritedEventCount);
    if (!summary.valid) return { idle: false, reason: summary.reason, lastTurnEndAt: null };
    if (summary.hasQueued) return { idle: false, reason: SESSION_IDLE_REASON.InboxPending, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.hasUnsettledJobs) return { idle: false, reason: SESSION_IDLE_REASON.JobPending, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.hasActiveExternalChildren) return { idle: false, reason: SESSION_IDLE_REASON.ExternalChild, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.ambiguousChildren) return { idle: false, reason: SESSION_IDLE_REASON.ChildrenActive, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.openTurn !== null) return { idle: false, reason: SESSION_IDLE_REASON.OpenTurn, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.activeInternalChildren.length > 0 && !await allChildrenEnded(ctx, sessionId, summary.activeInternalChildren)) {
      return { idle: false, reason: SESSION_IDLE_REASON.ChildrenActive, lastTurnEndAt: summary.lastTurnEndAt };
    }
    const rechecked = agents?.get(sessionId);
    if (rechecked && (rechecked.status === 'running' || rechecked.inbox?.hasPending)) {
      return { idle: false, reason: SESSION_IDLE_REASON.AgentActive, lastTurnEndAt: summary.lastTurnEndAt };
    }
    return {
      idle: true,
      reason: summary.empty ? SESSION_IDLE_REASON.SessionEmpty : SESSION_IDLE_REASON.JournalIdle,
      lastTurnEndAt: summary.lastTurnEndAt,
    };
  }
  const persistence = ctx.get('sessionPersistence');
  if (!persistence) {
    return { idle: false, reason: SESSION_IDLE_REASON.PersistenceUnavailable, lastTurnEndAt: null };
  }
  let writer;
  try {
    writer = await persistence.open(sessionId, 'write');
  } catch (error) {
    if (error?.name === 'SessionPersistenceNotFoundError') {
      return { idle: true, reason: SESSION_IDLE_REASON.SessionMissing, lastTurnEndAt: null };
    }
    if (error?.name === 'SessionAlreadyOwnedError') {
      return { idle: false, reason: SESSION_IDLE_REASON.OwnedElsewhere, lastTurnEndAt: null };
    }
    throw error;
  }
  try {
    if (agents?.get(sessionId) || writer.id !== sessionId || writer.access !== 'write') {
      return { idle: false, reason: SESSION_IDLE_REASON.AgentActive, lastTurnEndAt: null };
    }
    const { events } = await writer.read(0);
    const summary = analyzeSessionEventsIdle(events, writer.inheritedEventCount);
    if (!summary.valid) return { idle: false, reason: summary.reason, lastTurnEndAt: null };
    if (summary.hasQueued) return { idle: false, reason: SESSION_IDLE_REASON.InboxPending, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.hasUnsettledJobs) return { idle: false, reason: SESSION_IDLE_REASON.JobPending, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.hasActiveExternalChildren) return { idle: false, reason: SESSION_IDLE_REASON.ExternalChild, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.ambiguousChildren) return { idle: false, reason: SESSION_IDLE_REASON.ChildrenActive, lastTurnEndAt: summary.lastTurnEndAt };
    if (summary.activeInternalChildren.length > 0 && !await allChildrenEnded(ctx, sessionId, summary.activeInternalChildren)) {
      return { idle: false, reason: SESSION_IDLE_REASON.ChildrenActive, lastTurnEndAt: summary.lastTurnEndAt };
    }
    if (agents?.get(sessionId)) {
      return { idle: false, reason: SESSION_IDLE_REASON.AgentActive, lastTurnEndAt: summary.lastTurnEndAt };
    }
    if (summary.openTurn !== null) {
      return allowOrphanedOpenTurn === true
        ? { idle: true, reason: SESSION_IDLE_REASON.ColdOrphanedTurn, lastTurnEndAt: summary.lastTurnEndAt }
        : { idle: false, reason: SESSION_IDLE_REASON.OpenTurn, lastTurnEndAt: summary.lastTurnEndAt };
    }
    return {
      idle: true,
      reason: summary.empty ? SESSION_IDLE_REASON.SessionEmpty : SESSION_IDLE_REASON.JournalIdle,
      lastTurnEndAt: summary.lastTurnEndAt,
    };
  } finally {
    await writer.close();
  }
}

export async function inspectDecisionReceipt(ctx, payload) {
  const { sessionId, eventId, outcomeHash } = payload ?? {};
  if (!sessionId || !eventId || !/^[0-9a-f]{64}$/u.test(outcomeHash)) return { matched: false };
  const check = events => events.some(event => event.type === 'plugin:lobsterai/remote-decision' && event.ignorable === true
    && event.data.eventId === eventId && event.data.outcomeHash === outcomeHash);
  const live = ctx.get('sessions')?.get(sessionId);
  if (live) {
    const matched = check(live.snapshotEvents(live.inheritedEventCount));
    if (matched && !await ctx.get('sessions').flush(live)) throw new Error('Decision receipt durability unavailable');
    return { matched };
  }
  const store = ctx.get('sessionPersistence');
  if (!store) return { matched: false };
  const handle = await openForInspection(store, sessionId);
  if (!handle) return { matched: false };
  try {
    const { events } = await handle.read(handle.inheritedEventCount);
    return { matched: check(events) };
  } finally {
    await handle.close();
  }
}
