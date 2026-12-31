import { isScheduleTool, SCHEDULE_TOOL_NAME, SCHEDULE_TOOL_NAMES } from './host-tools-helpers.mjs';

// Session discovery and native subagent controllers remain local-only.
// Unified `subagent` is permitted in remote sessions ONLY when authorized
// collaborator agents exist and execution targets an explicit specialist `agent_id`.
const localOnly = new Set([
  'workflow', 'subagent_fork', 'list_agents', 'wait_agent', 'send_message', 'interrupt_agent',
  'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
  'session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read',
  'lobster_agent_rules', 'lobster_skill_install', 'create_goal', 'get_goal', 'update_goal', 'exit_plan_mode', 'list_subagent_models',
]);

function isRemoteSubagentDenied(bound, args) {
  if (!Array.isArray(bound?.remoteAllowedAgentIds) || bound.remoteAllowedAgentIds.length === 0) {
    return true;
  }
  const currentAgentId = typeof bound?.agentId === 'string' ? bound.agentId.trim() : '';
  const hasRemoteSpecialist = bound.remoteAllowedAgentIds.some(
    (id) => typeof id === 'string' && id.trim().length > 0 && (!currentAgentId || id.trim() !== currentAgentId),
  );
  if (!hasRemoteSpecialist) return true;
  if (args === undefined) return false;
  const rawId = typeof args?.agent_id === 'string' ? args.agent_id.trim() : '';
  if (!rawId || rawId.toLowerCase() === 'self') return true;
  if (currentAgentId && rawId === currentAgentId) return true;
  return false;
}

export function computerUseDenied(bound, name) {
  return (name === 'cua_run_code' || name === 'cua')
    && (!bound?.desktopComputerUse || bound.sideChat || !!bound.remoteRequestId || Array.isArray(bound.remoteAllowedAgentIds));
}

export function remoteToolDenied(bound, toolName, args, browserInApp) {
  if (computerUseDenied(bound, toolName)) return true;
  if (!Array.isArray(bound?.remoteAllowedAgentIds)) return false;
  if (isScheduleTool(toolName)) {
    // Remote callers can see summaries only. No args means schema disclosure.
    if (toolName !== SCHEDULE_TOOL_NAME && toolName !== SCHEDULE_TOOL_NAMES.List) return true;
    if (args === undefined || (toolName === SCHEDULE_TOOL_NAMES.List && args?.action === undefined)) return false;
    return args?.action !== 'list';
  }
  return localOnly.has(toolName)
    || (toolName === 'subagent' && isRemoteSubagentDenied(bound, args))
    || (toolName?.startsWith('mcp__lobster-browser__') === true && browserInApp !== true);
}
