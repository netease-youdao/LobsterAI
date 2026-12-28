import { createSelector } from '@reduxjs/toolkit';

import { SESSION_AGNOSTIC_PERMISSION_SESSION_ID } from '../../../shared/cowork/constants';
import type { CoworkMessageRailIndexItem } from '../../../shared/cowork/rail';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import { isInlineDockedPermission } from '../../components/cowork/interactions/approvalDockModel';
import { type CoworkMessage, CoworkSessionStatusValue } from '../../types/cowork';
import type { RootState } from '../index';

const EMPTY_COWORK_MESSAGES: CoworkMessage[] = [];
const EMPTY_DRAFT_SNIPPETS: CoworkSelectedTextSnippet[] = [];
const EMPTY_RAIL_INDEX: CoworkMessageRailIndexItem[] = [];

// --- Primitive (identity) selectors ---
// These return stable references for primitive values or existing object refs,
// so useSelector's default === check is enough to skip re-renders.

export const selectCoworkSessions = (state: RootState) => state.cowork.sessions;
export const selectCurrentSessionId = (state: RootState) => state.cowork.currentSessionId;
export const selectCurrentSession = (state: RootState) => state.cowork.currentSession;
export const selectActiveDelegatedRun = (state: RootState) => state.cowork.activeDelegatedRun;
export const selectSessionNavigationTargetId = (
  state: RootState,
) => state.cowork.sessionNavigationTargetId;
export const selectIsStreaming = (state: RootState) => state.cowork.isStreaming;
export const selectIsCoworkActive = (state: RootState) => state.cowork.isCoworkActive;
export const selectRemoteManaged = (state: RootState) => state.cowork.remoteManaged;
export const selectCoworkConfig = (state: RootState) => state.cowork.config;
export const selectDraftPrompts = (state: RootState) => state.cowork.draftPrompts;
export const selectCurrentDraftSnippets = (state: RootState) => {
  const id = state.cowork.currentSession?.id;
  return id ? state.cowork.draftSelectedTextSnippets[id] ?? EMPTY_DRAFT_SNIPPETS : EMPTY_DRAFT_SNIPPETS;
};
export const selectCurrentMessageRailIndex = (state: RootState) => {
  const id = state.cowork.currentSession?.id;
  return id ? state.cowork.messageRailIndexBySessionId[id] ?? EMPTY_RAIL_INDEX : EMPTY_RAIL_INDEX;
};
export const selectPendingPermissions = (state: RootState) => state.cowork.pendingPermissions;
export const selectUnreadSessionIds = (state: RootState) => state.cowork.unreadSessionIds;
export const selectCompletedUnreadSessionIds = (
  state: RootState,
) => state.cowork.completedUnreadSessionIds;

// --- Derived (memoized) selectors ---
// These compute new values from the store and use createSelector to avoid
// returning new object references when the inputs haven't changed.

export const selectAgentEngine = createSelector(
  selectCoworkConfig,
  (config) => config.agentEngine,
);

export const selectIsOpenClawEngine = createSelector(
  selectAgentEngine,
  (engine) => engine === 'dsh',
);

export const selectCurrentMessages = createSelector(
  selectCurrentSession,
  (session) => session?.messages ?? null,
);

const selectCurrentSessionDetachedTailMessages = (state: RootState): CoworkMessage[] => {
  const sessionId = state.cowork.currentSession?.id;
  return sessionId
    ? state.cowork.detachedTailMessagesBySessionId[sessionId] ?? EMPTY_COWORK_MESSAGES
    : EMPTY_COWORK_MESSAGES;
};

export const selectCurrentMessagesWithDetachedTail = createSelector(
  selectCurrentMessages,
  selectCurrentSessionDetachedTailMessages,
  (messages, detachedTailMessages) => {
    if (!messages) return EMPTY_COWORK_MESSAGES;
    if (detachedTailMessages.length === 0) return messages;
    const detachedById = new Map(detachedTailMessages.map(message => [message.id, message]));
    const loadedIds = new Set(messages.map(message => message.id));
    return [
      ...messages.map(message => detachedById.get(message.id) ?? message),
      ...detachedTailMessages.filter(message => !loadedIds.has(message.id)),
    ];
  },
);

export const selectCurrentMessagesLength = createSelector(
  selectCurrentMessages,
  (messages) => messages?.length ?? 0,
);

export const selectLastMessageContent = createSelector(
  selectCurrentMessages,
  (messages) => {
    if (!messages || messages.length === 0) return undefined;
    return messages[messages.length - 1]?.content;
  },
);

export const selectFirstPendingPermission = createSelector(
  selectPendingPermissions,
  (permissions) => permissions[0] ?? null,
);

export const selectFirstCurrentSessionPendingPermission = createSelector(
  selectPendingPermissions,
  selectCurrentSessionId,
  (permissions, currentSessionId) => {
    // Questions and session-scoped approvals render in the session's inline
    // dock above the prompt input; only requests the dock cannot present
    // (such as secret questions or session-agnostic prompts) open the modal.
    const sessionScoped = currentSessionId
      ? permissions.find((permission) => permission.sessionId === currentSessionId
        && !isInlineDockedPermission(permission))
      : undefined;
    if (sessionScoped) return sessionScoped;
    // Session-agnostic requests carry a sentinel sessionId that never matches a
    // real session; they must surface wherever the user is or they silently
    // time out (the runtime auto-denies after 120s).
    return permissions.find(
      (permission) => permission.sessionId === SESSION_AGNOSTIC_PERMISSION_SESSION_ID
    ) ?? null;
  },
);

export const selectPendingPermissionSessionIds = createSelector(
  selectPendingPermissions,
  (permissions) => permissions.map((permission) => permission.sessionId),
);

/**
 * True while any loaded session is mid-turn. Sessions load per Agent, so this
 * mirrors what the sidebar shows rather than every session in the database;
 * callers that need the full picture combine it with the main-process
 * workload check.
 */
export const selectHasRunningCoworkSessions = createSelector(
  selectCoworkSessions,
  selectCurrentSession,
  selectIsStreaming,
  (sessions, currentSession, isStreaming) => (
    isStreaming
    || currentSession?.status === CoworkSessionStatusValue.Running
    || sessions.some((session) => session.status === CoworkSessionStatusValue.Running)
  ),
);
