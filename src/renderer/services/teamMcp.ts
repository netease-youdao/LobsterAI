import type { TeamMcpRequest, TeamMcpResult } from '../../shared/enterpriseAccount/mcpPolicy';
import { refreshEnterpriseAccountContext } from '../features/enterpriseAccount/context';
import { logEnterpriseAccountDiagnostic } from '../features/enterpriseAccount/diagnostics';
import { store } from '../store';

export async function changeTeamMcp(request: TeamMcpRequest, signal?: AbortSignal): Promise<TeamMcpResult> {
  // Do not log the request, endpoint, token or raw IPC exception.
  const action = request.enabled === null ? 'remove' : request.enabled ? 'enable' : 'disable';
  const started = Date.now();
  const generation = store.getState().auth.accountGeneration;
  const current = () => {
    const state = store.getState();
    const ctx = state.enterpriseAccount.context;
    return state.auth.accountGeneration === generation && ctx?.enterpriseId === request.enterpriseId
      && ctx.memberId === request.memberId;
  };
  if (signal?.aborted || !current()) return { success: false, reason: 'changed' };
  logEnterpriseAccountDiagnostic('debug', `[TeamMcp] Request action=${action} auth=${request.connector.auth}`);
  const cancel = () => {
    void window.electron.mcp.cancelTeam(request.connector.id).catch(() =>
      logEnterpriseAccountDiagnostic('warn', '[TeamMcp] Failed to cancel authorization'));
  };
  signal?.addEventListener('abort', cancel, { once: true });
  let result: TeamMcpResult;
  try {
    result = await window.electron.mcp.team(request);
  } catch {
    result = { success: false, reason: 'sync' };
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
  if (current()) await refreshEnterpriseAccountContext({ shouldApply: current });
  if (!current()) result = { success: false, reason: 'changed' };
  logEnterpriseAccountDiagnostic(result.success ? 'debug' : 'warn',
    `[TeamMcp] Response action=${action} result=${result.reason ?? 'ok'} ms=${Date.now() - started}`);
  return result;
}
