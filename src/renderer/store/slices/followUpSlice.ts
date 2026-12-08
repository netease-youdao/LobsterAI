import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { type CoworkBrowserAnnotationBatch, normalizeBrowserAnnotationBatches } from '../../../shared/cowork/browserAnnotations';
import { desktopRequestId } from '../../../shared/cowork/constants';
import { formatPastedTextAttachmentBlocks, isPastedTextAttachment } from '../../../shared/cowork/pastedText';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import type { CoworkMessage } from '../../types/cowork';
import { resetAccountSessionData } from '../accountSessionBoundary';
import { addMessage, deleteSession, deleteSessions, type DraftAttachment, setCurrentSession, setMessageWindow, updateMessageContent } from './coworkSlice';

export const FollowUpPhase = {
  Preparing: 'preparing', Sending: 'sending', Checking: 'checking', Accepted: 'accepted', Failed: 'failed', Cancelled: 'cancelled',
} as const;
type Phase = typeof FollowUpPhase[keyof typeof FollowUpPhase];

export interface FollowUpDraft {
  text: string;
  attachments: DraftAttachment[];
  selectedTextSnippets: CoworkSelectedTextSnippet[];
  browserAnnotationBatches: CoworkBrowserAnnotationBatch[];
}
export interface FollowUpSubmission {
  sessionId: string;
  submissionId: string;
  draft: FollowUpDraft;
  createdAt: number;
  phase: Phase;
  stored?: boolean;
}
type Identity = Pick<FollowUpSubmission, 'sessionId' | 'submissionId'>;
type State = Record<string, FollowUpSubmission[]>;
const initialState: State = {};

export const isFollowUpSending = (item: FollowUpSubmission): boolean =>
  item.phase === FollowUpPhase.Preparing || item.phase === FollowUpPhase.Sending || item.phase === FollowUpPhase.Checking;

function remove(state: State, { sessionId, submissionId }: Identity) {
  const items = state[sessionId];
  if (!items?.some(item => item.submissionId === submissionId)) return;
  const remaining = items.filter(item => item.submissionId !== submissionId);
  if (remaining.length) state[sessionId] = remaining;
  else delete state[sessionId];
}

function observe(state: State, sessionId: string, message: CoworkMessage) {
  if (message.type !== 'user') return;
  const item = state[sessionId]?.find(row => desktopRequestId(row.submissionId) === message.metadata?.requestId);
  if (!item) return;
  if (item.phase === FollowUpPhase.Accepted || message.metadata?.dshDelivery) remove(state, item);
  else {
    item.stored = true;
    if (item.phase === FollowUpPhase.Failed) item.phase = FollowUpPhase.Checking;
  }
}

const slice = createSlice({
  name: 'followUps',
  initialState,
  reducers: {
    beginFollowUp(state, { payload }: PayloadAction<FollowUpSubmission>) {
      remove(state, payload);
      (state[payload.sessionId] ??= []).push(payload);
    },
    setFollowUpPhase(state, { payload }: PayloadAction<Identity & { phase: Phase }>) {
      const item = state[payload.sessionId]?.find(row => row.submissionId === payload.submissionId);
      if (!item || item.phase === FollowUpPhase.Accepted) return;
      if (payload.phase === FollowUpPhase.Accepted && item.stored) {
        remove(state, item);
        return;
      }
      if (payload.phase === FollowUpPhase.Failed && (item.stored || item.phase === FollowUpPhase.Checking
        || item.phase === FollowUpPhase.Cancelled)) return;
      item.phase = payload.phase;
    },
    markFollowUpUnsent(state, { payload }: PayloadAction<Identity>) {
      const item = state[payload.sessionId]?.find(row => row.submissionId === payload.submissionId);
      if (item?.phase === FollowUpPhase.Checking && !item.stored) item.phase = FollowUpPhase.Failed;
    },
    removeFollowUp(state, { payload }: PayloadAction<Identity>) { remove(state, payload); },
  },
  extraReducers: builder => builder
    .addCase(addMessage, (state, { payload }) => observe(state, payload.sessionId, payload.message))
    .addCase(updateMessageContent, (state, { payload }) => {
      if (payload.metadata?.dshDelivery) remove(state, { sessionId: payload.sessionId, submissionId: payload.messageId });
    })
    .addCase(setCurrentSession, (state, { payload }) => {
      if (payload && state[payload.id]) payload.messages.forEach(message => observe(state, payload.id, message));
    })
    .addCase(setMessageWindow, (state, { payload }) => {
      if (state[payload.sessionId]) payload.messages.forEach(message => observe(state, payload.sessionId, message));
    })
    .addCase(deleteSession, (state, { payload }) => { delete state[payload]; })
    .addCase(deleteSessions, (state, { payload }) => { payload.forEach(id => { delete state[id]; }); })
    .addCase(resetAccountSessionData, () => initialState),
});

export const { beginFollowUp, setFollowUpPhase, markFollowUpUnsent, removeFollowUp } = slice.actions;
export default slice.reducer;

/** Overlay on the visible transcript. Pagination, persistence and remote history only see stored rows. */
export function withFollowUpMessages(messages: CoworkMessage[], items: FollowUpSubmission[] | undefined): CoworkMessage[] {
  if (!items?.length) return messages;
  const pending = items.filter(item => !messages.some(message => message.type === 'user'
    && (message.id === item.submissionId || message.metadata?.requestId === desktopRequestId(item.submissionId))));
  if (!pending.length) return messages;
  const result = [...messages];
  for (const { submissionId, draft, createdAt } of pending) {
    const content = [draft.text, ...formatPastedTextAttachmentBlocks(draft.attachments),
      ...draft.attachments.filter(file => !isPastedTextAttachment(file)).map(file => file.name)].filter(Boolean).join('\n\n');
    const message: CoworkMessage = { id: submissionId, type: 'user', timestamp: createdAt, content,
      metadata: { requestId: desktopRequestId(submissionId), selectedTextSnippets: draft.selectedTextSnippets,
        browserAnnotations: normalizeBrowserAnnotationBatches(draft.browserAnnotationBatches) } };
    const next = result.findIndex(row => row.timestamp > createdAt);
    result.splice(next < 0 ? result.length : next, 0, message);
  }
  return result;
}
