import { describe, expect, test } from 'vitest';

import type { ApprovalState } from '../../../../shared/cowork/approval';
import {
  ASK_USER_QUESTION_TOOL_NAME,
  SESSION_AGNOSTIC_PERMISSION_SESSION_ID,
} from '../../../../shared/cowork/constants';
import { OpenClawQuestion } from '../../../../shared/cowork/openclawQuestion';
import type { CoworkPermissionRequest } from '../../../types/cowork';
import {
  allowsOnlyPersistentDecision,
  getSessionApprovalDockRequests,
  isApprovalDockRequest,
  isInlineDockedPermission,
  resolveApprovalDecisionLock,
} from './approvalDockModel';

const identityT = (key: string): string => key;

const makeApproval = (overrides: Partial<CoworkPermissionRequest> = {}): CoworkPermissionRequest => ({
  sessionId: 'session-1',
  requestId: 'dsh-approval-1',
  toolName: 'bash',
  toolInput: { command: 'rm -rf /tmp/demo' },
  ...overrides,
});

describe('approvalDockModel routing', () => {
  test('routes all session-scoped tool approvals (including destructive) to ApprovalDock', () => {
    expect(isApprovalDockRequest(makeApproval({ toolInput: { command: 'rm -rf /tmp/demo' } }))).toBe(true);
    expect(isApprovalDockRequest(makeApproval({ toolInput: { command: 'git push origin main' } }))).toBe(true);
    expect(isApprovalDockRequest(makeApproval({ toolName: 'write', toolInput: { file_path: 'README.md' } }))).toBe(true);
    expect(isInlineDockedPermission(makeApproval())).toBe(true);
  });

  test('keeps session-agnostic requests out of ApprovalDock so the global modal surfaces them', () => {
    const agnostic = makeApproval({ sessionId: SESSION_AGNOSTIC_PERMISSION_SESSION_ID });
    expect(isApprovalDockRequest(agnostic)).toBe(false);
    expect(isInlineDockedPermission(agnostic)).toBe(false);
  });

  test('excludes question tools from ApprovalDock while routing secret questions to modal fallback', () => {
    const normalQuestion: CoworkPermissionRequest = {
      sessionId: 'session-1',
      requestId: 'q1',
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      toolInput: { questions: [{ question: 'Proceed?', options: [{ label: 'Yes' }] }] },
    };
    const secretQuestion: CoworkPermissionRequest = {
      sessionId: 'session-1',
      requestId: 'q2',
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      toolInput: { questions: [{ question: 'API key?', isSecret: true, options: [] }] },
    };
    const nativeQuestion: CoworkPermissionRequest = {
      sessionId: 'session-1',
      requestId: 'q3',
      toolName: OpenClawQuestion.ToolName,
      toolInput: {},
    };

    expect(isApprovalDockRequest(normalQuestion)).toBe(false);
    expect(isInlineDockedPermission(normalQuestion)).toBe(true);

    expect(isApprovalDockRequest(secretQuestion)).toBe(false);
    expect(isInlineDockedPermission(secretQuestion)).toBe(false);

    expect(isApprovalDockRequest(nativeQuestion)).toBe(false);
  });

  test('filters session approval requests strictly by sessionId', () => {
    const s1 = makeApproval({ sessionId: 's1', requestId: 'a1' });
    const s2 = makeApproval({ sessionId: 's2', requestId: 'a2' });
    const agnostic = makeApproval({ sessionId: SESSION_AGNOSTIC_PERMISSION_SESSION_ID, requestId: 'a3' });
    const question: CoworkPermissionRequest = {
      sessionId: 's1',
      requestId: 'q1',
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      toolInput: { questions: [{ question: 'Pick', options: [{ label: 'A' }] }] },
    };

    expect(getSessionApprovalDockRequests([s1, s2, agnostic, question], 's1')).toEqual([s1]);
    expect(getSessionApprovalDockRequests([s1, s2, agnostic, question], '')).toEqual([]);
  });
});

describe('resolveApprovalDecisionLock', () => {
  const baseApproval: ApprovalState = {
    requestId: 'legacy-1',
    sessionId: 's1',
    runId: 'r1',
    approvalVersion: '2',
    operationDigest: 'digest',
    title: 'Confirm',
    summary: 'Confirm command',
    expiresAt: '2020-01-01T00:00:00.000Z',
    status: 'pending',
    remoteAllowed: true,
    requiresLocalAction: false,
    resolvedAt: null,
    resolution: { phase: 'idle', source: null, confirmedDecision: null, confirmedAt: null },
  };

  test('ignores remote expiresAt for native DSH approvals so desktop remains actionable', () => {
    const dsh = makeApproval({
      requestId: 'dsh-approval-99',
      approval: { ...baseApproval, requestId: 'dsh-approval-99' },
    });
    expect(resolveApprovalDecisionLock(dsh, false, identityT)).toEqual({
      expiresAt: null,
      decisionDisabled: false,
      phaseMessage: undefined,
    });
  });

  test('locks legacy expired approvals and submitting/unknown remote phases', () => {
    const legacy = makeApproval({ requestId: 'legacy-1', approval: baseApproval });
    expect(resolveApprovalDecisionLock(legacy, true, identityT)).toEqual({
      expiresAt: '2020-01-01T00:00:00.000Z',
      decisionDisabled: true,
      phaseMessage: 'coworkApprovalExpired',
    });

    const submitting = makeApproval({
      requestId: 'dsh-approval-2',
      approval: {
        ...baseApproval,
        requestId: 'dsh-approval-2',
        resolution: { phase: 'submitting', source: 'mobile', confirmedDecision: null, confirmedAt: null },
      },
    });
    expect(resolveApprovalDecisionLock(submitting, false, identityT)).toEqual({
      expiresAt: null,
      decisionDisabled: true,
      phaseMessage: 'coworkApprovalSubmitting',
    });

    const unknown = makeApproval({ requestId: 'dsh-approval-3', submissionState: 'unknown' });
    expect(resolveApprovalDecisionLock(unknown, false, identityT)).toEqual({
      expiresAt: null,
      decisionDisabled: true,
      phaseMessage: 'coworkApprovalUnknown',
    });
  });

  test('detects legacy plugins that only permit allow-always', () => {
    expect(allowsOnlyPersistentDecision({ allowedDecisions: ['allow-always', 'deny'] })).toBe(true);
    expect(allowsOnlyPersistentDecision({ allowedDecisions: ['allow-once', 'allow-always'] })).toBe(false);
    expect(allowsOnlyPersistentDecision({})).toBe(false);
  });
});
