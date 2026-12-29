import { describe, expect, test } from 'vitest';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import { previewInteraction } from '../../../shared/dshEngine/workbench';
import { appendPluginDraft, workbenchQuestions } from './workbenchInteractions';

const sessionId = 'local';
const pending = {
  requestId: DSH_QUESTION_REQUEST_ID_PREFIX + '1', sessionId, toolName: ASK_USER_QUESTION_TOOL_NAME,
  toolInput: { questions: [{ id: 'permission' }] },
};
const card = { ids: ['permission'] };

describe('workbench plugin interactions', () => {
  test('only hides the original question dock for an unambiguous matching native card', () => {
    expect(workbenchQuestions([pending], sessionId, card)).toEqual({ compatible: true, native: true });
    expect(workbenchQuestions([pending], sessionId).native).toBe(false);
    const confirmed = { ...card, requestId: pending.requestId };
    expect(workbenchQuestions([pending], sessionId, confirmed).native).toBe(true);
    const next = { ...pending, requestId: DSH_QUESTION_REQUEST_ID_PREFIX + '2' };
    expect(workbenchQuestions([next], sessionId, confirmed).native).toBe(false);
    expect(previewInteraction({ question: confirmed })).toEqual({ question: card });
    expect(workbenchQuestions([pending], 'other', card).native).toBe(false);
    expect(workbenchQuestions([pending], sessionId, { ids: ['other'] }).native).toBe(false);
    expect(workbenchQuestions([pending, pending], sessionId, card).native).toBe(false);
    expect(workbenchQuestions([{ ...pending, requestId: 'approval' }], sessionId, card))
      .toEqual({ compatible: false, native: false });
    expect(previewInteraction({ question: card, allowed: true })).toEqual({ question: card });
    expect(previewInteraction({ question: { ids: [] } })).toBeNull();
  });

  test('preserves existing input, ignores duplicate insertion, and rejects invalid drafts', () => {
    expect(appendPluginDraft('', '/template ')).toBe('/template ');
    const merged = appendPluginDraft('notes', '/template ');
    expect(merged).toEqual('/template \n\nnotes');
    expect(appendPluginDraft(merged, '/template ')).toBe(merged);
    expect(previewInteraction({ draft: 'draft', submit: true })).toEqual({ draft: 'draft' });
    for (const draft of [' ', 2, '\0', 'x'.repeat(65537)]) expect(previewInteraction({ draft })).toBeNull();
  });
});
