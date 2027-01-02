import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import {
  DefaultAgentId,
  DeliveryMode,
  PayloadKind,
  RunDeliveryStatus,
} from '../../../scheduledTask/constants';
import type { ScheduledTask } from '../../../scheduledTask/types';
import { isPopoGroupDelivery } from '../../../shared/im/popoMentions';
import { PlatformRegistry } from '../../../shared/platform';
import type { CoworkStore } from '../../coworkStore';
import { t } from '../../i18n';
import { scheduledImDeliveryInstruction } from '../../im/imScheduledDelivery';
import { scheduledPopoMessage } from '../../im/popoScheduledDelivery';
import { type AutomationOwnershipPort, automationSessionOptions, canUseAutomationSource, imAutomationSourceId, prepareAutomationTurn, scheduledAutomationSourceId } from '../../remote/automationOwnership';
import type { LobsterSchedulerRunResult } from '../../scheduledTask/lobsterScheduler';
import { ScheduledConversationBusy } from '../../scheduledTask/scheduledConversationBusy';
import type { DshRuntimeAdapter } from '../agentEngine/dshRuntimeAdapter';
import type { CoworkStartOptions } from '../agentEngine/types';
import { normalizeCoworkSystemPrompt } from '../coworkSystemPrompt';

type ScheduledRuntime = Pick<DshRuntimeAdapter, 'on' | 'off' | 'startSession' | 'stopSession'>;

export interface ExecuteDshScheduledTaskDeps {
  hostManager: {
    isReady(): boolean;
    start(): Promise<void>;
  };
  runtimeAdapter: ScheduledRuntime;
  coworkStore: AutomationOwnershipPort & Partial<Pick<CoworkStore, 'prepareScheduledTaskSession' | 'getScheduledRunSummary'>>;
  reconcileSession?: (sessionId: string) => Promise<boolean>;
  getDefaultCwd: (agentId?: string) => string;
  getSystemPrompt?: () => string | undefined;
  channelsBridge?: {
    sendProactiveMessage(params: {
      platform: string;
      instanceId?: string;
      chatId: string;
      text: string;
      replyContext?: Record<string, unknown>;
      workspaceRoot?: string;
    }): Promise<unknown>;
  } | null;
  channelsBundleDir?: string | null;
  webhookTimeoutMs?: number;
}

export interface RunScheduledTurnOptions {
  turnOptions?: ReturnType<typeof prepareAutomationTurn> & Pick<CoworkStartOptions, 'imDeliveryInstruction' | 'systemPrompt' | 'workspaceRoot'>;
  timeoutSeconds?: number;
  timeoutMs?: number;
  requestId?: string;
}

export interface ScheduledTaskWebhookPayload {
  taskId: string;
  taskName: string;
  sessionId: string;
  summary: string;
  text: string;
  completedAt: string;
}

const DEFAULT_WEBHOOK_TIMEOUT_MS = 15_000;
const MAX_WEBHOOK_ERROR_SNIPPET = 300;

function resolveTimeoutMs(options?: RunScheduledTurnOptions): { timeoutMs?: number; label?: string } {
  if (
    typeof options?.timeoutMs === 'number'
    && Number.isFinite(options.timeoutMs)
    && options.timeoutMs > 0
  ) {
    const ms = Math.max(1, Math.round(options.timeoutMs));
    return { timeoutMs: ms, label: ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms` };
  }
  if (
    typeof options?.timeoutSeconds === 'number'
    && Number.isFinite(options.timeoutSeconds)
    && options.timeoutSeconds > 0
  ) {
    return {
      timeoutMs: Math.max(1, Math.round(options.timeoutSeconds * 1000)),
      label: `${options.timeoutSeconds}s`,
    };
  }
  return {};
}

/** The start call submits a turn. Its completion, failure and chat-side stop arrive as session events. */
export async function runScheduledTurn(
  runtime: ScheduledRuntime,
  sessionId: string,
  agentId: string,
  prompt: string,
  signal: AbortSignal,
  options?: RunScheduledTurnOptions,
): Promise<boolean> {
  if (signal.aborted) return true;
  const { timeoutMs, label } = resolveTimeoutMs(options);
  let submission: Promise<void> | undefined;
  const wasStopped = await new Promise<boolean>((resolve, reject) => {
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      runtime.off('complete', complete);
      runtime.off('error', fail);
      runtime.off('sessionStopped', stopped);
      signal.removeEventListener('abort', abort);
    };
    const complete = (id: string) => {
      if (settled || id !== sessionId) return;
      settled = true;
      cleanup();
      resolve(false);
    };
    const stopped = (id: string) => {
      if (settled || id !== sessionId) return;
      settled = true;
      cleanup();
      resolve(true);
    };
    const fail = (id: string, message: string) => {
      if (settled || id !== sessionId) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };
    const abort = () => {
      if (settled) return;
      try {
        runtime.stopSession(sessionId);
        stopped(sessionId);
      } catch (error) {
        settled = true;
        cleanup();
        reject(error);
      }
    };

    runtime.on('complete', complete);
    runtime.on('error', fail);
    runtime.on('sessionStopped', stopped);
    signal.addEventListener('abort', abort, { once: true });

    if (timeoutMs !== undefined) {
      timeoutHandle = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          runtime.stopSession(sessionId);
        } catch {
          // Best-effort cancellation of timed-out DSH turn.
        }
        reject(new Error(`Scheduled task timed out after ${label}`));
      }, timeoutMs);
    }

    submission = runtime.startSession(sessionId, prompt, { agentId, autoApprove: true, requestId: options?.requestId, ...options?.turnOptions });
    void submission.catch(error => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
  });
  // The UI completion precedes the request-bound terminal evidence. Keep the scheduler
  // reservation until that observation finishes, including when the next trigger is manual.
  if (!wasStopped && options?.turnOptions?.localTurnEvidence) await submission;
  return wasStopped;
}

/**
 * Deliver a scheduled task completion payload to an HTTP(S) webhook endpoint.
 */
export async function deliverScheduledTaskWebhook(
  rawUrl: string | undefined,
  payload: ScheduledTaskWebhookPayload,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<void> {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!url) {
    throw new Error('Webhook delivery URL is missing');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid webhook URL: "${url}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Webhook URL must use http or https protocol: "${url}"`);
  }

  const timeoutMs =
    typeof options?.timeoutMs === 'number'
    && Number.isFinite(options.timeoutMs)
    && options.timeoutMs > 0
      ? Math.max(1, Math.round(options.timeoutMs))
      : DEFAULT_WEBHOOK_TIMEOUT_MS;

  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => {
    controller.abort(options?.signal?.reason ?? new Error('Webhook delivery aborted'));
  };
  if (options?.signal) {
    if (options.signal.aborted) {
      onParentAbort();
    } else {
      options.signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Webhook delivery timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    const response = await fetch(parsed.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'LobsterAI-Scheduler/1.0',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      const bodyText = await response.text().catch(() => '');
      const snippet = bodyText.trim().slice(0, MAX_WEBHOOK_ERROR_SNIPPET);
      throw new Error(
        `Webhook returned HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`,
      );
    }
  } catch (error) {
    if (timedOut) {
      throw new Error(`Webhook delivery timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Full execution handler for `LobsterScheduler` backed by DSH:
 * appends to the task's Cowork conversation using the current workspace and model,
 * runs the auto-approved turn with `timeoutSeconds`, and performs Announce or
 * Webhook delivery.
 */
export async function executeDshScheduledTask(
  deps: ExecuteDshScheduledTaskDeps,
  task: ScheduledTask,
  signal: AbortSignal,
  runId: string,
): Promise<LobsterSchedulerRunResult> {
  signal.throwIfAborted();
  if (!deps.hostManager.isReady()) {
    await deps.hostManager.start();
  }
  signal.throwIfAborted();

  const store = deps.coworkStore;
  const sourceId = scheduledAutomationSourceId(task.id);
  const agentId = task.agentId || DefaultAgentId;
  const creationOptions = automationSessionOptions(store, sourceId);
  if (store.agentOwnership?.canView(agentId, creationOptions.owner) === false) {
    console.warn(`[DshScheduledTurn] Agent access denied task=${task.id} agent=${agentId} sourceBound=${!!creationOptions.owner}`);
    throw new Error('Scheduled task agent is unavailable');
  }
  const { payload } = task;
  const promptText = payload.kind === PayloadKind.AgentTurn ? payload.message : payload.text;
  const popoGroup = task.delivery.mode === DeliveryMode.Announce && isPopoGroupDelivery(task.delivery.channel, task.delivery.to);
  const imDeliveryInstruction = scheduledImDeliveryInstruction(task.delivery);
  const modelOverride =
    payload.kind === PayloadKind.AgentTurn
    && typeof payload.model === 'string'
    && payload.model.trim().length > 0
      ? payload.model.trim()
      : undefined;
  const timeoutSeconds =
    payload.kind === PayloadKind.AgentTurn
    && typeof payload.timeoutSeconds === 'number'
    && Number.isFinite(payload.timeoutSeconds)
    && payload.timeoutSeconds > 0
      ? payload.timeoutSeconds
      : undefined;

  const workingDirectory =
    payload.kind === PayloadKind.AgentTurn ? payload.workingDirectory?.trim() : undefined;
  if (workingDirectory) {
    let isValidDirectory = false;
    if (isAbsolute(workingDirectory)) {
      try {
        isValidDirectory = statSync(workingDirectory, { throwIfNoEntry: false })?.isDirectory() === true;
      } catch {
        isValidDirectory = false;
      }
    }
    if (!isValidDirectory) {
      throw new Error(`Scheduled task working directory is unavailable: ${workingDirectory}`);
    }
  }
  const cwd = workingDirectory || deps.getDefaultCwd(agentId);

  if (!store.prepareScheduledTaskSession || !store.getScheduledRunSummary) {
    throw new Error('Scheduled task conversation store is unavailable.');
  }
  const blocked = (sessionId: string): LobsterSchedulerRunResult => ({
    sessionId, blockedBeforeDispatch: true, error: t('scheduledPreviousRunUnconfirmed'),
    deliveryStatus: RunDeliveryStatus.NotRequested,
  });
  const rawSystemPrompt = deps.getSystemPrompt?.();
  const systemPrompt = rawSystemPrompt !== undefined
    ? (normalizeCoworkSystemPrompt(rawSystemPrompt, rawSystemPrompt) ?? '')
    : undefined;
  let sessionId: string;
  try {
    sessionId = store.prepareScheduledTaskSession({
      taskId: task.id,
      agentId,
      title: `[${t('cronSessionPrefix')}] ${task.name}`,
      cwd,
      modelOverride,
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    });
  } catch (error) {
    if (!(error instanceof ScheduledConversationBusy)) throw error;
    return blocked(error.sessionId);
  }

  let stopped = false;
  try {
    const turnOptions = prepareAutomationTurn(store, sessionId, sourceId);
    if (turnOptions.localTurnEvidence && store.remote
      && (store.remote.activeDecisionRun(sessionId) || store.remote.get(`inputFence:${sessionId}`))) {
      // startSession rotates the native session. Recover the previous request while
      // its binding is still intact and before appending another user message.
      await store.remote.waitRunRecovery();
      signal.throwIfAborted();
      if (!await deps.reconcileSession?.(sessionId)) return blocked(sessionId);
      signal.throwIfAborted();
      turnOptions.checkAccount?.();
    }
    // A delayed reconciliation must not extend the one-shot deadline.
    const waiting = task.state?.waitingRun;
    if (waiting?.id === runId && Date.now() >= waiting.expiresAtMs) return blocked(sessionId);
    stopped = await runScheduledTurn(
      deps.runtimeAdapter,
      sessionId,
      agentId,
      promptText,
      signal,
      {
        timeoutSeconds,
        requestId: runId,
        turnOptions: {
          ...turnOptions,
          ...(imDeliveryInstruction ? { imDeliveryInstruction } : {}),
          ...(cwd ? { workspaceRoot: cwd } : {}),
          ...(systemPrompt !== undefined ? { systemPrompt } : {}),
        },
      },
    );
  } catch (error) {
    if (signal.aborted) {
      return { sessionId, stopped: true, deliveryStatus: RunDeliveryStatus.NotRequested };
    }
    return {
      sessionId,
      error: error instanceof Error ? error.message : String(error),
      deliveryStatus: RunDeliveryStatus.NotRequested,
    };
  }
  if (stopped || signal.aborted || !canUseAutomationSource(store, sourceId)) {
    return { sessionId, stopped: true, deliveryStatus: RunDeliveryStatus.NotRequested };
  }

  const summary = store.getScheduledRunSummary(sessionId, runId);

  let deliveryStatus: RunDeliveryStatus = RunDeliveryStatus.NotRequested;
  let deliveryError: string | null = null;
  if (
    task.delivery.mode === DeliveryMode.Announce
    && task.delivery.channel
    && task.delivery.to
  ) {
    try {
      if (!deps.channelsBundleDir || !deps.channelsBridge) throw new Error(t('dshChannelsUnavailable'));
      const platform = PlatformRegistry.platformOfChannel(task.delivery.channel) ?? task.delivery.channel;
      if (!canUseAutomationSource(store, imAutomationSourceId(platform, task.delivery.accountId))) throw new Error('Delivery channel belongs to another account');
      const text = summary || `[${task.name}] Completed.`;
      const message = popoGroup ? scheduledPopoMessage(task.delivery, promptText, text) : { text };
      await deps.channelsBridge.sendProactiveMessage({
        platform: task.delivery.channel,
        instanceId: task.delivery.accountId,
        chatId: task.delivery.to,
        ...message,
        workspaceRoot: cwd,
      });
      deliveryStatus = RunDeliveryStatus.Delivered;
    } catch (error) {
      deliveryStatus = RunDeliveryStatus.NotDelivered;
      deliveryError = error instanceof Error ? error.message : String(error);
    }
  } else if (task.delivery.mode === DeliveryMode.Webhook) {
    try {
      await deliverScheduledTaskWebhook(
        task.delivery.to,
        {
          taskId: task.id,
          taskName: task.name,
          sessionId,
          summary,
          text: summary || `[${task.name}] Completed.`,
          completedAt: new Date().toISOString(),
        },
        { timeoutMs: deps.webhookTimeoutMs, signal },
      );
      deliveryStatus = RunDeliveryStatus.Delivered;
    } catch (error) {
      deliveryStatus = RunDeliveryStatus.NotDelivered;
      deliveryError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    sessionId,
    summary,
    deliveryStatus,
    deliveryError,
  };
}
