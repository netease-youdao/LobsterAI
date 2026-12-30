import * as fs from 'fs';

import { AgentId } from '../../../shared/agent/constants';
import { SubagentRunStatusValue } from '../../../shared/cowork/constants';
import { DSH_SESSION_ID_PREFIX } from '../../../shared/dshEngine/hostConstants';
import type {
  Agent,
  CoworkExecutionMode,
  CoworkMessage,
  CoworkSession,
  CreateCoworkSessionOptions,
} from '../../coworkStore';
import type { SubagentRunWithParent } from '../../subagentRunStore';
import { stripDshSessionPrefix } from '../agentEngine/dshRuntimeAdapter';
import type { DshHostManager } from './dshHostManager';
import type { DshTypertClient } from './dshTypertClient';

const MAX_PROMOTED_TITLE_CHARS = 80;

function isExistingDirectory(dirPath: string | null | undefined): dirPath is string {
  if (typeof dirPath !== 'string' || !dirPath.trim()) return false;
  try {
    return fs.existsSync(dirPath.trim()) && fs.statSync(dirPath.trim()).isDirectory();
  } catch {
    return false;
  }
}

export function derivePromotedSessionTitle(run: Pick<SubagentRunWithParent, 'label' | 'task' | 'parentTitle'>): string {
  const candidates = [
    run.label?.trim(),
    run.task?.replace(/\r\n?/g, '\n').split('\n')[0]?.trim(),
    run.parentTitle?.trim(),
  ];
  for (const candidate of candidates) {
    if (candidate) {
      return candidate.length > MAX_PROMOTED_TITLE_CHARS
        ? `${candidate.slice(0, MAX_PROMOTED_TITLE_CHARS - 1).trimEnd()}…`
        : candidate;
    }
  }
  return 'Delegated conversation';
}

export interface DelegatedRunPromoterCoworkStorePort {
  getSession(sessionId: string, messageLimit?: number): CoworkSession | null | undefined;
  getAgent?(agentId: string): Agent | null | undefined;
  createSession(
    title: string,
    cwd: string,
    systemPrompt?: string,
    executionMode?: CoworkExecutionMode,
    activeSkillIds?: string[],
    agentId?: string,
    modelOverride?: string,
    options?: CreateCoworkSessionOptions,
  ): CoworkSession;
  addMessage(
    sessionId: string,
    message: {
      type: CoworkMessage['type'];
      content: string;
      metadata?: Record<string, unknown>;
    },
    timestamp?: number,
  ): CoworkMessage;
  updateSession(
    sessionId: string,
    updates: { claudeSessionId?: string | null },
  ): void;
}

export interface DelegatedRunPromoterSubagentPort {
  getSubagentRunWithParent(runId: string): SubagentRunWithParent | null;
  getSubTaskHistory(parentSessionId: string, runId: string): Promise<CoworkMessage[]>;
  setPromotedSession(runId: string, promotedSessionId: string): void;
}

export interface DshDelegatedRunPromoterDeps {
  coworkStore: DelegatedRunPromoterCoworkStorePort;
  subagentSessions: DelegatedRunPromoterSubagentPort;
  hostManager: Pick<DshHostManager, 'isReady' | 'start' | 'bindSessionContext'> & {
    getClient(): Pick<DshTypertClient, 'forkSession'>;
  };
  beginPendingDshBinding?: (sourceDshSessionId: string) => () => void;
  recordLocalBinding?: (coworkSessionId: string, dshSessionId: string) => void;
  syncSessionTitleToDsh?: (coworkSessionId: string, title: string) => void;
  onSessionsChanged?: (sessionIds: string[]) => void;
}

export class DshDelegatedRunPromoter {
  constructor(private readonly deps: DshDelegatedRunPromoterDeps) {}

  async promoteRun(
    parentSessionId: string,
    runId: string,
    checkAccess?: () => void,
  ): Promise<CoworkSession> {
    checkAccess?.();
    const run = this.deps.subagentSessions.getSubagentRunWithParent(runId);
    if (!run || run.parentSessionId !== parentSessionId) {
      throw new Error('Delegated task does not belong to this session');
    }
    if (run.status === SubagentRunStatusValue.Running) {
      throw new Error('Wait for the delegated task to finish before continuing as an independent conversation');
    }

    const parentSession = this.deps.coworkStore.getSession(parentSessionId, 0);
    const requestedAgentId = run.agentId?.trim() || AgentId.Main;
    const targetAgent = this.deps.coworkStore.getAgent?.(requestedAgentId) ?? null;
    const effectiveAgentId = targetAgent ? targetAgent.id : AgentId.Main;
    const cwd = isExistingDirectory(targetAgent?.workingDirectory)
      ? targetAgent.workingDirectory.trim()
      : (parentSession?.cwd ?? '');
    const title = derivePromotedSessionTitle(run);
    const executionMode: CoworkExecutionMode = parentSession?.executionMode ?? 'local';
    const systemPrompt = targetAgent?.systemPrompt ?? '';
    const activeSkillIds = Array.isArray(targetAgent?.skillIds) ? [...targetAgent.skillIds] : [];
    const modelOverride = targetAgent?.model ?? '';

    const messages = await this.deps.subagentSessions.getSubTaskHistory(parentSessionId, runId);
    checkAccess?.();

    const promoted = this.deps.coworkStore.createSession(
      title,
      cwd,
      systemPrompt,
      executionMode,
      activeSkillIds,
      effectiveAgentId,
      modelOverride,
      {
        inheritOwnershipFromSessionId: parentSessionId,
        ...(parentSession?.permissionPreset ? { permissionPreset: parentSession.permissionPreset } : {}),
      },
    );

    const baseTimestamp = Math.max(Date.now(), promoted.createdAt);
    if (messages.length > 0) {
      for (let index = 0; index < messages.length; index += 1) {
        const msg = messages[index];
        const safeMeta = msg.metadata
          ? { ...(msg.metadata as Record<string, unknown>), isStreaming: false }
          : undefined;
        this.deps.coworkStore.addMessage(
          promoted.id,
          {
            type: msg.type,
            content: msg.content,
            ...(safeMeta ? { metadata: safeMeta } : {}),
          },
          baseTimestamp + index,
        );
      }
    } else if (run.task?.trim()) {
      this.deps.coworkStore.addMessage(
        promoted.id,
        {
          type: 'user',
          content: run.task.trim(),
        },
        baseTimestamp,
      );
    }

    const isNativeDshRun = run.id === run.sessionKey && run.id.startsWith(DSH_SESSION_ID_PREFIX);
    if (isNativeDshRun) {
      const childDshId = stripDshSessionPrefix(run.id);
      const finishBinding = this.deps.beginPendingDshBinding?.(childDshId);
      try {
        if (!this.deps.hostManager.isReady()) {
          await this.deps.hostManager.start();
        }
        checkAccess?.();
        const client = this.deps.hostManager.getClient();
        const forked = await client.forkSession({ sessionId: childDshId });
        checkAccess?.();
        await this.deps.hostManager.bindSessionContext({
          sessionId: forked.sessionId,
          sideChat: false,
          coworkSessionId: promoted.id,
          agentId: effectiveAgentId,
          workspaceDir: cwd,
        });
        checkAccess?.();
        const storedId = DSH_SESSION_ID_PREFIX + forked.sessionId;
        this.deps.coworkStore.updateSession(promoted.id, { claudeSessionId: storedId });
        this.deps.recordLocalBinding?.(promoted.id, forked.sessionId);
        this.deps.syncSessionTitleToDsh?.(promoted.id, promoted.title);
        promoted.claudeSessionId = storedId;
      } catch (error) {
        console.warn(
          `[DshDelegatedPromoter] Failed to fork native DSH child session ${childDshId}; promoted session will resume from local history:`,
          error,
        );
      } finally {
        finishBinding?.();
      }
    }

    this.deps.subagentSessions.setPromotedSession(runId, promoted.id);
    this.deps.onSessionsChanged?.([promoted.id]);
    return this.deps.coworkStore.getSession(promoted.id, Number.MAX_SAFE_INTEGER) ?? promoted;
  }
}
