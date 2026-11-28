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

test('a mismatched native session or sensitive field keeps the request local', () => {
  const { decisions, live } = setup();
  expect(decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, nativeSessionId: 'different' } }, 'approval', 'a')).toBe(false);
  expect(decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, args: { command: 'rm -- example.txt', workdir: process.cwd() } } }, 'approval', 'a')).toBe(false);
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

test('a default Bash workdir requires evidence from that native tool execution', () => {
  const { decisions, live } = setup();
  const nativeApproval = { ...live.nativeApproval, args: { command: '/bin/pwd' } };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(false);
  expect(decisions.register({ ...live, nativeApproval: { ...nativeApproval, effectiveWorkdir: '/other' } }, 'approval', 'turn')).toBe(false);
  expect(decisions.register({ ...live, nativeApproval: { ...nativeApproval, effectiveWorkdir: process.cwd() } }, 'approval', 'turn')).toBe(true);
});
