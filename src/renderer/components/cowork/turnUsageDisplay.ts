import {
  type CoworkTurnUsage,
  CoworkTurnUsageBillingScope,
  CoworkTurnUsageStatus,
  getCoworkTurnUsage,
  type TurnModelUsage,
  TurnUsageModelType,
} from '../../../shared/cowork/llmTurnUsage';
import type { ConversationTurn } from './messageDisplayUtils';

/** Includes a user message outside the currently loaded history window. */
export const getConversationTurnUsage = (turn: ConversationTurn): CoworkTurnUsage | null => (
  getCoworkTurnUsage(turn.userMessage?.metadata) ?? turn.inheritedTurnUsage?.turnUsage ?? null
);

/**
 * Whether a persisted usage snapshot is only an empty failed placeholder from a
 * turn where zero model requests completed (as opposed to a user-stopped turn
 * whose billing may still land later).
 */
export const isEmptyZeroCompletionFailedTurnUsage = (
  usage: CoworkTurnUsage | null | undefined,
): boolean => Boolean(
  usage
  && usage.status === CoworkTurnUsageStatus.Failed
  && usage.requestCount === 0
  && usage.creditsUsed === 0
  && usage.totalTokens === 0
  && !usage.modelUsage?.length
  && !usage.mediaPending
  && (usage.observedCompletedRequests ?? 0) === 0
  && usage.observedRequests === undefined,
);

const turnHasBillableWorkItems = (turn: ConversationTurn): boolean => (
  turn.assistantItems.some(item => (
    item.type === 'assistant'
    || item.type === 'tool_group'
    || item.type === 'tool_result'
  ))
);

/** Conversation turn usage that should be rendered in the turn's footer/meta row. */
export const getDisplayableConversationTurnUsage = (
  turn: ConversationTurn,
): CoworkTurnUsage | null => {
  const usage = getConversationTurnUsage(turn);
  if (!usage) return null;
  if (isEmptyZeroCompletionFailedTurnUsage(usage) && !turnHasBillableWorkItems(turn)) {
    return null;
  }
  return usage;
};

export const TurnUsageTokenRowKey = {
  UncachedInput: 'uncachedInput',
  CacheRead: 'cacheRead',
  CacheWrite: 'cacheWrite',
  Output: 'output',
  Total: 'total',
} as const;
export type TurnUsageTokenRowKey = typeof TurnUsageTokenRowKey[keyof typeof TurnUsageTokenRowKey];

export type TurnUsageTokenRow = {
  key: TurnUsageTokenRowKey;
  labelKey: string;
  tokens: number;
};

export const TurnUsageChipState = {
  Pending: 'pending',
  Failed: 'failed',
  Ready: 'ready',
} as const;
export type TurnUsageChipState = typeof TurnUsageChipState[keyof typeof TurnUsageChipState];

const numberFormatter = new Intl.NumberFormat('en-US');

export function formatPartialTurnUsage(usage: CoworkTurnUsage, t: (key: string) => string): string {
  const expected = usage.observedCompletedRequests;
  if (!usage.mediaPending && expected && expected > usage.requestCount) {
    return t('coworkTurnUsageIncomplete')
      .replace('{received}', numberFormatter.format(usage.requestCount))
      .replace('{expected}', numberFormatter.format(expected));
  }
  return t('coworkTurnUsagePartial');
}

// On history entry, recover interrupted settlements and stale partial
// summaries without polling or repeating the main process's normal retry.
export function turnUsageRecoveryTargets(turns: readonly ConversationTurn[], now: number) {
  const ids = new Set<string>();
  for (const turn of turns) {
    const usage = getConversationTurnUsage(turn);
    const id = turn.userMessage?.id ?? turn.inheritedTurnUsage?.userMessageId;
    if (!usage || !id) continue;
    if (usage.status === CoworkTurnUsageStatus.Pending
      || (usage.status === CoworkTurnUsageStatus.Partial && now - usage.updatedAt >= 60_000)) ids.add(id);
  }
  return Array.from(ids).reverse();
}

const creditsFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const fixedCreditsFormatter = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Credits with at most two decimals; a non-zero amount never reads as 0. */
export const formatTurnCredits = (credits: number, fixedDecimals = false): string => {
  if (!Number.isFinite(credits) || credits <= 0) return fixedDecimals ? '0.00' : '0';
  if (credits < 0.01) return '<0.01';
  return (fixedDecimals ? fixedCreditsFormatter : creditsFormatter).format(credits);
};

/** A partial summary is a lower bound: some requests are not in the ledger yet. */
export const formatTurnUsageCredits = (
  usage: Pick<CoworkTurnUsage, 'creditsUsed' | 'displayCreditsUsed' | 'status'>, fixedDecimals = false,
): string => {
  const credits = formatTurnCredits(usage.displayCreditsUsed ?? usage.creditsUsed, fixedDecimals);
  return usage.status === CoworkTurnUsageStatus.Partial ? `≥${credits}` : credits;
};

export const formatTurnTokens = (tokens: number): string => (
  `${numberFormatter.format(Math.max(0, Math.floor(tokens)))} tok`
);

/** Share of the input served from the prompt cache; null when the turn had no input. */
export const getTurnCacheHitRate = (usage: Pick<CoworkTurnUsage, 'cacheReadTokens' | 'inputTokens'>): number | null => (
  usage.inputTokens > 0 ? usage.cacheReadTokens / usage.inputTokens : null
);

export const formatTurnCacheHitRate = (rate: number | null): string => {
  if (rate === null) return '—';
  const percent = rate * 100;
  // Keep a partial hit from rounding to 0% or 100%.
  if (percent > 0 && percent < 0.1) return '<0.1%';
  if (percent < 100 && percent > 99.9) return '>99.9%';
  return `${percent.toFixed(1).replace(/\.0$/, '')}%`;
};

/**
 * Token rows in reading order: the input parts, then output, then the total,
 * so the rows above the total add up to it. Cache writes are shown only when
 * the models reported them.
 */
export const buildTurnUsageTokenRows = (usage: CoworkTurnUsage): TurnUsageTokenRow[] => {
  const rows: TurnUsageTokenRow[] = [
    { key: TurnUsageTokenRowKey.UncachedInput, labelKey: 'coworkTurnUsageUncachedInput', tokens: usage.uncachedInputTokens },
    { key: TurnUsageTokenRowKey.CacheRead, labelKey: 'coworkTurnUsageCacheRead', tokens: usage.cacheReadTokens },
  ];
  if (usage.cacheWriteTokens > 0) {
    rows.push({ key: TurnUsageTokenRowKey.CacheWrite, labelKey: 'coworkTurnUsageCacheWrite', tokens: usage.cacheWriteTokens });
  }
  rows.push(
    { key: TurnUsageTokenRowKey.Output, labelKey: 'coworkTurnUsageOutput', tokens: usage.outputTokens },
    { key: TurnUsageTokenRowKey.Total, labelKey: 'coworkTurnUsageTotalTokens', tokens: usage.totalTokens },
  );
  return rows;
};

export const getTurnUsageChipState = (usage: CoworkTurnUsage): TurnUsageChipState => {
  if (usage.status === CoworkTurnUsageStatus.Pending) return TurnUsageChipState.Pending;
  if (usage.status === CoworkTurnUsageStatus.Failed) return TurnUsageChipState.Failed;
  return TurnUsageChipState.Ready;
};

export const getTurnCreditsLabelKey = (usage: CoworkTurnUsage): string => (
  usage.billingScope === CoworkTurnUsageBillingScope.Enterprise
    ? 'coworkTurnUsageTeamCredits'
    : 'coworkTurnUsageCredits'
);

/** 4bf92f35…0e4736: enough to recognize, the copy button carries the full id. */
export const shortenTraceId = (traceId: string): string => (
  traceId.length > 16 ? `${traceId.slice(0, 8)}…${traceId.slice(-6)}` : traceId
);

/** Compact token notation for the billing card; full counts remain in diagnostics. */
export const formatTurnTokenAmount = (tokens: number, language: string): string => {
  const count = Math.max(0, Math.floor(tokens));
  const isChinese = language.startsWith('zh');
  if (isChinese && count >= 10_000) {
    return `${creditsFormatter.format(count / 10_000)} 万 Token`;
  }
  return `${new Intl.NumberFormat(isChinese ? 'zh-CN' : 'en-US', {
    notation: count >= 10_000 ? 'compact' : 'standard',
    maximumFractionDigits: 1,
  }).format(count)} Token`;
};

export const getTurnModelUsage = (usage: CoworkTurnUsage): TurnModelUsage[] => {
  const rows = usage.modelUsage;
  if (rows?.length) {
    return [...rows].sort((a, b) => modelTypeOrder[a.type] - modelTypeOrder[b.type]);
  }
  // Older stored summaries only contain the combined text-model ledger.
  return [{
    type: TurnUsageModelType.Text,
    model: usage.models.join(', '),
    count: usage.requestCount,
    creditsUsed: usage.creditsUsed,
    ...(usage.displayCreditsUsed !== undefined ? { displayCreditsUsed: usage.displayCreditsUsed } : {}),
    uncachedInputTokens: usage.uncachedInputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
  }];
};

const modelTypeOrder = {
  [TurnUsageModelType.Image]: 0,
  [TurnUsageModelType.Video]: 1,
  [TurnUsageModelType.Text]: 2,
};

export const turnUsageModelColors = {
  [TurnUsageModelType.Text]: { dot: 'bg-emerald-500', text: 'text-emerald-600 dark:text-emerald-400' },
  [TurnUsageModelType.Image]: { dot: 'bg-violet-400', text: 'text-violet-600 dark:text-violet-400' },
  [TurnUsageModelType.Video]: { dot: 'bg-orange-400', text: 'text-orange-600 dark:text-orange-400' },
};

export const buildTurnModelTokenRows = (model: TurnModelUsage) => [
  { labelKey: 'coworkTurnUsageNewInput', tokens: model.uncachedInputTokens, credits: model.tokenCreditEstimate?.uncachedInput },
  { labelKey: 'coworkTurnUsageCacheRead', tokens: model.cacheReadTokens, credits: model.tokenCreditEstimate?.cacheRead },
  ...(model.cacheWriteTokens > 0 ? [{
    labelKey: 'coworkTurnUsageCacheWrite', tokens: model.cacheWriteTokens, credits: model.tokenCreditEstimate?.cacheWrite,
  }] : []),
  { labelKey: 'coworkTurnUsageOutput', tokens: model.outputTokens, credits: model.tokenCreditEstimate?.output },
];
