import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { describe, expect, test, vi } from 'vitest';

import { DshSessionOrigin } from '../src/main/libs/agentEngine/dshExternalEventTranslator';
import { AgentId } from '../src/shared/agent/constants';
import { DshPermissionPreset, DshScheduleTool, LobsterScheduleAction } from '../src/shared/dshEngine/hostConstants';

const HELPERS_URL = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/ops-rpc-helpers.mjs'),
).href;
const MODEL_BRIDGE_HELPERS_URL = pathToFileURL(
  path.resolve('dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs'),
).href;

type OpsRpcHelpers = {
  VALID_PERMISSION_PRESETS: Set<string>;
  syncBoundSessionTitle: (
    titles: { get: () => { title: string; source: { kind: string } } | undefined; rename: (session: object, title: string) => void },
    session: object | undefined,
    binding?: { channelTitle?: string; desktopTitle: string },
  ) => void;
  deriveExternalTurnTraceId: (dshSessionId: string, seq: number) => string | undefined;
  externalTurnInput: (data: unknown) => { rpcId: string; text: string } | undefined;
  extractExternalUserMessageText: (content: unknown) => string;
  mergeBoundSessionContext: (
    prev: Record<string, unknown>,
    payload: Record<string, unknown>,
    validPermissionPresets?: Set<string>,
  ) => {
    nextPreset: string | undefined;
    context: Record<string, unknown>;
  };
  resolveFallbackAgentContextForExternalSession: (
    state: Record<string, unknown>,
    cwd?: string,
    platform?: NodeJS.Platform,
    header?: { origin: string; parentSession?: string; isSeeded: boolean },
  ) => Record<string, unknown>;
};

type ModelBridgeHelpers = {
  resolveRequestTurnTraceId: (
    request: { purpose?: unknown } | undefined,
    bound: Record<string, unknown> | undefined,
  ) => string | undefined;
  applyLobsterRequestHeaders: (params: {
    request?: { purpose?: unknown };
    headers: Headers;
    instanceId?: unknown;
    sessionId?: unknown;
    bound?: Record<string, unknown>;
    buildTraceParent: (traceId: string) => string;
  }) => void;
};

let cachedHelpers: OpsRpcHelpers | null = null;
async function loadHelpers(): Promise<OpsRpcHelpers> {
  if (!cachedHelpers) {
    cachedHelpers = (await import(HELPERS_URL)) as OpsRpcHelpers;
  }
  return cachedHelpers;
}

describe('bound session titles', () => {
  test('pins the desktop title before DSH derives a fallback from the bridged prompt', async () => {
    const { syncBoundSessionTitle } = await loadHelpers();
    const rename = vi.fn();
    const session = {};
    syncBoundSessionTitle({ get: () => undefined, rename }, session, { desktopTitle: '旧对话为何会报这个错误' });
    expect(rename).toHaveBeenCalledWith(session, '旧对话为何会报这个错误');
  });

  test('pins new and automatic titles while preserving local and native user renames', async () => {
    const { syncBoundSessionTitle } = await loadHelpers();
    const session = {};
    const channelTitle = '[飞书] ou_sender';
    const rename = vi.fn();
    const bind = (desktopTitle: string, current?: { title: string; source: { kind: string } }) => {
      syncBoundSessionTitle({ get: () => current, rename }, session, { desktopTitle, channelTitle });
    };
    bind(channelTitle);
    bind('你好a', { title: '你好a', source: { kind: 'fallback' } });
    bind('Greeting', { title: 'Greeting', source: { kind: 'provider' } });
    bind('My contact', { title: 'Greeting', source: { kind: 'fallback' } });
    bind(channelTitle, { title: 'My contact', source: { kind: 'user' } });
    expect(rename.mock.calls).toEqual([
      [session, channelTitle], [session, channelTitle], [session, channelTitle], [session, 'My contact'],
    ]);
  });
});

describe('ops-rpc-helpers mergeBoundSessionContext', () => {
  test('only a full owner binding replaces inferred permissions and capabilities', async () => {
    const { mergeBoundSessionContext: bind } = await loadHelpers();
    const fallback = {
      externalDefaultFallback: true, agentId: 'main', customSystemPrompt: 'fallback',
      memoryEnabled: false, permissionPreset: 'read-only', permissionPresetExplicit: true,
      unlockedCapabilities: ['browser'], allowedSkillIds: [],
    };
    const partial = bind(fallback, { coworkSessionId: 'task' }).context;
    expect(partial).toEqual(expect.objectContaining(fallback));
    const bound = bind(partial, {
      coworkSessionId: 'task', agentId: 'research', permissionPreset: 'workspace-write', allowedSkillIds: ['notes'],
    }).context;
    expect(bound).toEqual({
      coworkSessionId: 'task', agentId: 'research', permissionPreset: 'workspace-write',
      permissionPresetExplicit: false, allowedSkillIds: ['notes'],
    });
  });
  test('retains the todo restriction on a partial binding and removes it on the next ordinary turn', async () => {
    const { mergeBoundSessionContext } = await loadHelpers();
    const edit = mergeBoundSessionContext({}, { skipTodoUpdates: true });
    const update = mergeBoundSessionContext(edit.context, { workspaceDir: '/tmp/deck' });
    expect(update.context.skipTodoUpdates).toBe(true);
    const next = mergeBoundSessionContext(update.context, { skipTodoUpdates: false });
    expect(next.context.skipTodoUpdates).toBe(false);
  });

  test('clears previous turn Plan Mode customSystemPrompt when explicit empty string or null is bound', async () => {
    const { mergeBoundSessionContext } = await loadHelpers();

    const turn1 = mergeBoundSessionContext(
      {},
      {
        agentId: 'main',
        coworkSessionId: 'cw-1',
        customSystemPrompt: '# Plan Mode\nDo not write files.',
        permissionPreset: 'workspace-write',
      },
    );
    expect(turn1.context.customSystemPrompt).toBe('# Plan Mode\nDo not write files.');
    expect(turn1.nextPreset).toBe('workspace-write');

    // Turn 2: Confirm & Execute turns Plan Mode off with explicit empty string.
    const turn2 = mergeBoundSessionContext(turn1.context, {
      agentId: 'main',
      coworkSessionId: 'cw-1',
      customSystemPrompt: '',
    });
    expect(turn2.context.customSystemPrompt).toBe('');
    expect(turn2.context.permissionPreset).toBe('workspace-write');

    // Defensive null also clears customSystemPrompt.
    const turn3 = mergeBoundSessionContext(
      { customSystemPrompt: '# Plan Mode' },
      { customSystemPrompt: null },
    );
    expect(turn3.context.customSystemPrompt).toBe('');
  });

  test('preserves previous customSystemPrompt when omitted and merges unlockedCapabilities', async () => {
    const { mergeBoundSessionContext } = await loadHelpers();

    const merged = mergeBoundSessionContext(
      {
        customSystemPrompt: 'Base prompt',
        unlockedCapabilities: ['browser'],
        permissionPreset: 'read-only',
      },
      {
        traceId: 'trace-123',
        unlockedCapabilities: ['excel', 'browser'],
        permissionPreset: 'invalid-preset',
      },
    );

    expect(merged.nextPreset).toBeUndefined();
    expect(merged.context.customSystemPrompt).toBe('Base prompt');
    expect(merged.context.permissionPreset).toBe('read-only');
    expect(merged.context.traceId).toBe('trace-123');
    expect(merged.context.unlockedCapabilities).toEqual(['browser', 'excel']);
    expect(merged.context.permissionPresetExplicit).toBe(false);
  });

  test('preserves and overrides permissionPresetExplicit independently of customSystemPrompt clears', async () => {
    const { mergeBoundSessionContext } = await loadHelpers();

    const explicit = mergeBoundSessionContext(
      {},
      {
        permissionPreset: 'danger-full-access',
        permissionPresetExplicit: true,
        customSystemPrompt: '# Plan Mode',
      },
    );
    expect(explicit.context.permissionPreset).toBe('danger-full-access');
    expect(explicit.context.permissionPresetExplicit).toBe(true);

    // Subsequent turn clears Plan Mode without specifying permissionPresetExplicit -> stays explicit.
    const nextTurn = mergeBoundSessionContext(explicit.context, {
      customSystemPrompt: '',
    });
    expect(nextTurn.context.customSystemPrompt).toBe('');
    expect(nextTurn.context.permissionPresetExplicit).toBe(true);

    // Explicit false clears the flag.
    const reset = mergeBoundSessionContext(nextTurn.context, {
      permissionPresetExplicit: false,
    });
    expect(reset.context.permissionPresetExplicit).toBe(false);
  });

  test('only retains the scheduled task binding for the current follow-up and its steer or settings updates', async () => {
    const { mergeBoundSessionContext } = await loadHelpers();
    const { context } = mergeBoundSessionContext({}, {
      coworkSessionId: 'run', traceId: 'follow-up', scheduleFollowUpId: 'daily',
    });
    expect(context.scheduleFollowUpId).toBe('daily');
    const steer = mergeBoundSessionContext(context, { requestId: 'steer' }).context;
    expect(mergeBoundSessionContext(steer, { workspaceDir: '/tmp/task' }).context.scheduleFollowUpId).toBe('daily');
    expect(mergeBoundSessionContext(steer, { scheduleFollowUpId: null }).context).not.toHaveProperty('scheduleFollowUpId');
    expect(mergeBoundSessionContext(steer, { traceId: 'new-turn' }).context).not.toHaveProperty('scheduleFollowUpId');
  });

  test('sets, preserves, and clears mediaTurnInstruction across turns', async () => {
    const { mergeBoundSessionContext } = await loadHelpers();

    const turn1 = mergeBoundSessionContext(
      {},
      {
        agentId: 'main',
        mediaTurnInstruction: 'For an explicit request to generate an image, use lobsterai_image_generate.',
      },
    );
    expect(turn1.context.mediaTurnInstruction).toContain('lobsterai_image_generate');

    // Non-turn context patch omitting mediaTurnInstruction keeps the bound instruction intact.
    const patched = mergeBoundSessionContext(turn1.context, {
      contextWindowOverride: 200_000,
    });
    expect(patched.context.mediaTurnInstruction).toBe(turn1.context.mediaTurnInstruction);

    // Explicit empty string or null clears mediaTurnInstruction on the next turn.
    const clearedEmpty = mergeBoundSessionContext(patched.context, {
      mediaTurnInstruction: '',
    });
    expect(clearedEmpty.context.mediaTurnInstruction).toBe('');

    const clearedNull = mergeBoundSessionContext(patched.context, {
      mediaTurnInstruction: null,
    });
    expect(clearedNull.context.mediaTurnInstruction).toBe('');
  });

  test('merges goalToolsEnabled monotonically once enabled in a session', async () => {
    const { mergeBoundSessionContext } = await loadHelpers();

    const nonGoal = mergeBoundSessionContext({}, { agentId: 'main' });
    expect(nonGoal.context.goalToolsEnabled).toBeUndefined();

    const enabled = mergeBoundSessionContext(nonGoal.context, { goalToolsEnabled: true });
    expect(enabled.context.goalToolsEnabled).toBe(true);

    // Subsequent ordinary turn in the same session keeps goal tools admitted for cache stability.
    const nextTurn = mergeBoundSessionContext(enabled.context, { goalToolsEnabled: false });
    expect(nextTurn.context.goalToolsEnabled).toBe(true);
  });
});

test('a remote request without a delegation list has no authorized collaborators', async () => {
  const { mergeBoundSessionContext } = await loadHelpers();
  const { context } = mergeBoundSessionContext({}, { remoteRequestId: 'original-request' });
  expect(context.remoteAllowedAgentIds).toEqual([]);
  const scope = await import(pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/remote-tool-scope.mjs')).href);
  for (const tool of ['lobster_skill_install', 'create_goal', 'update_goal', 'get_goal', 'list_subagent_models', 'subagent']) {
    expect(scope.remoteToolDenied(context, tool)).toBe(true);
    expect(scope.remoteToolDenied({}, tool)).toBe(false);
  }
  const desktop = mergeBoundSessionContext({}, { desktopComputerUse: true }).context;
  for (const tool of ['cua', 'cua_run_code']) {
    expect(scope.remoteToolDenied(desktop, tool)).toBe(false);
    for (const denied of [undefined, {}, { desktopComputerUse: false }, { ...desktop, sideChat: true },
      { ...desktop, remoteRequestId: 'remote' }, { ...desktop, remoteAllowedAgentIds: [] }]) {
      expect(scope.remoteToolDenied(denied, tool)).toBe(true);
    }
  }
  expect(scope.remoteToolDenied(context, 'delegate_agent')).toBe(false);
  const selfOnlyRemote = { ...context, agentId: 'main', remoteAllowedAgentIds: ['main'] };
  expect(scope.remoteToolDenied(selfOnlyRemote, 'subagent')).toBe(true);
  const authorizedRemote = { ...context, agentId: 'main', remoteAllowedAgentIds: ['main', 'dev'] };
  expect(scope.remoteToolDenied(authorizedRemote, 'subagent')).toBe(false);
  expect(scope.remoteToolDenied(authorizedRemote, 'subagent', {})).toBe(true);
  expect(scope.remoteToolDenied(authorizedRemote, 'subagent', { agent_id: 'self' })).toBe(true);
  expect(scope.remoteToolDenied(authorizedRemote, 'subagent', { agent_id: 'main' })).toBe(true);
  expect(scope.remoteToolDenied(authorizedRemote, 'subagent', { agent_id: 'dev' })).toBe(false);
  const browserTool = 'mcp__lobster-browser__list_pages';
  expect(scope.remoteToolDenied(context, browserTool, {}, false)).toBe(true);
  expect(scope.remoteToolDenied(context, browserTool, {}, true)).toBe(false);
  expect(scope.remoteToolDenied({}, browserTool, {}, false)).toBe(false);
});

test.each([
  { remoteAllowedAgentIds: undefined },
  { remoteAllowedAgentIds: ['main', 'dev'] },
])('remote sessions can only list schedules with collaborator scope $remoteAllowedAgentIds', async (binding) => {
  const { mergeBoundSessionContext } = await loadHelpers();
  const { context } = mergeBoundSessionContext({}, { remoteRequestId: 'phone-request', ...binding });
  const { remoteToolDenied } = await import(
    pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/remote-tool-scope.mjs')).href
  );
  const { Legacy, List, View, Create, Edit } = DshScheduleTool;
  const list = { action: LobsterScheduleAction.List };
  const create = { action: LobsterScheduleAction.Create };
  for (const name of [Legacy, List]) {
    expect(remoteToolDenied(context, name)).toBe(false);
    expect(remoteToolDenied(context, name, list)).toBe(false);
    expect(remoteToolDenied(context, name, create)).toBe(true);
    expect(remoteToolDenied({}, name, create)).toBe(false);
  }
  expect(remoteToolDenied(context, Legacy, {})).toBe(true);
  expect(remoteToolDenied(context, List, {})).toBe(false);
  for (const name of [View, Create, Edit]) {
    expect(remoteToolDenied(context, name)).toBe(true);
    expect(remoteToolDenied(context, name, {})).toBe(true);
    expect(remoteToolDenied(context, name, list)).toBe(true);
    expect(remoteToolDenied({}, name, {})).toBe(false);
  }
});

describe('ops-rpc-helpers resolveFallbackAgentContextForExternalSession', () => {
  test('a plugin room sees shared directory aliases before the first prompt', async () => {
    const { resolveFallbackAgentContextForExternalSession: resolve } = await loadHelpers();
    const root = mkdtempSync(path.join(tmpdir(), 'plugin-owner-'));
    try {
      const link = path.join(root, 'alias');
      symlinkSync(root, link, 'junction');
      const main = { id: AgentId.Main, workingDirectory: realpathSync(root) };
      const agents = new Map([[main.id, main], ['research', { id: 'research', workingDirectory: link }]]);
      const state = { agents, defaultPermissionPreset: DshPermissionPreset.WorkspaceWrite };
      const header = { origin: DshSessionOrigin.Side, isSeeded: false };
      expect(resolve(state, main.workingDirectory, process.platform, header))
        .toMatchObject({ agentId: main.id, permissionPreset: DshPermissionPreset.ReadOnly, memoryEnabled: false });
      agents.delete('research');
      expect(resolve(state, main.workingDirectory, process.platform, header))
        .toMatchObject({ agentId: main.id, permissionPreset: state.defaultPermissionPreset });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('standalone plugin rooms never borrow the specialist selected by cwd', async () => {
    const { resolveFallbackAgentContextForExternalSession: resolve } = await loadHelpers();
    const specialist = { id: 'research', workingDirectory: '/work', hostCapabilities: ['private'], systemPrompt: 'private' };
    const state = { agents: new Map([[specialist.id, specialist]]), defaultPermissionPreset: DshPermissionPreset.FullAccess };
    const room = { origin: DshSessionOrigin.Side, isSeeded: false };
    const fallback = resolve(state, '/work', process.platform, room);
    expect(fallback).toMatchObject({ agentId: AgentId.Main, permissionPreset: DshPermissionPreset.ReadOnly,
      allowedSkillIds: [], memoryEnabled: false });
    expect(fallback).not.toHaveProperty('customSystemPrompt');
    expect(fallback).not.toHaveProperty('unlockedCapabilities');
    for (const header of [undefined, { ...room, parentSession: 'parent' }, { ...room, isSeeded: true }]) {
      expect(resolve(state, '/work', process.platform, header).agentId).toBe(specialist.id);
    }
  });

  test('shared folders never select a specialist, unlock capabilities or inherit full access', async () => {
    const { resolveFallbackAgentContextForExternalSession: resolve } = await loadHelpers();
    const specialist = { id: 'research', workingDirectory: '/work', hostCapabilities: ['custom'], systemPrompt: 'private' };
    const main = { id: 'main', workingDirectory: '/work/' };
    for (const roster of [[main, specialist], [specialist, main], [specialist, { ...main, id: 'other' }]]) {
      const agents = new Map(roster.map(item => [item.id, item]));
      const state = { agents, defaultPermissionPreset: 'danger-full-access' };
      for (const dir of ['/work', '/work/child']) {
        const fallback = resolve(state, dir);
        expect(fallback).toMatchObject({ agentId: 'main', permissionPreset: 'read-only', allowedSkillIds: [], memoryEnabled: false });
        expect(fallback).not.toHaveProperty('customSystemPrompt');
        expect(fallback).not.toHaveProperty('unlockedCapabilities');
      }
    }
  });

  test('a retry requires an empty RPC and never inherits a previous turn prompt', async () => {
    const { externalTurnInput } = await loadHelpers();
    const source = { kind: 'retry', rpcId: 'attempt-two' };
    expect(externalTurnInput({ source, content: [] })).toEqual({ rpcId: source.rpcId, text: '' });
    expect(externalTurnInput({ source, content: ['bad retry'] })).toBeUndefined();
    expect(externalTurnInput({ source: { kind: source.kind }, content: [] })).toBeUndefined();
    expect(externalTurnInput({ source: { kind: 'user', rpcId: 'first' }, message: { content: 'test' } }))
      .toEqual({ rpcId: 'first', text: 'test' });
  });

  test('matches exact agent workingDirectory, deepest nested directory, and falls back to main', async () => {
    const { resolveFallbackAgentContextForExternalSession } = await loadHelpers();
    const state = {
      defaultPermissionPreset: 'read-only',
      memoryEnabled: true,
      agents: new Map([
        ['main', {
          id: 'main',
          workingDirectory: '/Users/dev/workspace',
          allowedSkillIds: null,
          hostCapabilities: ['browser'],
          systemPrompt: 'Main persona',
        }],
        ['research', {
          id: 'research',
          workingDirectory: '/Users/dev/workspace/research',
          allowedSkillIds: ['web-search', 'notes'],
          hostCapabilities: ['media'],
          systemPrompt: 'Research persona',
        }],
      ]),
    };

    const exact = resolveFallbackAgentContextForExternalSession(
      state,
      '/Users/dev/workspace/research/',
      'darwin',
    );
    expect(exact).toMatchObject({
      agentId: 'research',
      workspaceDir: '/Users/dev/workspace/research/',
      allowedSkillIds: ['web-search', 'notes'],
      customSystemPrompt: 'Research persona',
      unlockedCapabilities: ['media'],
      permissionPreset: 'read-only',
      permissionPresetExplicit: false,
      memoryEnabled: true,
      externalDefaultFallback: true,
    });

    const nested = resolveFallbackAgentContextForExternalSession(
      state,
      '/Users/dev/workspace/research/subproject/src',
      'darwin',
    );
    expect(nested.agentId).toBe('research');
    expect(nested.workspaceDir).toBe('/Users/dev/workspace/research/subproject/src');

    const unmatched = resolveFallbackAgentContextForExternalSession(
      state,
      '/tmp/unrelated-folder',
      'darwin',
    );
    expect(unmatched).toMatchObject({
      agentId: 'main',
      workspaceDir: '/tmp/unrelated-folder',
      allowedSkillIds: null,
      customSystemPrompt: 'Main persona',
      unlockedCapabilities: ['browser'],
      permissionPreset: 'read-only',
      externalDefaultFallback: true,
    });
  });

  test('normalizes Windows paths case-insensitively and defaults permission preset safely', async () => {
    const { resolveFallbackAgentContextForExternalSession } = await loadHelpers();
    const state = {
      defaultPermissionPreset: 'invalid-value',
      memoryEnabled: false,
      agents: new Map([
        ['win-agent', {
          id: 'win-agent',
          workingDirectory: 'C:\\Users\\Dev\\Projects',
          allowedSkillIds: ['skill-a'],
        }],
      ]),
    };

    const matched = resolveFallbackAgentContextForExternalSession(
      state,
      'c:\\users\\dev\\projects\\demo',
      'win32',
    );
    expect(matched.agentId).toBe('win-agent');
    expect(matched.permissionPreset).toBe('workspace-write');
    expect(matched.memoryEnabled).toBe(false);
  });

  test('explicit bindSessionContext cleanly overrides fallback defaults', async () => {
    const { mergeBoundSessionContext, resolveFallbackAgentContextForExternalSession } = await loadHelpers();
    const fallback = resolveFallbackAgentContextForExternalSession(
      {
        defaultPermissionPreset: 'workspace-write',
        memoryEnabled: true,
        agents: new Map([
          ['main', { id: 'main', workingDirectory: '/work', systemPrompt: 'Fallback prompt' }],
        ]),
      },
      '/work',
      'darwin',
    );

    const { context } = mergeBoundSessionContext(fallback, {
      agentId: 'coder',
      coworkSessionId: 'cw-123',
      customSystemPrompt: '',
      permissionPreset: 'danger-full-access',
      permissionPresetExplicit: true,
    });

    expect(context.agentId).toBe('coder');
    expect(context.coworkSessionId).toBe('cw-123');
    expect(context.customSystemPrompt).toBe('');
    expect(context.permissionPreset).toBe('danger-full-access');
    expect(context.permissionPresetExplicit).toBe(true);
  });

  test('external turn traceId overrides stale desktop traceId and clears on desktop takeover', async () => {
    const {
      deriveExternalTurnTraceId,
      extractExternalUserMessageText,
      mergeBoundSessionContext,
    } = await loadHelpers();
    const { applyLobsterRequestHeaders, resolveRequestTurnTraceId } =
      (await import(MODEL_BRIDGE_HELPERS_URL)) as ModelBridgeHelpers;

    const extTraceId = deriveExternalTurnTraceId('session-abc', 9);
    expect(extTraceId).toMatch(/^[0-9a-f]{32}$/);
    expect(extTraceId).toBe(deriveExternalTurnTraceId('session-abc', 9));
    expect(extTraceId).not.toBe(deriveExternalTurnTraceId('session-abc', 10));

    const userText = extractExternalUserMessageText([{ type: 'text', text: '  Hello from pocket  ' }]);
    expect(userText).toBe('Hello from pocket');

    const boundWithExternalTurn = {
      coworkSessionId: 'cw-1',
      dshSessionId: 'session-abc',
      traceId: 'a'.repeat(32),
      requestId: 'desktop-req-1',
      externalTurnActive: true,
      externalTurnTraceId: extTraceId,
      externalTurnUserText: userText,
    };

    expect(resolveRequestTurnTraceId({ purpose: 'agent-step' }, boundWithExternalTurn)).toBe(extTraceId);
    expect(resolveRequestTurnTraceId({ purpose: 'session-title' }, boundWithExternalTurn)).toBeUndefined();

    const headers = new Headers();
    applyLobsterRequestHeaders({
      request: { purpose: 'agent-step' },
      headers,
      instanceId: 'inst-1',
      sessionId: 'session-abc',
      bound: boundWithExternalTurn,
      buildTraceParent: (id) => `00-${id}-1111111111111111-01`,
    });
    expect(headers.get('traceparent')).toBe(`00-${extTraceId}-1111111111111111-01`);
    expect(headers.get('x-lobsterai-dsh-session')).toBe('session-abc');
    expect(headers.get('x-lobsterai-session')).toBe('cw-1');
    expect(headers.get('x-lobsterai-external-user-message')).toBe(encodeURIComponent('Hello from pocket'));

    // Next LobsterAI desktop bindSessionContext clears externalTurnActive.
    const { context: desktopBound } = mergeBoundSessionContext(boundWithExternalTurn, {
      traceId: 'b'.repeat(32),
      requestId: 'desktop-req-2',
    });
    expect(desktopBound.externalTurnActive).toBe(false);
    expect(desktopBound.requestId).toBe('desktop-req-2');
    expect(resolveRequestTurnTraceId({ purpose: 'agent-step' }, desktopBound)).toBe('b'.repeat(32));
  });
});
