import { describe, expect, test } from 'vitest';

import {
  CoworkTurnUsageBillingScope,
  CoworkTurnUsageStatus,
  TurnUsageModelType,
  TurnUsagePricingPeriod,
} from '../../../shared/cowork/llmTurnUsage';
import { CoworkTurnOutcome } from '../../../shared/cowork/turnOutcome';
import { PreviewTurnCreditsState } from '../../../shared/dshEngine/workbench';
import { CoworkSessionStatusValue } from '../../types/cowork';
import { clearSettledMessageMarkdown, getSettledMessageMarkdown } from '../../utils/settledMessageMarkdown';
import { buildPreviewTurnFooterState } from './workbenchTurnMeta';

const LABELS: Record<string, string> = {
  coworkTurnUsageTitle: '本轮消耗',
  coworkTurnUsageCredits: '{credits} 积分',
  coworkTurnUsageCreditsUnit: '积分',
  coworkTurnUsageViewDetails: '查看本轮积分消耗',
  coworkTurnUsageTextModel: '对话与推理',
  coworkTurnUsageNewInput: '新输入',
  coworkTurnUsageCacheRead: '缓存读取',
  coworkTurnUsageOutput: '输出',
  coworkTurnUsagePeak: '高峰时段计价',
  coworkTurnUsageCacheSavings: '缓存已帮你省下 {credits} 积分',
  coworkTurnUsageCacheSavingsExplanation: 'explain',
  coworkTurnUsageRefresh: '刷新',
  coworkTurnUsageCopyDiagnostics: '复制诊断信息',
  coworkTurnUsageCopied: '已复制',
  coworkTurnUsageDetails: '用量明细',
};

describe('buildPreviewTurnFooterState', () => {
  test('checks speech against the current message content, including cached negative results', () => {
    const canSpeak = (content: string) => buildPreviewTurnFooterState({
      session: {
        id: 'cached', status: CoworkSessionStatusValue.Completed,
        messages: [
          { id: 'q', type: 'user', content: 'question', timestamp: 1 },
          { id: 'answer', type: 'assistant', content, timestamp: 2 },
        ],
      },
      language: 'zh', isLoggedIn: true, speechMessageId: null, speechStatus: 'idle', t: key => key,
    }).turns[0].canSpeak;
    try {
      const cached = getSettledMessageMarkdown('answer', 'previous')!;
      cached.blocks[0].hasSpeech = false;
      expect(canSpeak('previous')).toBe(false);
      expect(canSpeak('edited')).toBe(true);
      cached.blocks[0].hasSpeech = true;
      expect(canSpeak('previous')).toBe(true);
      expect(canSpeak('![only an image](image.png)')).toBe(false);
    } finally {
      clearSettledMessageMarkdown();
    }
  });

  test('projects LobsterAI timestamp, model label, credits breakdown, and speech eligibility per turn', () => {
    const ts = new Date(2026, 11, 24, 21, 2, 0).getTime();
    const state = buildPreviewTurnFooterState({
      session: {
        id: 'session-1',
        status: CoworkSessionStatusValue.Completed,
        messages: [
          {
            id: 'user-1',
            type: 'user',
            content: 'hello',
            timestamp: ts - 4_000,
            metadata: {
              turnOutcome: CoworkTurnOutcome.Completed,
              turnUsage: {
                traceId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
                status: CoworkTurnUsageStatus.Settled,
                billingScope: CoworkTurnUsageBillingScope.Personal,
                creditsUsed: 12.5,
                displayCreditsUsed: 12.5,
                requestCount: 1,
                failedRequestCount: 0,
                models: ['Kimi-K3.2-Flash'],
                inputTokens: 100_000,
                uncachedInputTokens: 20_000,
                cacheReadTokens: 80_000,
                cacheWriteTokens: 0,
                outputTokens: 5_000,
                totalTokens: 105_000,
                updatedAt: ts,
                modelUsage: [{
                  type: TurnUsageModelType.Text,
                  model: 'Kimi-K3.2-Flash',
                  count: 1,
                  creditsUsed: 12.5,
                  displayCreditsUsed: 12.5,
                  uncachedInputTokens: 20_000,
                  cacheReadTokens: 80_000,
                  cacheWriteTokens: 0,
                  outputTokens: 5_000,
                  tokenCreditEstimate: {
                    uncachedInput: 4.5,
                    cacheRead: 3.0,
                    cacheWrite: 0,
                    output: 5.0,
                    cacheSavings: 6.2,
                    pricingPeriod: TurnUsagePricingPeriod.Peak,
                  },
                }],
              },
            },
          },
          {
            id: 'assistant-1',
            type: 'assistant',
            content: '那就把卡住的那个阀门，稍微拧开一点。',
            timestamp: ts,
            metadata: {
              model: 'Kimi-K3.2-Flash',
            },
          },
        ],
      },
      language: 'zh',
      isLoggedIn: true,
      speechMessageId: 'assistant-1',
      speechStatus: 'playing',
      t: key => LABELS[key] ?? key,
    });

    expect(state.sessionId).toBe('session-1');
    expect(state.speechMessageId).toBe('assistant-1');
    expect(state.speechStatus).toBe('playing');
    expect(state.turns).toHaveLength(1);
    const [turn] = state.turns;
    expect(turn.userMessageId).toBe('user-1');
    expect(turn.replyMessageId).toBe('assistant-1');
    expect(turn.fullDate).toBe('2026/12/24 21:02');
    expect(turn.modelName).toBe('Kimi-K3.2-Flash');
    expect(turn.canSpeak).toBe(true);
    expect(turn.credits).toMatchObject({
      state: PreviewTurnCreditsState.Ready,
      chipLabel: '12.5 积分',
      totalValue: '12.50',
      unitLabel: '积分',
      periodLabel: '高峰时段计价',
      cacheSavingsLabel: '缓存已帮你省下 6.2 积分',
    });
    expect(turn.credits?.models[0].tokens.length).toBeGreaterThanOrEqual(3);
  });

  test('omits credits while a turn is actively running and disables speech for running turns', () => {
    const ts = new Date(2026, 11, 24, 21, 5, 0).getTime();
    const state = buildPreviewTurnFooterState({
      session: {
        id: 'session-2',
        status: CoworkSessionStatusValue.Running,
        messages: [
          { id: 'u1', type: 'user', content: 'run', timestamp: ts - 1000 },
          { id: 'a1', type: 'assistant', content: 'Working on it...', timestamp: ts, metadata: { isStreaming: true } },
        ],
      },
      language: 'zh',
      isLoggedIn: true,
      speechMessageId: null,
      speechStatus: 'idle',
      t: key => LABELS[key] ?? key,
    });

    expect(state.turns).toHaveLength(1);
    expect(state.turns[0].credits).toBeUndefined();
    expect(state.turns[0].canSpeak).toBe(false);
  });
});
