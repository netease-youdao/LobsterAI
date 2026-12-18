import { ipcMain } from 'electron';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import { t } from '../../i18n';
import type { DshSubagentSessions } from '../../libs/dsh/dshSubagentSessions';

export interface CoworkSubagentHandlerDeps {
  captureAccount?: () => () => boolean;
  owner?(): import('../../../shared/remote/constants').RemoteOwner | null;
  canRead?(id: string): boolean;
  canViewAgent(agentId: string): boolean;
  getSubagentSessions: () => Pick<DshSubagentSessions,
    'getSubTaskHistory' | 'listSubagentRuns' | 'listSubagentRunsByAgent' | 'deleteSubagentSession'>;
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
    async (_event, options: { agentId: string; limit?: number; offset?: number }) => {
      if (!deps.canViewAgent(options.agentId)) return { success: false, error: t('agentAccessUnavailable') };
      const result = getSubagentSessions().listSubagentRunsByAgent(
        options.agentId,
        options.limit ?? 20,
        options.offset ?? 0,
        deps.owner?.(),
      );
      return { success: true, ...result };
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
