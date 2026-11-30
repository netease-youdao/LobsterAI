import { expect, test, vi } from 'vitest';

import { type RemoteStore } from '../../remote/remoteStore';
import { type PermissionRequest } from '../agentEngine/types';
import { DshRemoteInteractions } from './dshRemoteInteractions';
import { type DshRemoteTurnEvidence } from './dshRemoteTurnEvidence';
import { DshWaterfallReceipt } from './dshTypertClient';

function setup() {
  const kv = new Map<string, unknown>();
  const store = {
    get: (key: string) => structuredClone(kv.get(key) ?? null),
    put: (key: string, value: unknown) => kv.set(key, structuredClone(value)),
    entries: () => [], transaction: (fn: () => void) => fn(), updateQuestion: vi.fn(),
    owner: () => ({ userId: 'user', scopeKey: 'personal' }),
  } as unknown as RemoteStore;
  const actor = { userId: 'user', scopeKey: 'personal' };
  const decisions = new DshRemoteInteractions({ remote: store, currentOwner: () => actor, getSession: () => ({ id: 's', cwd: process.cwd() }),
    isCurrentTurn: () => true, evidence: { binding: () => ({ remoteRunId: 'run' }) } as unknown as DshRemoteTurnEvidence, ready: () => true,
    client: () => null, emit: vi.fn() });
  decisions.configure({ enabled: true, projectionSupported: true });
  const req: PermissionRequest = { requestId: 'req', toolUseId: 'call', toolName: 'bash', toolInput: {} };
  const resolve = vi.fn();
  const delivery = Promise.withResolvers<DshWaterfallReceipt>();
  const live = { request: req, sessionId: 's', resolve, event: { eventId: 'evt', event: 'approval/request', agentId: 'native',
    request: {}, signal: new AbortController().signal, confirmDelivery: () => delivery.promise },
  nativeApproval: { toolName: 'bash', nativeSessionId: 'native', coworkSessionId: 's', recordedAt: Date.now(),
    args: { command: '/bin/pwd', workdir: process.cwd() } } };
  return { decisions, live, delivery, resolve, actor };
}

test('a phone only wins the original approved operation after the actual owner receipt', async () => {
  const { decisions, live, delivery, resolve } = setup();
  expect(decisions.register(live, 'approval', 'nativeRequest')).toBe(true);
  const state = decisions.approvals.getState('req')!;
  expect(state.remoteAllowed).toBe(true);
  const phone = decisions.submitApproval('req', { behavior: 'allow' }, { submissionId: 'phone',
    source: 'mobile', expectedVersion: state.approvalVersion, operationDigest: state.operationDigest, beforeDispatch: vi.fn() });
  expect((await decisions.submitApproval('req', { behavior: 'deny', message: 'Denied' })).kind).toBe('known_not_applied');
  expect(resolve).toHaveBeenCalledWith({ kind: 'result', value: 'allowed-once' });
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await phone).kind).toBe('confirmed');
  expect(resolve).toHaveBeenCalledTimes(1);
});

test('a desktop-only Bash approval is visible, redacted, and can only be settled on the desktop', async () => {
  const { decisions, live, delivery, resolve } = setup();
  const args = { command: 'mv sample.jpg ~/.Trash/sample.jpg', workdir: process.cwd() };
  live.request.toolInput = args;
  expect(decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, args } }, 'approval', 'turn')).toBe(true);
  const state = live.request.approval!;
  expect(state).toMatchObject({ status: 'pending', requiresLocalAction: true, remoteAllowed: false });
  expect(JSON.stringify(state)).not.toContain('sample.jpg');
  const result = await decisions.submitApproval('req', { behavior: 'allow' }, { source: 'mobile', submissionId: 'phone',
    expectedVersion: state.approvalVersion, operationDigest: state.operationDigest, beforeDispatch: vi.fn() });
  expect(result).toMatchObject({ kind: 'known_not_applied', reason: 'REMOTE_APPROVAL_UNAVAILABLE' });
  expect(resolve).not.toHaveBeenCalled();
  const desktop = decisions.submitApproval('req', { behavior: 'deny', message: 'Denied' });
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await desktop).kind).toBe('confirmed');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: 'rejected' });
  expect(decisions.approvals.getState('req')?.status).toBe('denied');
});

test('a mismatched native session cannot authorize a mobile decision', () => {
  const { decisions, live } = setup();
  expect(decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, nativeSessionId: 'different' } }, 'approval', 'turn')).toBe(true);
  expect(live.request.approval).toMatchObject({ requiresLocalAction: true, remoteAllowed: false });
});

test('a native free-text question with omitted options can be answered on mobile', () => {
  const { decisions, live } = setup();
  live.request.toolInput = { questions: [{ id: 'note', question: 'Any notes?' }] };
  expect(decisions.register(live, 'user-questions', 'turn')).toBe(true);
  expect(decisions.questions.getState('req')).toMatchObject({ remoteAllowed: true,
    questions: [{ questionId: 'note', options: [], isOther: true }] });
});

test('a sensitive question remains local', () => {
  const { decisions, live } = setup();
  expect(decisions.register({ ...live, request: { ...live.request, toolInput: {
    questions: [{ id: 'password', question: 'Password', inputType: 'password' }],
  } } }, 'user-questions', 'a')).toBe(false);
});

test('cancelling the original event closes the published decision before a late answer', async () => {
  const { decisions, live, resolve } = setup();
  expect(decisions.register(live, 'approval', 'turn')).toBe(true);
  decisions.cancel(live.request.requestId);
  expect(decisions.approvals.getState('req')?.status).toBe('cancelled');
  expect((await decisions.submitApproval('req', { behavior: 'allow' })).kind).toBe('known_not_applied');
  expect(resolve).not.toHaveBeenCalled();
});

test('a question without its actual tool invocation remains local', () => {
  const { decisions, live } = setup();
  expect(decisions.register({ ...live, request: { ...live.request, toolUseId: null,
    toolInput: { questions: [{ id: 'q', question: 'Choose a colour' }] } } }, 'user-questions', 'turn')).toBe(false);
});

test('switching the signed-in actor while the decision is reserved prevents native delivery', async () => {
  const { decisions, live, resolve, actor } = setup();
  expect(decisions.register(live, 'approval', 'turn')).toBe(true);
  const state = decisions.approvals.getState('req')!;
  const result = await decisions.submitApproval('req', { behavior: 'allow' }, { source: 'mobile', submissionId: 'phone',
    expectedVersion: state.approvalVersion, operationDigest: state.operationDigest,
    beforeDispatch: () => { actor.userId = 'other'; } });
  expect(result.kind).toBe('known_not_applied');
  expect(resolve).not.toHaveBeenCalled();
});

test.each([
  [undefined, false],
  ['/other', false],
  [process.cwd(), true],
] as const)('a default Bash workdir of %s grants mobile approval only with native evidence', (effectiveWorkdir, allowed) => {
  const { decisions, live } = setup();
  const nativeApproval = { ...live.nativeApproval, effectiveWorkdir, args: { command: '/bin/pwd' } };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  expect(live.request.approval?.remoteAllowed).toBe(allowed);
});
