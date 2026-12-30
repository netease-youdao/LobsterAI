import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  CleanupActionMode,
  CleanupCapabilityKind,
  CleanupDependencyKind,
} from '../../shared/contextCleanup/constants';
import type {
  ContextCleanupCandidate,
  ContextCleanupScanResult,
} from '../../shared/contextCleanup/types';
import {
  computeSelectedCleanupSavings,
  ContextCleanupClientService,
  getDefaultSelectedCandidateKeys,
  groupCleanupCandidates,
  makeCleanupCandidateKey,
} from './contextCleanup';

function makeCandidate(overrides: Partial<ContextCleanupCandidate>): ContextCleanupCandidate {
  return {
    kind: CleanupCapabilityKind.Skill,
    id: 'demo',
    name: 'Demo',
    description: 'Demo capability',
    estimatedTokens: 60,
    lastUsedAt: null,
    idleDays: null,
    enabledDays: 40,
    dependencies: [],
    defaultSelected: true,
    actionMode: CleanupActionMode.Toggle,
    ...overrides,
  };
}

describe('renderer contextCleanup helpers', () => {
  test('groups candidates in stable category order and calculates default selection savings', () => {
    const candidates: ContextCleanupCandidate[] = [
      makeCandidate({
        kind: CleanupCapabilityKind.DshPlugin,
        id: 'dsh-demo',
        name: 'dsh-demo',
        estimatedTokens: 0,
        estimatedTokensUnknown: true,
        defaultSelected: false,
        actionMode: CleanupActionMode.NavigatePlugins,
      }),
      makeCandidate({
        kind: CleanupCapabilityKind.Skill,
        id: 'unused-a',
        name: 'Unused A',
        estimatedTokens: 70,
      }),
      makeCandidate({
        kind: CleanupCapabilityKind.Skill,
        id: 'docx',
        name: 'Word',
        estimatedTokens: 55,
        dependencies: [{ kind: CleanupDependencyKind.CoreBuiltinSkill }],
        defaultSelected: false,
      }),
      makeCandidate({
        kind: CleanupCapabilityKind.DecisionModel,
        id: 'jev',
        name: 'Jev',
        estimatedTokens: 680,
      }),
      makeCandidate({
        kind: CleanupCapabilityKind.McpServer,
        id: 'crm-1',
        name: 'CRM',
        estimatedTokens: 420,
      }),
    ];

    const groups = groupCleanupCandidates(candidates);
    expect(groups.map(g => g.kind)).toEqual([
      CleanupCapabilityKind.Skill,
      CleanupCapabilityKind.McpServer,
      CleanupCapabilityKind.DecisionModel,
      CleanupCapabilityKind.DshPlugin,
    ]);
    expect(groups[0]?.totalTokens).toBe(125);

    const defaults = getDefaultSelectedCandidateKeys(candidates);
    expect(defaults.has(makeCleanupCandidateKey(CleanupCapabilityKind.Skill, 'unused-a'))).toBe(true);
    expect(defaults.has(makeCleanupCandidateKey(CleanupCapabilityKind.Skill, 'docx'))).toBe(false);
    expect(defaults.has(makeCleanupCandidateKey(CleanupCapabilityKind.DshPlugin, 'dsh-demo'))).toBe(false);

    const summary = computeSelectedCleanupSavings(candidates, defaults);
    expect(summary.selectedCount).toBe(3);
    expect(summary.savedTokens).toBe(70 + 680 + 420);
    expect(summary.targetItems).toHaveLength(3);
  });
});

function makeScanResult(overrides: Partial<ContextCleanupScanResult> = {}): ContextCleanupScanResult {
  return {
    scannedAt: 1_000,
    idleDaysThreshold: 30,
    gracePeriodDays: 7,
    promptSavingsThresholdTokens: 500,
    candidates: [],
    totalSavableTokens: 0,
    recommendedSavableTokens: 0,
    shouldPromptInPopover: false,
    shouldShowBanner: false,
    dismissedAt: null,
    ...overrides,
  };
}

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('ContextCleanupClientService scan cache', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    vi.useRealTimers();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  test('caches scan results within TTL, deduplicates in-flight scans, and invalidates on dismiss', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-29T00:00:00Z'));

    const firstDeferred = createDeferred<{ success: boolean; result: ContextCleanupScanResult }>();
    const firstResult = makeScanResult({ recommendedSavableTokens: 900, shouldPromptInPopover: true });
    const secondResult = makeScanResult({ recommendedSavableTokens: 0, shouldPromptInPopover: false });
    const scanMock = vi
      .fn()
      .mockImplementationOnce(() => firstDeferred.promise)
      .mockResolvedValueOnce({ success: true, result: secondResult });
    const dismissMock = vi.fn().mockResolvedValue({ success: true, dismissedAt: Date.now() });

    (globalThis as { window?: unknown }).window = {
      electron: {
        contextCleanup: {
          scan: scanMock,
          dismiss: dismissMock,
        },
      },
    };

    const service = new ContextCleanupClientService();
    expect(service.getCachedScan()).toBeNull();

    const p1 = service.scan();
    const p2 = service.scan();
    expect(scanMock).toHaveBeenCalledTimes(1);

    firstDeferred.resolve({ success: true, result: firstResult });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(firstResult);
    expect(r2).toEqual(firstResult);
    expect(service.getCachedScan()).toEqual(firstResult);

    // Within TTL, returns cached result without issuing another IPC call.
    expect(await service.scan()).toEqual(firstResult);
    expect(scanMock).toHaveBeenCalledTimes(1);

    // Dismissing invalidates cache so the next scan fetches fresh data.
    await service.dismiss();
    expect(service.getCachedScan()).toBeNull();
    expect(await service.scan()).toEqual(secondResult);
    expect(scanMock).toHaveBeenCalledTimes(2);
  });

  test('ignores stale in-flight scan results resolved after cache invalidation', async () => {
    const staleDeferred = createDeferred<{ success: boolean; result: ContextCleanupScanResult }>();
    const staleResult = makeScanResult({ shouldPromptInPopover: true });
    const scanMock = vi.fn().mockImplementationOnce(() => staleDeferred.promise);

    (globalThis as { window?: unknown }).window = {
      electron: {
        contextCleanup: {
          scan: scanMock,
        },
      },
    };

    const service = new ContextCleanupClientService();
    const pending = service.scan();
    service.invalidateScanCache();

    staleDeferred.resolve({ success: true, result: staleResult });
    await pending;
    expect(service.getCachedScan()).toBeNull();
  });
});
