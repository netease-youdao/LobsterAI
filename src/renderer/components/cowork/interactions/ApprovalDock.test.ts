import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';

import {
  ASK_USER_QUESTION_TOOL_NAME,
  SESSION_AGNOSTIC_PERMISSION_SESSION_ID,
} from '../../../../shared/cowork/constants';
import type { CoworkPermissionRequest } from '../../../types/cowork';
import ApprovalCard from './ApprovalCard';
import ApprovalDock from './ApprovalDock';
import { ApprovalCardVariant } from './approvalDockModel';

vi.mock('../../../services/i18n', () => ({ i18nService: { t: (key: string) => key } }));

const makeApproval = (overrides: Partial<CoworkPermissionRequest> = {}): CoworkPermissionRequest => ({
  sessionId: 's',
  requestId: 'dsh-approval-1',
  toolName: 'bash',
  toolInput: {
    command: 'rm -rf /Users/alice/project/.tmp-codown && echo cleaned; cd /Users/alice/repo && svn status',
    description: 'Clean temp downloads and confirm clean status',
  },
  ...overrides,
});

describe('ApprovalCard', () => {
  test('renders destructive compound commands with inline highlight, red danger CTA, no pre double-box, and no full-access switch', () => {
    const html = renderToStaticMarkup(createElement(ApprovalCard, {
      permission: makeApproval(),
      variant: ApprovalCardVariant.Dock,
      onRespond: vi.fn(),
    }));

    expect(html).toContain('coworkApprovalBadgeDestructive');
    expect(html).toContain('coworkApprovalTitleScriptWithDanger');
    expect(html).toContain('coworkApprovalRiskRecursiveDelete');
    expect(html).toContain('<mark');
    expect(html).toContain('rm -rf /Users/alice/project/.tmp-codown</mark>');
    expect(html).toContain('bg-red-600');
    expect(html).toContain('coworkDeny');
    expect(html).toContain('coworkApprovalAllowOnce');
    expect(html).toContain('coworkApprovalDockCollapse');
    // Must never embed full-access preset switches, session-wide allow, or <pre> double-boxes.
    expect(html).not.toContain('coworkApprovalSwitchFullAccess');
    expect(html).not.toContain('coworkApprovalAllowSession');
    expect(html).not.toContain('<pre');
  });

  test('renders caution commands with scoped session-allow action and primary action button', () => {
    const html = renderToStaticMarkup(createElement(ApprovalCard, {
      permission: makeApproval({
        requestId: 'dsh-approval-2',
        toolInput: { command: 'git push origin main' },
      }),
      variant: ApprovalCardVariant.Dock,
      onRespond: vi.fn(),
    }));

    expect(html).toContain('coworkApprovalBadgeCaution');
    expect(html).toContain('coworkApprovalAllowSessionGitPush');
    expect(html).toContain('coworkApprovalAllowOnce');
    expect(html).toContain('bg-action');
    expect(html).not.toContain('bg-red-600');
    expect(html).not.toContain('coworkApprovalSwitchFullAccess');
  });

  test('renders a compact collapsed dock row with friendly title and queue count', () => {
    const html = renderToStaticMarkup(createElement(ApprovalCard, {
      permission: makeApproval(),
      variant: ApprovalCardVariant.Dock,
      queueCount: 3,
      defaultCollapsed: true,
      onRespond: vi.fn(),
    }));

    expect(html).toContain('coworkApprovalDockExpand');
    expect(html).toContain('coworkApprovalTitleScriptWithDanger');
    expect(html).toContain('coworkApprovalDockQueue');
    expect(html).not.toContain('coworkApprovalAllowOnce');
  });
});

describe('ApprovalDock', () => {
  test('renders only approvals for the active session and reports queue counts', () => {
    const otherSession = makeApproval({ sessionId: 'other', requestId: 'a-other' });
    const agnostic = makeApproval({ sessionId: SESSION_AGNOSTIC_PERMISSION_SESSION_ID, requestId: 'a-global' });
    const question: CoworkPermissionRequest = {
      sessionId: 's',
      requestId: 'q1',
      toolName: ASK_USER_QUESTION_TOOL_NAME,
      toolInput: { questions: [{ question: 'Pick?', options: [{ label: 'A' }] }] },
    };

    expect(renderToStaticMarkup(createElement(ApprovalDock, {
      sessionId: 's',
      permissions: [otherSession, agnostic, question],
    }))).toBe('');

    const first = makeApproval({ requestId: 'a1' });
    const second = makeApproval({ requestId: 'a2', toolInput: { command: 'git push origin main' } });
    const html = renderToStaticMarkup(createElement(ApprovalDock, {
      sessionId: 's',
      permissions: [otherSession, first, second, question],
    }));

    expect(html).toContain('coworkApprovalTitleScriptWithDanger');
    expect(html).toContain('coworkApprovalDockQueue');
  });
});
