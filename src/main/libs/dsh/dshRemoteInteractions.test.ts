import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { expect, onTestFinished, test, vi } from 'vitest';

import { DshPermissionPreset } from '../../../shared/dshEngine/hostConstants';
import { type RemoteStore } from '../../remote/remoteStore';
import { type PermissionRequest } from '../agentEngine/types';
import { DshRemoteInteractions, NativeFileTool } from './dshRemoteInteractions';
import { type DshRemoteTurnEvidence } from './dshRemoteTurnEvidence';
import { DshRemoteError, DshWaterfallReceipt } from './dshTypertClient';

function setup(cwd = process.cwd()) {
  const kv = new Map<string, unknown>();
  const emit = vi.fn();
  const store = {
    get: (key: string) => structuredClone(kv.get(key) ?? null),
    put: (key: string, value: unknown) => kv.set(key, structuredClone(value)),
    entries: (prefix: string) => [...kv]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, value: structuredClone(value) })),
    transaction: (fn: () => void) => fn(), updateQuestion: vi.fn(),
    owner: () => ({ userId: 'user', scopeKey: 'personal' }),
  } as unknown as RemoteStore;
  const actor = { userId: 'user', scopeKey: 'personal' };
  const decisions = new DshRemoteInteractions({ remote: store, currentOwner: () => actor, getSession: () => ({ id: 's', cwd }),
    isCurrentTurn: () => true, evidence: { binding: () => ({ remoteRunId: 'run' }) } as unknown as DshRemoteTurnEvidence, ready: () => true,
    client: () => null, emit });
  decisions.configure({ enabled: true, projectionSupported: true, questionsEnabled: true, extendedApprovals: true });
  const req: PermissionRequest = { requestId: 'req', toolUseId: 'call', toolName: 'bash', toolInput: {} };
  const resolve = vi.fn();
  const delivery = Promise.withResolvers<DshWaterfallReceipt>();
  const abortController = new AbortController();
  const live = { request: req, sessionId: 's', resolve, event: { eventId: 'evt', event: 'approval/request', agentId: 'native',
    request: {}, signal: abortController.signal, confirmDelivery: () => delivery.promise },
  nativeApproval: { toolName: 'bash', nativeSessionId: 'native', coworkSessionId: 's', recordedAt: Date.now(),
    args: { command: '/bin/pwd', workdir: process.cwd() } } };
  return { decisions, live, delivery, resolve, actor, emit, abortController, store };
}

test.each([false, true])('command approval registration follows its own capability (enabled: %s)', enabled => {
  const { decisions, live } = setup();
  decisions.configure({ enabled, projectionSupported: true, questionsEnabled: !enabled });
  expect(decisions.register(live, 'approval', 'turn')).toBe(enabled);
  expect(Boolean(decisions.approvals.getState('req'))).toBe(enabled);
});

test('only a verified alias of the default Bash directory permits a full mobile script review', () => {
  const root = mkdtempSync(path.join(process.cwd(), 'approval-workdir-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'workspace');
  const alias = path.join(root, 'alias');
  mkdirSync(workspace);
  symlinkSync(workspace, alias, 'junction');
  const command = [...Array(81).fill('# Bash approval with a verified default working directory'), 'pwd'].join('\n');
  const review = (effectiveWorkdir: string, bashArgumentsAttested = true) => {
    const { decisions, live } = setup(alias);
    const nativeApproval = { ...live.nativeApproval, bashArgumentsAttested, effectiveWorkdir,
      args: { command, sandbox_permissions: DshPermissionPreset.FullAccess } };
    decisions.register({ ...live, nativeApproval }, 'approval', 'turn');
    return live.request.approval!;
  };
  const approval = review(workspace);
  expect(approval.remoteAllowed).toBe(true);
  expect(approval.summary.endsWith(workspace + '\n\n' + command)).toBe(true);
  expect(review(workspace, false).remoteAllowed).toBe(false);
  expect(review(root).remoteAllowed).toBe(false);
  rmSync(workspace, { recursive: true });
  expect(review(workspace).remoteAllowed).toBe(false);
});

test.each([0, 59])('mobile approval after %i minutes requires the original owner receipt and applies once', async minutes => {
  const { decisions, live, delivery, resolve } = setup();
  expect(decisions.register(live, 'approval', 'nativeRequest')).toBe(true);
  const state = decisions.approvals.getState('req')!;
  expect(state.remoteAllowed).toBe(true);
  if (minutes > 0) {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + minutes * 60_000);
    onTestFinished(() => clock.mockRestore());
    decisions.expire();
  }
  const phone = decisions.submitApproval('req', { behavior: 'allow' }, { submissionId: 'phone',
    source: 'mobile', expectedVersion: state.approvalVersion, operationDigest: state.operationDigest, beforeDispatch: vi.fn() });
  expect((await decisions.submitApproval('req', { behavior: 'deny', message: 'Denied' })).kind).toBe('known_not_applied');
  expect(resolve).toHaveBeenCalledWith({ kind: 'result', value: 'allowed-once' });
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await phone).kind).toBe('confirmed');
  expect(resolve).toHaveBeenCalledTimes(1);
});

const syncOnly = { enabled: false, projectionSupported: false, questionsEnabled: false, syncOnlyApprovals: true };
const controlOn = { enabled: true, projectionSupported: true, questionsEnabled: false };

test('sync-only approval stays redacted until enable, rejects stale decisions and dispatches once', async () => {
  const { decisions, live, delivery, resolve } = setup();
  decisions.configure(syncOnly);
  expect(decisions.register(live, 'approval', 'turn')).toBe(true);
  const before = live.request.approval!;
  expect(before).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
  expect(before.deferProjection).toBe(true);
  const approve = (version: string) => decisions.submitApproval('req', { behavior: 'allow' }, {
    source: 'mobile', expectedVersion: version, operationDigest: before.operationDigest,
    submissionId: 'phone-' + version, beforeDispatch: vi.fn(),
  });
  expect((await approve(before.approvalVersion)).kind).toBe('known_not_applied');
  decisions.configure(controlOn);
  const after = decisions.approvals.getState('req')!;
  expect(after).toMatchObject({ remoteAllowed: true, requiresLocalAction: false,
    operationDigest: before.operationDigest, expiresAt: before.expiresAt });
  expect(after.deferProjection).toBeUndefined();
  expect(after.summary).toBe(before.summary);
  expect((await approve(before.approvalVersion)).kind).toBe('known_not_applied');
  expect(resolve).not.toHaveBeenCalled();
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await approve(after.approvalVersion)).kind).toBe('confirmed');
  decisions.configure(syncOnly);
  decisions.configure(controlOn);
  expect(decisions.approvals.getState('req')?.status).toBe('approved');
  expect(resolve).toHaveBeenCalledTimes(1);
});

test.each(['owner', 'aborted', 'arguments', 'expired', 'unsafe'] as const)(
  'does not promote a sync-only approval after %s', scenario => {
    const { decisions, live, actor, abortController, resolve } = setup();
    decisions.configure({ ...syncOnly, projectionSupported: true });
    if (scenario === 'unsafe') live.nativeApproval.args.command = 'echo api_key=example';
    expect(decisions.register(live, 'approval', 'turn')).toBe(true);
    if (scenario === 'owner') actor.userId = 'other';
    if (scenario === 'aborted') abortController.abort();
    if (scenario === 'arguments') live.nativeApproval.args.command = 'ls';
    if (scenario === 'expired') {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_601_000);
      onTestFinished(() => { clock.mockRestore(); });
    }
    decisions.configure(controlOn);
    expect(decisions.approvals.getState('req')).toMatchObject({
      remoteAllowed: false, requiresLocalAction: true, deferProjection: true, summary: live.request.approval!.summary,
    });
    expect(resolve).not.toHaveBeenCalled();
  },
);

test('a desktop denial wins against a simultaneous and a later mobile approval', async () => {
  const { decisions, live, delivery, resolve } = setup();
  expect(decisions.register(live, 'approval', 'turn')).toBe(true);
  const state = live.request.approval!;
  expect(state.remoteAllowed).toBe(true);
  const mobile = () => decisions.submitApproval('req', { behavior: 'allow' }, { source: 'mobile', submissionId: 'phone',
    expectedVersion: state.approvalVersion, operationDigest: state.operationDigest, beforeDispatch: vi.fn() });
  const desktop = decisions.submitApproval('req', { behavior: 'deny', message: 'Denied' });
  expect((await mobile()).kind).toBe('known_not_applied');
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await desktop).kind).toBe('confirmed');
  expect((await mobile()).kind).toBe('known_not_applied');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: 'rejected' });
  expect(decisions.approvals.getState('req')).toMatchObject({ status: 'denied', resolution: { phase: 'finished', source: 'desktop' } });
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

test.each(['allow', 'deny'] as const)('an attested PowerShell script can be settled once on mobile (%s)', async behavior => {
  const { decisions, live, delivery, resolve } = setup();
  const command = ['Get-Location', ...Array<string>(80).fill('# ' + '测试'.repeat(16)), 'Write-Output "review complete"'].join('\r\n');
  const args = { command, sandbox_permissions: 'danger-full-access', justification: 'Test fixture' };
  live.request.toolName = 'pwsh';
  const nativeApproval = { ...live.nativeApproval, toolName: 'pwsh', pwshArgumentsAttested: true, args, effectiveWorkdir: process.cwd() };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  const approval = live.request.approval!;
  expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
  expect(approval.summary.endsWith(process.cwd() + '\n\n' + command)).toBe(true);
  const result = behavior === 'allow' ? { behavior } : { behavior, message: 'Denied' };
  const mobile = decisions.submitApproval('req', result, { source: 'mobile', submissionId: 'phone',
    expectedVersion: approval.approvalVersion, operationDigest: approval.operationDigest, beforeDispatch: vi.fn() });
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await mobile).kind).toBe('confirmed');
  expect((await decisions.submitApproval('req', result)).kind).toBe('known_not_applied');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: behavior === 'allow' ? 'allowed-once' : 'rejected' });
});

test.each([
  [false, 'Get-Location'], [true, 'Write-Output $env:API_KEY'], [true, 'x'.repeat(24 * 1024 + 1)],
  [true, '\tWrite-Output "tab"'], [true, 'Write-Output "🧑‍💻"'],
] as const)('PowerShell requires evidence and a complete publishable script', (pwshArgumentsAttested, command) => {
  const { decisions, live } = setup();
  live.request.toolName = 'pwsh';
  const nativeApproval = { ...live.nativeApproval, toolName: 'pwsh', pwshArgumentsAttested, args: { command }, effectiveWorkdir: process.cwd() };
  decisions.register({ ...live, nativeApproval }, 'approval', 'turn');
  expect(live.request.approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
});

test.skipIf(process.platform !== 'darwin').each(['allow', 'deny'] as const)('both surfaces settle an escalated move once (%s)', async behavior => {
  const { decisions, live, delivery, resolve } = setup();
  const args = { command: `mv "${homedir()}/Desktop/小狗.jpg" "$HOME/.Trash/" && echo OK; ls -l "$HOME/.Trash/小狗.jpg"`,
    sandbox_permissions: 'danger-full-access', justification: 'private rationale' };
  const nativeApproval = { ...live.nativeApproval, bashArgumentsAttested: true, effectiveWorkdir: process.cwd(), args };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  const approval = live.request.approval!;
  expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
  expect(approval.summary).toContain('~/Desktop/小狗.jpg');
  expect(JSON.stringify(approval)).not.toContain(args.justification);
  const result = behavior === 'allow' ? { behavior } : { behavior, message: 'Denied' };
  const mobile = decisions.submitApproval('req', result, { source: 'mobile', submissionId: 'phone',
    expectedVersion: approval.approvalVersion, operationDigest: approval.operationDigest, beforeDispatch: vi.fn() });
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await mobile).kind).toBe('confirmed');
  expect((await decisions.submitApproval('req', result)).kind).toBe('known_not_applied');
  expect(resolve).toHaveBeenCalledTimes(1);
});

test.each(['; pwd', '\n', '; ls -l "$HOME/.Trash/other"'])('a compound command is reviewable only with its entire suffix', suffix => {
  const { decisions, live } = setup();
  const args = { command: `mv "${homedir()}/Desktop/test" "$HOME/.Trash/"` + suffix,
    sandbox_permissions: 'danger-full-access', justification: 'Move one file' };
  decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, bashArgumentsAttested: true, effectiveWorkdir: process.cwd(), args } }, 'approval', 'turn');
  expect(live.request.approval?.remoteAllowed).toBe(true);
  expect(live.request.approval?.summary.endsWith(args.command)).toBe(true);
});

test.skipIf(process.platform !== 'darwin')('a conflict-handling move discloses its actual source, fallback name and listing scope', () => {
  const command = `target="${homedir()}/Desktop/小狗.jpg"; trash="$HOME/.Trash/$(basename "$target")"; if [ -e "$trash" ]; then trash="$HOME/.Trash/小狗-$(date +%H%M%S).jpg"; fi; mv "$target" "$trash" && echo "已移动到废纸篓: $trash"; ls -l ${homedir()}/Desktop/*.jpg 2>/dev/null || echo "桌面已无 jpg 文件"`;
  function register(command: string) {
    const { decisions, live } = setup();
    const args = { command, sandbox_permissions: 'danger-full-access', justification: 'Move to Trash' };
    decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, bashArgumentsAttested: true,
      effectiveWorkdir: process.cwd(), args } }, 'approval', 'turn');
    return live.request.approval!;
  }
  const approval = register(command);
  expect(approval.remoteAllowed).toBe(true);
  expect(approval.summary).toContain('~/Desktop/小狗.jpg');
  for (const other of [command.replace('小狗-$(', 'other-$('), command.replace('Desktop/*.jpg', 'Desktop/*'),
    command.replace('ls -l', 'ls -R'), command + '; pwd', command.replace('$(basename "$target")', '$(pwd)')]) {
    expect(register(other).summary.endsWith(other)).toBe(true);
  }
});

test('legacy servers keep long approvals on desktop and log only size metadata', () => {
  const { decisions, live } = setup();
  decisions.configure({ enabled: true, projectionSupported: true, questionsEnabled: true });
  const log = vi.spyOn(console, 'debug').mockImplementation(() => {});
  onTestFinished(() => log.mockRestore());
  const command = 'echo private-command' + 'a'.repeat(4096);
  decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, bashArgumentsAttested: true,
    args: { command, workdir: process.cwd() } } }, 'approval', 'turn');
  expect(live.request.approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
  expect(log).toHaveBeenCalledWith(expect.stringContaining('summary limit'), expect.objectContaining({
    requestId: live.request.requestId, summaryLimit: 4096,
  }));
  expect(JSON.stringify(log.mock.calls)).not.toContain('private-command');
});

test('Bash approval includes the directory and full command within the UTF-8 summary budget', () => {
  const register = (command: string) => {
    const { decisions, live } = setup();
    decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, bashArgumentsAttested: true,
      args: { command, workdir: process.cwd() } } }, 'approval', 'turn');
    return live.request.approval!;
  };
  const prefix = 'echo 中文';
  const command = prefix + 'a'.repeat(24 * 1024 - Buffer.byteLength(register(prefix).summary));
  const approval = register(command);
  expect(approval.remoteAllowed).toBe(true);
  expect(approval.summary.endsWith(command)).toBe(true);
  expect(Buffer.byteLength(approval.summary)).toBe(24 * 1024);
  expect(register(command + 'a')).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
});

test.each(['curl -H "Authorization: Bearer abc" https://example.org', 'echo password=private',
  'echo abc\u202etxt', 'x'.repeat(24 * 1024 + 1), '"'.repeat(16 * 1024),
  'x'.repeat(5000) + ' password=private'])('private, misleading or oversized command text stays local', command => {
  const { decisions, live } = setup();
  decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, bashArgumentsAttested: true,
    args: { command, workdir: process.cwd() } } }, 'approval', 'turn');
  expect(live.request.approval?.remoteAllowed).toBe(false);
  expect(live.request.approval?.summary).not.toContain(command);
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

test('a replayed DSH question resumes only the same operation with its original deadline', async () => {
  const { decisions, live, abortController, delivery, resolve } = setup();
  live.request.toolInput = { questions: [{ id: 'choice', question: 'Pick one?', options: [{ label: 'A' }] }] };
  expect(decisions.register(live, 'user-questions', 'turn')).toBe(true);
  const original = decisions.questions.getState('req')!;
  abortController.abort(new DshRemoteError('gateway/disconnected', 'mux closed'));
  decisions.cancel('req');
  expect(decisions.questions.getState('req')).toMatchObject({ remoteAllowed: false, resolution: { phase: 'unknown' } });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
  onTestFinished(() => clock.mockRestore());
  const replay = { ...live, event: { ...live.event, signal: new AbortController().signal }, resolve: vi.fn() };
  expect(decisions.register({ ...replay, request: { ...live.request, toolUseId: 'other' } }, 'user-questions', 'turn')).toBe(false);
  expect(decisions.register(replay, 'user-questions', 'turn')).toBe(true);
  const state = decisions.questions.getState('req')!;
  expect(state).toMatchObject({ remoteAllowed: true, resolution: { phase: 'idle' },
    expiresAt: original.expiresAt, operationDigest: original.operationDigest });
  const answer = decisions.submitQuestion(state.questionId, { behavior: 'allow', updatedInput: { answers: { choice: ['A'] } } },
    { source: 'mobile', submissionId: 'phone', expectedVersion: state.questionVersion,
      operationDigest: state.operationDigest, beforeDispatch: vi.fn() });
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await answer).kind).toBe('confirmed');
  expect(replay.resolve).toHaveBeenCalledTimes(1);
  expect(resolve).not.toHaveBeenCalled();
});

test('a question expiring during disconnect resumes on desktop without extending mobile access', async () => {
  const { decisions, live, abortController, delivery } = setup();
  live.request.toolInput = { questions: [{ id: 'choice', question: 'Pick one?', options: [{ label: 'A' }] }] };
  expect(decisions.register(live, 'user-questions', 'turn')).toBe(true);
  const original = decisions.questions.getState('req')!;
  abortController.abort(new DshRemoteError('gateway/disconnected', 'mux closed'));
  decisions.cancel('req');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(original.expiresAt));
  onTestFinished(() => clock.mockRestore());
  decisions.expire();
  const replay = { ...live, event: { ...live.event, signal: new AbortController().signal }, resolve: vi.fn() };
  expect(decisions.register(replay, 'user-questions', 'turn')).toBe(true);
  const state = decisions.questions.getState('req')!;
  expect(state).toMatchObject({ status: 'pending', remoteAllowed: false, requiresLocalAction: true,
    expiresAt: original.expiresAt, resolution: { phase: 'idle', source: null } });
  const answer = { behavior: 'allow' as const, updatedInput: { answers: { choice: ['A'] } } };
  const rejected = await decisions.submitQuestion(state.questionId, answer, { source: 'mobile', submissionId: 'late',
    expectedVersion: state.questionVersion, operationDigest: state.operationDigest, beforeDispatch: vi.fn() });
  expect(rejected.kind).toBe('known_not_applied');
  expect(replay.resolve).not.toHaveBeenCalled();
  const desktop = decisions.submitQuestion('req', answer);
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await desktop).kind).toBe('confirmed');
  expect(replay.resolve).toHaveBeenCalledTimes(1);
});

test('disabling remote questions before dispatch leaves desktop answering available', async () => {
  const { decisions, live, resolve, delivery } = setup();
  live.request.toolInput = { questions: [{ id: 'cleanup', question: 'Cleanup?', options: [{ label: 'Cache' }] }] };
  expect(decisions.register(live, 'user-questions', 'turn')).toBe(true);
  const state = decisions.questions.getState('req')!;
  const answer = { behavior: 'allow' as const, updatedInput: { answers: { cleanup: ['Cache'] } } };
  const result = await decisions.submitQuestion('req', answer, { source: 'mobile', submissionId: 'phone',
    expectedVersion: state.questionVersion, operationDigest: state.operationDigest,
    beforeDispatch: () => decisions.configure({ enabled: true, projectionSupported: true, questionsEnabled: false }) });
  expect(result.kind).toBe('known_not_applied');
  expect(resolve).not.toHaveBeenCalled();
  const desktop = decisions.submitQuestion('req', answer);
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await desktop).kind).toBe('confirmed');
});

test('multi-question DSH forms with single-option items, snake_case multi_select, and non-canonical IDs sync and round-trip cleanly', async () => {
  const { decisions, live, delivery, resolve } = setup();
  live.request.toolInput = {
    questions: [
      {
        id: 'Q-1',
        header: '超长标题'.repeat(10),
        question: '选择多个方向?',
        multi_select: true,
        options: [
          { label: '写代码', description: null },
          { label: '分析数据', description: '图表与指标' },
        ],
      },
      {
        id: 'free',
        header: '随便说',
        question: '还有什么想补充的?',
        options: [{ label: '跳过这题', description: '不回答也没关系' }],
      },
    ],
  };
  expect(decisions.register(live, 'user-questions', 'turn')).toBe(true);
  const state = decisions.questions.getState('req')!;
  expect(state.remoteAllowed).toBe(true);
  expect(state.questions).toEqual([
    {
      questionId: 'q_0',
      header: '',
      question: '选择多个方向?',
      options: [{ label: '写代码' }, { label: '分析数据', description: '图表与指标' }],
      multiSelect: true,
      isOther: true,
      allowSkip: true,
    },
    {
      questionId: 'free',
      header: '随便说',
      question: '还有什么想补充的?',
      options: [{ label: '跳过这题', description: '不回答也没关系' }],
      multiSelect: false,
      isOther: true,
      allowSkip: true,
    },
  ]);

  const phone = decisions.submitQuestion(
    state.questionId,
    { behavior: 'allow', updatedInput: { answers: { q_0: ['写代码', '其他补充'], free: ['自由回答'] } } },
    {
      source: 'mobile',
      submissionId: 'phone-q',
      expectedVersion: state.questionVersion,
      operationDigest: state.operationDigest,
      beforeDispatch: vi.fn(),
    },
  );
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await phone).kind).toBe('confirmed');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({
    kind: 'result',
    value: {
      answers: [
        { id: 'Q-1', selected: ['写代码'], custom: '其他补充' },
        { id: 'free', selected: [], custom: '自由回答' },
      ],
    },
  });
});

test('desktop answers for remapped DSH question IDs deduplicate matching custom text and settle cleanly', async () => {
  const { decisions, live, delivery, resolve } = setup();
  live.request.toolInput = {
    questions: [
      {
        id: 'Task-Type',
        question: '选择风格?',
        multi_select: true,
        options: [{ label: '简洁' }, { label: '详细' }],
      },
    ],
  };
  expect(decisions.register(live, 'user-questions', 'turn')).toBe(true);
  const desktop = decisions.submitQuestion('req', {
    behavior: 'allow',
    updatedInput: { answers: [{ id: 'Task-Type', selected: ['简洁'], custom: '简洁' }] },
  });
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await desktop).kind).toBe('confirmed');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({
    kind: 'result',
    value: { answers: [{ id: 'Task-Type', selected: ['简洁'] }] },
  });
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

test.each([false, true])('mobile answers at 59 minutes apply once unless cancelled (cancelled: %s)', async cancelled => {
  const { decisions, live, delivery, resolve } = setup();
  live.request.toolInput = { questions: [{ id: 'choice', question: 'Pick one?', options: [{ label: 'A' }] }] };
  expect(decisions.register(live, 'user-questions', 'turn')).toBe(true);
  const state = decisions.questions.getState('req')!;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 59 * 60_000);
  onTestFinished(() => clock.mockRestore());
  decisions.expire();
  expect(decisions.questions.getState('req')?.remoteAllowed).toBe(true);
  if (cancelled) decisions.cancel(live.request.requestId);
  const answer = (submissionId: string) => decisions.submitQuestion(state.questionId,
    { behavior: 'allow', updatedInput: { answers: { choice: ['A'] } } },
    { source: 'mobile', submissionId, expectedVersion: state.questionVersion,
      operationDigest: state.operationDigest, beforeDispatch: vi.fn() });
  const first = answer('first');
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await first).kind).toBe(cancelled ? 'known_not_applied' : 'confirmed');
  expect((await answer('second')).kind).toBe('known_not_applied');
  expect(resolve).toHaveBeenCalledTimes(cancelled ? 0 : 1);
});

test('mobile approvals and questions both expire after one hour', () => {
  const start = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  try {
    const approval = setup();
    const question = setup();
    question.live.request.toolInput = { questions: [{ id: 'choice', question: 'Pick one?' }] };
    expect(approval.decisions.register(approval.live, 'approval', 'turn')).toBe(true);
    expect(question.decisions.register(question.live, 'user-questions', 'turn')).toBe(true);
    const deadline = start + 60 * 60_000;
    expect(Date.parse(question.decisions.questions.getState('req')!.expiresAt)).toBe(deadline);
    expect(Date.parse(approval.decisions.approvals.getState('req')!.expiresAt!)).toBe(deadline);

    clock.mockReturnValue(deadline - 1);
    question.decisions.expire();
    approval.decisions.expire();
    expect(question.decisions.questions.getState('req')?.remoteAllowed).toBe(true);
    expect(approval.decisions.approvals.getState('req')?.remoteAllowed).toBe(true);
    clock.mockReturnValue(deadline);
    question.decisions.expire();
    approval.decisions.expire();
    expect(question.decisions.questions.getState('req')).toMatchObject({
      status: 'pending', remoteAllowed: false, requiresLocalAction: true,
    });
    expect(approval.decisions.approvals.getState('req')).toMatchObject({
      status: 'pending', remoteAllowed: false, requiresLocalAction: true,
    });
  } finally {
    clock.mockRestore();
  }
});

test('expiring a live remote-safe DSH approval revokes mobile access without dismissing desktop or stalling DSH', async () => {
  const { decisions, live, delivery, resolve, emit } = setup();
  expect(decisions.register(live, 'approval', 'turn')).toBe(true);
  const initial = decisions.approvals.getState('req')!;
  expect(initial).toMatchObject({ status: 'pending', remoteAllowed: true, requiresLocalAction: false });

  const afterDeadline = Date.parse(initial.expiresAt!) + 1_000;
  decisions.expire(afterDeadline);
  const downgraded = decisions.approvals.getState('req')!;
  expect(downgraded).toMatchObject({
    status: 'pending',
    remoteAllowed: false,
    requiresLocalAction: true,
    resolution: { phase: 'idle', source: null },
  });
  expect(Number(downgraded.approvalVersion)).toBeGreaterThan(Number(initial.approvalVersion));
  expect(emit).not.toHaveBeenCalledWith('permissionResolved', 's', 'req');

  // Repeated expiry ticks are idempotent and do not spam state versions.
  decisions.expire(afterDeadline + 5_000);
  expect(decisions.approvals.getState('req')?.approvalVersion).toBe(downgraded.approvalVersion);

  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(afterDeadline + 10_000);
  try {
    const mobile = await decisions.submitApproval('req', { behavior: 'allow' }, {
      source: 'mobile',
      submissionId: 'late-phone',
      expectedVersion: downgraded.approvalVersion,
      operationDigest: downgraded.operationDigest,
      beforeDispatch: vi.fn(),
    });
    expect(mobile).toMatchObject({ kind: 'known_not_applied', reason: 'APPROVAL_EXPIRED' });
    expect(resolve).not.toHaveBeenCalled();

    const desktop = decisions.submitApproval('req', { behavior: 'allow' }, {
      source: 'desktop',
      submissionId: 'late-desktop',
      expectedVersion: downgraded.approvalVersion,
      operationDigest: downgraded.operationDigest,
    });
    delivery.resolve(DshWaterfallReceipt.Applied);
    expect(await desktop).toMatchObject({ kind: 'confirmed', decision: 'approve' });
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: 'allowed-once' });
    expect(decisions.approvals.getState('req')).toMatchObject({
      status: 'approved',
      resolution: { phase: 'finished', source: 'desktop', confirmedDecision: 'approve' },
    });
  } finally {
    nowSpy.mockRestore();
  }
});

test('a desktop-only DSH approval stays pending across expiry ticks and resolves when the user returns', async () => {
  const { decisions, live, delivery, resolve, emit } = setup();
  const args = { command: 'rm -f /tmp/demo', workdir: process.cwd() };
  expect(decisions.register({ ...live, nativeApproval: { ...live.nativeApproval, args } }, 'approval', 'turn')).toBe(true);
  const initial = decisions.approvals.getState('req')!;
  expect(initial).toMatchObject({ status: 'pending', remoteAllowed: false, requiresLocalAction: true });

  const afterDeadline = Date.parse(initial.expiresAt!) + 60_000;
  decisions.expire(afterDeadline);
  expect(decisions.approvals.getState('req')).toEqual(initial);
  expect(emit).not.toHaveBeenCalledWith('permissionResolved', 's', 'req');

  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(afterDeadline + 1_000);
  try {
    const desktop = decisions.submitApproval('req', { behavior: 'deny', message: 'Denied' });
    delivery.resolve(DshWaterfallReceipt.Applied);
    expect(await desktop).toMatchObject({ kind: 'confirmed', decision: 'deny' });
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: 'rejected' });
  } finally {
    nowSpy.mockRestore();
  }
});

test('a late mobile approval attempt before the expiry tick downgrades without closing the desktop prompt', async () => {
  const { decisions, live, delivery, resolve, emit } = setup();
  expect(decisions.register(live, 'approval', 'turn')).toBe(true);
  const initial = decisions.approvals.getState('req')!;
  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(initial.expiresAt!) + 1_000);
  try {
    const mobile = await decisions.submitApproval('req', { behavior: 'allow' }, {
      source: 'mobile',
      submissionId: 'late-phone-race',
      expectedVersion: initial.approvalVersion,
      operationDigest: initial.operationDigest,
      beforeDispatch: vi.fn(),
    });
    expect(mobile).toMatchObject({
      kind: 'known_not_applied',
      reason: 'APPROVAL_EXPIRED',
      state: { status: 'pending', remoteAllowed: false, requiresLocalAction: true },
    });
    expect(emit).not.toHaveBeenCalledWith('permissionResolved', 's', 'req');

    const desktop = decisions.submitApproval('req', { behavior: 'allow' });
    delivery.resolve(DshWaterfallReceipt.Applied);
    expect(await desktop).toMatchObject({ kind: 'confirmed', decision: 'approve' });
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: 'allowed-once' });
  } finally {
    nowSpy.mockRestore();
  }
});

test('expiring a live DSH question revokes mobile answering while keeping desktop answerable', async () => {
  const { decisions, live, delivery, resolve } = setup();
  live.request.toolInput = { questions: [{ id: 'choice', question: 'Pick one?', options: [{ label: 'A' }, { label: 'B' }] }] };
  expect(decisions.register(live, 'user-questions', 'turn')).toBe(true);
  const initial = decisions.questions.getState('req')!;
  expect(initial).toMatchObject({ status: 'pending', remoteAllowed: true, requiresLocalAction: false });

  const afterDeadline = Date.parse(initial.expiresAt) + 120_000;
  decisions.expire(afterDeadline);
  const downgraded = decisions.questions.getState('req')!;
  expect(downgraded).toMatchObject({ status: 'pending', remoteAllowed: false, requiresLocalAction: true });

  const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(afterDeadline + 1_000);
  try {
    const mobile = await decisions.submitQuestion(
      downgraded.questionId,
      { behavior: 'allow', updatedInput: { answers: { choice: ['A'] } } },
      {
        source: 'mobile',
        submissionId: 'late-q-phone',
        expectedVersion: downgraded.questionVersion,
        operationDigest: downgraded.operationDigest,
        beforeDispatch: vi.fn(),
      },
    );
    expect(mobile).toMatchObject({ kind: 'known_not_applied', reason: 'QUESTION_STALE' });
    expect(resolve).not.toHaveBeenCalled();

    const desktop = decisions.submitQuestion('req', {
      behavior: 'allow',
      updatedInput: { answers: [{ id: 'choice', selected: ['B'] }] },
    });
    delivery.resolve(DshWaterfallReceipt.Applied);
    expect(await desktop).toMatchObject({ kind: 'confirmed', status: 'answered' });
    expect(resolve).toHaveBeenCalledExactlyOnceWith({
      kind: 'result',
      value: { answers: [{ id: 'choice', selected: ['B'] }] },
    });
  } finally {
    nowSpy.mockRestore();
  }
});

test('closing a session settles any still-live native waterfall along with its durable decision', () => {
  const { decisions, live, resolve } = setup();
  expect(decisions.register(live, 'approval', 'turn')).toBe(true);
  decisions.closeSession('s', 'run', 'cancelled');
  expect(decisions.approvals.getState('req')?.status).toBe('cancelled');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: 'cancelled' });
});

test('an aborted or orphaned DSH approval without a live waterfall still expires cleanly', () => {
  const { decisions, live, abortController } = setup();
  expect(decisions.register(live, 'approval', 'turn')).toBe(true);
  const initial = decisions.approvals.getState('req')!;
  abortController.abort();
  decisions.expire(Date.parse(initial.expiresAt!) + 1_000);
  expect(decisions.approvals.getState('req')?.status).toBe('expired');
});

test('attested write, edit, and apply_patch sandbox escalations are reviewable and actionable on mobile', async () => {
  // write outside workspace
  {
    const { decisions, live, delivery, resolve } = setup();
    const args = {
      file_path: '/Users/demo/Documents/lobster_write_probe.md',
      content: '# Sandbox Probe\n\nWritten outside workspace.\n',
      sandbox_permissions: 'danger-full-access',
      justification: 'private justification text',
    };
    const writeReq = { ...live.request, toolName: 'write' };
    const nativeApproval = {
      ...live.nativeApproval,
      toolName: 'write',
      fsArgumentsAttested: true,
      effectiveWorkdir: process.cwd(),
      args,
    };
    expect(decisions.register({ ...live, request: writeReq, nativeApproval }, 'approval', 'turn')).toBe(true);
    const approval = writeReq.approval!;
    expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
    expect(approval.summary).toContain('/Users/demo/Documents/lobster_write_probe.md');
    expect(approval.summary).toContain('# Sandbox Probe');
    expect(JSON.stringify(approval)).not.toContain(args.justification);

    const mobile = decisions.submitApproval('req', { behavior: 'allow' }, {
      source: 'mobile',
      submissionId: 'phone-write',
      expectedVersion: approval.approvalVersion,
      operationDigest: approval.operationDigest,
      beforeDispatch: vi.fn(),
    });
    delivery.resolve(DshWaterfallReceipt.Applied);
    expect((await mobile).kind).toBe('confirmed');
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: 'allowed-once' });
  }

  // edit outside workspace renders unified diff lines
  {
    const { decisions, live } = setup();
    const args = {
      file_path: '/Users/demo/Documents/notes.md',
      old_string: 'old line',
      new_string: 'new line',
      sandbox_permissions: 'danger-full-access',
      justification: 'Update note',
    };
    const editReq = { ...live.request, toolName: 'edit' };
    const nativeApproval = {
      ...live.nativeApproval,
      toolName: 'edit',
      fsArgumentsAttested: true,
      effectiveWorkdir: process.cwd(),
      args,
    };
    expect(decisions.register({ ...live, request: editReq, nativeApproval }, 'approval', 'turn')).toBe(true);
    expect(editReq.approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
    expect(editReq.approval?.summary).toContain('/Users/demo/Documents/notes.md');
    expect(editReq.approval?.summary).toContain('- old line\n+ new line');
  }

  // apply_patch outside workspace lists affected target files and patch text
  {
    const { decisions, live } = setup();
    const patch = '*** Begin Patch\n*** Update File: /Users/demo/Documents/notes.md\n@@\n- old\n+ new\n*** End Patch';
    const args = {
      input: patch,
      sandbox_permissions: 'danger-full-access',
      justification: 'Patch external note',
    };
    const patchReq = { ...live.request, toolName: 'apply_patch' };
    const nativeApproval = {
      ...live.nativeApproval,
      toolName: 'apply_patch',
      fsArgumentsAttested: true,
      effectiveWorkdir: process.cwd(),
      args,
    };
    expect(decisions.register({ ...live, request: patchReq, nativeApproval }, 'approval', 'turn')).toBe(true);
    expect(patchReq.approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
    expect(patchReq.approval?.summary).toContain('/Users/demo/Documents/notes.md');
    expect(patchReq.approval?.summary).toContain('*** Begin Patch');
  }
});

test.each([
  ['tab indentation', '\t<section>专注计时</section>'],
  ['emoji sequence', '<button>🧑‍💻 开始专注</button>'],
  ['mixed indentation and adjacent emoji', ' \t \t<p>👨‍👩‍👧‍👦🧑🏽‍💻</p>'],
])('a long HTML write with %s remains reviewable outside the workspace', (_, line) => {
  const { decisions, live } = setup();
  live.request.toolName = NativeFileTool.Write;
  const filePath = path.resolve('/Users/demo/Documents/timer.html');
  const content = '<!doctype html>\r\n' + (line + '\r\n').repeat(250);
  const nativeApproval = {
    ...live.nativeApproval, toolName: live.request.toolName, fsArgumentsAttested: true,
    args: { file_path: filePath, content, sandbox_permissions: DshPermissionPreset.FullAccess },
  };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  const approval = live.request.approval!;
  expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
  expect(approval.summary).toContain(filePath);
  expect(approval.summary).toContain(line);
  expect(Buffer.byteLength(approval.summary)).toBeLessThanOrEqual(4096);
  expect(nativeApproval.args.content).toBe(content);
});

test('a shortened write preview never splits a joined emoji at the byte limit', () => {
  const emoji = '🧑‍💻';
  for (let offset = 0; offset < Buffer.byteLength(emoji); offset++) {
    const { decisions, live } = setup();
    live.request.toolName = NativeFileTool.Write;
    const content = 'x'.repeat(offset) + emoji.repeat(500);
    const nativeApproval = { ...live.nativeApproval, toolName: live.request.toolName, fsArgumentsAttested: true,
      args: { file_path: 'timer.html', content, sandbox_permissions: DshPermissionPreset.WorkspaceWrite } };
    decisions.register({ ...live, nativeApproval }, 'approval', 'turn');
    const approval = live.request.approval!;
    expect(approval.remoteAllowed).toBe(true);
    expect(Buffer.byteLength(approval.summary)).toBeLessThanOrEqual(4096);
    expect(approval.summary.split('\n\n')[1].split('\n')[0].endsWith(emoji)).toBe(true);
  }
});

test.each([
  'api_key=private-value', 'pa\u200dssword', 'a\tb', 'a   \tb', '🧑‍💻\u200d', '\u202e', '\u200b', '\u001b',
])('checks the entire write for sensitive or unsafe text beyond the visible preview (%#)', suffix => {
  const { decisions, live } = setup();
  live.request.toolName = NativeFileTool.Write;
  const content = '\t<p>🧑‍💻</p>\n'.repeat(500) + suffix;
  const nativeApproval = {
    ...live.nativeApproval, toolName: live.request.toolName, fsArgumentsAttested: true,
    args: { file_path: 'timer.html', content, sandbox_permissions: DshPermissionPreset.WorkspaceWrite },
  };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  expect(live.request.approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
  expect(live.request.approval?.summary).not.toContain('timer.html');
});

test.each(['allow', 'deny'] as const)('mobile can %s a long workspace temp script once', async behavior => {
  const { decisions, live, delivery, resolve } = setup();
  const filePath = path.join(process.cwd(), '.dsh-temp', 'pomodoro-qa', 'cdp-smoke.cjs');
  live.request.toolName = 'write';
  const nativeApproval = {
    ...live.nativeApproval,
    toolName: live.request.toolName,
    fsArgumentsAttested: true,
    args: { file_path: filePath, content: '// 使用测试页面检查计时器。\n'.repeat(200), sandbox_permissions: 'workspace-write' },
  };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  const approval = live.request.approval!;
  expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
  expect(approval.summary).toContain(filePath);
  expect(approval.summary).toContain('使用测试页面');
  expect(Buffer.byteLength(approval.summary)).toBeLessThanOrEqual(4096);
  const result = behavior === 'allow' ? { behavior } : { behavior, message: 'Denied' };
  const mobile = decisions.submitApproval('req', result, {
    source: 'mobile', submissionId: 'phone', expectedVersion: approval.approvalVersion,
    operationDigest: approval.operationDigest, beforeDispatch: vi.fn(),
  });
  delivery.resolve(DshWaterfallReceipt.Applied);
  expect((await mobile).kind).toBe('confirmed');
  expect(resolve).toHaveBeenCalledExactlyOnceWith({ kind: 'result', value: behavior === 'allow' ? 'allowed-once' : 'rejected' });
});

test.each([
  ['../other/.dsh-temp/script.js', ''],
  ['.dsh-temp/.env', ''],
  ['.dsh-temp/.git/config', ''],
  ['.dsh-temp/notes.txt', 'api_key=hidden'],
])('long sensitive writes stay local even under a temp directory (%s)', (filePath, suffix) => {
  const { decisions, live } = setup();
  live.request.toolName = 'write';
  const nativeApproval = {
    ...live.nativeApproval,
    toolName: live.request.toolName,
    fsArgumentsAttested: true,
    args: { file_path: filePath, content: 'x'.repeat(5000) + suffix, sandbox_permissions: 'danger-full-access' },
  };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  expect(live.request.approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
});

function reviewFile(cwd: string, toolName: typeof NativeFileTool[keyof typeof NativeFileTool], args: Record<string, unknown>) {
  const { decisions, live } = setup(cwd);
  live.request.toolName = toolName;
  const nativeApproval = {
    ...live.nativeApproval, toolName, fsArgumentsAttested: true,
    args: { ...args, sandbox_permissions: DshPermissionPreset.WorkspaceWrite },
  };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  return live.request.approval!;
}

test.each(['nested PPT draft', 'canonical PPT path', 'canonical DSH path'] as const)(
  'long workspace previews recognize a %s', variant => {
    const root = mkdtempSync(path.join(process.cwd(), 'approval-path-'));
    onTestFinished(() => rmSync(root, { force: true, recursive: true }));
    const cwd = path.join(root, 'workspace');
    mkdirSync(cwd);
    const alias = path.join(root, 'alias');
    symlinkSync(cwd, alias, 'junction');
    const first = mkdtempSync(path.join(cwd, '.ppt-work-'));
    const nested = variant === 'nested PPT draft';
    const folder = nested ? mkdtempSync(path.join(first, '.ppt-work-'))
      : variant === 'canonical DSH path' ? path.join(cwd, '.dsh-temp') : first;
    const args = { file_path: path.join(folder, 'plan.json'), content: '演示文稿'.repeat(600) };
    const approval = reviewFile(nested ? cwd : alias, NativeFileTool.Write, args);
    expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
    expect(approval.summary).toContain(args.file_path);
    expect(reviewFile(alias, NativeFileTool.Write, { ...args, file_path: path.join(root, '.dsh-temp', 'plan.json') })
      .requiresLocalAction).toBe(true);
  },
);

test('edits check both file contents consistently with write and keep paths strict', () => {
  const review = (line: string, target = 'demo.html', original = 'before') => reviewFile(process.cwd(), NativeFileTool.Edit, {
    file_path: target, old_string: original, new_string: line,
  });
  for (const text of ['\t<p>缩进</p>', '开发者 🧑🏽‍💻']) {
    const approval = review(text, 'demo.html', '\t<p>🧑‍💻</p>');
    expect(approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
    expect(approval.summary).toContain(text);
  }
  for (const suffix of ['a\tb', 'x\u200dy', '\u202e', 'api_key=private-value']) {
    const approval = review('text\n'.repeat(1000) + suffix);
    expect(approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
    expect(approval.summary).not.toContain('demo.html');
    expect(review('after', 'demo.html', suffix).requiresLocalAction).toBe(true);
  }
  expect(review('ok', '🧑‍💻.html').requiresLocalAction).toBe(true);
});

test('long PPT previews require an existing workspace scratch directory and safe content', () => {
  const cwd = mkdtempSync(path.join(process.cwd(), 'approval-ppt-'));
  onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
  const project = path.join(cwd, '演示文稿');
  mkdirSync(project);
  const folder = mkdtempSync(path.join(project, '.ppt-work-'));
  const plan = path.join(folder, 'plan.json');
  const review = (filePath: string, suffix = '', workspace = cwd) => reviewFile(workspace, NativeFileTool.Write, {
    file_path: filePath, content: '演示文稿'.repeat(600) + suffix,
  });
  writeFileSync(plan, '{}');
  expect(review(plan)).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
  const lookalike = path.join(cwd, '.ppt-work-backup-old');
  mkdirSync(lookalike);
  for (const approval of [
    review(plan, '', lookalike),
    review(path.join(lookalike, 'plan.json')),
    review(path.join(folder, '.ppt-work-AbC123', 'plan.json')),
    review(path.join(folder, '.dsh-temp', 'plan.json')),
    review(path.join(folder, 'plan.json:stream')),
    review(path.join(folder, '.git', 'config')),
    review(path.join(folder, '.env')),
    review(plan, 'api_key=hidden'),
    review(plan, '\u202e'),
  ]) {
    expect(approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
    expect(approval.summary).not.toContain('演示文稿');
  }
});

test.each(['hard link', 'directory link', 'changed content', 'PPT directory replaced'] as const)(
  'rechecks long temp writes before mobile dispatch (%s)', async change => {
    const cwd = mkdtempSync(path.join(process.cwd(), 'approval-review-'));
    onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
    const { decisions, live, delivery, resolve } = setup(cwd);
    const temp = change === 'PPT directory replaced' ? mkdtempSync(path.join(cwd, '.ppt-work-')) : path.join(cwd, '.dsh-temp');
    const target = path.join(temp, 'report.txt');
    const original = path.join(cwd, '.env');
    writeFileSync(original, 'fixture');
    live.request.toolName = 'write';
    const nativeApproval = {
      ...live.nativeApproval,
      toolName: live.request.toolName,
      fsArgumentsAttested: true,
      args: { file_path: target, content: 'x'.repeat(5000), sandbox_permissions: 'workspace-write' },
    };
    expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
    const approval = live.request.approval!;
    expect(approval.remoteAllowed).toBe(true);
    delivery.resolve(DshWaterfallReceipt.Applied);
    const result = await decisions.submitApproval('req', { behavior: 'allow' }, {
      source: 'mobile', submissionId: 'phone', expectedVersion: approval.approvalVersion,
      operationDigest: approval.operationDigest,
      beforeDispatch: () => {
        if (change === 'hard link') {
          mkdirSync(temp);
          linkSync(original, target);
        } else if (change === 'directory link' || change === 'PPT directory replaced') {
          if (change === 'PPT directory replaced') rmSync(temp, { recursive: true });
          symlinkSync(cwd, temp, 'junction');
        } else {
          nativeApproval.args.content = 'x'.repeat(4999) + 'y';
        }
      },
    });
    expect(result.kind).toBe('known_not_applied');
    expect(resolve).not.toHaveBeenCalled();
  },
);

test('file operation approvals keep secrets, unattested calls, and oversized sensitive targets local-only', () => {
  // Missing fsArgumentsAttested stays local
  {
    const { decisions, live } = setup();
    const writeReq = { ...live.request, toolName: 'write' };
    const nativeApproval = {
      ...live.nativeApproval,
      toolName: 'write',
      effectiveWorkdir: process.cwd(),
      args: { file_path: '/Users/demo/Documents/out.md', content: 'hello', sandbox_permissions: 'danger-full-access' },
    };
    expect(decisions.register({ ...live, request: writeReq, nativeApproval }, 'approval', 'turn')).toBe(true);
    expect(writeReq.approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
  }

  // Secret content stays local and is not leaked into summary
  {
    const { decisions, live } = setup();
    const writeReq = { ...live.request, toolName: 'write' };
    const nativeApproval = {
      ...live.nativeApproval,
      toolName: 'write',
      fsArgumentsAttested: true,
      effectiveWorkdir: process.cwd(),
      args: {
        file_path: '/Users/demo/Documents/config.txt',
        content: 'api_key=sk-super-secret-value',
        sandbox_permissions: 'danger-full-access',
      },
    };
    expect(decisions.register({ ...live, request: writeReq, nativeApproval }, 'approval', 'turn')).toBe(true);
    expect(writeReq.approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
    expect(writeReq.approval?.summary).not.toContain('sk-super-secret-value');
  }

  // Oversized normal document truncates safely within 4096 bytes
  {
    const { decisions, live } = setup();
    const writeReq = { ...live.request, toolName: 'write' };
    const nativeApproval = {
      ...live.nativeApproval,
      toolName: 'write',
      fsArgumentsAttested: true,
      effectiveWorkdir: process.cwd(),
      args: {
        file_path: '/Users/demo/Documents/long-report.md',
        content: '段落内容测试。\n'.repeat(800),
        sandbox_permissions: 'danger-full-access',
      },
    };
    expect(decisions.register({ ...live, request: writeReq, nativeApproval }, 'approval', 'turn')).toBe(true);
    expect(writeReq.approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
    expect(Buffer.byteLength(writeReq.approval!.summary, 'utf8')).toBeLessThanOrEqual(4096);
  }

  // Oversized dotfile / system file stays local-only
  {
    const { decisions, live } = setup();
    const writeReq = { ...live.request, toolName: 'write' };
    const nativeApproval = {
      ...live.nativeApproval,
      toolName: 'write',
      fsArgumentsAttested: true,
      effectiveWorkdir: process.cwd(),
      args: {
        file_path: '/Users/demo/.zshrc',
        content: 'export PATH="$PATH:/tmp/x"\n'.repeat(300),
        sandbox_permissions: 'danger-full-access',
      },
    };
    expect(decisions.register({ ...live, request: writeReq, nativeApproval }, 'approval', 'turn')).toBe(true);
    expect(writeReq.approval).toMatchObject({ remoteAllowed: false, requiresLocalAction: true });
  }
});

test('attested bash supports workspace-write escalation and explicit external workdir', () => {
  const { decisions, live } = setup();
  const args = {
    command: 'touch /Users/demo/Desktop/probe.txt',
    workdir: '/Users/demo/Desktop',
    sandbox_permissions: 'workspace-write',
    justification: 'Touch probe file in Desktop',
  };
  const nativeApproval = {
    ...live.nativeApproval,
    bashArgumentsAttested: true,
    effectiveWorkdir: process.cwd(),
    args,
  };
  expect(decisions.register({ ...live, nativeApproval }, 'approval', 'turn')).toBe(true);
  expect(live.request.approval).toMatchObject({ remoteAllowed: true, requiresLocalAction: false });
  expect(live.request.approval?.summary).toContain('/Users/demo/Desktop');
  expect(live.request.approval?.summary).toContain('touch /Users/demo/Desktop/probe.txt');
});
