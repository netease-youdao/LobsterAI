/**
 * @lobsterai/dsh-bundle — Enhanced Compaction Engine Plugin
 *
 * Subclasses DSH's `BasicCompactionEngine` directly in `preset-lobsterai`'s
 * isolated `compaction` group so BOTH automatic compaction (`agent/pre-step`,
 * `agent/request`, `agent/request-finish`) and manual `/compact` (`compactNow`)
 * share one unified, session-window-aware engine with:
 * - Explicit `agent.session.id` window lookup (never relying on ambient
 *   `currentInitiator()`, which is `undefined` during manual `/compact`)
 * - Model-selection-aware summary target routing (e.g. switching to a 1M model
 *   and running `/compact` routes summary to the newly selected 1M model)
 * - Automatic thinking-level downgrade to the model's lowest supported effort
 * - Cache-reusing single-shot fast path with Map-Reduce chunked fallback
 *   (including slicing a single oversized message/tool output)
 * - CJK-aware + incoming-message-aware pre-step proactive compaction
 * - Post-compaction preflight retry gate so overflow recovery never loops on a
 *   single oversized turn input that still exceeds the context window
 */

import { createHash } from 'node:crypto';

import {
  isCompactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction';
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic';
import {
  BlockAssembler,
  CONTEXT_WINDOW_EXCEEDED_CODE,
  LlmError,
  contentHasImage,
  errorChain,
  isAgentLoopRequest,
  markAgentLoopRequest,
} from '@deepseek-ai/dsh-llm';
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store';
import { renderPrompt } from '@deepseek-ai/dsh-system-prompt';

import {
  COMPACTION_INSTRUCTION,
  COMPACTION_TRIGGER,
  buildChunkSummaryPrompt,
  estimateNodeRetainTokens,
  evaluatePostCompactionPressure,
  evaluatePreStepPressure,
  lastAssistantSurfaceTokens,
  nodesInSurfaceRange,
  planSummaryChunks,
  resolveCompactionBudgets,
  resolveCompactionTarget,
  resolveRejectedOffFallback,
  resolveRetainUnitScale,
  resolveSummaryReasoningEffort,
  selectOpenTurnHistory,
  shouldCompactHistoryRange,
  shouldRetryAfterOverflowCompaction,
} from './compaction-helpers.mjs';
import { expandLegacyCheckpoints } from './legacy-context-messages.mjs';
import { limitFirstLegacyTurn, restoreLegacyContext } from './legacy-context-repair.mjs';
import {
  estimateAssembledRequestTokens,
  evaluatePreflightContextBudget,
} from './model-bridge-helpers.mjs';
import { getHostState } from './shared-state.mjs';

const MAX_CHUNK_SPLIT_DEPTH = 2;
// Change the record version if the rolling-summary prompt or payload becomes incompatible.
const CHUNK_CHECKPOINT = 'plugin:lobsterai/compaction-chunk-v2';

function checkpointHash(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function readChunkCheckpoints(session) {
  const checkpoints = new Map();
  for (let seq = session.seq - 1; seq >= session.inheritedEventCount; seq--) {
    const event = session.eventAt(seq);
    // A committed surface replacement already carries the authoritative summary.
    if (event.type === 'compaction/summary') break;
    if (event.type !== CHUNK_CHECKPOINT || !event.ignorable) continue;
    const { key, summary } = event.data ?? {};
    if (typeof key === 'string' && Array.isArray(summary) && summary.length
      && summary.every(block => block?.type === 'text' && typeof block.text === 'string')
      && !checkpoints.has(key)) checkpoints.set(key, summary);
  }
  return checkpoints;
}

const SUMMARY_OUTPUT_LIMIT = 'MAX_TOKENS';

function getRoutedTarget(session) {
  const config = session.requestHeader()?.config;
  if (!config || !config.provider || !config.model) return undefined;
  return { provider: config.provider, model: config.model };
}

function getSelectedTarget(agent) {
  const current = agent?.model?.current?.();
  if (current && typeof current.provider === 'string' && current.provider && typeof current.model === 'string' && current.model) {
    return { provider: current.provider, model: current.model };
  }
  return undefined;
}

function getFallbackTarget(agent) {
  const provider = agent?.options?.provider;
  const model = agent?.options?.model;
  if (typeof provider === 'string' && provider && typeof model === 'string' && model) {
    return { provider, model };
  }
  return undefined;
}

function resolvePolicy(config, target) {
  const override = target
    ? config.modelPolicies.find((p) => p.provider === target.provider && p.model === target.model)
    : undefined;
  return {
    thresholdRatio: override?.thresholdRatio ?? config.thresholdRatio,
    headroomTokens: override?.headroomTokens ?? config.headroomTokens,
    ...(override?.retainTokens !== undefined
      ? { retainTokens: override.retainTokens }
      : override?.retainRatio !== undefined
        ? { retainRatio: override.retainRatio }
        : config.retainTokens !== undefined
          ? { retainTokens: config.retainTokens }
          : { retainRatio: config.retainRatio }),
    summarizationProvider: override?.summarizationProvider ?? config.summarizationProvider,
    summarizationModel: override?.summarizationModel ?? config.summarizationModel,
    maxTokens: override?.maxTokens ?? config.maxTokens,
    // RC.1 removed compactionRetries. LobsterAI still allows one extra
    // bounded pressure pass after a successful but insufficient reduction.
    compactionRetries: 1,
    maxOverflowRetries: override?.maxOverflowRetries ?? config.maxOverflowRetries,
  };
}

function deriveSurfaceMessages(session) {
  const messages = [];
  for (const seq of session.surface.nodes) {
    const derived = session.deriveEventMessage(session.eventAt(seq));
    if (derived !== null) messages.push(derived);
  }
  return messages;
}

function toFinishError(finish) {
  if (!finish) return undefined;
  switch (finish.kind) {
    case 'error':
    case 'aborted':
      return LlmError.fromFailure(finish.failure);
    case 'max-tokens': {
      const err = new Error('summarization truncated at the token cap (incomplete checkpoint)');
      err.code = SUMMARY_OUTPUT_LIMIT;
      return err;
    }
    default:
      return undefined;
  }
}

function extractSummaryBlocks(blocks) {
  if (contentHasImage(blocks)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT');
  }
  const textBlocks = blocks.filter((block) => block.type === 'text');
  if (!textBlocks.some((block) => typeof block.text === 'string' && block.text.trim().length > 0)) {
    throw new Error('summarization produced no text summary content');
  }
  return textBlocks;
}

function mergeUsage(acc, usage) {
  if (!usage || typeof usage !== 'object') return acc;
  const next = acc ? { ...acc } : { inputTokens: 0, outputTokens: 0 };
  if (typeof usage.inputTokens === 'number') {
    next.inputTokens = (next.inputTokens ?? 0) + usage.inputTokens;
  }
  if (typeof usage.outputTokens === 'number') {
    next.outputTokens = (next.outputTokens ?? 0) + usage.outputTokens;
  }
  if (typeof usage.cacheReadTokens === 'number') {
    next.cacheReadTokens = (next.cacheReadTokens ?? 0) + usage.cacheReadTokens;
  }
  if (typeof usage.cacheWriteTokens === 'number') {
    next.cacheWriteTokens = (next.cacheWriteTokens ?? 0) + usage.cacheWriteTokens;
  }
  return next;
}

function isContextOverflowError(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.code === CONTEXT_WINDOW_EXCEEDED_CODE) return true;
  if (error.failure && error.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE) return true;
  return false;
}

function isSingleCompactCheckpointSpan(session, nodes, firstIdx, endIdx) {
  if (endIdx !== firstIdx) return false;
  const onlyEvent = session.eventAt(nodes[firstIdx]);
  return onlyEvent.type === 'user/message' && isCompactCheckpointSource(onlyEvent.data?.source);
}

/**
 * Keep the latest result and its tool call together. compactRegion further
 * restricts this proposal to history that can be replaced in the open turn.
 */
function selectOverflowBalancedRange(session) {
  const nodes = session.surface.nodes;
  if (nodes.length === 0) return null;
  const headEvent = session.eventAt(nodes[0]);
  const firstIdx = headEvent.type === 'system/message' ? 1 : 0;
  if (nodes.length <= firstIdx + 1) return null;

  let keepFromIdx = nodes.length - 1;
  if (keepFromIdx <= firstIdx) return null;

  while (keepFromIdx > firstIdx && !toolPairingBalancedBefore(session, nodes[keepFromIdx])) {
    keepFromIdx -= 1;
  }
  if (keepFromIdx <= firstIdx) return null;

  const endIdx = keepFromIdx - 1;
  if (endIdx < firstIdx) return null;
  if (isSingleCompactCheckpointSpan(session, nodes, firstIdx, endIdx)) return null;
  if (!toolPairingBalancedBefore(session, nodes[firstIdx])) return null;
  if (!toolPairingBalancedAfter(session, nodes[endIdx])) return null;
  return {
    start: nodes[firstIdx],
    end: nodes[endIdx],
  };
}

/**
 * Select a balanced surface span while retaining a realistic verbatim recent
 * tail. Uses `Math.max(meteredTokens, preflightEstimate) * unitScale` per node
 * so CJK/JSON conversations and route-priced images both respect `retainTokens`
 * without retaining 1.5-2.8x more real tokens than budgeted.
 */
function selectCompactableRangeFromMeasurement(session, measurement, retainTokens, options = {}) {
  const pricedNodes = measurement?.nodes;
  if (!Array.isArray(pricedNodes) || pricedNodes.length === 0) return null;
  const surfaceNodes = session.surface.nodes;
  if (
    surfaceNodes.length !== pricedNodes.length
    || surfaceNodes.some((seq, index) => seq !== pricedNodes[index]?.seq)
  ) {
    throw new Error('compaction: token-meter surface does not match the current session surface');
  }
  const model = typeof options.model === 'string' ? options.model : '';
  const unitScale = typeof options.unitScale === 'number' && Number.isFinite(options.unitScale)
    ? options.unitScale
    : 1;
  const firstIdx = session.eventAt(surfaceNodes[0]).type === 'system/message' ? 1 : 0;
  let accumulated = 0;
  let keepFromIdx = pricedNodes.length;
  for (let index = pricedNodes.length - 1; index >= 0; index -= 1) {
    const message = session.deriveEventMessage(session.eventAt(surfaceNodes[index]));
    accumulated += estimateNodeRetainTokens({
      meteredTokens: pricedNodes[index].tokens,
      message,
      model,
      unitScale,
    });
    keepFromIdx = index;
    if (accumulated >= retainTokens) break;
  }
  if (keepFromIdx <= firstIdx) return null;
  while (keepFromIdx > firstIdx && !toolPairingBalancedBefore(session, surfaceNodes[keepFromIdx])) {
    keepFromIdx -= 1;
  }
  if (keepFromIdx <= firstIdx) return null;
  const endIdx = keepFromIdx - 1;
  if (isSingleCompactCheckpointSpan(session, surfaceNodes, firstIdx, endIdx)) return null;
  return {
    start: surfaceNodes[firstIdx],
    end: surfaceNodes[endIdx],
  };
}

/**
 * Select all completed non-system balanced surface nodes when retaining a
 * verbatim tail leaves nothing compactable (e.g. a single heavy prior turn
 * already exceeding the threshold, or a very large incoming message).
 */
function selectFullHistoryBalancedRange(session) {
  const nodes = session.surface.nodes;
  if (nodes.length === 0) return null;
  const headEvent = session.eventAt(nodes[0]);
  const firstIdx = headEvent.type === 'system/message' ? 1 : 0;
  if (nodes.length <= firstIdx) return null;

  let endIdx = nodes.length - 1;
  while (endIdx >= firstIdx && !toolPairingBalancedAfter(session, nodes[endIdx])) {
    endIdx -= 1;
  }
  if (endIdx < firstIdx) return null;
  if (isSingleCompactCheckpointSpan(session, nodes, firstIdx, endIdx)) return null;
  if (!toolPairingBalancedBefore(session, nodes[firstIdx])) return null;
  if (!toolPairingBalancedAfter(session, nodes[endIdx])) return null;
  return {
    start: nodes[firstIdx],
    end: nodes[endIdx],
  };
}

export class LobsterCompactionEngine extends BasicCompactionEngine {
  static inject = [...BasicCompactionEngine.inject, 'agents', 'attachments'];
  static Config = BasicCompactionEngine.Config;

  constructor(ctx, config = {}) {
    const autoEnabled = config?.auto ?? true;
    super(ctx, { ...(config ?? {}), auto: false });
    this._autoEnabled = autoEnabled;
    this._state = getHostState(ctx);
    /** @type {Map<string, string>} */
    this._activeTriggers = new Map();
    this._truncatedPreSteps = new WeakSet();
    this._summaryEfforts = new WeakMap();
    ctx.on('llm/stream', (options, next) => {
      const messages = expandLegacyCheckpoints(options.messages);
      if (messages === options.messages) return next();
      const replay = Object.freeze({ ...options, messages: Object.freeze(messages) });
      return ctx.llm.stream(isAgentLoopRequest(options) ? markAgentLoopRequest(replay) : replay);
    }, { prepend: true });
    ctx.on('agent/created', async ({ agent }) => {
      try {
        await restoreLegacyContext(ctx, agent.session);
      } catch (error) {
        ctx.logger.warn('Could not restore the OpenClaw context boundary for %s: %s', agent.session.id, error?.message);
      }
    });
    if (this._autoEnabled) {
      this._installAutomaticCompaction();
    }
  }

  _withTrigger(sessionId, trigger, fn) {
    const sid = typeof sessionId === 'string' ? sessionId : '';
    const prev = sid ? this._activeTriggers.get(sid) : undefined;
    if (sid) this._activeTriggers.set(sid, trigger);
    const restore = () => {
      if (!sid) return;
      if (prev === undefined) this._activeTriggers.delete(sid);
      else this._activeTriggers.set(sid, prev);
    };
    try {
      const result = fn();
      if (result && typeof result.then === 'function') {
        return result.finally(restore);
      }
      restore();
      return result;
    } catch (error) {
      restore();
      throw error;
    }
  }

  _resolveWindow(provider, model, sessionId) {
    try {
      return this._state.resolveSessionModelWindow?.(provider, model, sessionId) ?? null;
    } catch {
      return null;
    }
  }

  _installAutomaticCompaction() {
    const { ctx } = this;
    const logResult = (result, trigger) => {
      ctx.logger.info(
        `[LobsterAI:Compaction] (${trigger}): shadowed ${result.shadowedSeqs.length} surface nodes `
        + `(seqs ${result.shadowedRange.start}-${result.shadowedRange.end}, ~${result.shadowedTokenCount} tokens)`,
      );
    };

    // DSH 0.3 appends replacements and retirements after the original system
    // head. Count the current assembly once, as it would be rebuilt after a
    // compaction. The actual wire request still has its own full budget check.
    const stepPrompts = new WeakMap();
    ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
      const presentation = await next();
      if (context?.signal && context.agent) stepPrompts.set(context.signal, presentation);
      return presentation;
    }, { prepend: true });

    // 0.3 puts unadmitted claims back at the head of the queue before agent/error.
    // Only remove the exact inputs our budget check rejected. Keep later prompts,
    // background notices and claims restored after unrelated/transient failures.
    const rejectedInputs = new WeakMap();
    ctx.on('agent/error', ({ agent, error }) => {
      const inputs = rejectedInputs.get(error);
      if (!inputs) return;
      rejectedInputs.delete(error);
      for (const id of inputs) agent.inbox.remove(id);
    });

    ctx.on('agent/pre-step', async ({ agent, messages, modelSelection, signal }, next) => {
      this._truncatedPreSteps.delete(agent);
      const header = agent.session.requestHeader();
      const presentation = stepPrompts.get(signal);
      stepPrompts.delete(signal);
      // Reject an oversized new input BEFORE compacting prior history or
      // appending the rejected message to model history. This avoids paying for
      // a futile prior-history summary when the incoming turn alone cannot fit
      // inside the selected session window (even with zero history).
      if (!signal.aborted && messages?.length && modelSelection) {
        const { provider, model } = modelSelection;
        const win = this._resolveWindow(provider, model, agent.session.id);
        if (win) {
          const systemMessages = [];
          if (presentation) {
            const text = renderPrompt(presentation);
            if (text) systemMessages.push({ role: 'system', content: [{ type: 'text', text }] });
          } else if (agent.session.surface.nodes.length > 0) {
            const head = agent.session.eventAt(agent.session.surface.nodes[0]);
            if (head?.type === 'system/message' && head.data?.message) {
              systemMessages.push(head.data.message);
            }
          }
          const preflightMessages = systemMessages.length > 0 ? [...systemMessages, ...messages] : messages;
          const budget = evaluatePreflightContextBudget({
            options: {
              provider,
              model,
              messages: preflightMessages,
              ...(Array.isArray(header?.tools) && header.tools.length > 0 ? { tools: header.tools } : {}),
            },
            contextWindow: win.sessionWindow,
            defaultMaxTokens: win.defaultMaxTokens,
          });
          if (!budget.allowed) {
            const error = new LlmError(budget.message, CONTEXT_WINDOW_EXCEEDED_CODE);
            rejectedInputs.set(error, messages.filter((message) => message.source?.kind === 'user').map((message) => message.id));
            throw error;
          }
        }
      }
      if (!signal.aborted) {
        const routed = getRoutedTarget(agent.session);
        const isSwitchingModel = Boolean(
          routed
          && modelSelection?.provider
          && modelSelection?.model
          && (routed.provider !== modelSelection.provider || routed.model !== modelSelection.model),
        );
        // When switching models on this step, defer pressure compaction to
        // `agent/request` so model-switch failure preserves DSH's
        // `MODEL_SWITCH_COMPACTION_FAILED` contract.
        const pressureHeader = header !== undefined && routed !== undefined
          ? header
          : (agent.session.surface.nodes.length > 0 && modelSelection?.provider && modelSelection?.model
              ? { config: { provider: modelSelection.provider, model: modelSelection.model } }
              : undefined);
        if (pressureHeader !== undefined && !isSwitchingModel) {
          try {
            const result = await this._withTrigger(
              agent.session.id,
              COMPACTION_TRIGGER.Pressure,
              () => this.compactPressure(agent, pressureHeader, signal, false, {
                incomingMessages: messages,
                isSyntheticHeader: header === undefined,
              }),
            );
            if (result !== null) logResult(result, 'step pressure');
          } catch (error) {
            if (error?.code === SUMMARY_OUTPUT_LIMIT) this._truncatedPreSteps.add(agent);
            const targetKey = error && typeof error === 'object' && typeof error.targetKey === 'string'
              ? error.targetKey
              : undefined;
            if (!targetKey || !this.warnedPressureConfigTargets.has(targetKey)) {
              if (targetKey) this.warnedPressureConfigTargets.add(targetKey);
              const message = error instanceof Error ? error.message : String(error);
              ctx.logger.warn(`[LobsterAI:Compaction] step compaction failed: ${message}; continuing the turn`);
            }
          }
        }
      }
      return next();
    });

    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.overflowRetries.delete(agent);
    });

    ctx.on('agent/request', async ({ agent, signal }, next) => {
      const config = await next();
      const previous = agent.session.requestHeader();
      if (
        signal.aborted
        || previous === undefined
        || config.provider === ''
        || config.model === ''
        || (previous.config.provider === config.provider && previous.config.model === config.model)
      ) {
        return config;
      }
      try {
        const header = { ...previous, config };
        const result = await this._withTrigger(
          agent.session.id,
          COMPACTION_TRIGGER.ModelSwitch,
          () => this.compactPressure(agent, header, signal, true),
        );
        if (result !== null) logResult(result, 'model switch');
      } catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        throw new LlmError(
          `Cannot switch to ${config.provider}/${config.model}: context compaction failed: ${message}. The previous request model is preserved; retry or select a model with a larger context window.`,
          'MODEL_SWITCH_COMPACTION_FAILED',
          { cause: error },
        );
      }
      return config;
    }, { prepend: true });

    ctx.on('session/event', (session, event) => {
      if (event.type !== 'assistant/message') return;
      const agent = this.overflowAgents.get(session);
      if (agent !== undefined) this.overflowRetries.delete(agent);
    });

    ctx.on('agent/request-finish', async ({ agent, reason, signal }, next) => {
      // A partial max-tokens answer is committed by the loop's continuation
      // path. Only provider-confirmed overflows may retry the entire request.
      if (signal.aborted || (reason.kind !== 'error' && reason.kind !== 'aborted')) return next();
      const { failure } = reason;
      if (failure.code !== CONTEXT_WINDOW_EXCEEDED_CODE) return next();
      // Pressure already tried to summarize this history twice in this step. If
      // the main request also overflows, let the caller see that failure instead
      // of starting the entire paid summary over. A new step can try again.
      if (this._truncatedPreSteps.has(agent)) return next();
      this.overflowAgents.set(agent.session, agent);
      const target = getRoutedTarget(agent.session) ?? getSelectedTarget(agent);
      if (target === undefined) return next();
      const policy = resolvePolicy(this.config, target);
      const retries = this.overflowRetries.get(agent) ?? 0;
      if (retries >= policy.maxOverflowRetries) return next();

      const generation = agent.session.surface.replaceGeneration;
      let result = null;
      let compactionError;
      try {
        result = await this._withTrigger(
          agent.session.id,
          COMPACTION_TRIGGER.ContextOverflow,
          () => this.compactIfNeeded(agent, 'context-overflow', signal, failure?.message),
        );
      } catch (recoveryError) {
        compactionError = recoveryError;
      }

      if (signal.aborted || agent.session.surface.replaceGeneration <= generation) {
        if (compactionError !== undefined) {
          const message = compactionError instanceof Error ? compactionError.message : String(compactionError);
          ctx.logger.warn(
            `[LobsterAI:Compaction] context-overflow compaction failed: ${message}; `
            + `${signal.aborted ? 'cancellation prevents retry' : 'preserving the original request error'}`,
          );
        }
        return next();
      }

      if (compactionError !== undefined) {
        const message = compactionError instanceof Error ? compactionError.message : String(compactionError);
        ctx.logger.warn(
          `[LobsterAI:Compaction] context-overflow compaction failed after durable surface progress: ${message}`,
        );
      } else if (result !== null) {
        logResult(result, 'context overflow recovery');
      }

      // Post-compaction retry gate: verify the remaining request actually fits
      // inside the session window before spending another attempt.
      const fits = await this._canRetryAfterCompaction(agent, target, signal);
      if (!fits.shouldRetry) {
        ctx.logger.warn(
          `[LobsterAI:Compaction] history compacted, but remaining request still exceeds context window `
          + `(${fits.estimatedInputTokens} input + ${fits.reservedOutputTokens} output > ${fits.contextWindow}); `
          + 'skipping futile retry',
        );
        return next();
      }

      this.overflowRetries.set(agent, retries + 1);
      return { kind: 'retry' };
    });
  }

  /**
   * Unified DSH-aligned pressure compaction for both `agent/pre-step` and
   * `agent/request` (model switch):
   * - Resolves session window explicitly via `agent.session.id`
   * - Applies DSH's `resolveCompactSpec` formula with proportional small-window
   *   and high-`maxTokens` safety caps via `resolveCompactionBudgets`
   * - Trusts DSH `tokenMeter`'s live provider `usage` anchor when present
   *   (preventing premature compaction on CJK text) while preserving previous
   *   header usage across model switches and accounting for incoming messages
   * - Uses DSH `toolResultPruner`, `tokenMeter` node pricing, and
   *   `compactionRetries` loop
   */
  async compactPressure(agent, header, signal, requireBelowThreshold, extra = {}) {
    const target = header?.config;
    if (!target || !target.provider || !target.model) return null;
    if (agent.session.surface.nodes.length === 0) return null;

    const policy = resolvePolicy(this.config, target);
    const win = this._resolveWindow(target.provider, target.model, agent.session.id);
    const modelInfo = win
      ? undefined
      : await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal);
    const contextWindow = win?.sessionWindow ?? modelInfo?.context?.contextWindow;
    const targetKey = `${target.provider}/${target.model}`;
    if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
      const err = new Error(
        `compaction-basic: no context capacity for ${targetKey}; configure contextWindow on that adapter model`,
      );
      err.targetKey = targetKey;
      throw err;
    }

    const reservedOutputTokens = target.maxTokens ?? win?.defaultMaxTokens ?? modelInfo?.defaultMaxTokens ?? 0;
    const budgets = resolveCompactionBudgets({
      contextWindow,
      policy,
      reservedOutputTokens,
    });
    if (!budgets) {
      const err = new Error(
        `compaction-basic: ${targetKey} has no valid pressure budget for contextWindow=${contextWindow}`,
      );
      err.targetKey = targetKey;
      throw err;
    }

    const meter = this.ctx.tokenMeter;
    const incomingMessages = Array.isArray(extra.incomingMessages) ? extra.incomingMessages : [];
    const useExplicitHeader = !extra.isSyntheticHeader;
    const loggedHeader = agent.session.requestHeader();

    const measurePressure = () => {
      const measurement = useExplicitHeader
        ? meter.measure(agent.session, header)
        : meter.measure(agent.session);
      let fallbackUsageTokens = 0;
      if (measurement.baseline?.kind !== 'usage' && useExplicitHeader && loggedHeader && header !== loggedHeader) {
        // When `header` differs from the logged header (e.g. model switch in
        // `agent/request`), `tokenMeter.measure(session, header)` drops the
        // previous model's usage anchor. Reading `meter.measure(session)`
        // preserves the compaction-adjusted provider usage from the last turn.
        const prevMeasurement = meter.measure(agent.session);
        if (prevMeasurement.baseline?.kind === 'usage') {
          fallbackUsageTokens = prevMeasurement.totalTokens;
        }
      }
      const reportedSurfaceTokens = lastAssistantSurfaceTokens(agent.session, header, measurement);
      const surfaceMessages = measurement.baseline?.kind === 'usage' || reportedSurfaceTokens !== undefined
        ? []
        : deriveSurfaceMessages(agent.session);
      const pressure = evaluatePreStepPressure({
        surfaceMessages,
        incomingMessages,
        tools: header.tools,
        model: target.model,
        thresholdTokens: budgets.thresholdTokens,
        meteredMeasurement: measurement,
        reportedSurfaceTokens,
        fallbackUsageTokens,
      });
      return { measurement, pressure };
    };

    let { measurement, pressure } = measurePressure();
    if (!pressure.shouldCompact) return null;

    if (extra.isSyntheticHeader && !signal.aborted && pressure.surfaceTokens >= budgets.thresholdTokens
      && await limitFirstLegacyTurn(this.ctx, agent.session, budgets.retainTokens, target.model)) {
      ({ measurement, pressure } = measurePressure());
      if (!pressure.shouldCompact) return null;
    }

    const prune = this.ctx.get('toolResultPruner');
    if (prune !== undefined) {
      prune.pruneSession(agent.session);
      ({ measurement, pressure } = measurePressure());
      if (!pressure.shouldCompact) return null;
    }

    // Snapshot pre-compaction anchored non-system nodes and usage excess so
    // post-compaction pressure checks scale down proportionally instead of
    // keeping stale pre-compaction provider usage anchored after history is
    // replaced by a summary checkpoint (crucial for CJK conversations and
    // large-to-small model switches).
    const initialAnchoredNodes = new Map();
    let initialAnchoredNonSystemTokens = 0;
    const preSurfaceNodes = agent.session.surface.nodes;
    const firstNonSystemIdx = preSurfaceNodes.length > 0
      && agent.session.eventAt(preSurfaceNodes[0]).type === 'system/message'
      ? 1
      : 0;
    const prePricedNodes = Array.isArray(measurement?.nodes) ? measurement.nodes : [];
    const { openTurnStartSeq } = this.ctx.agents.turnBoundaryOf(agent.session);
    for (let i = firstNonSystemIdx; i < prePricedNodes.length; i += 1) {
      const node = prePricedNodes[i];
      if (!node || typeof node.seq !== 'number') continue;
      const ev = agent.session.eventAt(node.seq);
      // Exclude the open-turn user input appended during `agent/request` model
      // switch so compacting all prior history drops `retainedFraction` to 0.
      if (openTurnStartSeq !== null && node.seq > openTurnStartSeq && ev.type === 'user/message') {
        continue;
      }
      const tokens = typeof node.tokens === 'number' && Number.isFinite(node.tokens) ? Math.max(0, node.tokens) : 0;
      initialAnchoredNodes.set(node.seq, tokens);
      initialAnchoredNonSystemTokens += tokens;
    }
    const initialToolsEst = Array.isArray(header.tools) && header.tools.length > 0
      ? estimateAssembledRequestTokens({ messages: [], tools: header.tools, model: target.model }, 'pressure')
      : 0;
    const initialHeuristicTotal = Math.max(
      (typeof measurement?.surfaceTokens === 'number' ? measurement.surfaceTokens : 0) + initialToolsEst,
      estimateAssembledRequestTokens(
        { messages: deriveSurfaceMessages(agent.session), tools: header.tools, model: target.model },
        'pressure',
      ),
    );
    const initialUsageExcess = Math.max(0, pressure.surfaceTokens - initialHeuristicTotal);
    const initialToolsPreflightEst = Array.isArray(header.tools) && header.tools.length > 0
      ? estimateAssembledRequestTokens({ messages: [], tools: header.tools, model: target.model }, 'preflight')
      : 0;
    let initialRetainBaseSurfaceTotal = initialToolsPreflightEst;
    for (let i = 0; i < prePricedNodes.length; i += 1) {
      const node = prePricedNodes[i];
      if (!node || typeof node.seq !== 'number') continue;
      const msg = agent.session.deriveEventMessage(agent.session.eventAt(node.seq));
      initialRetainBaseSurfaceTotal += estimateNodeRetainTokens({
        meteredTokens: node.tokens,
        message: msg,
        model: target.model,
      });
    }
    const retainUnitScale = measurement?.baseline?.kind === 'usage'
      ? resolveRetainUnitScale({
        surfaceTokens: pressure.surfaceTokens,
        estimatedSurfaceTokens: initialRetainBaseSurfaceTotal,
      })
      : 1;

    const measureAfterCompaction = () => {
      const postMeasurement = useExplicitHeader
        ? meter.measure(agent.session, header)
        : meter.measure(agent.session);
      let remainingAnchoredNonSystemTokens = 0;
      for (const node of postMeasurement?.nodes ?? []) {
        const orig = initialAnchoredNodes.get(node.seq);
        if (orig !== undefined) remainingAnchoredNonSystemTokens += orig;
      }
      const postPressure = evaluatePostCompactionPressure({
        postSurfaceMessages: deriveSurfaceMessages(agent.session),
        tools: header.tools,
        model: target.model,
        postMeteredSurfaceTokens: postMeasurement?.surfaceTokens ?? 0,
        initialUsageExcess,
        initialAnchoredNonSystemTokens,
        remainingAnchoredNonSystemTokens,
        incomingMessages,
        thresholdTokens: budgets.thresholdTokens,
      });
      return { measurement: postMeasurement, pressure: postPressure };
    };

    let result = null;
    for (let attempt = 0; attempt <= policy.compactionRetries; attempt += 1) {
      const compactAllHistory = !requireBelowThreshold
        && pressure.incomingTokens >= Math.floor(budgets.thresholdTokens * 0.4);
      let range = compactAllHistory
        ? selectFullHistoryBalancedRange(agent.session)
        : selectCompactableRangeFromMeasurement(agent.session, measurement, budgets.retainTokens, {
          model: target.model,
          unitScale: retainUnitScale,
        });
      if (range === null && !compactAllHistory) {
        // If retaining the verbatim tail leaves nothing compactable (e.g. a
        // single completed prior turn already exceeded the threshold), compact
        // that completed history before continuing or switching models.
        range = selectFullHistoryBalancedRange(agent.session);
      }
      if (range === null) {
        if (!requireBelowThreshold) return result;
        throw new Error(
          `no safe compaction range can reduce context below threshold `
          + `(${pressure.totalEstimatedTokens} estimated tokens >= threshold ${budgets.thresholdTokens})`,
        );
      }
      const rangeMessages = [];
      let rangeMeteredTokens = 0;
      let rangeAnchoredTokens = 0;
      const pricedBySeq = new Map();
      for (const node of measurement?.nodes ?? []) {
        if (node && typeof node.seq === 'number' && typeof node.tokens === 'number' && Number.isFinite(node.tokens)) {
          pricedBySeq.set(node.seq, Math.max(0, node.tokens));
        }
      }
      for (const seq of nodesInSurfaceRange(agent.session.surface.nodes, range)) {
        const msg = agent.session.deriveEventMessage(agent.session.eventAt(seq));
        if (msg) rangeMessages.push(msg);
        rangeMeteredTokens += pricedBySeq.get(seq) ?? 0;
        rangeAnchoredTokens += initialAnchoredNodes.get(seq) ?? 0;
      }
      const rangeExcess = initialAnchoredNonSystemTokens > 0 && rangeAnchoredTokens > 0
        ? Math.round(initialUsageExcess * Math.min(1, rangeAnchoredTokens / initialAnchoredNonSystemTokens))
        : 0;
      const rangeHeuristicTokens = estimateAssembledRequestTokens(
        { messages: rangeMessages, model: target.model },
        'pressure',
      );
      const compactableTokens = Math.max(rangeHeuristicTokens, rangeMeteredTokens) + rangeExcess;
      const worth = shouldCompactHistoryRange({
        trigger: 'pressure',
        contextWindow,
        thresholdTokens: budgets.thresholdTokens,
        compactableTokens,
        totalEstimatedTokens: pressure.totalEstimatedTokens,
        requireBelowThreshold,
      });
      if (!worth.shouldCompact) {
        this.ctx.logger.info(
          `[LobsterAI:Compaction] skipping pre-step compaction (${worth.reason}: `
          + `compactable=${compactableTokens}, total=${pressure.totalEstimatedTokens}, window=${contextWindow})`,
        );
        if (!requireBelowThreshold) return result;
        throw new Error(
          `no worthwhile compaction range can reduce context below threshold `
          + `(${pressure.totalEstimatedTokens} estimated tokens >= threshold ${budgets.thresholdTokens})`,
        );
      }
      const stepResult = await this.compactRegion(range.start, range.end, agent, signal);
      if (stepResult === null) {
        if (!requireBelowThreshold) return result;
        throw new Error(
          `no safe compaction range can reduce context below threshold `
          + `(${pressure.totalEstimatedTokens} estimated tokens >= threshold ${budgets.thresholdTokens})`,
        );
      }
      result = stepResult;
      ({ measurement, pressure } = measureAfterCompaction());
      if (!pressure.shouldCompact) return result;
    }

    if (!requireBelowThreshold) return result;
    throw new Error(
      `compaction still above threshold after ${policy.compactionRetries + 1} compaction attempts `
      + `(${pressure.totalEstimatedTokens} estimated tokens >= threshold ${budgets.thresholdTokens})`,
    );
  }

  async compactIfNeeded(agent, trigger, signal, failureMessage = '') {
    const header = agent.session.requestHeader();
    if (header === undefined || getRoutedTarget(agent.session) === undefined) return null;
    if (trigger === 'pressure') {
      return this.compactPressure(agent, header, signal, false);
    }
    if (trigger !== 'context-overflow') {
      return super.compactIfNeeded(agent, trigger, signal);
    }
    this.ctx.get('toolResultPruner')?.pruneSession(agent.session);
    const range = selectOverflowBalancedRange(agent.session);
    if (range === null) return null;
    const target = getRoutedTarget(agent.session) ?? header.config;
    const win = target?.provider && target?.model
      ? this._resolveWindow(target.provider, target.model, agent.session.id)
      : null;
    const contextWindow = win?.sessionWindow;
    if (Number.isInteger(contextWindow) && contextWindow > 0) {
      const rangeMessages = [];
      const keptMessages = [];
      const rangeSeqs = new Set(nodesInSurfaceRange(agent.session.surface.nodes, range));
      for (const seq of agent.session.surface.nodes) {
        const msg = agent.session.deriveEventMessage(agent.session.eventAt(seq));
        if (!msg) continue;
        if (rangeSeqs.has(seq)) rangeMessages.push(msg);
        else keptMessages.push(msg);
      }
      let meteredRangeTokens = 0;
      try {
        const m = this.ctx.tokenMeter?.measure(agent.session, header);
        for (const node of m?.nodes ?? []) {
          if (rangeSeqs.has(node?.seq)) {
            meteredRangeTokens += typeof node.tokens === 'number' && Number.isFinite(node.tokens)
              ? Math.max(0, node.tokens)
              : 0;
          }
        }
      } catch {
        // Ignore meter lookup failures during overflow recovery.
      }
      const compactableTokens = Math.max(
        meteredRangeTokens,
        estimateAssembledRequestTokens({ messages: rangeMessages, model: target?.model }, 'preflight'),
      );
      const uncompactableTokens = estimateAssembledRequestTokens(
        { messages: keptMessages, tools: header.tools, model: target?.model },
        'preflight',
      );
      const worth = shouldCompactHistoryRange({
        trigger: 'context-overflow',
        contextWindow,
        compactableTokens,
        uncompactableTokens,
        failureMessage,
      });
      if (!worth.shouldCompact) {
        this.ctx.logger.warn(
          `[LobsterAI:Compaction] skipping futile overflow compaction (${worth.reason}: `
          + `compactable=${compactableTokens}, uncompactable=${uncompactableTokens}, window=${contextWindow})`,
        );
        return null;
      }
    }
    return this.compactRegion(range.start, range.end, agent, signal);
  }

  async compactRegion(start, end, agent, signal) {
    const session = agent.session;
    const nodes = session.surface.nodes;
    const { openTurnStartSeq } = this.ctx.agents.turnBoundaryOf(session);
    const range = selectOpenTurnHistory({
      nodes, start, end, turnStart: openTurnStartSeq,
      eventType(seq) {
        const event = session.eventAt(seq);
        return event.type === 'user/message' && isCompactCheckpointSource(event.data.source) ? null : event.type;
      },
      balancedRange(from, to) {
        while (from <= to && !toolPairingBalancedBefore(session, nodes[from])) from++;
        while (to >= from && !toolPairingBalancedAfter(session, nodes[to])) to--;
        if (from > to || isSingleCompactCheckpointSpan(session, nodes, from, to)) return null;
        return { start: nodes[from], end: nodes[to] };
      },
    });
    return range ? super.compactRegion(range.start, range.end, agent, signal) : null;
  }

  async _canRetryAfterCompaction(agent, target, signal) {
    const win = this._resolveWindow(target.provider, target.model, agent.session.id);
    const modelInfo = win
      ? undefined
      : await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal).catch(() => undefined);
    const contextWindow = win?.sessionWindow ?? modelInfo?.context?.contextWindow;
    if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
      return { shouldRetry: true, estimatedInputTokens: 0, reservedOutputTokens: 0, contextWindow: 0 };
    }
    const header = agent.session.requestHeader();
    const remainingMessages = deriveSurfaceMessages(agent.session);
    return shouldRetryAfterOverflowCompaction({
      messages: remainingMessages,
      tools: header?.tools,
      contextWindow,
      defaultMaxTokens: win?.defaultMaxTokens ?? modelInfo?.defaultMaxTokens,
      requestedMaxTokens: header?.config?.maxTokens,
      provider: target.provider,
      model: target.model,
    });
  }

  compactNow(agent, signal, sourceCommandId) {
    return this._withTrigger(
      agent.session.id,
      COMPACTION_TRIGGER.Manual,
      () => super.compactNow(agent, signal, sourceCommandId),
    );
  }

  async _runSummaryCall({
    target,
    messages,
    tools,
    toolHistory,
    maxTokens,
    reasoningEffort,
    sessionId,
    signal,
  }) {
    const options = {
      provider: target.provider,
      model: target.model,
      ...(toolHistory !== undefined ? { toolHistory } : {}),
      ...(tools !== undefined ? { tools: [...tools] } : {}),
      maxTokens,
      sessionId,
      purpose: 'compaction',
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(signal !== undefined ? { signal } : {}),
    };
    // Keep all source messages, including the previous rolling checkpoint. Retry
    // only the truncated segment and never commit its partial text to history.
    const instruction = messages.at(-1);
    const targetTokens = Math.max(1, Math.min(2048, Math.floor(maxTokens / 2)));
    const compactTokens = Math.max(1, Math.floor(targetTokens / 2));
    const lengthInstructions = [
      `Aim for at most ${targetTokens} output tokens. Summarize repeated logs, file contents and tool output once.`,
      `The previous summary hit its output limit. Finish all sections within ${compactTokens} tokens. Use one short bullet per section and prioritize unresolved work, decisions and essential identifiers.`,
    ];
    let usage;
    for (let attempt = 0; attempt < lengthInstructions.length; attempt++) {
      signal?.throwIfAborted();
      const assembler = new BlockAssembler();
      const prompt = {
        ...instruction,
        content: [...instruction.content, { type: 'text', text: lengthInstructions[attempt] }],
      };
      for await (const chunk of this.ctx.llm.stream({ ...options, messages: [...messages.slice(0, -1), prompt] })) {
        assembler.push(chunk);
      }
      usage = mergeUsage(usage, assembler.usage);
      const finishErr = toFinishError(assembler.finish);
      if (finishErr?.code === SUMMARY_OUTPUT_LIMIT && attempt === 0) continue;
      if (finishErr !== undefined) throw finishErr;
      const rawOutput = assembler.blocks();
      return { summary: extractSummaryBlocks(rawOutput), rawOutput, usage };
    }
  }

  async _runChunkedSummary({
    target,
    session,
    input,
    contextWindow,
    maxTokens,
    runSummaryCall,
    signal,
    chunkBudgetScale = 1,
    depth = 0,
  }) {
    const plan = planSummaryChunks({
      messages: input.messages,
      tools: undefined,
      contextWindow,
      maxTokens,
      model: target.model,
      forceChunked: true,
      chunkBudgetScale,
    });
    if (plan.chunks.length === 0) {
      throw new Error('compaction chunk planner produced no chunks to summarize');
    }

    const checkpoints = readChunkCheckpoints(session);
    let prefix = checkpointHash([target.provider, target.model, contextWindow, maxTokens, plan.systemMessage]);
    let rollingSummaryText = '';
    let lastResult = null;
    let totalUsage;

    for (let idx = 0; idx < plan.chunks.length; idx += 1) {
      signal?.throwIfAborted();
      // A tail append may change the total chunk count. Only identical prefixes
      // with the same intermediate/final role can reuse a paid checkpoint.
      const isFinal = idx === plan.chunks.length - 1;
      if (!isFinal) prefix = checkpointHash([prefix, rollingSummaryText, plan.chunks[idx], false]);
      // DSH validates the final result against the selected surface before it commits it.
      // Caching it here could replay a rejected (e.g. oversized) summary on every retry.
      const saved = isFinal ? undefined : checkpoints.get(prefix);
      const chunkMessages = [];
      if (plan.systemMessage) {
        chunkMessages.push(plan.systemMessage);
      }
      if (rollingSummaryText) {
        chunkMessages.push({
          role: 'user',
          content: [{
            type: 'text',
            text: `<prior-checkpoint>\n${rollingSummaryText}\n</prior-checkpoint>`,
          }],
        });
      }
      chunkMessages.push(...plan.chunks[idx]);
      chunkMessages.push({
        role: 'user',
        content: [{
          type: 'text',
          text: buildChunkSummaryPrompt(idx, plan.chunks.length, Boolean(rollingSummaryText)),
        }],
      });

      try {
        const res = saved ? { summary: saved } : await runSummaryCall(chunkMessages);
        if (!isFinal && !saved) {
          appendPluginRecord(session, CHUNK_CHECKPOINT, { key: prefix, summary: res.summary });
          await this.ctx.sessions.flush(session);
        }
        lastResult = res;
        totalUsage = mergeUsage(totalUsage, res.usage);
        rollingSummaryText = res.summary.map((b) => b.text).join('\n').trim();
      } catch (error) {
        if (!signal?.aborted && isContextOverflowError(error) && depth < MAX_CHUNK_SPLIT_DEPTH) {
          this.ctx.logger.warn(
            `[LobsterAI:Compaction] chunk ${idx + 1}/${plan.chunks.length} overflowed on `
            + `"${target.provider}/${target.model}"; retrying with smaller chunk budget (depth ${depth + 1})`,
          );
          return this._runChunkedSummary({
            session,
            target,
            input,
            contextWindow,
            maxTokens,
            runSummaryCall,
            signal,
            chunkBudgetScale: chunkBudgetScale * 0.5,
            depth: depth + 1,
          });
        }
        throw error;
      }
    }

    if (!lastResult) {
      throw new Error('chunked summarization completed without output');
    }

    return {
      summary: lastResult.summary,
      rawOutput: lastResult.rawOutput,
      provider: target.provider,
      model: target.model,
      maxTokens,
      ...(totalUsage !== undefined ? { usage: totalUsage } : {}),
    };
  }

  async summarize(input, agent, signal) {
    const sessionId = agent.session.id;
    const trigger = this._activeTriggers.get(sessionId) ?? COMPACTION_TRIGGER.Pressure;
    const routed = getRoutedTarget(agent.session);
    const selected = getSelectedTarget(agent);
    const fallback = getFallbackTarget(agent);
    const policy = resolvePolicy(this.config, routed ?? selected ?? fallback);
    const configured = policy.summarizationProvider.length > 0 && policy.summarizationModel.length > 0
      ? { provider: policy.summarizationProvider, model: policy.summarizationModel }
      : undefined;

    let target = resolveCompactionTarget({
      configured,
      selected,
      routed,
      fallback,
      trigger,
      resolveWindow: (provider, model) => this._resolveWindow(provider, model, sessionId)?.sessionWindow,
    });
    if (!target) {
      throw new Error(
        'no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or set both AgentOptions fields',
      );
    }

    let modelInfo;
    try {
      modelInfo = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal);
    } catch (error) {
      signal?.throwIfAborted();
      // A reopened session can still name a retired route in its last request header.
      // Keep explicit summarizers and reachable historical models on their original route.
      if (trigger === COMPACTION_TRIGGER.ModelSwitch && !configured && selected
        && (target.provider !== selected.provider || target.model !== selected.model)
        && (error?.code === 'UNKNOWN_MODEL' || error?.code === 'NO_ADAPTER')) {
        target = selected;
        modelInfo = await this.ctx.llm.resolveModelInfo(target.provider, target.model, signal);
      }
    }
    const win = this._resolveWindow(target.provider, target.model, sessionId);
    const contextWindow = win?.sessionWindow ?? modelInfo?.context?.contextWindow ?? 200_000;
    // Reserve space for the conversation, and respect the summary model's
    // declared output ceiling even if it has a very large input window.
    const summaryMaxTokens = Math.min(
      policy.maxTokens,
      win?.maxTokens ?? policy.maxTokens,
      Math.max(1, Math.floor(contextWindow * 0.25)),
    );
    let reasoningEffort = resolveSummaryReasoningEffort(modelInfo);
    // Pressure checks can summarize more than one region of the same turn.
    // Reuse only a successful negotiation for this precise session and route.
    const { openTurnStartSeq } = this.ctx.agents.turnBoundaryOf(agent.session);
    const prior = this._summaryEfforts.get(agent.session);
    if (reasoningEffort === 'off' && prior && prior.start === openTurnStartSeq
      && prior.provider === target.provider && prior.model === target.model
      && modelInfo?.reasoning?.efforts?.some(effort => effort.id === prior.level)) {
      reasoningEffort = prior.level;
    }
    const runSummaryCall = async (messages, toolOptions) => {
      const call = () => this._runSummaryCall({
        target, messages, ...toolOptions, maxTokens: summaryMaxTokens, reasoningEffort, sessionId, signal,
      });
      try {
        return await call();
      } catch (error) {
        signal?.throwIfAborted();
        // The gateway can reject an advertised off level. Negotiate once for this
        // summary, retaining all completed chunks and the user's model selection.
        const fallbackEffort = reasoningEffort === 'off'
          ? resolveRejectedOffFallback(modelInfo, errorChain(error))
          : undefined;
        if (!fallbackEffort) throw error;
        reasoningEffort = fallbackEffort;
        const summary = await call();
        if (Number.isInteger(openTurnStartSeq)) {
          this._summaryEfforts.set(agent.session, {
            start: openTurnStartSeq, provider: target.provider, model: target.model, level: fallbackEffort,
          });
        }
        return summary;
      }
    };

    const plan = planSummaryChunks({
      messages: input.messages,
      tools: input.tools,
      contextWindow,
      maxTokens: summaryMaxTokens,
      model: target.model,
    });

    if (plan.strategy === 'single-shot') {
      const singleShotMessages = [
        ...input.messages,
        {
          role: 'user',
          content: [{ type: 'text', text: COMPACTION_INSTRUCTION }],
        },
      ];
      try {
        const res = await runSummaryCall(singleShotMessages, {
          tools: input.tools,
          toolHistory: agent.session.toolHistory(),
        });
        return {
          summary: res.summary,
          rawOutput: res.rawOutput,
          llmStreamCall: true,
          provider: target.provider,
          model: target.model,
          maxTokens: summaryMaxTokens,
          ...(res.usage !== undefined ? { usage: res.usage } : {}),
        };
      } catch (error) {
        if (!signal?.aborted && isContextOverflowError(error)) {
          this.ctx.logger.warn(
            `[LobsterAI:Compaction] single-shot summary overflowed on "${target.provider}/${target.model}" `
            + `(${errorChain(error)}); falling back to Map-Reduce chunked summarization`,
          );
          return this._runChunkedSummary({
            session: agent.session,
            target,
            input,
            contextWindow,
            maxTokens: summaryMaxTokens,
            runSummaryCall,
            signal,
            chunkBudgetScale: 0.75,
          });
        }
        throw error;
      }
    }

    this.ctx.logger.info(
      `[LobsterAI:Compaction] using Map-Reduce chunked summarization (${plan.chunks.length} chunks, `
      + `est=${plan.singleShotTokens} > safeSingleShot=${plan.safeSingleShotBudget}, window=${contextWindow}) `
      + `on "${target.provider}/${target.model}"`,
    );
    return this._runChunkedSummary({
      session: agent.session,
      target,
      input,
      contextWindow,
      maxTokens: summaryMaxTokens,
      runSummaryCall,
      signal,
    });
  }
}

export default LobsterCompactionEngine;
