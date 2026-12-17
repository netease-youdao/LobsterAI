import { describe, expect, test, vi } from 'vitest';

import type { DshTypertClient } from '../dsh/dshTypertClient';
import {
  DshPlanCommandLine,
  executeDshPlanCommand,
  extractPlanFromProjections,
  syncPlanModeBeforePrompt,
} from './dshPlanMode';

describe('dshPlanMode', () => {
  test('extracts plan projection safely with inactive fallback', () => {
    expect(extractPlanFromProjections(null)).toEqual({ active: false, pending: false });
    expect(extractPlanFromProjections({ values: { plan: { active: true, pending: false } } })).toEqual({
      active: true,
      pending: false,
    });
    expect(extractPlanFromProjections({ values: { plan: { active: false, pending: true } } })).toEqual({
      active: false,
      pending: true,
    });
  });

  test('executes /plan and /plan off via commands/execute', async () => {
    const executeCommand = vi.fn(async () => ({
      commandId: 'cmd-1',
      result: { kind: 'success' as const, text: 'Plan mode on.' },
    }));
    const client = { executeCommand } as unknown as DshTypertClient;
    const result = await executeDshPlanCommand({
      client,
      dshSessionId: 'dsh-1',
      active: true,
      safeGetSessionProjections: async () => ({ values: { plan: { active: true, pending: false } } }),
    });
    expect(executeCommand).toHaveBeenCalledWith({
      agentId: 'dsh-1',
      line: DshPlanCommandLine.Enter,
      submittedAttachments: [],
    });
    expect(result).toEqual({
      plan: { active: true, pending: false },
      outcomeText: 'Plan mode on.',
    });
  });

  test('skips /plan call when effective plan mode already matches desired state', async () => {
    const executeCommand = vi.fn();
    const client = { executeCommand } as unknown as DshTypertClient;
    const state = await syncPlanModeBeforePrompt({
      client,
      dshSessionId: 'dsh-1',
      desiredActive: true,
      knownPlan: { active: false, pending: true },
      safeGetSessionProjections: vi.fn(),
    });
    expect(executeCommand).not.toHaveBeenCalled();
    expect(state).toEqual({ active: false, pending: true });
  });

  test('enters /plan before prompt when currently inactive', async () => {
    const executeCommand = vi.fn(async () => ({
      commandId: 'cmd-2',
      result: { kind: 'success' as const, text: 'Plan mode on.' },
    }));
    const onPlanUpdated = vi.fn();
    const client = { executeCommand } as unknown as DshTypertClient;
    const state = await syncPlanModeBeforePrompt({
      client,
      dshSessionId: 'dsh-1',
      desiredActive: true,
      knownPlan: { active: false, pending: false },
      safeGetSessionProjections: async () => ({ values: { plan: { active: true, pending: false } } }),
      onPlanUpdated,
    });
    expect(executeCommand).toHaveBeenCalledWith({
      agentId: 'dsh-1',
      line: '/plan',
      submittedAttachments: [],
    });
    expect(onPlanUpdated).toHaveBeenCalledWith({ active: true, pending: false });
    expect(state).toEqual({ active: true, pending: false });
  });
});
