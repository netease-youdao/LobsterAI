import { ipcMain } from 'electron';

import { isDefaultAgentProfileName } from '../../../shared/agent/constants';
import { CoworkIpcChannel, type PromoteSubagentRunRequest, SubagentRunStatusValue } from '../../../shared/cowork/constants';
import type { DelegatedRunSearchRequest } from '../../../shared/cowork/sessionFilter';
import type { CoworkSession } from '../../coworkStore';
import { t } from '../../i18n';
import type { DshSubagentSessions } from '../../libs/dsh/dshSubagentSessions';

export interface CoworkSubagentHandlerDeps {
  captureAccount?: () => () => boolean;
  owner?(): import('../../../shared/remote/constants').RemoteOwner | null;
  canRead?(id: string): boolean;
  canViewAgent(agentId: string): boolean;
  listVisibleAgents: () => Array<{ id: string; name: string }>;
  getSubagentSessions: () => Pick<DshSubagentSessions,
    'getSubTaskHistory' | 'listSubagentRuns' | 'listSubagentRunsByAgent' | 'searchCrossAgentSubagentRuns' | 'deleteSubagentSession'>;
  promoteSubagentRun?: (
    parentSessionId: string,
    runId: string,
    checkAccess?: () => void,
  ) => Promise<CoworkSession>;
}

export function registerCoworkSubagentHandlers(deps: CoworkSubagentHandlerDeps): void {
  const { getSubagentSessions } = deps;
  const captureSession = (id: string) => {
    const current = deps.captureAccount?.();
    const check = () => {
      if (current && !current() || deps.canRead?.(id) === false) throw new Error(t('authAccountChanged'));
    };
    check();
    return check;
  };

  ipcMain.handle(
    CoworkIpcChannel.SubTaskHistory,
    async (
      _event,
      options: {
        parentSessionId: string;
        agentId: string;
        sessionKey?: string;
      },
    ) => {
      try {
        const check = captureSession(options.parentSessionId);
        const messages = await getSubagentSessions().getSubTaskHistory(
          options.parentSessionId,
          options.agentId,
        );
        check();
        return { success: true, messages };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to fetch subagent history',
        };
      }
    },
  );

  ipcMain.handle(CoworkIpcChannel.SubagentList, async (_event, options: { parentSessionId: string }) => {
    try {
      const check = captureSession(options.parentSessionId);
      const runs = await getSubagentSessions().listSubagentRuns(options.parentSessionId);
      check();
      return { success: true, runs };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : 'Failed to list subagents' };
    }
  });

  ipcMain.handle(
    CoworkIpcChannel.SubagentListByAgent,
    async (_event, options: { agentId: string; limit?: number; offset?: number; crossAgentOnly?: boolean }) => {
      if (!deps.canViewAgent(options.agentId)) return { success: false, error: t('agentAccessUnavailable') };
      const result = getSubagentSessions().listSubagentRunsByAgent(
        options.agentId,
        options.limit ?? 20,
        options.offset ?? 0,
        deps.owner?.(),
        options.crossAgentOnly ? { crossAgentOnly: true } : undefined,
      );
      return { success: true, ...result };
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.SubagentSearch,
    async (_event, options: DelegatedRunSearchRequest = {}) => {
      try {
        const query = options.query?.trim() ?? '';
        const needle = query.toLowerCase();
        const visible = deps.listVisibleAgents().filter(agent => deps.canViewAgent(agent.id));
        const matchingAgentIds = needle ? visible.filter(agent => {
          const displayName = isDefaultAgentProfileName(agent) ? t('defaultAgentDisplayName') : agent.name.trim() || agent.id;
          return displayName.toLowerCase().includes(needle);
        }).map(agent => agent.id) : [];
        const { status, updatedSince } = options;
        if (status !== undefined && !Object.values(SubagentRunStatusValue).includes(status)) {
          return { success: true, runs: [] };
        }
        const runs = getSubagentSessions().searchCrossAgentSubagentRuns(
          query,
          options.limit ?? 30,
          deps.owner?.(),
          visible.map(agent => agent.id),
          { matchingAgentIds, status, updatedSince: Number.isFinite(updatedSince) ? updatedSince : undefined },
        );
        return { success: true, runs };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to search delegated tasks',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.SubagentPromote,
    async (_event, options: PromoteSubagentRunRequest) => {
      try {
        if (!deps.promoteSubagentRun) {
          return { success: false, error: 'Promoting delegated tasks is not available' };
        }
        const check = captureSession(options.parentSessionId);
        const session = await deps.promoteSubagentRun(options.parentSessionId, options.runId, check);
        check();
        return { success: true, session };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to continue delegated task as independent conversation',
        };
      }
    },
  );

  ipcMain.handle(
    CoworkIpcChannel.SubagentDelete,
    async (_event, options: { parentSessionId: string; runId: string }) => {
      try {
        const check = captureSession(options.parentSessionId);
        const deleted = await getSubagentSessions().deleteSubagentSession(
          options.parentSessionId,
          options.runId,
          check,
        );
        check();
        return { success: true, deleted };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to delete subagent session',
        };
      }
    },
  );
}
