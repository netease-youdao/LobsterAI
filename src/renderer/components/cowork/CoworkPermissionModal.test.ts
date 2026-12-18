import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';

import type { ApprovalState } from '../../../shared/cowork/approval';
import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import type { CoworkPermissionRequest } from '../../types/cowork';
import CoworkPermissionModal from './CoworkPermissionModal';

vi.mock('../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));

function render(phase: ApprovalState['resolution']['phase'], submissionState?: 'submitting' | 'unknown') {
  const permission: CoworkPermissionRequest = { requestId: 'a', sessionId: 's', toolName: 'Bash', toolInput: { command: 'rm -- draft.md' },
    submissionState, approval: { requestId: 'a', sessionId: 's', runId: 'r', approvalVersion: '2', operationDigest: 'digest',
      title: 'Delete draft?', summary: 'Delete draft.md', expiresAt: '2099-01-01T00:00:00Z', status: 'pending',
      remoteAllowed: phase === 'idle', requiresLocalAction: false, resolvedAt: null,
      resolution: { phase, source: null, confirmedDecision: null, confirmedAt: null } } };
  return renderToStaticMarkup(React.createElement(CoworkPermissionModal, {
    permission, onRespond: vi.fn(), onMinimize: vi.fn(),
  }));
}

test('permission decisions are locked while another end submits', () => {
  const html = render('submitting');
  expect(html.match(/disabled=""/gu)).toHaveLength(3);
  expect(html).toContain('coworkApprovalSubmitting');
});

test('unknown results remain locked and show reconciliation instead of asking for another decision', () => {
  const html = render('unknown');
  expect(html.match(/disabled=""/gu)).toHaveLength(3);
  expect(html).toContain('coworkApprovalUnknown');
});

test('the immediate local submission overlay prevents a second decision before its first state event', () => {
  const html = render('idle', 'submitting');
  expect(html.match(/disabled=""/gu)).toHaveLength(3);
});

test('an idle desktop approval offers a labeled defer action, single deny action, and never embeds full-access switching', () => {
  const html = render('idle');
  expect(html).not.toContain('disabled=""');
  expect(html).toContain('>coworkPermissionMinimize</button>');
  expect(html).toContain('>coworkDeny</button>');
  expect(html).not.toContain('coworkPermissionCancel');
  expect(html).not.toContain('coworkApprovalSwitchFullAccess');
  expect(html).not.toContain('<pre');
  expect(html).toContain('coworkApprovalAllowOnce');
  expect(html).toContain('coworkApprovalBadgeCaution');
  expect(html).toContain('coworkApprovalRiskFileDelete');
});

test('a two-option question still offers cancellation separately from the provided answers', () => {
  const html = renderToStaticMarkup(React.createElement(CoworkPermissionModal, {
    permission: { requestId: 'question', sessionId: 's', toolName: ASK_USER_QUESTION_TOOL_NAME,
      toolInput: { questions: [{ question: 'Continue?', options: [{ label: 'Continue' }, { label: 'Stop' }] }] } },
    onRespond: vi.fn(), onMinimize: vi.fn(),
  }));
  expect(html).toContain('aria-label="coworkPermissionCancel"');
  expect(html).toContain('aria-label="coworkPermissionMinimize"');
  expect(html).toContain('>Stop</button>');
  expect(html).toContain('>Continue</button>');
});

test('a legacy local plugin that only offers permanent permission is never mislabeled allow once', () => {
  const html = renderToStaticMarkup(React.createElement(CoworkPermissionModal, {
    permission: { requestId: 'local', sessionId: 's', toolName: 'PluginApproval',
      toolInput: { allowedDecisions: ['allow-always', 'deny'] } },
    onRespond: vi.fn(),
  }));
  expect(html).toContain('coworkApproveAlways');
  expect(html).not.toContain('coworkApprovalAllowOnce');
});

test('a DSH approval whose remote window expired still renders actionable desktop buttons', () => {
  const baseApproval: ApprovalState = {
    requestId: 'dsh-approval-past-remote-window',
    sessionId: 's',
    runId: 'r',
    approvalVersion: '2',
    operationDigest: 'digest',
    title: '需要确认操作',
    summary: '请在电脑查看完整操作并处理。',
    expiresAt: '2020-01-01T00:00:00.000Z',
    status: 'pending',
    remoteAllowed: false,
    requiresLocalAction: true,
    resolvedAt: null,
    resolution: { phase: 'idle', source: null, confirmedDecision: null, confirmedAt: null },
  };
  const dshHtml = renderToStaticMarkup(React.createElement(CoworkPermissionModal, {
    permission: {
      requestId: baseApproval.requestId,
      sessionId: 's',
      toolName: 'bash',
      toolInput: { command: 'rm -- draft.md' },
      approval: baseApproval,
    },
    onRespond: vi.fn(),
  }));
  expect(dshHtml).not.toContain('disabled=""');
  expect(dshHtml).not.toContain('coworkApprovalExpired');
  expect(dshHtml).toContain('coworkApprovalAllowOnce');

  const legacyHtml = renderToStaticMarkup(React.createElement(CoworkPermissionModal, {
    permission: {
      requestId: 'legacy-past-deadline',
      sessionId: 's',
      toolName: 'Bash',
      toolInput: { command: 'rm -- draft.md' },
      approval: { ...baseApproval, requestId: 'legacy-past-deadline' },
    },
    onRespond: vi.fn(),
  }));
  expect(legacyHtml).toContain('disabled=""');
  expect(legacyHtml).toContain('coworkApprovalExpired');
});
