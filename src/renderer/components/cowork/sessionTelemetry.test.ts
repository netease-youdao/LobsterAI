import { describe, expect, test } from 'vitest';

import type { CoworkContextUsage } from '../../types/cowork';
import {
  buildSessionTelemetryViewModel,
  CenteredFooterLayoutMode,
  formatCacheHitPercent,
  formatCompactDurationParts,
  formatTokensPerSecond,
  hasSessionPerformanceTelemetry,
  hasSessionTelemetryContent,
  ReadOnlyFooterLayoutMode,
  resolveCenteredFooterLayout,
  resolveReadOnlyFooterLayout,
  SessionTelemetryDensity,
} from './sessionTelemetry';

describe('sessionTelemetry', () => {
  test('formats decode throughput like DSH', () => {
    expect(formatTokensPerSecond(241.4)).toBe('241');
    expect(formatTokensPerSecond(241.6)).toBe('242');
    expect(formatTokensPerSecond(10)).toBe('10');
    expect(formatTokensPerSecond(9.44)).toBe('9.4');
    expect(formatTokensPerSecond(9.96)).toBe('10');
    expect(formatTokensPerSecond(0)).toBe('0');
    expect(formatTokensPerSecond(-5)).toBe('0');
    expect(formatTokensPerSecond(Number.NaN)).toBe('0');
  });

  test('formats cache hit percentage without rounding partial hits to 100%', () => {
    expect(formatCacheHitPercent(0, 0)).toBeNull();
    expect(formatCacheHitPercent(0, 10_000)).toBe('0');
    expect(formatCacheHitPercent(10_000, 10_000)).toBe('100');
    expect(formatCacheHitPercent(98_000, 100_000)).toBe('98');
    expect(formatCacheHitPercent(98_400, 100_000, 1)).toBe('98.4');
    // Partial hits close to 100% expand to the minimum distinguishing decimal places.
    expect(formatCacheHitPercent(996, 1_000, 0)).toBe('99.6');
    expect(formatCacheHitPercent(999_600, 1_000_000, 0)).toBe('99.96');
  });

  test('formats compact durations for seconds and minutes', () => {
    expect(formatCompactDurationParts(45_230)).toEqual({ kind: 'seconds', seconds: 45.2 });
    expect(formatCompactDurationParts(162_000)).toEqual({ kind: 'minutes', minutes: 2, seconds: 42 });
  });

  test('builds view model from full, partial, and empty CoworkContextUsage', () => {
    expect(buildSessionTelemetryViewModel(undefined)).toEqual({
      speed: null,
      activity: null,
      cacheHit: null,
      hasContextUsage: false,
      hasAnyMetric: false,
    });
    expect(hasSessionTelemetryContent(undefined, false)).toBe(false);
    expect(hasSessionTelemetryContent(undefined, true)).toBe(true);

    const fullUsage: CoworkContextUsage = {
      sessionId: 's1',
      usedTokens: 24_000,
      contextTokens: 200_000,
      percent: 12,
      tokenUsage: {
        uncachedInputTokens: 2_000,
        cacheReadTokens: 98_000,
        cacheWriteTokens: 0,
        outputTokens: 2_410,
      },
      sessionStats: {
        turns: 3,
        steps: 5,
        llmMs: 14_500,
        toolMs: 3_200,
        ttftMs: 4_000,
        ttftSteps: 4,
        decodeMs: 10_000,
        decodeTokens: 2_410,
      },
      status: 'normal',
      updatedAt: 1,
    };
    const vm = buildSessionTelemetryViewModel(fullUsage);
    expect(vm.speed).toEqual({
      tokensPerSecond: 241,
      formattedValue: '241',
    });
    expect(vm.activity).toEqual({
      turns: 3,
      steps: 5,
      llmMs: 14_500,
      toolMs: 3_200,
      avgTtftMs: 1_000,
      hasTimingDetails: true,
    });
    expect(vm.cacheHit).toEqual({
      percentText: '98',
      detailPercentText: '98',
      billedInputTokens: 100_000,
      uncachedInputTokens: 2_000,
      cacheReadTokens: 98_000,
      cacheWriteTokens: 0,
      outputTokens: 2_410,
      totalTokens: 102_410,
    });
    expect(vm.hasContextUsage).toBe(true);
    expect(vm.hasAnyMetric).toBe(true);

    // Zero decode time suppresses speed without breaking context display.
    const partialUsage: CoworkContextUsage = {
      sessionId: 's2',
      percent: 15,
      sessionStats: {
        turns: 1,
        steps: 1,
        llmMs: 500,
        toolMs: 0,
        ttftMs: 0,
        ttftSteps: 0,
        decodeMs: 0,
        decodeTokens: 0,
      },
      tokenUsage: {
        uncachedInputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 100,
      },
      status: 'normal',
      updatedAt: 2,
    };
    const partialVm = buildSessionTelemetryViewModel(partialUsage);
    expect(partialVm.speed).toBeNull();
    expect(partialVm.cacheHit).toBeNull();
    expect(partialVm.hasContextUsage).toBe(true);
    expect(partialVm.hasAnyMetric).toBe(true);
  });

  test('resolves responsive read-only footer layout across desktop and split-pane widths', () => {
    expect(resolveReadOnlyFooterLayout(360, false)).toEqual({
      mode: ReadOnlyFooterLayoutMode.Wide,
      useGrid: true,
      compactLeftContext: false,
      showDisclaimer: true,
      telemetryDensity: SessionTelemetryDensity.Full,
    });

    expect(resolveReadOnlyFooterLayout(0, true).mode).toBe(ReadOnlyFooterLayoutMode.Wide);
    expect(resolveReadOnlyFooterLayout(728, true)).toEqual({
      mode: ReadOnlyFooterLayoutMode.Wide,
      useGrid: true,
      compactLeftContext: false,
      showDisclaimer: true,
      telemetryDensity: SessionTelemetryDensity.Full,
    });

    expect(resolveReadOnlyFooterLayout(560, true)).toEqual({
      mode: ReadOnlyFooterLayoutMode.Medium,
      useGrid: false,
      compactLeftContext: true,
      showDisclaimer: true,
      telemetryDensity: SessionTelemetryDensity.Full,
    });

    expect(resolveReadOnlyFooterLayout(448, true)).toEqual({
      mode: ReadOnlyFooterLayoutMode.Compact,
      useGrid: false,
      compactLeftContext: true,
      showDisclaimer: true,
      telemetryDensity: SessionTelemetryDensity.Compact,
    });

    expect(resolveReadOnlyFooterLayout(360, true)).toEqual({
      mode: ReadOnlyFooterLayoutMode.Minimal,
      useGrid: false,
      compactLeftContext: true,
      showDisclaimer: false,
      telemetryDensity: SessionTelemetryDensity.Compact,
    });
  });

  test('resolves centered footer telemetry density across desktop, split, and narrow widths', () => {
    expect(resolveCenteredFooterLayout(728, false)).toEqual({
      mode: CenteredFooterLayoutMode.DisclaimerOnly,
      showTelemetry: false,
      telemetryDensity: SessionTelemetryDensity.Detailed,
    });
    expect(resolveCenteredFooterLayout(0, true)).toEqual({
      mode: CenteredFooterLayoutMode.Detailed,
      showTelemetry: true,
      telemetryDensity: SessionTelemetryDensity.Detailed,
    });
    expect(resolveCenteredFooterLayout(620, true)).toEqual({
      mode: CenteredFooterLayoutMode.Detailed,
      showTelemetry: true,
      telemetryDensity: SessionTelemetryDensity.Detailed,
    });
    expect(resolveCenteredFooterLayout(580, true)).toEqual({
      mode: CenteredFooterLayoutMode.Full,
      showTelemetry: true,
      telemetryDensity: SessionTelemetryDensity.Full,
    });
    expect(resolveCenteredFooterLayout(440, true)).toEqual({
      mode: CenteredFooterLayoutMode.Full,
      showTelemetry: true,
      telemetryDensity: SessionTelemetryDensity.Full,
    });
    expect(resolveCenteredFooterLayout(360, true)).toEqual({
      mode: CenteredFooterLayoutMode.Compact,
      showTelemetry: true,
      telemetryDensity: SessionTelemetryDensity.Compact,
    });
    expect(resolveCenteredFooterLayout(320, true)).toEqual({
      mode: CenteredFooterLayoutMode.DisclaimerOnly,
      showTelemetry: false,
      telemetryDensity: SessionTelemetryDensity.Compact,
    });
  });

  test('detects session performance telemetry separately from context occupancy', () => {
    expect(hasSessionPerformanceTelemetry(undefined)).toBe(false);
    expect(hasSessionPerformanceTelemetry({
      sessionId: 's-context-only',
      percent: 24,
      status: 'normal',
      updatedAt: 1,
    })).toBe(false);
    expect(hasSessionPerformanceTelemetry({
      sessionId: 's-steps-only',
      percent: 24,
      sessionStats: {
        turns: 1,
        steps: 2,
        llmMs: 0,
        toolMs: 0,
        ttftMs: 0,
        ttftSteps: 0,
        decodeMs: 0,
        decodeTokens: 0,
      },
      status: 'normal',
      updatedAt: 2,
    })).toBe(true);
  });
});
