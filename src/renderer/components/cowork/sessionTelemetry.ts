import type { CoworkContextUsage } from '../../types/cowork';

export const SessionTelemetryDensity = {
  Detailed: 'detailed',
  Full: 'full',
  Compact: 'compact',
} as const;
export type SessionTelemetryDensity =
  typeof SessionTelemetryDensity[keyof typeof SessionTelemetryDensity];

export const ReadOnlyFooterLayoutMode = {
  Wide: 'wide',
  Medium: 'medium',
  Compact: 'compact',
  Minimal: 'minimal',
} as const;
export type ReadOnlyFooterLayoutMode =
  typeof ReadOnlyFooterLayoutMode[keyof typeof ReadOnlyFooterLayoutMode];

export const CenteredFooterLayoutMode = {
  Detailed: 'detailed',
  Full: 'full',
  Compact: 'compact',
  DisclaimerOnly: 'disclaimer-only',
} as const;
export type CenteredFooterLayoutMode =
  typeof CenteredFooterLayoutMode[keyof typeof CenteredFooterLayoutMode];

export const READ_ONLY_FOOTER_WIDE_MIN_WIDTH = 660;
export const READ_ONLY_FOOTER_MEDIUM_MIN_WIDTH = 520;
export const READ_ONLY_FOOTER_COMPACT_MIN_WIDTH = 400;

export const CENTERED_FOOTER_DETAILED_MIN_WIDTH = 580;
export const CENTERED_FOOTER_FULL_MIN_WIDTH = 420;
export const CENTERED_FOOTER_COMPACT_MIN_WIDTH = 340;

export interface ReadOnlyFooterLayout {
  mode: ReadOnlyFooterLayoutMode;
  useGrid: boolean;
  compactLeftContext: boolean;
  showDisclaimer: boolean;
  telemetryDensity: SessionTelemetryDensity;
}

export interface CenteredFooterLayout {
  mode: CenteredFooterLayoutMode;
  showTelemetry: boolean;
  telemetryDensity: SessionTelemetryDensity;
}

export function resolveCenteredFooterLayout(
  rowWidth: number,
  hasTelemetry: boolean,
): CenteredFooterLayout {
  if (!hasTelemetry) {
    return {
      mode: CenteredFooterLayoutMode.DisclaimerOnly,
      showTelemetry: false,
      telemetryDensity: SessionTelemetryDensity.Detailed,
    };
  }
  if (rowWidth <= 0 || rowWidth >= CENTERED_FOOTER_DETAILED_MIN_WIDTH) {
    return {
      mode: CenteredFooterLayoutMode.Detailed,
      showTelemetry: true,
      telemetryDensity: SessionTelemetryDensity.Detailed,
    };
  }
  if (rowWidth >= CENTERED_FOOTER_FULL_MIN_WIDTH) {
    return {
      mode: CenteredFooterLayoutMode.Full,
      showTelemetry: true,
      telemetryDensity: SessionTelemetryDensity.Full,
    };
  }
  if (rowWidth >= CENTERED_FOOTER_COMPACT_MIN_WIDTH) {
    return {
      mode: CenteredFooterLayoutMode.Compact,
      showTelemetry: true,
      telemetryDensity: SessionTelemetryDensity.Compact,
    };
  }
  return {
    mode: CenteredFooterLayoutMode.DisclaimerOnly,
    showTelemetry: false,
    telemetryDensity: SessionTelemetryDensity.Compact,
  };
}

export function resolveReadOnlyFooterLayout(
  rowWidth: number,
  hasEndSlot: boolean,
): ReadOnlyFooterLayout {
  if (!hasEndSlot || rowWidth <= 0 || rowWidth >= READ_ONLY_FOOTER_WIDE_MIN_WIDTH) {
    return {
      mode: ReadOnlyFooterLayoutMode.Wide,
      useGrid: true,
      compactLeftContext: false,
      showDisclaimer: true,
      telemetryDensity: SessionTelemetryDensity.Full,
    };
  }
  if (rowWidth >= READ_ONLY_FOOTER_MEDIUM_MIN_WIDTH) {
    return {
      mode: ReadOnlyFooterLayoutMode.Medium,
      useGrid: false,
      compactLeftContext: true,
      showDisclaimer: true,
      telemetryDensity: SessionTelemetryDensity.Full,
    };
  }
  if (rowWidth >= READ_ONLY_FOOTER_COMPACT_MIN_WIDTH) {
    return {
      mode: ReadOnlyFooterLayoutMode.Compact,
      useGrid: false,
      compactLeftContext: true,
      showDisclaimer: true,
      telemetryDensity: SessionTelemetryDensity.Compact,
    };
  }
  return {
    mode: ReadOnlyFooterLayoutMode.Minimal,
    useGrid: false,
    compactLeftContext: true,
    showDisclaimer: false,
    telemetryDensity: SessionTelemetryDensity.Compact,
  };
}

/** Decode throughput number without unit: whole numbers from 10 up, one decimal below. */
export function formatTokensPerSecond(tokensPerSecond: number): string {
  const clamped = Number.isFinite(tokensPerSecond) ? Math.max(0, tokensPerSecond) : 0;
  return clamped >= 10
    ? String(Math.round(clamped))
    : String(Math.round(clamped * 10) / 10);
}

function roundedPercentUnits(
  cacheReadTokens: number,
  denominator: number,
  decimalPlaces: 0 | 1,
): number {
  const unitsPerPercent = decimalPlaces === 0 ? 1 : 10;
  const scale = unitsPerPercent * 100;
  const doubledScale = scale * 2;
  const denominatorQuotient = Math.floor(denominator / doubledScale);
  const denominatorRemainder = denominator % doubledScale;
  let lower = 0;
  let upper = scale;
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2);
    const factor = candidate * 2 - 1;
    const threshold = factor * denominatorQuotient
      + Math.ceil((factor * denominatorRemainder) / doubledScale);
    if (cacheReadTokens >= threshold) {
      lower = candidate;
    } else {
      upper = candidate - 1;
    }
  }
  return lower;
}

function displayPercentUnits(units: number, decimalPlaces: 0 | 1): string {
  if (decimalPlaces === 0) return String(units);
  const whole = Math.floor(units / 10);
  const tenths = units % 10;
  return tenths === 0 ? String(whole) : `${whole}.${tenths}`;
}

/**
 * Display-ready cache hit percentage matching DSH semantics: a partial hit
 * never rounds dishonestly up to 100%, expanding to the minimum distinguishing
 * decimal places instead.
 */
export function formatCacheHitPercent(
  cacheReadTokens: number,
  promptTokens: number,
  decimalPlaces: 0 | 1 = 0,
): string | null {
  if (!Number.isFinite(promptTokens) || promptTokens <= 0) return null;
  const denom = Math.round(promptTokens);
  if (denom <= 0) return null;
  const read = Number.isFinite(cacheReadTokens)
    ? Math.min(denom, Math.max(0, Math.round(cacheReadTokens)))
    : 0;
  const missedInputTokens = denom - read;
  if (missedInputTokens === 0) return '100';

  const roundedUnits = roundedPercentUnits(read, denom, decimalPlaces);
  const fullHitUnits = decimalPlaces === 0 ? 100 : 1_000;
  if (roundedUnits < fullHitUnits) {
    return displayPercentUnits(roundedUnits, decimalPlaces);
  }

  let distinguishingPlaces = 1;
  let scaledDoubleGap = missedInputTokens * 200;
  const denominatorTens = Math.floor(denom / 10);
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10;
    distinguishingPlaces += 1;
  }
  const denominatorOnes = denom % 10;
  let roundedLoss = 5;
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1;
    const threshold = factor * denominatorTens + Math.floor((factor * denominatorOnes) / 10);
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss;
      break;
    }
  }
  return `99.${'9'.repeat(distinguishingPlaces - 1)}${10 - roundedLoss}`;
}

export type CompactDurationParts =
  | { kind: 'seconds'; seconds: number }
  | { kind: 'minutes'; minutes: number; seconds: number };

export function formatCompactDurationParts(ms: number): CompactDurationParts {
  const safeSeconds = Number.isFinite(ms) ? Math.max(0, ms) / 1_000 : 0;
  if (safeSeconds < 60) {
    return { kind: 'seconds', seconds: Math.round(safeSeconds * 10) / 10 };
  }
  const whole = Math.round(safeSeconds);
  return {
    kind: 'minutes',
    minutes: Math.floor(whole / 60),
    seconds: whole % 60,
  };
}

const exactNumberFormatter = new Intl.NumberFormat('en-US');

export function formatExactTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens)) return '0';
  return exactNumberFormatter.format(Math.max(0, Math.round(tokens)));
}

export interface SessionSpeedTelemetry {
  tokensPerSecond: number;
  formattedValue: string;
}

export interface SessionActivityTelemetry {
  turns: number;
  steps: number;
  llmMs: number;
  toolMs: number;
  avgTtftMs: number | null;
  hasTimingDetails: boolean;
}

export interface SessionCacheTelemetry {
  percentText: string;
  detailPercentText: string;
  billedInputTokens: number;
  uncachedInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface SessionTelemetryViewModel {
  speed: SessionSpeedTelemetry | null;
  activity: SessionActivityTelemetry | null;
  cacheHit: SessionCacheTelemetry | null;
  hasContextUsage: boolean;
  hasAnyMetric: boolean;
}

export function buildSessionTelemetryViewModel(
  usage: CoworkContextUsage | undefined,
): SessionTelemetryViewModel {
  const stats = usage?.sessionStats;
  let speed: SessionSpeedTelemetry | null = null;
  let activity: SessionActivityTelemetry | null = null;

  if (stats) {
    if (stats.decodeMs > 0 && stats.decodeTokens > 0) {
      const tokensPerSecond = stats.decodeTokens / (stats.decodeMs / 1_000);
      if (Number.isFinite(tokensPerSecond) && tokensPerSecond > 0) {
        speed = {
          tokensPerSecond,
          formattedValue: formatTokensPerSecond(tokensPerSecond),
        };
      }
    }
    const avgTtftMs = stats.ttftSteps > 0 && stats.ttftMs > 0
      ? stats.ttftMs / stats.ttftSteps
      : null;
    const hasTimingDetails = stats.llmMs > 0 || stats.toolMs > 0 || avgTtftMs !== null || speed !== null;
    if (stats.steps > 0 || hasTimingDetails) {
      activity = {
        turns: stats.turns,
        steps: stats.steps,
        llmMs: stats.llmMs,
        toolMs: stats.toolMs,
        avgTtftMs,
        hasTimingDetails,
      };
    }
  }

  let cacheHit: SessionCacheTelemetry | null = null;
  const tokenUsage = usage?.tokenUsage;
  if (tokenUsage) {
    const uncachedInputTokens = Math.max(0, tokenUsage.uncachedInputTokens);
    const cacheReadTokens = Math.max(0, tokenUsage.cacheReadTokens);
    const cacheWriteTokens = Math.max(0, tokenUsage.cacheWriteTokens);
    const outputTokens = Math.max(0, tokenUsage.outputTokens);
    const billedInputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens;
    const percentText = formatCacheHitPercent(cacheReadTokens, billedInputTokens, 0);
    const detailPercentText = formatCacheHitPercent(cacheReadTokens, billedInputTokens, 1);
    if (percentText !== null && detailPercentText !== null) {
      cacheHit = {
        percentText,
        detailPercentText,
        billedInputTokens,
        uncachedInputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        outputTokens,
        totalTokens: billedInputTokens + outputTokens,
      };
    }
  }

  const hasContextUsage = Boolean(
    usage && typeof usage.percent === 'number' && Number.isFinite(usage.percent),
  );

  return {
    speed,
    activity,
    cacheHit,
    hasContextUsage,
    hasAnyMetric: Boolean(speed || cacheHit || hasContextUsage),
  };
}

export function hasSessionPerformanceTelemetry(
  usage: CoworkContextUsage | undefined,
): boolean {
  const viewModel = buildSessionTelemetryViewModel(usage);
  return Boolean(
    viewModel.speed
    || (viewModel.activity && viewModel.activity.steps > 0)
    || viewModel.cacheHit,
  );
}

export function hasSessionTelemetryContent(
  usage: CoworkContextUsage | undefined,
  compacting: boolean,
): boolean {
  return compacting || buildSessionTelemetryViewModel(usage).hasAnyMetric;
}
