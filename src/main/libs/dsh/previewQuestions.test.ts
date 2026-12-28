import { describe, expect, test, vi } from 'vitest';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import { DSH_QUESTION_REQUEST_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import { PreviewRpc } from './previewPolicy';
import { matchesQuestion, nativeQuestionRequests, questionRequestAllowed } from './previewQuestions';
import { PreviewTransport } from './previewTransport';

const eventId = 'active';
const sessionId = 'native';
const question = { id: 'sample', intent: { kind: 'approval', approve: 'Yes', reject: 'No' } };
const item = {
  sessionId: 'local', toolName: ASK_USER_QUESTION_TOOL_NAME,
  requestId: DSH_QUESTION_REQUEST_ID_PREFIX + eventId,
  toolInput: { questions: [question], timeout: { id: 'timer' } },
};
const outcome = (selected: string) => ({ kind: 'result', value: { answers: [{ id: 'sample', selected: [selected] }] } });

describe('native question ownership', () => {
  test('requires a live local question, the corresponding call and exact question identities', () => {
    expect(nativeQuestionRequests([item], 'other', () => true)).toEqual([]);
    expect(nativeQuestionRequests([item], 'local', () => false)).toEqual([]);
    expect(nativeQuestionRequests([item, { ...item, requestId: 'other' }], 'local', () => true)).toEqual([item]);
    expect(matchesQuestion(item, { ids: ['sample'] })).toBe(true);
    expect(matchesQuestion(item, { ids: ['other'] })).toBe(false);
    expect(matchesQuestion(item, { ids: ['sample'], callId: 'other' })).toBe(false);
    expect(questionRequestAllowed([item], sessionId, PreviewRpc.Hold, { id: 'timer', agentId: sessionId })).toBe(true);
    expect(questionRequestAllowed([item], sessionId, PreviewRpc.Hold, { id: 'timer', agentId: 'other' })).toBe(false);
    expect(questionRequestAllowed([item], sessionId, PreviewRpc.Hold, { id: 'forged', agentId: sessionId })).toBe(false);
  });

  test('only forwards the pending event with valid choices in a confirmed view', async () => {
    let live = true;
    const actions = {
      current: () => true, canOpen: (id: string) => id === sessionId, canUseDraft: () => false,
      permission: vi.fn(), model: vi.fn(), prompt: vi.fn(), questions: () => live ? [item] : [],
    };
    let mounted: string | undefined;
    const transport = new PreviewTransport(() => actions, () => mounted);
    const forward = vi.fn(async () => Response.json({ ok: true }));
    const send = (id: string, result: unknown) => transport.handle(
      new Request('http://127.0.0.1:8100/api/' + PreviewRpc.EventResult, { method: 'POST', body: JSON.stringify({
        method: PreviewRpc.EventResult, type: 'client-request', rpcId: 'rpc',
        payload: { args: { clientId: 'peer', eventId: id, outcome: result } },
      }) }), forward,
    );
    expect((await send(eventId, outcome('No'))).status).toBe(403);
    mounted = sessionId;
    for (const invalid of [outcome('Always allow'), { kind: 'next' }, { kind: 'result', value: 'allowed-once' }]) {
      expect((await send(eventId, invalid)).status).toBe(403);
    }
    expect((await send('other', outcome('No'))).status).toBe(403);
    expect((await send(eventId, outcome('No'))).ok).toBe(true);
    live = false;
    expect((await send(eventId, outcome('No'))).status).toBe(403);
    expect(forward).toHaveBeenCalledOnce();
    expect(actions.permission).not.toHaveBeenCalled();
  });
});
