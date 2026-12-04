import { describe, expect, test, vi } from 'vitest';

import { LogReporterAction, LogReporterSource, PromptAnalyticsConversationState } from '../../shared/analytics/constants';
import { UsageEntry, UsageFailureCode, UsageOrigin, UsageOutcome, UsageStage } from '../../shared/analytics/usage';
import { RetainedImPlatform } from '../../shared/dshEngine/hostConstants';
import type { CoworkMessage } from '../coworkStore';
import { dshToolResultMetadata } from './dsh/dshRemoteResultMetadata';
import { TaskUsageAnalytics } from './usageAnalytics';

const context = {
  taskId: '00000000-0000-4000-8000-000000000001',
  turnId: '00000000-0000-4000-8000-000000000002',
  journeyId: '00000000-0000-4000-8000-000000000003',
  entry: UsageEntry.Plaza,
};

function setup() {
  const report = vi.fn();
  let owner: string | null = 'owner-a';
  let now = 10000;
  const messages: CoworkMessage[] = [];
  const tracker = new TaskUsageAnalytics({
    report,
    getOwner: () => owner,
    getSession: () => ({ agentId: 'local-agent', messages }),
    getAgent: () => ({ source: 'preset', presetId: 'official-expert' }),
    updateMessage: vi.fn(),
    now: () => now,
  });
  const send = (id: string, type: CoworkMessage['type'], metadata = {}, timestamp = now, content = 'private prompt /file/path token=secret') => {
    const message = {
      id,
      type,
      timestamp,
      content,
      metadata,
    };
    messages.push(message);
    tracker.message('local-session', message);
    return message;
  };
  return {
    tracker,
    report,
    send,
    messages,
    setOwner: (value: string | null) => {
      owner = value;
    },
    advance: (ms: number) => {
      now += ms;
    },
    events: () => report.mock.calls.map(call => call[0]),
  };
}

describe('TaskUsageAnalytics', () => {
  test('reports each admitted IM turn once and preserves its source through completion', () => {
    const s = setup();
    const options = { imPlatform: RetainedImPlatform.Feishu };
    for (const continuing of [false, true]) {
      expect(s.tracker.begin('local-session', options, continuing)).toBe(true);
      expect(s.tracker.begin('local-session', options, continuing)).toBe(false);
      s.send(continuing ? 'second' : 'first', 'user');
      s.tracker.end('local-session', UsageOutcome.Completed);
    }
    const submits = s.events().filter(event => event.action === LogReporterAction.ImPromptSubmit);
    expect(submits.map(event => event.conversationState)).toEqual([
      PromptAnalyticsConversationState.NewTask, PromptAnalyticsConversationState.ContinueSession,
    ]);
    expect(submits[0]).toMatchObject({ source: LogReporterSource.DshChannel, platform: options.imPlatform, agentId: 'local-agent', isMainAgent: false });
    expect(submits[0].taskId).toBe(submits[1].taskId);
    expect(submits[0].turnId).not.toBe(submits[1].turnId);
    expect(s.events().every(event => event.origin === UsageOrigin.Im)).toBe(true);
  });

  test.each([
    ['FS_EDIT_NOT_FOUND', 'not found in private-path', UsageFailureCode.EditNoMatch],
    ['FS_AMBIGUOUS_EDIT', 'multiple matches in private-path', UsageFailureCode.EditAmbiguousMatch],
    ['FS_STALE_VERSION', 'changed since read', UsageFailureCode.FileChanged],
    ['FS_NOT_OBSERVED', 'read first', UsageFailureCode.FileNotRead],
    ['UNKNOWN_TOOL', 'unknown tool "private-tool"', UsageFailureCode.TargetUnavailable],
    [undefined, 'Error: sandbox-local: windows-acl workspace grant failed: Win32Error: SetNamedSecurityInfoW failed (Win32 5): private-path', UsageFailureCode.Permission],
    ['private-error-code', 'Error: Command timed out after 1s', UsageFailureCode.Timeout],
    [undefined, 'private output about quota and login 401', UsageFailureCode.Unknown],
  ])('reports only a bounded reason for DSH tool error %s', (code, content, expected) => {
    const s = setup();
    s.tracker.begin('local-session', {}, false);
    s.send('use', 'tool_use', { toolName: 'edit', toolUseId: 'call' });
    const metadata = dshToolResultMetadata({ message: { isError: true }, error: { code } });
    s.send('result', 'tool_result', { toolUseId: 'call', ...metadata }, undefined, content);
    expect(s.events().at(-1)).toMatchObject({ outcome: UsageOutcome.Failed, failureCode: expected });
    expect(JSON.stringify(s.events())).not.toContain('private');
  });

  test('reports the HTTP status without classifying or uploading the external error body', () => {
    const s = setup();
    s.tracker.begin('local-session', { analytics: context }, false);
    s.send('user', 'user');
    s.send('use', 'tool_use', { toolName: 'web_fetch', toolUseId: 'fetch-call' });
    s.send('result', 'tool_result', {
      toolUseId: 'fetch-call',
      isError: true,
      toolResult: JSON.stringify({
        status: 'error',
        tool: 'web_fetch',
        error: 'Web fetch failed (404): 登录 quota subscription /private/path',
      }),
    });
    expect(s.events().at(-1)).toMatchObject({ failureCode: UsageFailureCode.Http, httpStatus: 404 });
    expect(JSON.stringify(s.events())).not.toMatch(/登录|quota|subscription|private\/path/);
  });

  test('joins runtime outcomes to submission and counts a streamed tool result once', () => {
    const s = setup();
    expect(s.tracker.begin('local-session', { analytics: context }, false)).toBe(true);
    s.send('old-message', 'tool_use', { toolName: 'exec', toolUseId: 'old-tool' }, 1);
    s.send('user', 'user');
    s.send('use', 'tool_use', {
      toolName: 'private-server__private-tool',
      toolUseId: 'raw-tool-id',
      toolInput: { secret: 'private args' },
    });
    s.send('result', 'tool_result', { toolUseId: 'raw-tool-id', isStreaming: true });
    s.advance(300);
    s.tracker.update('local-session', 'result', {
      toolUseId: 'raw-tool-id',
      isStreaming: false,
      isError: true,
    });
    s.tracker.update('local-session', 'result', {
      toolUseId: 'raw-tool-id',
      isStreaming: false,
      isError: true,
    });
    s.tracker.end('local-session', UsageOutcome.Completed);
    s.tracker.end('local-session', UsageOutcome.Completed);
    const tools = s.events().filter(event => event.action === LogReporterAction.CapabilityUse);
    expect(tools).toHaveLength(2);
    expect(tools[1]).toMatchObject({
      taskId: context.taskId,
      turnId: context.turnId,
      presetId: 'official-expert',
      capabilityKind: 'mcp',
      outcome: UsageOutcome.Failed,
      durationMs: 300,
    });
    expect(s.events().at(-1)).toMatchObject({
      outcome: UsageOutcome.CompletedWithToolErrors,
      toolCount: 1,
      toolErrorCount: 1,
    });
    const serialized = JSON.stringify(s.events());
    for (const privateValue of [
      'private prompt',
      'private args',
      '/file/path',
      'raw-tool-id',
      'local-session',
      'local-agent',
      'private-server',
      'owner-a',
    ]) {
      expect(serialized).not.toContain(privateValue);
    }
  });

  test('a continuation reuses the persisted task id and creates a new turn id', () => {
    const s = setup();
    s.tracker.begin('local-session', { analytics: context }, false);
    s.send('user', 'user');
    s.tracker.end('local-session', UsageOutcome.Completed);
    s.tracker.begin('local-session', {}, true);
    expect(s.tracker.context('local-session')?.taskId).toBe(context.taskId);
    expect(s.tracker.context('local-session')?.turnId).not.toBe(context.turnId);
  });

  test('forked history cannot reuse its parent task identity', () => {
    const s = setup();
    s.tracker.begin('local-session', { analytics: context }, false);
    s.send('user', 'user');
    s.tracker.end('local-session', UsageOutcome.Completed);
    s.tracker.begin('fork-session', {}, true);
    expect(s.tracker.context('fork-session')?.taskId).not.toBe(context.taskId);
    expect(s.tracker.context('fork-session')?.journeyId).toBeUndefined();
  });

  test('final streamed metadata keeps the producing turn for history and artifact attribution', () => {
    const s = setup();
    s.tracker.begin('local-session', { analytics: context }, false);
    s.send('assistant', 'assistant', { isStreaming: true });
    const final: Record<string, unknown> = { isStreaming: false, isFinal: true };
    s.tracker.update('local-session', 'assistant', final);
    expect(final.usageAnalytics).toMatchObject({ turnId: context.turnId, localSessionId: 'local-session', ownerKey: 'owner-a' });
  });

  test('duplicate submission does not replace an active turn; timeout is not success', () => {
    const s = setup();
    s.tracker.begin('local-session', { analytics: context }, false);
    expect(s.tracker.begin('local-session', {}, false)).toBe(false);
    s.send('timeout', 'assistant', { isTimeout: true });
    s.tracker.end('local-session', UsageOutcome.Completed);
    expect(s.events().at(-1)).toMatchObject({
      turnId: context.turnId,
      outcome: UsageOutcome.Timeout,
      hadResponse: false,
    });
  });

  test('records permission dwell, a deny decision and cancellation without raw question content', () => {
    const s = setup();
    s.tracker.begin('local-session', {}, false);
    const request = {
      requestId: 'raw-request',
      toolName: 'private tool',
      toolInput: { text: 'private question' },
    };
    s.tracker.permission('local-session', request);
    s.tracker.permission('local-session', request);
    s.advance(1200);
    s.tracker.permissionResolved('local-session', request.requestId, 'deny');
    s.tracker.permissionResolved('local-session', request.requestId);
    s.tracker.permissionResolved('local-session', request.requestId);
    s.tracker.end('local-session', UsageOutcome.Cancelled);
    expect(s.events().filter(event => event.stage === UsageStage.Permission)).toHaveLength(2);
    expect(s.events().find(event => event.stage === UsageStage.PermissionDecision)).toMatchObject({
      outcome: UsageOutcome.Denied,
      durationMs: 1200,
    });
    expect(s.events().at(-1).outcome).toBe(UsageOutcome.Cancelled);
  });

  test.each([null, 'owner-b'])('drops in-flight attribution when owner changes to %s', owner => {
    const s = setup();
    s.tracker.begin('local-session', {}, false);
    const count = s.report.mock.calls.length;
    s.setOwner(owner);
    s.tracker.end('local-session', UsageOutcome.Completed);
    expect(s.report).toHaveBeenCalledTimes(count);
    expect(s.tracker.context('local-session')).toBeUndefined();
  });

  test('disabled analytics does not annotate messages or start tracking', () => {
    const s = setup();
    s.setOwner(null);
    expect(s.tracker.begin('local-session', {}, false)).toBe(false);
    const message = s.send('user', 'user');
    expect(message.metadata).toEqual({});
    expect(s.report).not.toHaveBeenCalled();
  });
});
