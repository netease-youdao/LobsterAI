import type { IpcMain } from 'electron';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import {
  type CoworkGoal,
  CoworkGoalActionKind,
  type CoworkGoalActionRequest,
  type CoworkGoalRef,
  isCoworkGoalActionKind,
} from '../../../shared/cowork/goal';
import { GoalCommandKind, parseGoalControlCommand } from '../../../shared/cowork/goalCommand';
import {
  type CoworkPlanState,
  DEFAULT_COWORK_PLAN_STATE,
} from '../../../shared/cowork/planMode';
import { t } from '../../i18n';
import type { CoworkEngineRouter } from '../../libs/agentEngine/coworkEngineRouter';
import { readGoalErrorCode } from '../../libs/agentEngine/dshGoalController';

interface EngineNotReadyResponse {
  success: boolean;
  code?: string;
  error?: string;
  engineStatus?: unknown;
}

export interface CoworkModeHandlerDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  getRemoteAccountEpoch: () => string | number;
  canViewCoworkSession: (sessionId: string) => boolean;
  reconcileLocalMode: (sessionId: string) => Promise<void> | undefined;
  assertLocalModeAccess: (sessionId: string, allowRunning: boolean) => void;
  getStoredGoal: (sessionId: string) => CoworkGoal | null;
  ensureEngineRunning: (sessionId: string) => Promise<{ phase: string }>;
  getEngineNotReadyResponse: (status: { phase: string }) => EngineNotReadyResponse;
  getRuntime: () => Pick<
    CoworkEngineRouter,
    'runGoalCommand' | 'runGoalAction' | 'setPlanMode' | 'hydrateSessionModes' | 'isSessionActive'
  >;
}

function parseOptionalRef(raw: unknown): CoworkGoalRef | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as { id?: unknown; revision?: unknown };
  if (typeof rec.id !== 'string' || !rec.id.trim()) return undefined;
  if (typeof rec.revision !== 'number' || !Number.isSafeInteger(rec.revision) || rec.revision < 1) return undefined;
  return { id: rec.id.trim(), revision: rec.revision };
}

export function registerCoworkModeHandlers(deps: CoworkModeHandlerDeps): void {
  const ipc = deps.ipcMain;

  const makeWriteAccessCheck = async (sessionId: string, allowRunning: boolean): Promise<() => void> => {
    const epoch = deps.getRemoteAccountEpoch();
    if (!deps.canViewCoworkSession(sessionId)) throw new Error(t('authAccountChanged'));
    await deps.reconcileLocalMode(sessionId);
    return () => {
      if (epoch !== deps.getRemoteAccountEpoch()) throw new Error(t('authAccountChanged'));
      deps.assertLocalModeAccess(sessionId, allowRunning);
    };
  };

  ipc.handle(CoworkIpcChannel.GoalCommand, async (
    _event,
    options: { sessionId?: unknown; command?: unknown } | undefined,
  ) => {
    try {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      const command = typeof options?.command === 'string' ? options.command.trim() : '';
      if (!sessionId || !command) {
        return {
          success: false,
          error: 'Session id and goal command are required.',
        };
      }
      const control = parseGoalControlCommand(command);
      const checkAccess = await makeWriteAccessCheck(sessionId, !!control && control.kind !== GoalCommandKind.Resume);
      checkAccess();
      const engineStatus = await deps.ensureEngineRunning(sessionId);
      if (engineStatus.phase !== 'running') {
        return deps.getEngineNotReadyResponse(engineStatus);
      }
      const runtime = deps.getRuntime();
      const action = command.split(/\s+/, 2)[1] ?? 'status';
      console.debug('[CoworkGoal] goal command IPC received.', `Session ${sessionId}.`, `Action ${action}.`);
      checkAccess();
      const result = await runtime.runGoalCommand(sessionId, command, checkAccess);
      checkAccess();
      return {
        success: true,
        goal: result.goal,
        ...(result.message ? { message: result.message } : {}),
        isRunning: runtime.isSessionActive(sessionId),
      };
    } catch (error) {
      console.error('[CoworkGoal] goal command IPC failed:', error);
      return {
        success: false,
        code: readGoalErrorCode(error),
        error: error instanceof Error ? error.message : 'Failed to run goal command',
      };
    }
  });

  ipc.handle(CoworkIpcChannel.GoalAction, async (
    _event,
    options: Record<string, unknown> | undefined,
  ) => {
    try {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      const action = options?.action;
      if (!sessionId || !isCoworkGoalActionKind(action)) {
        return {
          success: false,
          error: 'Session id and valid goal action are required.',
        };
      }
      const request: CoworkGoalActionRequest = {
        sessionId,
        action,
        ref: parseOptionalRef(options?.ref),
        ...(typeof options?.objective === 'string' ? { objective: options.objective } : {}),
        ...(typeof options?.maxGoalRounds === 'number'
          && Number.isSafeInteger(options.maxGoalRounds)
          && options.maxGoalRounds >= 1
          ? { maxGoalRounds: options.maxGoalRounds }
          : {}),
      };
      const checkAccess = await makeWriteAccessCheck(sessionId,
        action !== CoworkGoalActionKind.Create && action !== CoworkGoalActionKind.Resume);
      checkAccess();
      const engineStatus = await deps.ensureEngineRunning(sessionId);
      if (engineStatus.phase !== 'running') {
        return deps.getEngineNotReadyResponse(engineStatus);
      }
      const runtime = deps.getRuntime();
      console.debug('[CoworkGoal] goal action IPC received.', `Session ${sessionId}.`, `Action ${action}.`);
      checkAccess();
      const result = await runtime.runGoalAction(request, checkAccess);
      checkAccess();
      if (result.stale) {
        return {
          success: false,
          stale: true,
          code: result.code,
          goal: result.goal,
          error: result.message ?? 'Goal state changed; please retry.',
          isRunning: runtime.isSessionActive(sessionId),
        };
      }
      return {
        success: true,
        goal: result.goal,
        isRunning: runtime.isSessionActive(sessionId),
      };
    } catch (error) {
      console.error('[CoworkGoal] goal action IPC failed:', error);
      return {
        success: false,
        code: readGoalErrorCode(error),
        error: error instanceof Error ? error.message : 'Failed to run goal action',
      };
    }
  });

  ipc.handle(CoworkIpcChannel.SetPlanMode, async (
    _event,
    options: { sessionId?: unknown; active?: unknown } | undefined,
  ) => {
    try {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
      if (!sessionId || typeof options?.active !== 'boolean') {
        return {
          success: false,
          error: 'Session id and boolean active flag are required.',
        };
      }
      const checkAccess = await makeWriteAccessCheck(sessionId, true);
      checkAccess();
      const engineStatus = await deps.ensureEngineRunning(sessionId);
      if (engineStatus.phase !== 'running') {
        return deps.getEngineNotReadyResponse(engineStatus);
      }
      const runtime = deps.getRuntime();
      console.debug('[CoworkPlan] set plan mode IPC received.', `Session ${sessionId}.`, `Active ${options.active}.`);
      checkAccess();
      const result = await runtime.setPlanMode(sessionId, options.active, checkAccess);
      checkAccess();
      return {
        success: true,
        plan: result.plan,
        ...(result.outcomeText ? { outcomeText: result.outcomeText } : {}),
      };
    } catch (error) {
      console.error('[CoworkPlan] set plan mode IPC failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to update plan mode',
      };
    }
  });

  ipc.handle(CoworkIpcChannel.HydrateSessionModes, async (
    _event,
    options: { sessionId?: unknown } | undefined,
  ): Promise<{ success: boolean; goal: CoworkGoal | null; plan: CoworkPlanState; live: boolean; error?: string }> => {
    const sessionId = typeof options?.sessionId === 'string' ? options.sessionId.trim() : '';
    if (!sessionId || !deps.canViewCoworkSession(sessionId)) {
      return { success: false, goal: null, plan: { ...DEFAULT_COWORK_PLAN_STATE }, live: false };
    }
    const epoch = deps.getRemoteAccountEpoch();
    const checkAccess = () => {
      if (epoch !== deps.getRemoteAccountEpoch() || !deps.canViewCoworkSession(sessionId)) {
        throw new Error(t('authAccountChanged'));
      }
    };
    try {
      const snapshot = await deps.getRuntime().hydrateSessionModes(sessionId, checkAccess);
      checkAccess();
      return { success: true, ...snapshot };
    } catch (error) {
      return {
        success: false,
        goal: deps.getStoredGoal(sessionId),
        plan: { ...DEFAULT_COWORK_PLAN_STATE },
        live: false,
        error: error instanceof Error ? error.message : 'Failed to hydrate session modes',
      };
    }
  });
}
