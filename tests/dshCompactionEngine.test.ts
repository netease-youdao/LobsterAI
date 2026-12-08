import { describe, expect, test } from 'vitest';

async function loadHelpers() {
  return import('../dsh-bundles/lobsterai-host/plugins/compaction-helpers.mjs');
}

async function loadBridgeHelpers() {
  return import('../dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs');
}

describe('dsh compaction-helpers', () => {
  test('resolves DSH-aligned compaction budgets across 4K-1M windows including small and high-maxTokens custom models', async () => {
    const { resolveCompactionBudgets } = await loadHelpers();
    const defaultPolicy = { thresholdRatio: 0.8, headroomTokens: 8192, retainRatio: 0.16 };

    // Standard & large windows match DSH BasicCompactionEngine's exact 80% threshold.
    expect(resolveCompactionBudgets({ contextWindow: 400_000, policy: defaultPolicy, reservedOutputTokens: 32_768 }))
      .toMatchObject({ thresholdTokens: 320_000, effectiveReserved: 32_768, effectiveHeadroom: 8_192 });
    expect(resolveCompactionBudgets({ contextWindow: 1_000_000, policy: defaultPolicy, reservedOutputTokens: 32_768 }))
      .toMatchObject({ thresholdTokens: 800_000, effectiveReserved: 32_768, effectiveHeadroom: 8_192 });
    expect(resolveCompactionBudgets({ contextWindow: 128_000, policy: defaultPolicy, reservedOutputTokens: 8_192 }))
      .toMatchObject({ thresholdTokens: 102_400, effectiveReserved: 8_192, effectiveHeadroom: 8_192 });

    // Small and high-maxTokens custom models stay alive and compact around 75-80% instead of failing or triggering at 25-45%.
    expect(resolveCompactionBudgets({ contextWindow: 128_000, policy: defaultPolicy, reservedOutputTokens: 65_536 }))
      .toMatchObject({ thresholdTokens: 100_608 });
    expect(resolveCompactionBudgets({ contextWindow: 64_000, policy: defaultPolicy, reservedOutputTokens: 64_000 }))
      .toMatchObject({ thresholdTokens: 48_000 });
    expect(resolveCompactionBudgets({ contextWindow: 32_000, policy: defaultPolicy, reservedOutputTokens: 16_384 }))
      .toMatchObject({ thresholdTokens: 24_000 });
    expect(resolveCompactionBudgets({ contextWindow: 16_000, policy: defaultPolicy, reservedOutputTokens: 8_192 }))
      .toMatchObject({ thresholdTokens: 12_000 });
    expect(resolveCompactionBudgets({ contextWindow: 8_192, policy: defaultPolicy, reservedOutputTokens: 0 }))
      .toMatchObject({ thresholdTokens: 6_553 });
    expect(resolveCompactionBudgets({ contextWindow: 4_096, policy: defaultPolicy, reservedOutputTokens: 0 }))
      .toMatchObject({ thresholdTokens: 3_276 });
  });

  test('trusts live DSH tokenMeter usage anchors without premature CJK compaction while preserving incoming & fallback pressure', async () => {
    const { evaluatePreStepPressure } = await loadHelpers();
    const chineseSurface = [{ role: 'user', content: '中文对话内容测试。'.repeat(10_000) }]; // 90K chars

    // Live provider usage anchor reports 52K (< 80K threshold) -> must NOT prematurely compact.
    const anchoredBelow = evaluatePreStepPressure({
      surfaceMessages: chineseSurface,
      incomingMessages: [{ role: 'user', content: '继续' }],
      thresholdTokens: 80_000,
      meteredMeasurement: { baseline: { kind: 'usage' }, totalTokens: 52_000 },
    });
    expect(anchoredBelow.shouldCompact).toBe(false);
    expect(anchoredBelow.surfaceTokens).toBe(52_000);

    // Live provider usage (52K) + large incoming message (~35K) >= 80K -> compacts before appending.
    const anchoredPlusIncoming = evaluatePreStepPressure({
      surfaceMessages: chineseSurface,
      incomingMessages: [{ role: 'user', content: '新输入材料内容测试。'.repeat(5_000) }],
      thresholdTokens: 80_000,
      meteredMeasurement: { baseline: { kind: 'usage' }, totalTokens: 52_000 },
    });
    expect(anchoredPlusIncoming.shouldCompact).toBe(true);

    // When header changed (model switch) and baseline is estimated, fallbackUsageTokens preserves real usage.
    const modelSwitchFallback = evaluatePreStepPressure({
      surfaceMessages: [{ role: 'user', content: 'short' }],
      incomingMessages: [],
      thresholdTokens: 48_000,
      meteredMeasurement: { baseline: { kind: 'estimated' }, totalTokens: 2_000 },
      fallbackUsageTokens: 120_000,
    });
    expect(modelSwitchFallback.shouldCompact).toBe(true);
    expect(modelSwitchFallback.surfaceTokens).toBe(120_000);
  });

  test('calibrates tool overhead only for the last unchanged request with sufficient reported input', async () => {
    const { lastAssistantSurfaceTokens, evaluatePreStepPressure } = await loadHelpers();
    const header = { config: { provider: 'custom', model: '8k' }, tools: [{ name: 'search' }] };
    const usage = { inputTokens: 1_000, cacheReadTokens: 2_000, cacheWriteTokens: 1_000, outputTokens: 40 };
    const assistant = { type: 'assistant/message', data: { usage } };
    const measurement = {
      baseline: { kind: 'estimated' }, surfaceDeltaTokens: 0,
      surfaceTokens: 2_100, nodes: [{ seq: 0, tokens: 310 }],
    };
    const session = (events: { type: string; surfaceOp?: string }[]) => ({
      seq: events.length, requestHeader: () => header, eventAt: (seq: number) => events[seq],
    });
    const completed = session([assistant, { type: 'turn/end' }]);
    const reportedSurfaceTokens = lastAssistantSurfaceTokens(completed, header, measurement);
    expect(reportedSurfaceTokens).toBe(4_310);
    const step = {
      surfaceMessages: [], incomingMessages: [{ role: 'user', content: 'continue' }],
      thresholdTokens: 6_553, meteredMeasurement: { ...measurement, totalTokens: 7_000 },
    };
    expect(evaluatePreStepPressure(step).shouldCompact).toBe(true);
    expect(evaluatePreStepPressure({ ...step, reportedSurfaceTokens }).shouldCompact).toBe(false);
    const longReply = { ...assistant, data: { usage: { ...usage, outputTokens: 600 } } };
    expect(lastAssistantSurfaceTokens(session([longReply]), header, measurement)).toBe(4_600);
    expect(lastAssistantSurfaceTokens(completed, { ...header, tools: [] }, measurement)).toBeUndefined();
    expect(lastAssistantSurfaceTokens(completed, header, { ...measurement, surfaceTokens: 12_000 })).toBeUndefined();
    expect(lastAssistantSurfaceTokens(completed, header, { ...measurement, surfaceDeltaTokens: 1 })).toBeUndefined();
    for (const event of [
      { type: 'request/header' }, { type: 'assistant/attempt' }, { type: 'image/offload' },
      { type: 'user/message', surfaceOp: 'append' },
    ]) {
      expect(lastAssistantSurfaceTokens(session([assistant, event]), header, measurement)).toBeUndefined();
    }
  });

  test('prices the selected surface span even after compaction puts a new checkpoint before older rows', async () => {
    const { nodesInSurfaceRange } = await loadHelpers();
    const nodes = [31, 16, 17, 35];
    expect(nodesInSurfaceRange(nodes, { start: 31, end: 17 })).toEqual([31, 16, 17]);
    expect(nodesInSurfaceRange(nodes, { start: 16, end: 35 })).toEqual([16, 17, 35]);
    expect(nodesInSurfaceRange(nodes, { start: 22, end: 35 })).toEqual([]);
  });

  test('protects the current prompt with trailing skill/time reminders and a newly written checkpoint', async () => {
    const { selectOpenTurnHistory } = await loadHelpers();
    // A checkpoint occupies the first position. Journal rows 27, 28, 29
    // are the desktop prompt, runtime-context and skill-catalog respectively.
    const nodes = [24, 27, 28, 29];
    const range = selectOpenTurnHistory({
      nodes, start: 24, end: 28, turnStart: 20,
      eventType: (seq: number) => seq === 24 ? null : 'user/message',
      balancedRange: (from: number, to: number) =>
        from > to || (from === 0 && to === 0) ? null : { start: nodes[from], end: nodes[to] },
    });
    expect(range).toBeNull();
  });

  test('can compact completed tool exchanges while retaining the user and latest tool result', async () => {
    const { selectOpenTurnHistory } = await loadHelpers();
    const types = ['user/message', 'assistant/message', 'tool/result', 'user/message', 'assistant/message', 'tool/result'];
    const nodes = [11, 12, 13, 14, 15, 16];
    expect(selectOpenTurnHistory({
      nodes, start: 11, end: 16, turnStart: 10,
      eventType: (seq: number) => types[nodes.indexOf(seq)],
      balancedRange: (from: number, to: number) => from <= to ? { start: nodes[from], end: nodes[to] } : null,
    })).toEqual({ start: 12, end: 13 });
  });

  test('routes compaction target to newly selected larger model on manual /compact and overflow, while keeping routed model on shrinking model-switch', async () => {
    const { resolveCompactionTarget, COMPACTION_TRIGGER } = await loadHelpers();

    const windows: Record<string, number> = {
      'lobsterai-server/deepseek-flash': 400_000,
      'lobsterai-server/deepseek-pro': 1_000_000,
      'custom/small-64k': 64_000,
    };
    const resolveWindow = (provider: string, model: string) => windows[`${provider}/${model}`];

    // Manual /compact after switching from 400K flash -> 1M pro uses new 1M pro.
    expect(resolveCompactionTarget({
      selected: { provider: 'lobsterai-server', model: 'deepseek-pro' },
      routed: { provider: 'lobsterai-server', model: 'deepseek-flash' },
      trigger: COMPACTION_TRIGGER.Manual,
      resolveWindow,
    })).toEqual({ provider: 'lobsterai-server', model: 'deepseek-pro' });

    // Manual /compact after switching to a strictly smaller 64K model still uses larger routed model.
    expect(resolveCompactionTarget({
      selected: { provider: 'custom', model: 'small-64k' },
      routed: { provider: 'lobsterai-server', model: 'deepseek-flash' },
      trigger: COMPACTION_TRIGGER.Manual,
      resolveWindow,
    })).toEqual({ provider: 'lobsterai-server', model: 'deepseek-flash' });

    // Model-switch compaction always summarizes on the previous routed model.
    expect(resolveCompactionTarget({
      selected: { provider: 'lobsterai-server', model: 'deepseek-pro' },
      routed: { provider: 'lobsterai-server', model: 'deepseek-flash' },
      trigger: COMPACTION_TRIGGER.ModelSwitch,
      resolveWindow,
    })).toEqual({ provider: 'lobsterai-server', model: 'deepseek-flash' });

    // Explicit configured summarization policy always takes priority.
    expect(resolveCompactionTarget({
      configured: { provider: 'dedicated', model: 'summarizer' },
      selected: { provider: 'lobsterai-server', model: 'deepseek-pro' },
      routed: { provider: 'lobsterai-server', model: 'deepseek-flash' },
      trigger: COMPACTION_TRIGGER.Manual,
      resolveWindow,
    })).toEqual({ provider: 'dedicated', model: 'summarizer' });
  });

  test('picks lowest verified DSH reasoning effort and omits reasoningEffort when modelInfo lacks reasoning metadata', async () => {
    const { resolveSummaryReasoningEffort } = await loadHelpers();

    expect(resolveSummaryReasoningEffort({
      reasoning: {
        efforts: [{ id: 'high' }, { id: 'medium' }, { id: 'off' }],
      },
    })).toBe('off');

    expect(resolveSummaryReasoningEffort({
      reasoning: {
        efforts: [{ id: 'high' }, { id: 'low' }],
      },
    })).toBe('low');

    // Must return undefined so dsh-llm does not reject with UNSUPPORTED_REASONING_EFFORT.
    expect(resolveSummaryReasoningEffort({})).toBeUndefined();
    expect(resolveSummaryReasoningEffort(undefined)).toBeUndefined();
  });

  test('negotiates an advertised reasoning level only when the gateway explicitly rejects off', async () => {
    const { resolveRejectedOffFallback } = await loadHelpers();
    const rejection = '该模型始终思考，不支持关闭思考；请使用 low、high 或 max。';
    const catalog = { reasoning: { efforts: [{ id: 'off' }, { id: 'high' }, { id: 'max' }] } };
    expect(resolveRejectedOffFallback(catalog, rejection)).toBe('high');
    expect(resolveRejectedOffFallback({ reasoning: { efforts: [{ id: 'low' }, { id: 'high' }] } }, rejection))
      .toBe('low');
    expect(resolveRejectedOffFallback({ reasoning: { efforts: [{ id: 'off' }] } }, rejection)).toBeUndefined();
    expect(resolveRejectedOffFallback(undefined, rejection)).toBeUndefined();
    expect(resolveRejectedOffFallback(catalog, 'HTTP 400: invalid API key')).toBeUndefined();
  });

  test('uses single-shot fast path when history fits, and plans balanced Map-Reduce chunks when oversized', async () => {
    const { planSummaryChunks, groupAtomicMessages } = await loadHelpers();
    const { estimateAssembledRequestTokens } = await loadBridgeHelpers();

    const smallMessages = [
      { role: 'system', content: [{ type: 'text', text: 'You are helpful.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Fix bug A' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
    ];
    const singlePlan = planSummaryChunks({
      messages: smallMessages,
      contextWindow: 100_000,
      maxTokens: 8192,
    });
    expect(singlePlan.strategy).toBe('single-shot');

    // Keep assistant tool-call + tool result paired as one atomic unit.
    const toolMessages = [
      { role: 'system', content: [{ type: 'text', text: 'System' }] },
      { role: 'user', content: [{ type: 'text', text: 'Read file' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', toolName: 'read', content: [{ type: 'text', text: 'x'.repeat(20_000) }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Read done' }] },
      { role: 'user', content: [{ type: 'text', text: 'y'.repeat(40_000) }] },
      { role: 'assistant', content: [{ type: 'text', text: 'z'.repeat(40_000) }] },
    ];
    const grouped = groupAtomicMessages(toolMessages);
    expect(grouped.systemMessage?.role).toBe('system');
    expect(grouped.units[1]).toHaveLength(2);
    expect(grouped.units[1][0].role).toBe('assistant');
    expect(grouped.units[1][1].role).toBe('tool');

    // Force chunked planning on a 20K window so every chunk fits cleanly under chunkBudget.
    const chunkedPlan = planSummaryChunks({
      messages: toolMessages,
      contextWindow: 20_000,
      maxTokens: 2048,
    });
    expect(chunkedPlan.strategy).toBe('chunked');
    expect(chunkedPlan.chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunkedPlan.chunks) {
      const est = estimateAssembledRequestTokens({ messages: chunk }, 'chunk');
      expect(est).toBeLessThanOrEqual(chunkedPlan.chunkBudget);
    }
  });

  test('slices a single oversized CJK/ASCII message across multiple bounded Map-Reduce chunks without splitting surrogate pairs', async () => {
    const { planSummaryChunks, sliceTextToTokenBudget } = await loadHelpers();
    const { estimateAssembledRequestTokens, estimateTextTokens } = await loadBridgeHelpers();

    // Ensure emoji surrogate pairs are never torn in half.
    const emojiText = '测试段落😀\n'.repeat(400);
    const slices = sliceTextToTokenBudget(emojiText, 200, 'chunk');
    expect(slices.length).toBeGreaterThan(2);
    expect(slices.join('')).toBe(emojiText);
    for (const slice of slices) {
      expect(estimateTextTokens(slice, 'chunk')).toBeLessThanOrEqual(200);
      // Verify no lone surrogates.
      const lastCode = slice.charCodeAt(slice.length - 1);
      expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
    }

    // High-entropy Base64 text also slices monotonically within budget.
    const b64Text = 'sha256 n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=\n'.repeat(120);
    const b64Slices = sliceTextToTokenBudget(b64Text, 400, 'chunk', 'qwen4-max');
    expect(b64Slices.length).toBeGreaterThan(4);
    expect(b64Slices.join('')).toBe(b64Text);
    for (const slice of b64Slices) {
      expect(estimateTextTokens(slice, 'chunk', 'qwen4-max')).toBeLessThanOrEqual(400);
    }

    // Single massive 426K-equivalent user message on a 64K window must split cleanly.
    const hugeSingleMessage = [
      { role: 'system', content: [{ type: 'text', text: 'System' }] },
      { role: 'user', content: [{ type: 'text', text: '中文日志内容测试一行\n'.repeat(12_000) }] },
    ];
    const plan = planSummaryChunks({
      messages: hugeSingleMessage,
      contextWindow: 64_000,
      maxTokens: 4096,
    });
    expect(plan.strategy).toBe('chunked');
    expect(plan.chunks.length).toBeGreaterThan(2);
    for (const chunk of plan.chunks) {
      expect(estimateAssembledRequestTokens({ messages: chunk }, 'chunk')).toBeLessThanOrEqual(plan.chunkBudget);
    }
  });

  test('gates overflow retry when post-compaction remaining surface still exceeds session window', async () => {
    const { shouldRetryAfterOverflowCompaction, evaluatePreStepPressure } = await loadHelpers();

    const stillOversized = shouldRetryAfterOverflowCompaction({
      messages: [
        { role: 'user', content: [{ type: 'text', text: '<compacted-summary>short</compacted-summary>' }] },
        { role: 'user', content: [{ type: 'text', text: 'a'.repeat(1_700_000) }] },
      ],
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
      model: 'deepseek-flash',
    });
    expect(stillOversized.shouldRetry).toBe(false);

    const fitsAfterCompaction = shouldRetryAfterOverflowCompaction({
      messages: [
        { role: 'user', content: [{ type: 'text', text: '<compacted-summary>short</compacted-summary>' }] },
        { role: 'user', content: [{ type: 'text', text: 'What was the bug?' }] },
      ],
      contextWindow: 400_000,
      defaultMaxTokens: 16_384,
      model: 'deepseek-flash',
    });
    expect(fitsAfterCompaction.shouldRetry).toBe(true);

    // Pre-step pressure accounts for large incoming messages plus anchorless CJK history.
    const pressure = evaluatePreStepPressure({
      surfaceMessages: [
        { role: 'user', content: [{ type: 'text', text: '历'.repeat(260_000) }] },
      ],
      incomingMessages: [
        { role: 'user', content: [{ type: 'text', text: '新'.repeat(240_000) }] },
      ],
      thresholdTokens: 320_000,
    });
    expect(pressure.shouldCompact).toBe(true);
    expect(pressure.totalEstimatedTokens).toBeGreaterThanOrEqual(350_000);
  });

  test('evaluatePostCompactionPressure scales down initial usage excess proportionally and drops phantom tokens once history is compacted', async () => {
    const { evaluatePostCompactionPressure } = await loadHelpers();

    // All anchored non-system history compacted -> retainedFraction = 0 -> drops phantom 145K excess.
    const allCompacted = evaluatePostCompactionPressure({
      postSurfaceMessages: [
        { role: 'system', content: [{ type: 'text', text: 'System prompt' }] },
        { role: 'user', content: [{ type: 'text', text: '<compacted-summary>Brief checkpoint.</compacted-summary>' }] },
        { role: 'user', content: [{ type: 'text', text: 'Continue on 64K model.' }] },
      ],
      postMeteredSurfaceTokens: 5_000,
      initialUsageExcess: 145_000,
      initialAnchoredNonSystemTokens: 2_000,
      remainingAnchoredNonSystemTokens: 0,
      thresholdTokens: 48_000,
    });
    expect(allCompacted.shouldCompact).toBe(false);
    expect(allCompacted.surfaceTokens).toBeLessThan(10_000);

    // Partial compaction (50% of anchored history retained) keeps proportional excess so retry compacts the rest.
    const halfCompacted = evaluatePostCompactionPressure({
      postSurfaceMessages: [
        { role: 'system', content: [{ type: 'text', text: 'System prompt' }] },
        { role: 'user', content: [{ type: 'text', text: '<compacted-summary>Part 1.</compacted-summary>' }] },
        { role: 'user', content: [{ type: 'text', text: 'Second large turn.' }] },
      ],
      postMeteredSurfaceTokens: 6_000,
      initialUsageExcess: 144_000,
      initialAnchoredNonSystemTokens: 2_000,
      remainingAnchoredNonSystemTokens: 1_000,
      thresholdTokens: 48_000,
    });
    expect(halfCompacted.shouldCompact).toBe(true);
    expect(halfCompacted.surfaceTokens).toBe(78_000);
  });

  test('shouldCompactHistoryRange skips futile compaction of tiny history on incoming-dominated or upstream-rejected turns while allowing real compaction', async () => {
    const { parseUpstreamInputLimit, shouldCompactHistoryRange } = await loadHelpers();

    expect(parseUpstreamInputLimit('Range of input length should be [1, 983616]')).toBe(983_616);
    expect(parseUpstreamInputLimit("This model's maximum context length is 128000 tokens.")).toBe(128_000);
    expect(parseUpstreamInputLimit('context_length_exceeded')).toBeNull();

    // 1M session with ~8K short prior history + 973K incoming turn (Codex Qwen 25 case):
    // pre-step pressure must NOT spend credits summarizing 0.8% history when incoming alone > 800K threshold.
    expect(shouldCompactHistoryRange({
      trigger: 'pressure',
      contextWindow: 1_000_000,
      thresholdTokens: 800_000,
      compactableTokens: 8_000,
      totalEstimatedTokens: 989_500,
    })).toMatchObject({ shouldCompact: false, reason: 'incoming-dominates-window' });

    // Same 1M session after upstream rejects with [1, 983616]:
    // overflow recovery must NOT waste a summary call on 8K history when uncompactable is 981.5K.
    expect(shouldCompactHistoryRange({
      trigger: 'context-overflow',
      contextWindow: 1_000_000,
      compactableTokens: 8_000,
      uncompactableTokens: 981_500,
      failureMessage: '400: {"message":"Range of input length should be [1, 983616]"}',
    })).toMatchObject({ shouldCompact: false });

    // Even with larger 30K history on 1M, if uncompactable alone >= 98% of upstream 983,616 limit, skip futile summary.
    expect(shouldCompactHistoryRange({
      trigger: 'context-overflow',
      contextWindow: 1_000_000,
      compactableTokens: 30_000,
      uncompactableTokens: 970_000,
      failureMessage: 'Range of input length should be [1, 983616]',
    })).toMatchObject({
      shouldCompact: false,
      reason: 'overflow-uncompactable-exceeds-upstream-limit',
      upstreamLimit: 983_616,
    });

    // Genuine multi-turn compaction on 400K (320K history + 80K new attachment) MUST proceed.
    expect(shouldCompactHistoryRange({
      trigger: 'pressure',
      contextWindow: 400_000,
      thresholdTokens: 320_000,
      compactableTokens: 320_000,
      totalEstimatedTokens: 408_000,
    })).toMatchObject({ shouldCompact: true, reason: 'worthwhile' });

    // Genuine multi-turn overflow recovery on 1M (300K history + 700K turn vs 983,616) MUST proceed.
    expect(shouldCompactHistoryRange({
      trigger: 'context-overflow',
      contextWindow: 1_000_000,
      compactableTokens: 300_000,
      uncompactableTokens: 708_000,
      failureMessage: 'Range of input length should be [1, 983616]',
    })).toMatchObject({ shouldCompact: true, reason: 'worthwhile' });

    // Small 8K custom model with 2.5K history and short follow-up MUST proceed.
    expect(shouldCompactHistoryRange({
      trigger: 'pressure',
      contextWindow: 8_192,
      thresholdTokens: 6_553,
      compactableTokens: 2_500,
      totalEstimatedTokens: 6_800,
    })).toMatchObject({ shouldCompact: true, reason: 'worthwhile' });
  });

  test('caps default retainRatio budgets at MAX_DEFAULT_RETAIN_TOKENS on large windows while keeping small-window scaling and explicit retainTokens overrides', async () => {
    const { MAX_DEFAULT_RETAIN_TOKENS, resolveCompactionBudgets } = await loadHelpers();
    const defaultPolicy = { thresholdRatio: 0.8, headroomTokens: 8192, retainRatio: 0.16 };

    // Small & medium windows preserve proportional 0.16 * messageBudget scaling.
    expect(resolveCompactionBudgets({ contextWindow: 16_000, policy: defaultPolicy, reservedOutputTokens: 8_192 }))
      .toMatchObject({ retainTokens: 2_176 });
    expect(resolveCompactionBudgets({ contextWindow: 64_000, policy: defaultPolicy, reservedOutputTokens: 16_384 }))
      .toMatchObject({ retainTokens: 8_704 });
    expect(resolveCompactionBudgets({ contextWindow: 128_000, policy: defaultPolicy, reservedOutputTokens: 8_192 }))
      .toMatchObject({ retainTokens: 19_169 });

    // Large windows (200K / 400K / 600K / 1M) cap default retainTokens at 20K (OpenClaw baseline).
    for (const contextWindow of [200_000, 400_000, 600_000, 1_000_000]) {
      expect(resolveCompactionBudgets({ contextWindow, policy: defaultPolicy, reservedOutputTokens: 32_768 }))
        .toMatchObject({ retainTokens: MAX_DEFAULT_RETAIN_TOKENS });
    }

    // Explicit policy.retainTokens overrides bypass the default ratio cap (clamped only to threshold - 1).
    expect(resolveCompactionBudgets({
      contextWindow: 400_000,
      policy: { thresholdRatio: 0.8, headroomTokens: 8192, retainTokens: 35_000 },
      reservedOutputTokens: 32_768,
    })).toMatchObject({ retainTokens: 35_000 });
  });

  test('prices retained tail nodes with CJK-aware estimation, route image pricing preservation, and clamped provider-usage calibration', async () => {
    const {
      MAX_RETAIN_UNIT_SCALE,
      estimateNodeRetainTokens,
      resolveRetainUnitScale,
    } = await loadHelpers();

    // Chinese text (~1,000 CJK chars): tokenMeter's chars/4 reports ~258 tokens,
    // while CJK-aware preflight estimates ~608 tokens (preventing ~2.4x over-retention).
    const chineseMsg = { role: 'assistant', content: [{ type: 'text', text: '测试中文对话内容保留基线'.repeat(85) }] };
    const cjkWeight = estimateNodeRetainTokens({
      meteredTokens: 260,
      message: chineseMsg,
      model: 'deepseek-flash',
    });
    expect(cjkWeight).toBeGreaterThan(550);
    expect(cjkWeight).toBeLessThan(700);

    // Route-priced image node (meteredTokens > preflight heuristic) keeps its metered route price.
    const imageMsg = { role: 'user', content: [{ type: 'image', mediaType: 'image/png', data: 'abc' }] };
    expect(estimateNodeRetainTokens({
      meteredTokens: 1_500,
      message: imageMsg,
      model: 'deepseek-flash',
    })).toBe(1_500);

    // Provider-usage calibration scales up when real usage exceeds local estimate and clamps to [1, 4].
    expect(resolveRetainUnitScale({ surfaceTokens: 150_000, estimatedSurfaceTokens: 100_000 })).toBe(1.5);
    expect(resolveRetainUnitScale({ surfaceTokens: 90_000, estimatedSurfaceTokens: 100_000 })).toBe(1);
    expect(resolveRetainUnitScale({ surfaceTokens: 900_000, estimatedSurfaceTokens: 100_000 })).toBe(MAX_RETAIN_UNIT_SCALE);
    expect(resolveRetainUnitScale({ surfaceTokens: 0, estimatedSurfaceTokens: 100_000 })).toBe(1);

    const calibratedWeight = estimateNodeRetainTokens({
      meteredTokens: 260,
      message: chineseMsg,
      model: 'deepseek-flash',
      unitScale: 1.5,
    });
    expect(calibratedWeight).toBe(Math.ceil(cjkWeight * 1.5));
  });

  test('prioritizes verbatim Standing User Rules & Prohibitions in single-shot and chunked compaction prompts', async () => {
    const { COMPACTION_INSTRUCTION, buildChunkSummaryPrompt } = await loadHelpers();

    expect(COMPACTION_INSTRUCTION).toContain('## Standing User Rules & Prohibitions');
    expect(COMPACTION_INSTRUCTION).toContain('VERBATIM in the user\'s original language');

    const chunk1 = buildChunkSummaryPrompt(0, 3);
    expect(chunk1).toContain('Standing User Rules & Prohibitions');
    expect(chunk1).toContain('verbatim in the user\'s original language');
    const chunk2 = buildChunkSummaryPrompt(1, 3, true);
    expect(chunk2).toContain('Keep ALL still-valid Standing User Rules & Prohibitions verbatim');
    expect(chunk2).toContain('9-section Markdown structure');
  });
});
