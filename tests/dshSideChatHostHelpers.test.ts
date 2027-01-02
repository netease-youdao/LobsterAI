import * as path from 'path';
import { pathToFileURL } from 'url';
import { describe, expect, test } from 'vitest';

import { DshPermissionPreset, DshScheduleTool } from '../src/shared/dshEngine/hostConstants';

const OPS_RPC_HELPERS_URL = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/ops-rpc-helpers.mjs'),
).href;
const PERSONA_HELPERS_URL = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/persona-helpers.mjs'),
).href;
const TOOL_DISCLOSURE_HELPERS_URL = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/tool-disclosure-helpers.mjs'),
).href;

describe('DSH host bundle side-chat helpers', () => {
  test('mergeBoundSessionContext preserves and updates sideChat boolean', async () => {
    const { mergeBoundSessionContext } = await import(OPS_RPC_HELPERS_URL);

    const enabled = mergeBoundSessionContext({}, { sideChat: true, agentId: 'main' });
    expect(enabled.context.sideChat).toBe(true);

    const preserved = mergeBoundSessionContext(enabled.context, { workspaceDir: '/tmp/work' });
    expect(preserved.context.sideChat).toBe(true);

    const promoted = mergeBoundSessionContext(preserved.context, { sideChat: false });
    expect(promoted.context.sideChat).toBe(false);
  });

  test('SIDE_CHAT_RUNTIME_CONTEXT_PROMPT instructs soft-read-only isolation', async () => {
    const { SIDE_CHAT_RUNTIME_CONTEXT_PROMPT } = await import(PERSONA_HELPERS_URL);

    expect(SIDE_CHAT_RUNTIME_CONTEXT_PROMPT).toContain('side conversation');
    expect(SIDE_CHAT_RUNTIME_CONTEXT_PROMPT).toContain('reference context');
    expect(SIDE_CHAT_RUNTIME_CONTEXT_PROMPT).toContain('Sub-agents');
    expect(SIDE_CHAT_RUNTIME_CONTEXT_PROMPT).toContain('non-mutating');
  });

  test('limits follow-up instructions to directly bound local task chats with write access', async () => {
    const { scheduleFollowUpInstruction } = await import(
      pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/host-tools-helpers.mjs')).href
    );
    const binding = { scheduleFollowUpId: 'daily', coworkSessionId: 'run' };
    const instruction = scheduleFollowUpInstruction(binding);
    expect(instruction).toContain('"daily"');
    expect(instruction).toContain('lobster_memory_save');
    expect(instruction).toContain('lobster_agent_rules');
    expect(scheduleFollowUpInstruction(undefined)).toBe('');
    for (const patch of [
      { sideChat: true }, { remoteRequestId: 'remote' }, { remoteAllowedAgentIds: [] },
      { externalTurnActive: true }, { permissionPreset: DshPermissionPreset.ReadOnly },
      { imDeliveryInstruction: 'send' }, { coworkSessionId: null }, { scheduleFollowUpId: null },
      { scheduleFollowUpId: ' ' }, { scheduleFollowUpId: '</system-reminder>' },
    ]) {
      expect(scheduleFollowUpInstruction({ ...binding, ...patch })).toBe('');
    }
  });

  test('every schedule tool is recognized for delegation and blocked in a side conversation', async () => {
    const { isScheduleTool, SCHEDULE_TOOL_NAMES } = await import(
      pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/host-tools-helpers.mjs')).href
    );
    const { evaluateSideChatToolGuard, resolveCapabilityForToolName } = await import(TOOL_DISCLOSURE_HELPERS_URL);
    expect(SCHEDULE_TOOL_NAMES).toEqual(DshScheduleTool);
    for (const name of Object.values(DshScheduleTool)) {
      expect(isScheduleTool(name)).toBe(true);
      expect(resolveCapabilityForToolName(name)).toBeNull();
      expect(evaluateSideChatToolGuard(name, true)?.info.code).toBe('SIDE_CHAT_TOOL_BLOCKED');
      expect(evaluateSideChatToolGuard(name, false)).toBeUndefined();
    }
    expect(isScheduleTool('lobster_schedule')).toBe(false);
    expect(isScheduleTool('mcp__example__schedule_list')).toBe(false);
  });

  test('evaluateSideChatToolGuard blocks subagent, delegation, and schedule tools only in side chats', async () => {
    const { evaluateSideChatToolGuard, SIDE_CHAT_BLOCKED_TOOL_NAMES } = await import(
      TOOL_DISCLOSURE_HELPERS_URL
    );

    for (const toolName of SIDE_CHAT_BLOCKED_TOOL_NAMES) {
      expect(evaluateSideChatToolGuard(toolName, false)).toBeUndefined();
      const decision = evaluateSideChatToolGuard(toolName, true);
      expect(decision).toBeDefined();
      expect(decision?.info.code).toBe('SIDE_CHAT_TOOL_BLOCKED');
    }

    expect(evaluateSideChatToolGuard('read_file', true)).toBeUndefined();
    expect(evaluateSideChatToolGuard('grep', true)).toBeUndefined();
    expect(evaluateSideChatToolGuard('bash', true)).toBeUndefined();
  });
});
