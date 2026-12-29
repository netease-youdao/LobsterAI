import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, test, vi } from 'vitest';

vi.mock('@deepseek-ai/dsh-tools', () => ({ defineTool: (definition: unknown) => definition }));
vi.mock('@deepseek-ai/dsh-subagent', () => ({
  delegationDepthOf: (agent: { session: { header?: { delegationDepth?: number } } }) =>
    agent.session.header?.delegationDepth ?? 0,
  ROOT_AGENT_NAME: 'lead',
}));
vi.mock('@deepseek-ai/dsh-tools/pipeline', () => ({
  AgentToolRegistry: class {
    register = vi.fn();
    set = vi.fn();
  },
}));
vi.mock('../dsh-bundles/lobsterai-host/plugins/plugin-tool-disclosure.mjs', () => ({
  pluginToolDisclosure: () => ({ denied: () => [], dispose: vi.fn() }),
}));

const pluginUrl = pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs')).href;
const delegationUrl = pathToFileURL(path.resolve('dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs')).href;
const FiberState = { Active: 2, Unloading: 5 } as const;
const word = 'mcp__lobster-word__read';
const excel = 'mcp__lobster-excel__read';
const Tool = { Spawn: 'subagent', Message: 'send_message', List: 'list_agents' } as const;
const CatalogEvent = 'subagent/catalog';

const makeAgent = (id: string) => {
  const fiber: { uid: number | null; state: number } = { uid: 1, state: FiberState.Active };
  const dispose = vi.fn();
  const restrict = vi.fn(() => {
    if (fiber.uid === null || fiber.state === FiberState.Unloading) throw new Error('inactive agent');
    return dispose;
  });
  return { id, session: { id }, ctx: { fiber, tools: { restrict } }, dispose };
};

async function setup(options?: { origin?: string; children?: string[]; error?: boolean }) {
  const { apply } = await import(pluginUrl);
  const retiring = makeAgent('retiring');
  const live = makeAgent('live');
  Object.assign(live.session, { header: { origin: options?.origin } });
  const names = new Set<string>(options ? Object.values(Tool) : [word]);
  const agents = { list: () => [retiring, live], get: (id: string) => agents.list().find(a => a.id === id) };
  const sessionProjections = {
    getProjections: (session: unknown) => session === live.session
      ? { values: { subagentCatalog: options?.children }, error: options?.error }
      : { values: {} },
  };
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const ctx = {
    fiber: { uid: 0 as number | null, state: FiberState.Active as number },
    agents,
    get: (name: string) => name === 'agents' ? agents : name === 'sessionProjections' ? sessionProjections : undefined,
    tools: { names: () => ({ restrictable: names }), include: vi.fn(), guard: vi.fn() },
    on: (event: string, listener: (...args: unknown[]) => void) => listeners.set(event, listener),
    effect: vi.fn(),
  };
  apply(ctx);
  if (!options) {
    expect(live.ctx.tools.restrict).toHaveBeenCalledExactlyOnceWith({ deny: [word] });
    names.add(excel);
  }
  const catalogChanged = (session: unknown) => listeners.get('session/event')!(session, { type: CatalogEvent });
  return { ctx, retiring, live, catalogChanged, refresh: () => listeners.get('tools/change')!() };
}

describe('delegation tool disclosure', () => {
  test('refreshes the registered root identity at request time without replacing child routing', async () => {
    const { apply } = await import(delegationUrl);
    const context = vi.fn();
    const agent = { id: 'root', session: { id: 'root', header: {} }, ctx: { systemPrompt: { context } } };
    const on = vi.fn();
    const include = vi.fn();
    let canMessage = false;
    apply({
      on, effect: vi.fn(), get: vi.fn(),
      subagents: { getProvider: () => true, resolveMaxDepth: () => 1 },
      systemPrompt: { context: vi.fn(), section: vi.fn(), getContextOrder: () => 1, getSectionOrder: () => 1 },
      tools: {
        include,
        get: (name: string, scope: unknown) => {
          expect(scope).toBe(agent);
          return name === Tool.Message ? canMessage : include.mock.calls[0][0].get(name, scope);
        },
      },
    });
    const created = on.mock.calls.find(([event]) => event === 'agent/created')![1];
    created({ agent: { ...agent, session: { header: { origin: 'subagent' } } } });
    expect(context).not.toHaveBeenCalled();
    created({ agent });
    const provider = context.mock.calls[0][0];
    expect(provider).toMatchObject({ name: 'subagent:identity', required: true });
    expect(provider.text({ scope: agent })).toContain(Tool.Spawn);
    expect(provider.text({ scope: agent })).not.toContain(Tool.Message);
    canMessage = true;
    expect(provider.text({ scope: agent })).toContain(Tool.Message);
  });

  test('keeps authorized specialists at zero generic depth and rechecks permissions on resumed calls', async () => {
    const { apply } = await import(delegationUrl);
    const { getHostState } = await import(new URL('./shared-state.mjs', delegationUrl).href);
    const { DELEGATE_AGENT_TOOL_NAME, DELEGATE_MAX_DEPTH, SELF_AGENT_ID } =
      await import(new URL('./agent-delegation-helpers.mjs', delegationUrl).href);
    let limit = 0;
    const ctx = {
      on: vi.fn(), effect: vi.fn(), get: vi.fn(),
      subagents: { getProvider: () => true, resolveMaxDepth: () => limit },
      systemPrompt: { context: vi.fn(), section: vi.fn(), getContextOrder: () => 1, getSectionOrder: () => 1 },
      tools: { include: vi.fn(), get: vi.fn() },
    };
    apply(ctx);
    const state = getHostState(ctx);
    const caller = 'main';
    const expert = 'reviewer';
    const binding = { agentId: caller };
    const header = { delegationDepth: 0 };
    const agent = { id: 'root', session: { id: 'root', header } };
    state.sessionContexts.set(agent.id, binding);
    state.agents.set(caller, { id: caller, collaborationMode: 'allowlist', allowAgentIds: [expert] });
    state.agents.set(expert, { id: expert, name: 'Reviewer', enabled: true });
    state.agentOrder = [caller, expert];
    const registry = ctx.tools.include.mock.calls[0][0];
    const context = ctx.systemPrompt.context.mock.calls[0][0];
    const spawn = registry.get(Tool.Spawn, agent);
    expect(spawn).toBeDefined();
    expect(context.text({ agent })).toContain(expert);
    expect(context.text({ agent })).toContain('Only listed specialists');
    await expect(spawn.execute({ agent_id: SELF_AGENT_ID }, { agent })).rejects.toThrow(/depth/);

    const named = { agent_id: expert };
    state.sessionContexts.set(agent.id, { ...binding, remoteAllowedAgentIds: [] });
    expect(registry.get(Tool.Spawn, agent)).toBeUndefined();
    await expect(spawn.execute(named, { agent })).rejects.toThrow(/no collaborator/);
    limit = DELEGATE_MAX_DEPTH;
    state.sessionContexts.set(agent.id, { ...binding, sideChat: true });
    expect(registry.get(Tool.Spawn, agent)).toBeUndefined();
    await expect(spawn.execute({}, { agent })).rejects.toThrow(/side conversations/);

    state.sessionContexts.set(agent.id, binding);
    header.delegationDepth = DELEGATE_MAX_DEPTH;
    expect(registry.get(Tool.Spawn, agent)).toBeUndefined();
    const requestHeader = () => ({ tools: [{ name: DELEGATE_AGENT_TOOL_NAME }] });
    Object.assign(agent.session, { requestHeader });
    expect(context.text({ agent })).not.toContain(expert);
    const legacy = registry.get(DELEGATE_AGENT_TOOL_NAME, agent);
    await expect(legacy.execute(named, { agent })).rejects.toThrow(/depth/);
  });

  test('hides messaging until a root publishes a child, then restores it for follow-ups', async () => {
    const children: string[] = [];
    const { live, catalogChanged, refresh } = await setup({ children });
    expect(live.ctx.tools.restrict).toHaveBeenCalledExactlyOnceWith({ deny: [Tool.Message] });
    children.push('pine');
    catalogChanged({ ...live.session });
    expect(live.dispose).not.toHaveBeenCalled();
    catalogChanged(live.session);
    expect(live.dispose).toHaveBeenCalledTimes(1);
    refresh();
    expect(live.ctx.tools.restrict).toHaveBeenCalledTimes(1);
  });

  test.each([
    { origin: 'subagent', children: [] },
    { children: ['existing-child'] },
    { children: [], error: true },
    {},
  ])('preserves child-to-parent messaging and resumed or unknown trees (%o)', async options => {
    const { live } = await setup(options);
    expect(live.ctx.tools.restrict).not.toHaveBeenCalled();
  });
});

describe('tool disclosure during Cordis teardown', () => {
  test.each([
    { uid: null, state: FiberState.Active },
    { uid: 1, state: FiberState.Unloading },
  ])('skips a stopping agent but still restricts live agents (%o)', async (fiber) => {
    const { retiring, live, refresh } = await setup();
    Object.assign(retiring.ctx.fiber, fiber);
    refresh();
    expect(retiring.ctx.tools.restrict).toHaveBeenCalledTimes(1);
    expect(retiring.dispose).not.toHaveBeenCalled();
    expect(live.ctx.tools.restrict).toHaveBeenLastCalledWith({ deny: [excel, word] });
    expect(live.dispose).toHaveBeenCalledTimes(1);
  });

  test('stops registering restrictions when the plugin itself unloads', async () => {
    const { ctx, live, refresh } = await setup();
    ctx.fiber.state = FiberState.Unloading;
    refresh();
    expect(live.ctx.tools.restrict).toHaveBeenCalledTimes(1);
  });

  test('propagates live registration failures without lifting the existing restriction', async () => {
    const { retiring, refresh } = await setup();
    retiring.ctx.tools.restrict.mockImplementationOnce(() => { throw new Error('registration failed'); });
    expect(refresh).toThrow('registration failed');
    expect(retiring.dispose).not.toHaveBeenCalled();
    refresh();
    expect(retiring.dispose).toHaveBeenCalledTimes(1);
  });
});
