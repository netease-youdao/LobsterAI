import { describe, expect, test } from 'vitest';

import { desktopRequestId, desktopSubmissionMessageId } from '../../../shared/cowork/constants';
import { DshDeliveryOutcome } from '../../../shared/dshEngine/hostConstants';
import type { CoworkMessage } from '../../types/cowork';
import { resetAccountSessionData } from '../accountSessionBoundary';
import { addMessage, deleteSession, updateMessageContent } from './coworkSlice';
import reducer, { beginFollowUp, FollowUpPhase, type FollowUpSubmission, setFollowUpPhase, withFollowUpMessages } from './followUpSlice';

const id = '710503fe-80a0-416f-9e64-fa03a932a831';
const sessionId = 'existing';
const pending: FollowUpSubmission = { sessionId, submissionId: id, createdAt: 10, phase: FollowUpPhase.Preparing,
  draft: { text: 'same text', attachments: [], selectedTextSnippets: [], browserAnnotationBatches: [] } };
const saved: CoworkMessage = { id, type: 'user', content: 'same text', timestamp: 11, metadata: { requestId: desktopRequestId(id) } };
const start = () => reducer(undefined, beginFollowUp(pending));
const stored = addMessage({ sessionId, message: saved });
const accepted = setFollowUpPhase({ sessionId, submissionId: id, phase: FollowUpPhase.Accepted });

describe('desktop follow-up feedback', () => {
  test('shows each submission once, even with identical text and a detached history window', () => {
    const previous = { ...saved, id: 'old', timestamp: 1, metadata: {} };
    const history = [previous];
    const state = start();
    expect(withFollowUpMessages(history, state[sessionId]).map(row => row.id)).toEqual(['old', id]);
    expect(history).toEqual([previous]);
    const realHistory = [...history, saved];
    expect(withFollowUpMessages(realHistory, state[sessionId])).toBe(realHistory);
    expect(desktopSubmissionMessageId(desktopRequestId(id))).toBe(id);
    expect(desktopSubmissionMessageId('other-' + id)).toBeUndefined();
  });

  test.each([true, false])('settles only after both SQLite and DSH have confirmed (stored first %s)', storedFirst => {
    const first = reducer(start(), storedFirst ? stored : accepted);
    expect(first[sessionId]).toHaveLength(1);
    expect(withFollowUpMessages(storedFirst ? [saved] : [], first[sessionId])).toHaveLength(1);
    expect(reducer(first, storedFirst ? accepted : stored)).toEqual({});
  });

  test('a lost IPC reply cannot undo acceptance or turn an uncertain delivery into a retry', () => {
    const checking = setFollowUpPhase({ sessionId, submissionId: id, phase: FollowUpPhase.Checking });
    const failed = setFollowUpPhase({ sessionId, submissionId: id, phase: FollowUpPhase.Failed });
    expect(reducer(reducer(start(), checking), failed)[sessionId][0].phase).toBe(FollowUpPhase.Checking);
    expect(reducer(reducer(start(), accepted), checking)[sessionId][0].phase).toBe(FollowUpPhase.Accepted);
    expect(reducer(reducer(start(), stored), updateMessageContent({ sessionId, messageId: id, content: saved.content,
      metadata: { dshDelivery: DshDeliveryOutcome.Unsent } }))).toEqual({});
  });

  test('retries use the original ID and stale receipts cannot recreate data after deletion or an account change', () => {
    expect(reducer(start(), beginFollowUp(pending))[sessionId]).toHaveLength(1);
    for (const reset of [deleteSession(sessionId), resetAccountSessionData()]) {
      expect(reducer(reducer(start(), reset), accepted)).toEqual({});
    }
  });
});
