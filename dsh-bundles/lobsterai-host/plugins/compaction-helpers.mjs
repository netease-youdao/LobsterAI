/**
 * Pure helpers for `@lobsterai/dsh-bundle` context compaction (`LobsterCompactionEngine`).
 *
 * Kept free of DSH peer imports so unit tests can import and verify target
 * routing, chunk planning, single-message slicing, thinking-level downgrade,
 * and post-compaction retry gating directly in Vitest.
 */

import {
  estimateAssembledRequestTokens,
  estimateMessageTokens,
  estimateTextTokens,
  evaluatePreflightContextBudget,
} from './model-bridge-helpers.mjs';

export const COMPACTION_TRIGGER = Object.freeze({
  Pressure: 'pressure',
  ModelSwitch: 'model-switch',
  ContextOverflow: 'context-overflow',
  Manual: 'manual',
});

export const MAX_PRESSURE_OUTPUT_RESERVE_RATIO = 0.15;
export const MAX_HEADROOM_WINDOW_RATIO = 0.1;
export const MAX_DEFAULT_RETAIN_TOKENS = 20_000;
export const MAX_RETAIN_UNIT_SCALE = 4;

const THINKING_EFFORT_PRIORITY = Object.freeze([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

export const SAFE_SINGLE_SHOT_RATIO = 0.85;
export const CHUNK_INPUT_SAFETY_FACTOR = 0.72;
export const MIN_CHUNK_BUDGET_TOKENS = 1024;
export const MAX_CHUNK_SYSTEM_RATIO = 0.25;

/**
 * Structured 9-section checkpoint instruction extending DSH
 * `@deepseek-ai/dsh-compaction-basic` with a top-priority verbatim
 * `Standing User Rules & Prohibitions` section so user rules, checklists, and
 * corrections survive repeated compaction rounds without distortion or loss.
 */
export const COMPACTION_INSTRUCTION = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## Standing User Rules & Prohibitions',
  '- [EVERY explicit rule, prohibition ("不要/禁止/必须"), workflow convention, pitfall checklist item, formatting/line-ending constraint, or user correction stated in this conversation — preserve VERBATIM in the user\'s original language; carry forward all still-valid rules from any prior checkpoint without merging or dropping them unless the user explicitly rescinded them]',
  '',
  '## Primary Request and Intent',
  '- [the user\'s original and evolving goals; quote verbatim where the exact wording matters]',
  '',
  '## Key Technical Concepts',
  '- [technologies, frameworks, patterns, and conventions in play]',
  '',
  '## Files and Code',
  '- [exact path: why it matters, key changes or snippets]',
  '',
  '## Errors and Fixes',
  '- [error: how it was resolved, plus any related user feedback]',
  '',
  '## Pending Jobs',
  '- [explicitly requested work not yet completed]',
  '',
  '## Current Work',
  '- [precisely what was in progress at this checkpoint]',
  '',
  '## Next Step',
  '- [the single next action, directly in line with the most recent request, or "(none)"]',
  '',
  '## Critical Context',
  '- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]',
  '',
  'Rules:',
  '- Write concise engineering prose while keeping the user\'s original language verbatim for Standing User Rules & Prohibitions, domain terms, UI labels, and direct quotes. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.',
  '- Capture user feedback and explicit instructions faithfully, especially corrections and "do not repeat this mistake" directives.',
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  '- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Preserve EVERY still-valid rule in `Standing User Rules & Prohibitions` without generalizing it away; for other sections, keep still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.',
].join('\n');

const COMPACTION_INSTRUCTION_TOKENS = estimateTextTokens(COMPACTION_INSTRUCTION, 'chunk') + 16;

/**
 * Compute concrete compaction pressure & retention budgets using DSH's
 * `resolveCompactSpec` formula (`threshold = floor(min(W * thresholdRatio,
 * W - O - B))`, `retain = floor((W - O) * retainRatio)`), while capping the
 * pressure-time output reservation and headroom proportionally on small or
 * high-`maxTokens` models so every configured context window from 4K to 1M
 * compacts smoothly near ~75-80% instead of throwing `TargetPressureConfigError`
 * or compacting prematurely at 25-45%.
 *
 * @param {{
 *   contextWindow: number;
 *   policy?: {
 *     thresholdRatio?: number;
 *     headroomTokens?: number;
 *     retainRatio?: number;
 *     retainTokens?: number;
 *   };
 *   reservedOutputTokens?: number;
 * }} params
 */
export function resolveCompactionBudgets({
  contextWindow,
  policy,
  reservedOutputTokens = 0,
}) {
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) return null;
  const thresholdRatio = typeof policy?.thresholdRatio === 'number'
    && Number.isFinite(policy.thresholdRatio)
    && policy.thresholdRatio > 0
    && policy.thresholdRatio <= 1
    ? policy.thresholdRatio
    : 0.8;
  const rawHeadroom = Number.isInteger(policy?.headroomTokens) && policy.headroomTokens >= 0
    ? policy.headroomTokens
    : 8192;
  const effectiveHeadroom = Math.min(
    rawHeadroom,
    Math.max(256, Math.floor(contextWindow * MAX_HEADROOM_WINDOW_RATIO)),
  );
  const rawReserved = Number.isInteger(reservedOutputTokens) && reservedOutputTokens > 0
    ? reservedOutputTokens
    : 0;
  const effectiveReserved = Math.min(
    rawReserved,
    Math.floor(contextWindow * MAX_PRESSURE_OUTPUT_RESERVE_RATIO),
  );
  const messageBudget = contextWindow - effectiveReserved;
  const pressureBudget = messageBudget - effectiveHeadroom;
  if (messageBudget <= 0 || pressureBudget <= 0) return null;

  const thresholdTokens = Math.floor(Math.min(contextWindow * thresholdRatio, pressureBudget));
  if (thresholdTokens <= 1) return null;

  const rawRetainTokens = policy?.retainTokens !== undefined
    ? policy.retainTokens
    : Math.min(
      Math.floor(messageBudget * (typeof policy?.retainRatio === 'number' ? policy.retainRatio : 0.16)),
      MAX_DEFAULT_RETAIN_TOKENS,
    );
  const retainTokens = Math.max(0, Math.min(rawRetainTokens, thresholdTokens - 1));
  return {
    contextWindow,
    effectiveReserved,
    effectiveHeadroom,
    messageBudget,
    pressureBudget,
    thresholdTokens,
    retainTokens,
  };
}

/**
 * Compute a safe provider-usage calibration multiplier for tail retention so
 * scripts or dense payloads whose real BPE token count exceeds the local
 * estimator still respect the real-token `retainTokens` cap.
 *
 * @param {{
 *   surfaceTokens?: number;
 *   estimatedSurfaceTokens?: number;
 * }} params
 * @returns {number}
 */
export function resolveRetainUnitScale({ surfaceTokens, estimatedSurfaceTokens }) {
  if (
    typeof surfaceTokens !== 'number'
    || !Number.isFinite(surfaceTokens)
    || surfaceTokens <= 0
    || typeof estimatedSurfaceTokens !== 'number'
    || !Number.isFinite(estimatedSurfaceTokens)
    || estimatedSurfaceTokens <= 0
  ) {
    return 1;
  }
  return Math.min(MAX_RETAIN_UNIT_SCALE, Math.max(1, surfaceTokens / estimatedSurfaceTokens));
}

/**
 * Estimate a single surface node's realistic token weight for verbatim-tail
 * retention selection. Combines DSH `tokenMeter` route pricing (which covers
 * images/attachments) with CJK-aware `preflight` estimation and optional
 * provider-usage calibration so Chinese/JSON histories do not retain 1.5-2.8x
 * more real tokens than `retainTokens`.
 *
 * @param {{
 *   meteredTokens?: number;
 *   message?: unknown;
 *   model?: string;
 *   unitScale?: number;
 * }} params
 * @returns {number}
 */
export function estimateNodeRetainTokens({
  meteredTokens,
  message,
  model = '',
  unitScale = 1,
}) {
  const safeMetered = typeof meteredTokens === 'number' && Number.isFinite(meteredTokens)
    ? Math.max(0, meteredTokens)
    : 0;
  const heuristicTokens = message
    ? estimateMessageTokens(message, 'preflight', model)
    : 0;
  const baseTokens = Math.max(safeMetered, heuristicTokens);
  const scale = typeof unitScale === 'number' && Number.isFinite(unitScale) && unitScale > 1
    ? Math.min(MAX_RETAIN_UNIT_SCALE, unitScale)
    : 1;
  return Math.ceil(baseTokens * scale);
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidTarget(target) {
  return Boolean(
    target
    && typeof target.provider === 'string'
    && target.provider.trim().length > 0
    && typeof target.model === 'string'
    && target.model.trim().length > 0,
  );
}

/**
 * Resolve which provider/model should execute compaction summarization.
 *
 * Priority rules:
 * 1. Explicit `summarizationProvider`/`summarizationModel` policy always wins.
 * 2. During `'model-switch'` (e.g., shrinking to a smaller window), preserve
 *    the previously routed model so history is summarized before switching.
 * 3. During `'manual'` (`/compact`), prefer the currently selected model when
 *    its window is at least as large as the previously routed model (so
 *    switching to a 1M model and running `/compact` actually uses the 1M model).
 * 4. During `'context-overflow'`, upgrade to `selected` if it provides a
 *    strictly larger context window than `routed`.
 *
 * @param {{
 *   configured?: { provider: string; model: string };
 *   selected?: { provider: string; model: string };
 *   routed?: { provider: string; model: string };
 *   fallback?: { provider: string; model: string };
 *   trigger?: string;
 *   resolveWindow?: (provider: string, model: string) => number | undefined;
 * }} params
 * @returns {{ provider: string; model: string } | null}
 */
export function resolveCompactionTarget({
  configured,
  selected,
  routed,
  fallback,
  trigger = COMPACTION_TRIGGER.Pressure,
  resolveWindow,
}) {
  if (isValidTarget(configured)) {
    return { provider: configured.provider, model: configured.model };
  }

  const hasSelected = isValidTarget(selected);
  const hasRouted = isValidTarget(routed);

  if (trigger === COMPACTION_TRIGGER.ModelSwitch) {
    if (hasRouted) return { provider: routed.provider, model: routed.model };
    if (hasSelected) return { provider: selected.provider, model: selected.model };
    return isValidTarget(fallback) ? { provider: fallback.provider, model: fallback.model } : null;
  }

  if (hasSelected && (!hasRouted || (selected.provider === routed.provider && selected.model === routed.model))) {
    return { provider: selected.provider, model: selected.model };
  }

  if (hasSelected && hasRouted) {
    const selectedWin = resolveWindow?.(selected.provider, selected.model);
    const routedWin = resolveWindow?.(routed.provider, routed.model);
    if (trigger === COMPACTION_TRIGGER.Manual) {
      if (
        !Number.isInteger(routedWin)
        || (Number.isInteger(selectedWin) && selectedWin >= routedWin)
      ) {
        return { provider: selected.provider, model: selected.model };
      }
    } else if (trigger === COMPACTION_TRIGGER.ContextOverflow) {
      if (
        Number.isInteger(selectedWin)
        && (!Number.isInteger(routedWin) || selectedWin > routedWin)
      ) {
        return { provider: selected.provider, model: selected.model };
      }
    }
  }

  if (hasRouted) return { provider: routed.provider, model: routed.model };
  if (hasSelected) return { provider: selected.provider, model: selected.model };
  if (isValidTarget(fallback)) return { provider: fallback.provider, model: fallback.model };
  return null;
}

/**
 * Pick the lowest verified DSH `reasoningEffort` declared on `modelInfo.reasoning.efforts`.
 *
 * Returns `undefined` when `modelInfo.reasoning` is absent so `dsh-llm` never
 * rejects with `UNSUPPORTED_REASONING_EFFORT` (for LobsterAI v1 models without
 * verified DSH reasoning metadata, `model-bridge` still downgrades
 * `lobsterai_options.thinking.level` on `purpose === 'compaction'`).
 *
 * @param {{ reasoning?: { efforts?: ReadonlyArray<{ id?: string }> } } | undefined} modelInfo
 * @returns {string | undefined}
 */
export function resolveSummaryReasoningEffort(modelInfo) {
  const efforts = modelInfo?.reasoning?.efforts;
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined;
  const available = new Set();
  for (const effort of efforts) {
    if (isRecord(effort) && typeof effort.id === 'string' && effort.id.trim().length > 0) {
      available.add(effort.id.trim().toLowerCase());
    }
  }
  for (const preferred of THINKING_EFFORT_PRIORITY) {
    if (available.has(preferred)) return preferred;
  }
  return undefined;
}

// Some gateways advertise off in the catalog but reject it at request time.
// Only use a replacement explicitly offered by both the runtime and that response.
export function resolveRejectedOffFallback(modelInfo, message) {
  const advertised = modelInfo?.reasoning?.efforts;
  const allowed = /不支持关闭思考[；;，,。.]\s*请使用\s*([a-zA-Z、,，\s或]+)/u.exec(message)?.[1];
  if (!allowed || !Array.isArray(advertised)) return undefined;
  const supported = new Set(allowed.toLowerCase().match(/[a-z]+/g));
  return THINKING_EFFORT_PRIORITY.find(level => level !== 'off' && supported.has(level)
    && advertised.some(effort => effort?.id === level));
}

/**
 * Slice a plain string into non-empty parts whose estimated token count fits
 * within `maxTokens` (respecting CJK vs ASCII densities and surrogate pairs).
 *
 * @param {string} text
 * @param {number} maxTokens
 * @param {'preflight' | 'pressure'} [mode]
 * @returns {string[]}
 */
export function sliceTextToTokenBudget(text, maxTokens, mode = 'chunk', model = '') {
  if (typeof text !== 'string' || text.length === 0) return [];
  const budget = Math.max(16, Math.floor(maxTokens));
  if (estimateTextTokens(text, mode, model) <= budget) return [text];

  const slices = [];
  let cursor = 0;
  const len = text.length;

  while (cursor < len) {
    if (estimateTextTokens(text.slice(cursor), mode, model) <= budget) {
      slices.push(text.slice(cursor));
      break;
    }

    // Binary search for the largest end index whose slice fits within `budget`.
    let low = cursor + 1;
    let high = Math.min(len, cursor + budget * 4 + 64);
    while (high < len && estimateTextTokens(text.slice(cursor, high), mode, model) <= budget) {
      low = high;
      high = Math.min(len, high + budget * 4);
    }
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (estimateTextTokens(text.slice(cursor, mid), mode, model) <= budget) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }

    let end = Math.max(cursor + 1, low);
    // Avoid splitting a UTF-16 surrogate pair.
    if (end < len) {
      const prevCode = text.charCodeAt(end - 1);
      if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
        end = end > cursor + 1 ? end - 1 : Math.min(len, end + 1);
      }
    }

    // Prefer clean paragraph or line boundaries within the last 20% of the slice.
    const minBreak = cursor + Math.max(1, Math.floor((end - cursor) * 0.8));
    if (end < len) {
      const paraIdx = text.lastIndexOf('\n\n', end);
      if (paraIdx >= minBreak) {
        end = paraIdx + 2;
      } else {
        const lineIdx = text.lastIndexOf('\n', end);
        if (lineIdx >= minBreak) {
          end = lineIdx + 1;
        }
      }
    }

    slices.push(text.slice(cursor, end));
    cursor = end;
  }

  return slices;
}

/**
 * Render one DSH message into a plain-text transcript fragment suitable for
 * chunked Map-Reduce summarization when an atomic message/unit exceeds the
 * chunk token budget and must be sliced across multiple chunks.
 *
 * @param {Record<string, unknown>} message
 * @returns {string}
 */
function renderMessageAsTranscript(message) {
  const role = typeof message?.role === 'string' ? message.role : 'message';
  const content = message?.content;
  if (typeof content === 'string') {
    return `[${role}]\n${content}`;
  }
  if (!Array.isArray(content)) {
    return `[${role}]`;
  }
  const parts = [];
  for (const block of content) {
    if (!isRecord(block)) continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.type === 'reasoning' && typeof block.text === 'string') {
      parts.push(`[reasoning]\n${block.text}`);
    } else if (block.type === 'tool-call') {
      parts.push(`[tool-call: ${String(block.name ?? 'unknown')}]\n${String(block.arguments ?? '')}`);
    } else if (block.type === 'image') {
      parts.push('[image omitted during chunked summary]');
    } else {
      parts.push(JSON.stringify(block));
    }
  }
  const toolLabel = role === 'tool' && typeof message.toolName === 'string'
    ? `tool:${message.toolName}`
    : role;
  return `[${toolLabel}]\n${parts.join('\n')}`;
}

/**
 * Group non-system messages into atomic units so an assistant message with
 * `tool-call` blocks stays paired with its immediately following `tool` result
 * messages whenever the unit fits in a single chunk.
 *
 * @param {readonly Record<string, unknown>[]} messages
 * @returns {{ systemMessage: Record<string, unknown> | null; units: Array<Array<Record<string, unknown>>> }}
 */
export function groupAtomicMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { systemMessage: null, units: [] };
  }
  let startIdx = 0;
  let systemMessage = null;
  if (isRecord(messages[0]) && messages[0].role === 'system') {
    systemMessage = messages[0];
    startIdx = 1;
  }

  const units = [];
  let idx = startIdx;
  while (idx < messages.length) {
    const current = messages[idx];
    if (!isRecord(current)) {
      idx += 1;
      continue;
    }
    const hasToolCall = current.role === 'assistant'
      && Array.isArray(current.content)
      && current.content.some((block) => isRecord(block) && block.type === 'tool-call');
    if (hasToolCall) {
      const group = [current];
      idx += 1;
      while (idx < messages.length && isRecord(messages[idx]) && messages[idx].role === 'tool') {
        group.push(messages[idx]);
        idx += 1;
      }
      units.push(group);
    } else {
      units.push([current]);
      idx += 1;
    }
  }

  return { systemMessage, units };
}

/**
 * Break an oversized atomic unit (e.g. a single 426K user message or massive
 * tool result) into bounded synthetic `user` transcript messages so every
 * chunk fits cleanly within `chunkBudget`.
 *
 * @param {Array<Record<string, unknown>>} unit
 * @param {number} chunkBudget
 * @returns {Array<Array<Record<string, unknown>>>}
 */
function sliceOversizedUnit(unit, chunkBudget, model = '') {
  const combinedTranscript = unit.map(renderMessageAsTranscript).join('\n\n');
  // Reserve headroom for the `[Part i/N]` header and role overhead.
  const sliceBudget = Math.max(128, chunkBudget - 64);
  const parts = sliceTextToTokenBudget(combinedTranscript, sliceBudget, 'chunk', model);
  const total = parts.length;
  return parts.map((part, index) => [{
    role: 'user',
    content: [{
      type: 'text',
      text: `[Conversation segment part ${index + 1}/${total}]\n${part}`,
    }],
  }]);
}

/**
 * Plan whether summarization can run as a cache-reusing single-shot call or
 * must run as rolling Map-Reduce chunks.
 *
 * @param {{
 *   messages: readonly Record<string, unknown>[];
 *   tools?: readonly unknown[];
 *   contextWindow: number;
 *   maxTokens: number;
 *   model?: string;
 *   forceChunked?: boolean;
 *   chunkBudgetScale?: number;
 * }} params
 */
export function planSummaryChunks({
  messages,
  tools,
  contextWindow,
  maxTokens,
  model = '',
  forceChunked = false,
  chunkBudgetScale = 1,
}) {
  const safeWindow = Number.isInteger(contextWindow) && contextWindow > 0 ? contextWindow : 200_000;
  const safeMaxTokens = Number.isInteger(maxTokens) && maxTokens > 0
    ? Math.min(maxTokens, Math.max(256, Math.floor(safeWindow * 0.35)))
    : 8192;

  const safeSingleShotBudget = Math.max(
    MIN_CHUNK_BUDGET_TOKENS,
    Math.floor(safeWindow * SAFE_SINGLE_SHOT_RATIO) - safeMaxTokens,
  );
  const singleShotTokens = estimateAssembledRequestTokens({ messages, tools, model }, 'chunk')
    + COMPACTION_INSTRUCTION_TOKENS;

  if (!forceChunked && singleShotTokens <= safeSingleShotBudget) {
    return {
      strategy: 'single-shot',
      singleShotTokens,
      safeSingleShotBudget,
      chunkBudget: safeSingleShotBudget,
      systemMessage: null,
      chunks: [],
    };
  }

  const { systemMessage, units } = groupAtomicMessages(messages);
  const priorSummaryReserve = Math.min(safeMaxTokens, Math.floor(safeWindow * 0.2));
  const rawAvailable = safeWindow - safeMaxTokens - priorSummaryReserve - COMPACTION_INSTRUCTION_TOKENS;
  const scaledChunkBudget = Math.floor(
    Math.max(MIN_CHUNK_BUDGET_TOKENS, rawAvailable * CHUNK_INPUT_SAFETY_FACTOR)
    * Math.max(0.25, Math.min(1, chunkBudgetScale)),
  );
  const chunkBudget = Math.max(MIN_CHUNK_BUDGET_TOKENS, scaledChunkBudget);

  // Include leading system prompt on chunk calls only when it fits comfortably;
  // otherwise omit it so a massive system prompt doesn't starve chunk content.
  const systemTokens = systemMessage ? estimateMessageTokens(systemMessage, 'chunk', model) : 0;
  const keptSystemMessage = systemMessage && systemTokens <= Math.floor(chunkBudget * MAX_CHUNK_SYSTEM_RATIO)
    ? systemMessage
    : null;
  const contentBudget = Math.max(
    Math.floor(MIN_CHUNK_BUDGET_TOKENS / 2),
    chunkBudget - (keptSystemMessage ? systemTokens : 0),
  );

  /** @type {Array<Array<Record<string, unknown>>>} */
  const chunks = [];
  /** @type {Array<Record<string, unknown>>} */
  let currentChunk = [];
  let currentTokens = 0;

  const flushCurrent = () => {
    if (currentChunk.length > 0) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentTokens = 0;
    }
  };

  for (const unit of units) {
    const unitTokens = unit.reduce((sum, msg) => sum + estimateMessageTokens(msg, 'chunk', model), 0);
    if (unitTokens > contentBudget) {
      flushCurrent();
      const slicedChunks = sliceOversizedUnit(unit, contentBudget, model);
      for (const sliced of slicedChunks) {
        chunks.push(sliced);
      }
      continue;
    }
    if (currentChunk.length > 0 && currentTokens + unitTokens > contentBudget) {
      flushCurrent();
    }
    currentChunk.push(...unit);
    currentTokens += unitTokens;
  }
  flushCurrent();

  return {
    strategy: 'chunked',
    singleShotTokens,
    safeSingleShotBudget,
    chunkBudget,
    systemMessage: keptSystemMessage,
    chunks,
  };
}

/**
 * Build the summarization prompt for chunk `chunkIndex` of `totalChunks` in a
 * rolling Map-Reduce compaction pass.
 *
 * @param {number} chunkIndex
 * @param {number} totalChunks
 * @param {boolean} hasPriorSummary
 * @returns {string}
 */
export function buildChunkSummaryPrompt(chunkIndex, totalChunks, hasPriorSummary) {
  if (chunkIndex >= totalChunks - 1) {
    return [
      `This is the final segment (${chunkIndex + 1}/${totalChunks}) of the conversation being compacted.`,
      hasPriorSummary
        ? 'Merge the prior rolling summary (<prior-checkpoint>) with this final segment into one complete, consolidated checkpoint.'
        : 'Condense this segment into one complete checkpoint.',
      '',
      COMPACTION_INSTRUCTION,
    ].join('\n');
  }

  return [
    `This is segment ${chunkIndex + 1} of ${totalChunks} of a long conversation being compacted incrementally.`,
    hasPriorSummary
      ? 'Update and merge the prior rolling summary (<prior-checkpoint>) with all still-relevant facts from this segment. Keep ALL still-valid Standing User Rules & Prohibitions verbatim in the user\'s original language; drop obsolete details while preserving exact file paths, commands, identifiers, error strings, user corrections, and decisions.'
      : 'Summarize the key facts, goals, files, code changes, errors, fixes, pending tasks, and ALL explicit user rules/prohibitions/corrections (verbatim in the user\'s original language) from this segment so subsequent segments can be merged into it.',
    '',
    'Use the same 9-section Markdown structure (Standing User Rules & Prohibitions, Primary Request and Intent, Key Technical Concepts, Files and Code, Errors and Fixes, Pending Jobs, Current Work, Next Step, Critical Context). Write "(none)" for empty sections. Output only the summary text and do not call any tool.',
  ].join('\n');
}

// A checkpoint has a fresh journal sequence at the position of the history it replaced.
export function nodesInSurfaceRange(nodes, range) {
  const first = nodes.indexOf(range.start);
  const last = nodes.indexOf(range.end);
  return first < 0 || last < first ? [] : nodes.slice(first, last + 1);
}

/**
 * Select a replaceable span in surface order. New checkpoints can occupy
 * positions before events with older journal sequence numbers. User messages
 * include plugin reminders as well as external input. Never replace either in
 * the active turn, or its most recent assistant call and tool results.
 */
export function selectOpenTurnHistory({ nodes, start, end, turnStart, eventType, balancedRange }) {
  if (turnStart === null) return { start, end };
  const isTurnInput = (seq) => seq > turnStart && eventType(seq) === 'user/message';
  const firstInput = nodes.findIndex(isTurnInput);
  const first = nodes.indexOf(start);
  const last = nodes.indexOf(end);
  if (firstInput < 0 || last < firstInput) return { start, end };

  const history = balancedRange(first, firstInput - 1);
  if (history) return history;

  const latestCall = nodes.findLastIndex((seq) =>
    seq > turnStart && eventType(seq) === 'assistant/message');
  const limit = Math.min(last, latestCall - 1);
  let from = Math.max(first, firstInput + 1);
  for (let i = from; i <= limit + 1; i++) {
    if (i <= limit && !isTurnInput(nodes[i])) continue;
    const work = balancedRange(from, i - 1);
    if (work) return work;
    from = i + 1;
  }
  return null;
}

/**
 * Decide whether the post-compaction session surface fits within `contextWindow`
 * so `agent/request-finish` skips futile retries when the remaining single turn
 * input itself still exceeds the window.
 *
 * @param {{
 *   messages: readonly Record<string, unknown>[];
 *   tools?: readonly unknown[];
 *   contextWindow: number;
 *   defaultMaxTokens?: number;
 *   requestedMaxTokens?: number;
 *   provider?: string;
 *   model?: string;
 * }} params
 */
export function shouldRetryAfterOverflowCompaction({
  messages,
  tools,
  contextWindow,
  defaultMaxTokens,
  requestedMaxTokens,
  provider,
  model,
}) {
  const preflight = evaluatePreflightContextBudget({
    options: {
      messages,
      tools,
      maxTokens: requestedMaxTokens,
      provider,
      model,
    },
    contextWindow,
    defaultMaxTokens,
    mode: 'preflight',
  });
  return {
    shouldRetry: preflight.allowed,
    ...preflight,
  };
}

// DSH can prefer its tool/schema estimate even when a completed provider call
// reported fewer tokens. Reuse that count only while its request and visible
// history still match. The next step's inputs are priced separately below.
export function lastAssistantSurfaceTokens(session, header, measurement) {
  if (measurement.baseline?.kind !== 'estimated' || measurement.surfaceDeltaTokens !== 0
    || header !== session.requestHeader()) return undefined;
  const tail = measurement.nodes.at(-1);
  if (!tail) return undefined;
  const last = session.eventAt(tail.seq);
  if (last.type !== 'assistant/message' || !last.data.usage) return undefined;
  const usage = last.data.usage;
  const input = usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  const output = usage.outputTokens ?? 0;
  // Calibrate the estimated tool overhead only if the count covers the actual
  // messages in that request. A partial usage report must not hide long history.
  if (!Number.isSafeInteger(input) || input <= 0 || input < measurement.surfaceTokens - tail.tokens) return undefined;
  if (!Number.isSafeInteger(output) || output < 0) return undefined;
  for (let seq = tail.seq + 1; seq < session.seq; seq++) {
    const event = session.eventAt(seq);
    if (event.surfaceOp || event.type === 'request/header' || event.type === 'assistant/attempt'
      || event.type === 'image/offload') return undefined;
  }
  return input + Math.max(output, tail.tokens);
}

/**
 * Check whether existing session surface + incoming step messages exceed the
 * pressure threshold while staying faithful to DSH `tokenMeter`:
 *
 * - When DSH `tokenMeter` holds a live provider `usage` anchor
 *   (`meteredMeasurement.baseline.kind === 'usage'`), trust its exact
 *   `totalTokens` for the existing surface so heuristic CJK estimation never
 *   overrides real server token counts and triggers premature compaction.
 * - A verified last response can also price an unchanged request whose native
 *   baseline is estimated. Without either source (e.g. after a model or tool
 *   change), take the max of `meteredMeasurement.totalTokens`,
 *   any compaction-adjusted `fallbackUsageTokens` from the previous header, and
 *   a lightweight CJK-aware surface estimate (`0.70` tok/non-ASCII).
 *
 * @param {{
 *   surfaceMessages: readonly Record<string, unknown>[];
 *   incomingMessages?: readonly Record<string, unknown>[];
 *   tools?: readonly unknown[];
 *   thresholdTokens: number;
 *   meteredMeasurement?: { baseline?: { kind?: string }; totalTokens?: number };
 *   reportedSurfaceTokens?: number;
 *   fallbackUsageTokens?: number;
 * }} params
 */
export function evaluatePreStepPressure({
  surfaceMessages,
  incomingMessages = [],
  tools,
  model = '',
  thresholdTokens,
  meteredMeasurement,
  reportedSurfaceTokens,
  fallbackUsageTokens = 0,
}) {
  if (!Number.isInteger(thresholdTokens) || thresholdTokens <= 0) {
    return { shouldCompact: false, surfaceTokens: 0, incomingTokens: 0, totalEstimatedTokens: 0 };
  }
  const hasUsageAnchor = meteredMeasurement?.baseline?.kind === 'usage'
    && typeof meteredMeasurement.totalTokens === 'number'
    && Number.isFinite(meteredMeasurement.totalTokens);
  const meteredTokens = typeof meteredMeasurement?.totalTokens === 'number'
    && Number.isFinite(meteredMeasurement.totalTokens)
    ? Math.max(0, meteredMeasurement.totalTokens)
    : 0;
  const safeFallbackUsage = typeof fallbackUsageTokens === 'number' && Number.isFinite(fallbackUsageTokens)
    ? Math.max(0, fallbackUsageTokens)
    : 0;

  const surfaceTokens = hasUsageAnchor
    ? meteredTokens
    : reportedSurfaceTokens ?? Math.max(
        meteredTokens,
        safeFallbackUsage,
        estimateAssembledRequestTokens({ messages: surfaceMessages, tools, model }, 'pressure'),
      );

  let incomingTokens = 0;
  for (const msg of incomingMessages) {
    incomingTokens += estimateMessageTokens(msg, 'pressure', model);
  }
  const totalEstimatedTokens = surfaceTokens + incomingTokens;
  return {
    shouldCompact: totalEstimatedTokens >= thresholdTokens,
    surfaceTokens,
    incomingTokens,
    totalEstimatedTokens,
  };
}

/**
 * Re-estimate surface tokens after one or more compaction replacements within
 * a single `compactPressure` call.
 *
 * DSH `tokenMeter` anchors `baseline.tokens` to the pre-compaction provider
 * `usage` and only subtracts heuristic `chars/4` for shadowed nodes, which can
 * leave huge phantom tokens behind after compacting CJK history or switching
 * from a larger-window model. Scaling the initial `usage - heuristic` excess by
 * the fraction of original non-system anchored nodes still surviving on the
 * surface preserves pressure accuracy for partial compactions while dropping
 * phantom excess to 0 once all prior history has been compacted into a
 * checkpoint.
 *
 * @param {{
 *   postSurfaceMessages: readonly Record<string, unknown>[];
 *   tools?: readonly unknown[];
 *   model?: string;
 *   postMeteredSurfaceTokens: number;
 *   initialUsageExcess: number;
 *   initialAnchoredNonSystemTokens: number;
 *   remainingAnchoredNonSystemTokens: number;
 *   incomingMessages?: readonly Record<string, unknown>[];
 *   thresholdTokens: number;
 * }} params
 */
export function evaluatePostCompactionPressure({
  postSurfaceMessages,
  tools,
  model = '',
  postMeteredSurfaceTokens,
  initialUsageExcess,
  initialAnchoredNonSystemTokens,
  remainingAnchoredNonSystemTokens,
  incomingMessages = [],
  thresholdTokens,
}) {
  if (!Number.isInteger(thresholdTokens) || thresholdTokens <= 0) {
    return { shouldCompact: false, surfaceTokens: 0, incomingTokens: 0, totalEstimatedTokens: 0 };
  }
  const toolsEstimate = Array.isArray(tools) && tools.length > 0
    ? estimateAssembledRequestTokens({ messages: [], tools, model }, 'pressure')
    : 0;
  const cjkSurfaceEstimate = estimateAssembledRequestTokens(
    { messages: postSurfaceMessages, tools, model },
    'pressure',
  );
  const meteredPlusTools = (typeof postMeteredSurfaceTokens === 'number' && Number.isFinite(postMeteredSurfaceTokens)
    ? Math.max(0, postMeteredSurfaceTokens)
    : 0) + toolsEstimate;
  const postHeuristicTotal = Math.max(meteredPlusTools, cjkSurfaceEstimate);

  const safeExcess = typeof initialUsageExcess === 'number' && Number.isFinite(initialUsageExcess) && initialUsageExcess > 0
    ? initialUsageExcess
    : 0;
  const retainedFraction = initialAnchoredNonSystemTokens > 0 && remainingAnchoredNonSystemTokens > 0
    ? Math.min(1, remainingAnchoredNonSystemTokens / initialAnchoredNonSystemTokens)
    : 0;
  const surfaceTokens = Math.round(postHeuristicTotal + safeExcess * retainedFraction);

  let incomingTokens = 0;
  for (const msg of incomingMessages) {
    incomingTokens += estimateMessageTokens(msg, 'pressure', model);
  }
  const totalEstimatedTokens = surfaceTokens + incomingTokens;
  return {
    shouldCompact: totalEstimatedTokens >= thresholdTokens,
    surfaceTokens,
    incomingTokens,
    totalEstimatedTokens,
  };
}

const MIN_SUMMARY_CHECKPOINT_TOKENS = 600;
const UPSTREAM_INPUT_LIMIT_PATTERNS = [
  /range of input length should be \[\s*\d+\s*,\s*(\d+)\s*\]/i,
  /maximum context length is\s+(\d+)\s+tokens/i,
  /max(?:imum)?\s+(?:input|prompt|context)\s+(?:length|tokens?)\s*(?:is|of|:|=)\s*(\d+)/i,
];

/**
 * Extract an explicit numeric input/context token ceiling reported by an
 * upstream provider error message (e.g. `Range of input length should be [1, 983616]`
 * or `maximum context length is 128000 tokens`). Model- and vendor-agnostic.
 *
 * @param {unknown} errorMessage
 * @returns {number | null}
 */
export function parseUpstreamInputLimit(errorMessage) {
  if (typeof errorMessage !== 'string' || errorMessage.length === 0) return null;
  for (const pattern of UPSTREAM_INPUT_LIMIT_PATTERNS) {
    const match = pattern.exec(errorMessage);
    if (!match) continue;
    const parsed = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(parsed) && parsed >= 1024) {
      return parsed;
    }
  }
  return null;
}

/**
 * Model-agnostic compaction-value gate: only spend an LLM summary round-trip
 * when compacting the selected history range can meaningfully free headroom
 * and help the current turn fit inside the effective window.
 *
 * @param {{
 *   trigger: 'pressure' | 'context-overflow';
 *   contextWindow: number;
 *   thresholdTokens?: number;
 *   compactableTokens: number;
 *   totalEstimatedTokens?: number;
 *   uncompactableTokens?: number;
 *   requireBelowThreshold?: boolean;
 *   failureMessage?: string;
 * }} params
 * @returns {{ shouldCompact: boolean; reason: string; upstreamLimit?: number | null }}
 */
export function shouldCompactHistoryRange({
  trigger,
  contextWindow,
  thresholdTokens = 0,
  compactableTokens,
  totalEstimatedTokens = 0,
  uncompactableTokens = 0,
  requireBelowThreshold = false,
  failureMessage = '',
}) {
  const safeWindow = Number.isInteger(contextWindow) && contextWindow > 0 ? contextWindow : 0;
  const safeCompactable = typeof compactableTokens === 'number' && Number.isFinite(compactableTokens)
    ? Math.max(0, compactableTokens)
    : 0;
  if (safeWindow <= 0) {
    return { shouldCompact: true, reason: 'unknown-window' };
  }

  // Summarizing history produces a ~400-800 token structured checkpoint, so
  // compacting tiny prior history saves virtually nothing while costing a full
  // LLM round-trip.
  const minCompactableFloor = Math.max(500, Math.min(4_000, Math.floor(safeWindow * 0.05)));
  const floor = requireBelowThreshold ? Math.min(500, minCompactableFloor) : minCompactableFloor;
  if (safeCompactable < floor) {
    return { shouldCompact: false, reason: 'history-too-small' };
  }

  if (trigger === 'pressure' && !requireBelowThreshold && thresholdTokens > 0) {
    const safeTotal = typeof totalEstimatedTokens === 'number' && Number.isFinite(totalEstimatedTokens)
      ? Math.max(0, totalEstimatedTokens)
      : 0;
    const fixedPlusIncoming = Math.max(0, safeTotal - safeCompactable);
    const smallHistoryShare = Math.max(minCompactableFloor, Math.floor(safeWindow * 0.05));
    // If system+tools+incoming alone already exceeds the pressure threshold and
    // prior history is < 5% of the window, summarizing that tiny history cannot
    // bring the turn below threshold and risks wasting credits if the incoming
    // turn overflows upstream.
    if (fixedPlusIncoming >= thresholdTokens && safeCompactable < smallHistoryShare) {
      return { shouldCompact: false, reason: 'incoming-dominates-window' };
    }
  }

  if (trigger === 'context-overflow') {
    const upstreamLimit = parseUpstreamInputLimit(failureMessage);
    const effectiveLimit = upstreamLimit !== null ? Math.min(safeWindow, upstreamLimit) : safeWindow;
    const safeUncompactable = typeof uncompactableTokens === 'number' && Number.isFinite(uncompactableTokens)
      ? Math.max(0, uncompactableTokens)
      : 0;
    const smallOverflowHistory = Math.max(minCompactableFloor, Math.min(20_000, Math.floor(safeWindow * 0.02)));
    if (safeCompactable < smallOverflowHistory && safeUncompactable >= Math.floor(effectiveLimit * 0.85)) {
      return { shouldCompact: false, reason: 'overflow-history-too-small', upstreamLimit };
    }
    if (upstreamLimit !== null && safeUncompactable + MIN_SUMMARY_CHECKPOINT_TOKENS >= Math.floor(upstreamLimit * 0.98)) {
      return { shouldCompact: false, reason: 'overflow-uncompactable-exceeds-upstream-limit', upstreamLimit };
    }
  }

  return { shouldCompact: true, reason: 'worthwhile' };
}
