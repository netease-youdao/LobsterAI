import { configureStore } from '@reduxjs/toolkit';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { describe, expect, test } from 'vitest';

import { i18nService } from '../../services/i18n';
import type { CoworkMessage } from '../../types/cowork';
import AssistantTurnBlock from './AssistantTurnBlock';
import { buildConversationTurns, buildDisplayItems } from './messageDisplayUtils';
import SessionRecoveryNotice from './SessionRecoveryNotice';
import {
  hasTrailingRecoveryRequiredMessage,
  resolveSessionRecoveryPresentation,
  SessionRecoveryNoticeKey,
} from './sessionRecoveryPresentation';

const makeSystemMessage = (id: string, recoveryRequired?: boolean): CoworkMessage => ({
  id,
  type: 'system',
  content: `System message ${id}`,
  timestamp: 1_000,
  ...(recoveryRequired ? { metadata: { isError: true, recoveryRequired: true } } : {}),
});

describe('resolveSessionRecoveryPresentation', () => {
  test('returns empty presentation when no recovery token is present', () => {
    const result = resolveSessionRecoveryPresentation({
      legacyContinuationToken: undefined,
      historyRecoveryToken: undefined,
    });

    expect(result).toEqual({
      hasLegacyContinuation: false,
      hasHistoryRecovery: false,
      hasAnyRecovery: false,
      primaryNoticeKey: null,
    });
  });

  test('selects history recovery notice when only historyRecoveryToken exists', () => {
    const result = resolveSessionRecoveryPresentation({
      historyRecoveryToken: 'history-token',
    });

    expect(result).toEqual({
      hasLegacyContinuation: false,
      hasHistoryRecovery: true,
      hasAnyRecovery: true,
      primaryNoticeKey: SessionRecoveryNoticeKey.HistoryRecovery,
    });
  });

  test('prioritizes legacy continuation notice when both tokens exist', () => {
    const result = resolveSessionRecoveryPresentation({
      legacyContinuationToken: 'legacy-token',
      historyRecoveryToken: 'history-token',
    });

    expect(result).toEqual({
      hasLegacyContinuation: true,
      hasHistoryRecovery: true,
      hasAnyRecovery: true,
      primaryNoticeKey: SessionRecoveryNoticeKey.LegacyContinuation,
    });
  });
});

describe('hasTrailingRecoveryRequiredMessage', () => {
  test('detects trailing recoveryRequired system errors across trailing system messages only', () => {
    expect(hasTrailingRecoveryRequiredMessage([])).toBe(false);
    expect(hasTrailingRecoveryRequiredMessage([
      { id: 'u-1', type: 'user', content: 'hi', timestamp: 1_000 },
      makeSystemMessage('info-1', false),
    ])).toBe(false);
    expect(hasTrailingRecoveryRequiredMessage([
      { id: 'u-1', type: 'user', content: 'hi', timestamp: 1_000 },
      makeSystemMessage('err-1', true),
    ])).toBe(true);
    expect(hasTrailingRecoveryRequiredMessage([
      { id: 'u-1', type: 'user', content: 'hi', timestamp: 1_000 },
      makeSystemMessage('err-1', true),
      makeSystemMessage('info-2', false),
    ])).toBe(true);
    expect(hasTrailingRecoveryRequiredMessage([
      makeSystemMessage('err-1', true),
      { id: 'u-2', type: 'user', content: 'next', timestamp: 2_000 },
    ])).toBe(false);
  });
});

describe('SessionRecoveryNotice and AssistantTurnBlock deduplication', () => {
  test('renders docked recovery notice with expected actions, busy state, and highlight ring', () => {
    const bothHtml = renderToStaticMarkup(React.createElement(SessionRecoveryNotice, {
      noticeKey: SessionRecoveryNoticeKey.LegacyContinuation,
      onContinueLegacy: () => {},
      onCreateFromHistory: () => {},
      busy: true,
      highlighted: true,
    }));
    expect(bothHtml).toContain(i18nService.t(SessionRecoveryNoticeKey.LegacyContinuation));
    expect(bothHtml).toContain(i18nService.t('coworkLegacyContinuationButton'));
    expect(bothHtml).toContain(i18nService.t('coworkHistoryRecoveryButton'));
    expect(bothHtml).toContain('disabled=""');
    expect(bothHtml).toContain('data-highlighted="true"');

    const historyOnlyHtml = renderToStaticMarkup(React.createElement(SessionRecoveryNotice, {
      noticeKey: SessionRecoveryNoticeKey.HistoryRecovery,
      onCheck: async () => {},
      onCreateFromHistory: () => {},
    }));
    expect(historyOnlyHtml).toContain(i18nService.t(SessionRecoveryNoticeKey.HistoryRecovery));
    expect(historyOnlyHtml).toContain(i18nService.t('coworkHistoryRecoveryCheck'));
    expect(historyOnlyHtml).toContain(i18nService.t('coworkHistoryRecoveryButton'));
    expect(historyOnlyHtml).not.toContain(i18nService.t('coworkLegacyContinuationButton'));
  });

  test('hides redundant recoveryRequired error cards in AssistantTurnBlock when docked notice is shown', () => {
    const messages: CoworkMessage[] = [
      { id: 'u-1', type: 'user', content: 'continue', timestamp: 1_000 },
      { id: 'a-1', type: 'assistant', content: 'previous reply', timestamp: 1_500 },
      makeSystemMessage('err-1', true),
      makeSystemMessage('info-1', false),
    ];
    const store = configureStore({
      reducer: {
        auth: () => ({ creditQuotaSnapshot: null, isLoggedIn: true }),
        cowork: () => ({ isStreaming: false, currentSession: null }),
        enterpriseAccount: () => ({ context: null }),
      },
    });
    const turn = buildConversationTurns(buildDisplayItems(messages))[0];

    const hiddenHtml = renderToStaticMarkup(React.createElement(Provider, {
      store,
      children: React.createElement(AssistantTurnBlock, {
        turn,
        isStreamingTurn: false,
        hideRecoveryErrorMessages: true,
      }),
    }));
    expect(hiddenHtml).not.toContain('System message err-1');
    expect(hiddenHtml).toContain('System message info-1');

    const fallbackHtml = renderToStaticMarkup(React.createElement(Provider, {
      store,
      children: React.createElement(AssistantTurnBlock, {
        turn,
        isStreamingTurn: false,
        hideRecoveryErrorMessages: false,
      }),
    }));
    expect(fallbackHtml).toContain('System message err-1');
    expect(fallbackHtml).toContain('System message info-1');
  });
});
