import { describe, expect, test, vi } from 'vitest';

import { CardOperation, CardRoute, validCardAnswer, validCardOperation } from './previewCard';
import { previewRequestAllowed } from './previewPolicy';
import { type PreviewActions, PreviewTransport } from './previewTransport';

const origin = 'http://127.0.0.1:17717';
const url = origin + CardRoute;
const sessionId = 'active';
const viewId = 'form';
const action = 'confirm';
const reply = { op: CardOperation.Reply, sessionId, viewId, action, values: { confirmed: true } };
const pending = { id: viewId, title: 'Check', view: { type: 'confirm', id: action } };

function setup() {
  const state = { sessionId };
  const actions: PreviewActions = {
    current: () => true, canOpen: id => id === state.sessionId,
    prompt: vi.fn(async () => {}), model: vi.fn(), permission: vi.fn(), canUseDraft: () => false,
  };
  const transport = new PreviewTransport(() => actions, () => state.sessionId);
  const forward = vi.fn(async (request?: Request) => {
    if (request) expect(await request.json()).toEqual({ op: CardOperation.Pending, sessionId });
    return Response.json({ ok: true, value: pending });
  });
  const post = (body: object) => transport.handle(new Request(url, {
    method: 'POST', body: JSON.stringify(body),
  }), forward);
  return { state, actions, forward, post };
}

describe('interactive plugin cards', () => {
  test('submits only declared controls and validates options, field names, bounds and read-only values', () => {
    const view = { children: [
      { id: 'heading', type: 'text' },
      { id: 'n', type: 'slider', min: 1, max: 4 },
      { id: 'form', type: 'form', fields: [{ id: 'day' }, { id: 'fixed', value: '42', readOnly: true }] },
      { id: 'select', type: 'options', options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'go', type: 'submit' },
    ] };
    expect(validCardAnswer(view, 'heading', {})).toBe(false);
    expect(validCardAnswer(view, 'go', { inputs: { n: 1 } })).toBe(true);
    expect(validCardAnswer(view, 'go', { inputs: { n: 5 } })).toBe(false);
    expect(validCardAnswer(view, 'form', { fields: { day: 'Friday', fixed: '42' } })).toBe(true);
    expect(validCardAnswer(view, 'form', { fields: { fixed: '1' } })).toBe(false);
    expect(validCardAnswer(view, 'form', { fields: { other: 'Friday' } })).toBe(false);
    expect(validCardAnswer(view, 'select', { selected: ['A'] })).toBe(true);
    expect(validCardAnswer(view, 'select', { selected: ['A', 'B'] })).toBe(false);
    expect(validCardAnswer(view, 'select', { selected: ['C'] })).toBe(false);
    expect(validCardAnswer(pending.view, action, { confirmed: 'yes' })).toBe(false);
  });
  test('accepts only exact operations in the right partition and card', async () => {
    const { actions, post, forward } = setup();
    const allowed = (body: object) => previewRequestAllowed(origin, {
      url, method: 'POST', uploadData: [{ bytes: Buffer.from(JSON.stringify(body)) }],
    });
    expect(allowed(reply)).toBe(true);
    expect(allowed({ ...reply, arbitrary: true })).toBe(false);
    expect(validCardOperation({ ...reply, op: 'write' })).toBe(false);
    expect((await post({ ...reply, sessionId: 'wrong' })).status).toBe(403);
    expect(forward).not.toHaveBeenCalled();
    expect((await post({ ...reply, action: 'other' })).status).toBe(403);
    expect((await post({ ...reply, viewId: 'stale' })).status).toBe(403);
    expect(actions.prompt).not.toHaveBeenCalled();
  });

  test('only the original Host record may supply the card and one Cowork request can be in flight', async () => {
    const { actions, post } = setup();
    const gate = Promise.withResolvers<void>();
    actions.prompt = vi.fn(() => gate.promise);
    const first = post(reply);
    await vi.waitFor(() => expect(actions.prompt).toHaveBeenCalledOnce());
    expect((await post(reply)).status).toBe(403);
    expect((await post({ op: CardOperation.Dismiss, sessionId })).status).toBe(403);
    gate.resolve();
    expect((await first).ok).toBe(true);
    expect(actions.prompt).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, requestId: 'view.' + viewId }), false,
    );
  });

  test('revokes a reply if selection changed while reading the current card', async () => {
    const { actions, post, state, forward } = setup();
    forward.mockImplementationOnce(async () => {
      state.sessionId = 'another';
      return Response.json({ ok: true, value: pending });
    });
    expect((await post(reply)).status).toBe(403);
    expect(actions.prompt).not.toHaveBeenCalled();
  });
});
