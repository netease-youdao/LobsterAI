import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PluginMode = Object.freeze({ Auto: 'auto', Always: 'always', Hidden: 'hidden' });
export const discoveryTool = 'lobster_enable_plugin_tools';
export const preferenceType = 'plugin:lobsterai/tool-visibility';

// Exact registered names and shipped JS snapshots. A new plugin build keeps its
// default DSH behavior until verified. This is a compatibility check, not trust.
export const reviewedGroups = [
  {
    id: 'openpencil', label: 'OpenPencil 设计、编辑与渲染',
    name: '@zseven-w/dsh-openpencil', version: '0.1.0-rc.16',
    digest: '543ca0498e3a95db84c790837d8d0ef7e9077d181b1df81af81787917bcf0535',
    tools: [
      'openpencil_render', 'openpencil_selection', 'openpencil_new', 'openpencil_create', 'openpencil_edit',
      'openpencil_style_confirm', 'openpencil_style_plan', 'openpencil_pipeline_begin', 'openpencil_pipeline_context',
      'openpencil_pipeline_inspect', 'openpencil_pipeline_batch', 'openpencil_pipeline_finish',
      'openpencil_pipeline_agent_run', 'openpencil_pipeline_abort',
    ],
  },
  {
    id: 'game-studio', label: 'Game Studio 游戏项目、资源与试玩',
    name: '@zseven-w/dsh-game-studio', version: '0.1.0-rc.9',
    digest: '1248372ccaace1ad6a1862415455e2ce94d8440f78bfd514a0078660665c72f0',
    tools: [
      'game_studio_create', 'game_studio_build', 'game_studio_generate_asset', 'game_studio_apply_asset',
      'game_studio_revert_asset', 'game_studio_list', 'game_studio_export_wall', 'game_studio_export',
      'game_studio_export_wechat', 'game_studio_upload_wechat', 'game_studio_versions',
      'game_studio_restore_version', 'game_studio_playtest', 'game_studio_share', 'game_studio_publish',
    ],
  },
];

// These tools can send project data or start additional inference. They
// require an interactive, locally bound approval even when called indirectly.
const sensitive = new Set([
  'game_studio_upload_wechat', 'game_studio_share', 'game_studio_publish',
  'game_studio_generate_asset', 'openpencil_pipeline_agent_run',
]);

export function requiresPluginApproval(name) {
  return sensitive.has(name);
}

export function pluginApprovalProof(exec, bound, preset) {
  if (!exec.agent || !exec.callId || !bound?.coworkSessionId || bound.externalTurnActive
    || bound.remoteRequestId || localPluginToolsBlocked(bound, preset)
    || exec.agent.session?.header?.origin === 'subagent' || exec.signal?.aborted) return;
  return JSON.stringify([exec.agent.id, exec.callId, exec.name, bound.coworkSessionId, bound.traceId,
    bound.permissionPreset ?? preset, exec.arguments]);
}

function verified(group) {
  if (!process.env.DSH_HOME) return false;
  try {
    const root = join(process.env.DSH_HOME, 'profiles', 'lobsterai', 'node_modules', group.name);
    if (lstatSync(root).isSymbolicLink()) return false;
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    if (pkg.name !== group.name || pkg.version !== group.version) return false;
    const lib = join(root, 'lib');
    const hash = createHash('sha256');
    const files = readdirSync(lib, { recursive: true }).map(file => file.replaceAll('\\', '/'))
      .filter(file => /\.m?js$/.test(file)).sort();
    for (const file of files) {
      const path = join(lib, file);
      if (!lstatSync(path).isFile()) return false;
      hash.update(file).update('\0').update(readFileSync(path)).update('\0');
    }
    return hash.digest('hex') === group.digest;
  } catch { return false; }
}

export function pluginGroupResolver(verify = verified) {
  const cache = new WeakMap();
  return (registry, scope) => reviewedGroups.filter(group => {
    const registrations = group.tools.map(name => registry.get(name));
    if (!registrations.every((registration, index) => {
      const name = group.tools[index];
      const scoped = scope.registrations.get(name);
      return registration?.lobsterOwner === group.name && scope.restrictableNames.has(name)
        && (!scoped || scoped === registration);
    })) return false;
    // Invalidate after disposal, replacement or HMR, even for identical tool names.
    const first = registrations[0];
    const previous = cache.get(first);
    if (previous && registrations.every((item, i) => item === previous.registrations[i])) return previous.valid;
    const valid = verify(group);
    cache.set(first, { registrations, valid });
    return valid;
  });
}

export function localPluginToolsBlocked(bound, preset) {
  return Array.isArray(bound?.remoteAllowedAgentIds) || bound?.sideChat === true
    || (bound?.permissionPreset ?? preset) === 'read-only';
}

export function readGroupChoices(agent, groups) {
  const session = agent.session;
  const header = session?.requestHeader?.()?.tools ?? [];
  const choices = new Map();
  const events = session?.snapshotEvents?.(session.inheritedEventCount ?? 0) ?? [];
  for (const group of groups) {
    const last = events.findLast(event => event.ignorable && event.type === preferenceType
      && event.data?.id === group.id && event.data?.digest === group.digest);
    const mode = Object.values(PluginMode).includes(last?.data?.mode) ? last.data.mode : PluginMode.Auto;
    const resumed = header.some(tool => group.tools.includes(tool.name));
    choices.set(group.id, { mode, open: mode === PluginMode.Always
      || (mode === PluginMode.Auto && (last ? last.data.open === true : resumed)) });
  }
  return choices;
}
