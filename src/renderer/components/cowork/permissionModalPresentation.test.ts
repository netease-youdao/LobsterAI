import { describe, expect, test } from 'vitest';

import {
  DSH_AGENT_RULES_TOOL,
  DshAgentRulesAction,
  DshApprovalPermissionAction,
  DshPermissionPreset,
} from '../../../shared/dshEngine/hostConstants';
import {
  buildPermissionModalPresentation,
  buildSwitchFullAccessAction,
  confirmFullAccessPreset,
} from './permissionModalPresentation';

const identityT = (key: string): string => key;

describe('buildPermissionModalPresentation', () => {
  test('renders plain-language git-push confirmation from raw DSH approval payload without JSON noise', () => {
    const presentation = buildPermissionModalPresentation(
      'bash',
      {
        toolName: 'bash',
        callId: 'call_00_ET_oEUmOIH6SzDszgsuOn6b0933',
        reason:
          'Potentially dangerous command requires confirmation (git-push): cd /Users/wangning/lobsterai/project010/fisherdaddy && git push origin main 2>&1 | tail -5',
      },
      identityT,
    );

    expect(presentation.title).toBe('coworkApprovalTitleGitPush');
    expect(presentation.summary).toBe('coworkApprovalSummaryGitPush');
    expect(presentation.targetLabel).toBe('coworkApprovalTargetDir');
    expect(presentation.targetValue).toBe('/Users/wangning/lobsterai/project010/fisherdaddy');
    expect(presentation.command).toBe(
      'cd /Users/wangning/lobsterai/project010/fisherdaddy && git push origin main 2>&1 | tail -5',
    );
    expect(presentation.dangerLevel).toBe('caution');
    expect(presentation.dangerReasonText).toBe('dangerReasonGitPush');
    expect(presentation.approvalScopeKey).toBe('shell:git-push');
    expect(presentation.canAllowForSession).toBe(true);
    expect(presentation.canSwitchFullAccess).toBe(true);
    expect(presentation.technicalDetails).toBe('');
  });

  test('marks destructive commands non-session-rememberable while keeping full-access option', () => {
    const presentation = buildPermissionModalPresentation(
      'bash',
      {
        command: 'rm -rf /tmp/demo',
        description: 'Clean temporary output directory',
        dangerLevel: 'destructive',
        dangerReason: 'recursive-delete',
        permissionPreset: DshPermissionPreset.WorkspaceWrite,
      },
      identityT,
    );

    expect(presentation.title).toBe('coworkApprovalTitleRecursiveDelete');
    expect(presentation.modelNote).toBe('Clean temporary output directory');
    expect(presentation.dangerLevel).toBe('destructive');
    expect(presentation.dangerReasonText).toBe('dangerReasonRecursiveDelete');
    expect(presentation.canAllowForSession).toBe(false);
    expect(presentation.canSwitchFullAccess).toBe(true);
  });

  test('presents sandbox escalations clearly with model justification', () => {
    const presentation = buildPermissionModalPresentation(
      'bash',
      {
        command: 'git status',
        workdir: '/Users/alice/other-repo',
        sandboxPermissions: 'danger-full-access',
        justification: '需要检查工作区外的仓库状态',
      },
      identityT,
    );

    expect(presentation.title).toBe('coworkApprovalTitleSandboxEscalation');
    expect(presentation.summary).toBe('coworkApprovalSummarySandboxEscalation');
    expect(presentation.modelNote).toBe('需要检查工作区外的仓库状态');
    expect(presentation.targetValue).toBe('/Users/alice/other-repo');
    expect(presentation.canAllowForSession).toBe(false);
    expect(presentation.canSwitchFullAccess).toBe(true);
  });

  test('presents file write approvals with target file path', () => {
    const presentation = buildPermissionModalPresentation(
      'write',
      {
        file_path: '/Users/alice/project/README.md',
      },
      identityT,
    );

    expect(presentation.title).toBe('coworkApprovalTitleFileWrite');
    expect(presentation.targetLabel).toBe('coworkApprovalTargetFile');
    expect(presentation.targetValue).toBe('/Users/alice/project/README.md');
    expect(presentation.canAllowForSession).toBe(true);
  });

  test('presents lobster_agent_rules approvals with dedicated copy, rules preview, and no full-access switch', () => {
    const presentation = buildPermissionModalPresentation(
      DSH_AGENT_RULES_TOOL,
      {
        action: DshAgentRulesAction.Save,
        description: '整理团队周报',
        rules: '- 先给核心结论\n- 再列进展与待办',
        permissionPreset: DshPermissionPreset.WorkspaceWrite,
      },
      identityT,
    );

    expect(presentation.title).toBe('coworkApprovalTitleAgentRules');
    expect(presentation.summary).toBe('coworkApprovalSummaryAgentRules');
    expect(presentation.modelNote).toBe('整理团队周报\n\n- 先给核心结论\n- 再列进展与待办');
    expect(presentation.approvalScopeKey).toBe(`tool:${DSH_AGENT_RULES_TOOL}`);
    expect(presentation.canAllowForSession).toBe(true);
    expect(presentation.canSwitchFullAccess).toBe(false);
  });

  test('buildSwitchFullAccessAction scopes to active sessionId instead of setting global=true', () => {
    const action = buildSwitchFullAccessAction('session-a', { command: 'rm -rf /tmp/x' });
    expect(action.eventDetail).toEqual({
      preset: DshPermissionPreset.FullAccess,
      sessionId: 'session-a',
    });
    expect(action.eventDetail.defaultPreset).toBeUndefined();
    expect(action.response).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'rm -rf /tmp/x' },
      updatedPermissions: [
        {
          type: DshApprovalPermissionAction.SetPermissionPreset,
          preset: DshPermissionPreset.FullAccess,
          sessionId: 'session-a',
        },
      ],
    });
  });

  test('buildSwitchFullAccessAction falls back to global only when sessionId is missing', () => {
    const action = buildSwitchFullAccessAction('', { command: 'rm foo.txt' });
    expect(action.eventDetail).toEqual({
      preset: DshPermissionPreset.FullAccess,
      defaultPreset: DshPermissionPreset.FullAccess,
    });
    expect(action.response).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'rm foo.txt' },
      updatedPermissions: [
        {
          type: DshApprovalPermissionAction.SetPermissionPreset,
          preset: DshPermissionPreset.FullAccess,
          global: true,
        },
      ],
    });
  });
});

test('only the winning desktop decision with an applied full-access preset produces a change event', async () => {
  const action = buildSwitchFullAccessAction('session-a', {});
  const actual = { ok: true, preset: DshPermissionPreset.FullAccess, defaultPreset: DshPermissionPreset.WorkspaceWrite };
  expect(await confirmFullAccessPreset(action, async () => false, () => { throw new Error('loser must not read'); })).toBeNull();
  expect(await confirmFullAccessPreset(action, async () => true, async () => ({ ...actual, preset: DshPermissionPreset.WorkspaceWrite }))).toBeNull();
  expect(await confirmFullAccessPreset(action, async () => true, async () => actual))
    .toEqual({ preset: actual.preset, defaultPreset: actual.defaultPreset, sessionId: 'session-a' });
});
