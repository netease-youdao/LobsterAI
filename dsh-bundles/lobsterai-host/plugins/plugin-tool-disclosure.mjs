import { appendPluginRecord } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { isDefaultLobsterAgentPreset, resolveAssemblyAgentPresetId } from './persona-helpers.mjs';
import {
  discoveryTool, localPluginToolsBlocked, PluginMode, pluginGroupResolver, preferenceType, readGroupChoices, reviewedGroups,
} from './plugin-tool-groups.mjs';
import { resolveSessionContext } from './shared-state.mjs';
import { renderEnableToolsOutput } from './tool-disclosure-helpers.mjs';

export function pluginToolDisclosure(ctx, state, reconcile) {
  const resolve = pluginGroupResolver();
  const choices = new WeakMap();
  const blocked = agent => localPluginToolsBlocked(resolveSessionContext(ctx, state, agent.id), state.defaultPermissionPreset);

  function mounted(agent) {
    if (!agent || !isDefaultLobsterAgentPreset(resolveAssemblyAgentPresetId(ctx, { agent }))) return [];
    const groups = resolve(ctx.tools.view().registrations, ctx.tools.view(agent));
    if (!groups.length) return [];
    let modes = choices.get(agent);
    if (!modes) {
      modes = readGroupChoices(agent, groups);
      choices.set(agent, modes);
    }
    return groups.map(group => {
      if (!modes.has(group.id)) modes.set(group.id, { mode: PluginMode.Auto, open: false });
      return { group, choice: modes.get(group.id) };
    });
  }

  function setChoice(agent, item, mode, open) {
    const { group, choice } = item;
    appendPluginRecord(agent.session, preferenceType, { id: group.id, digest: group.digest, mode, open });
    Object.assign(choice, { mode, open });
    reconcile(agent);
  }

  // This operation changes visibility only. It cannot run a plugin command.
  state.pluginToolChoices = async ({ sessionId, id, mode }) => {
    const agent = ctx.agents.get(sessionId);
    if (!agent || blocked(agent) || agent.session.header?.origin === 'subagent') return [];
    const items = mounted(agent);
    if (mode !== undefined) {
      const target = items.find(item => item.group.id === id);
      if (!target || !Object.values(PluginMode).includes(mode) || agent.status !== 'idle') {
        throw new Error('Plugin visibility change unavailable');
      }
      setChoice(agent, target, mode, mode === PluginMode.Always);
      if (!await ctx.get('sessions').flush(agent.session)) throw new Error('Plugin visibility persistence unavailable');
    }
    return items.map(({ group, choice }) => ({ id: group.id, mode: choice.mode, open: choice.open }));
  };

  const available = agent => agent && !blocked(agent)
    ? mounted(agent).filter(item => item.choice.mode === PluginMode.Auto && !item.choice.open) : [];
  const dispose = ctx.tools.register(defineTool({
    name: discoveryTool,
    description: `按需展开已安装的插件工具。只有下一步才能调用，不能与展开同批执行。可选组：${reviewedGroups.map(g => g.id + ' (' + g.label + ')').join('、')}。`,
    parameters: { group: { type: 'string', required: true, enum: reviewedGroups.map(g => g.id) } },
    output: { schema: { type: 'json' }, render: renderEnableToolsOutput },
    async execute({ group }, { agent }) {
      const item = available(agent).find(row => row.group.id === group);
      if (!item) throw new Error('Plugin group unavailable in this session');
      setChoice(agent, item, PluginMode.Auto, true);
      const names = item.group.tools.filter(name => ctx.tools.view(agent).visible.has(name));
      return { ok: names.length > 0, group, names };
    },
  }), {
    when: ({ agent }) => available(agent).length > 0,
  });
  return {
    denied(agent) {
      const items = mounted(agent);
      if (!items.length) return [];
      const denyAll = blocked(agent);
      return items.flatMap(({ group, choice }) => denyAll || !choice.open ? group.tools : []);
    },
    guard(exec) {
      const group = reviewedGroups.find(item => item.tools.includes(exec.name));
      if (!group) return;
      const owner = ctx.tools.view().registrations.get(exec.name);
      if (owner?.lobsterOwner !== group.name) return;
      if (!exec.agent || blocked(exec.agent) || mounted(exec.agent).some(item => item.group === group && !item.choice.open)) {
        return { reason: 'Plugin tool unavailable under the current session policy.' };
      }
    },
    dispose() {
      state.pluginToolChoices = null;
      dispose();
    },
  };
}
