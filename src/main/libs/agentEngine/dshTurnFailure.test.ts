import { describe, expect, test } from 'vitest';

import {
  ContextOverflowFailureCode,
  ContextOverflowRecoveryOutcome,
} from '../../../common/coworkErrorClassify';
import {
  MODEL_STREAM_INTERRUPTED_ERROR_METADATA_KEY,
  ModelReconnectStatus,
} from '../../../common/coworkSystemMessages';
import { CoworkErrorModelSource } from '../../../shared/cowork/errorDetail';
import { t } from '../../i18n';
import { ModelRetryPhase } from './constants';
import {
  buildPersistedDshErrorMetadata,
  DshStreamDropFailureCode,
  formatDshTurnFailure,
  parseDshLlmRetryEvent,
  resolveDshModelErrorSource,
  shouldSettleDshReconnectAsFailed,
  TurnAutoCompactionOutcome,
} from './dshTurnFailure';
import type { ModelReconnectState } from './modelReconnect';

describe('parseDshLlmRetryEvent', () => {
  test.each([
    DshStreamDropFailureCode.Transport,
    DshStreamDropFailureCode.StreamClosed,
    DshStreamDropFailureCode.Timeout,
  ])('maps %s retry events to ModelRetryEvent', (code) => {
    expect(parseDshLlmRetryEvent({
      retryId: 'r-1',
      turn: 1,
      step: 1,
      provider: 'lobsterai-server',
      mode: 'normal',
      retry: 2,
      maxRetries: 3,
      delayMs: 974.4,
      failure: {
        code,
        message: 'terminated: other side closed (UND_ERR_SOCKET)',
      },
    })).toEqual({
      phase: ModelRetryPhase.Retrying,
      attempt: 2,
      maxAttempts: 3,
      delayMs: 974,
      error: 'terminated: other side closed (UND_ERR_SOCKET)',
      errorCode: code,
    });
  });

  test.each([
    ['empty response retry', { retry: 1, maxRetries: 3, failure: { code: 'EMPTY_RESPONSE', message: 'empty' } }],
    ['rate limit retry', { retry: 1, maxRetries: 3, failure: { code: 'RATE_LIMIT', message: '429' } }],
    ['missing maxRetries', { retry: 1, failure: { code: 'TRANSPORT', message: 'terminated' } }],
    ['missing failure payload', { retry: 1, maxRetries: 3 }],
    ['non-object', null],
  ])('ignores %s', (_label, payload) => {
    expect(parseDshLlmRetryEvent(payload)).toBeNull();
  });
});

describe('shouldSettleDshReconnectAsFailed', () => {
  const activeReconnect: ModelReconnectState = {
    messageId: 'msg-r',
    status: ModelReconnectStatus.Retrying,
    attempt: 3,
    maxAttempts: 3,
    startedAt: 1000,
    error: 'terminated',
    errorCode: DshStreamDropFailureCode.Transport,
  };

  test('returns true for transport/stream-closed/timeout terminal failures', () => {
    expect(shouldSettleDshReconnectAsFailed(activeReconnect, 'TRANSPORT', 'terminated')).toBe(true);
    expect(shouldSettleDshReconnectAsFailed(activeReconnect, 'STREAM_CLOSED', 'stream closed')).toBe(true);
    expect(shouldSettleDshReconnectAsFailed(activeReconnect, 'TIMEOUT', 'timed out')).toBe(true);
  });

  test('returns false when final failure is an unrelated auth or context error', () => {
    expect(shouldSettleDshReconnectAsFailed(activeReconnect, 'AUTH', '401 Unauthorized')).toBe(false);
    expect(shouldSettleDshReconnectAsFailed(activeReconnect, ContextOverflowFailureCode.ContextWindowExceeded, 'too long')).toBe(false);
  });
});

describe('formatDshTurnFailure', () => {
  test('builds errorDetail with provider, model, modelSource, and code for non-overflow errors', () => {
    const formatted = formatDshTurnFailure({
      message: 'terminated: other side closed (UND_ERR_SOCKET)',
      code: DshStreamDropFailureCode.Transport,
      autoCompactionOutcome: TurnAutoCompactionOutcome.None,
      provider: 'lobsterai-server',
      model: 'gpt-6.1-sol-hc-YoudaoInner',
    });

    expect(formatted.errorText).toBe('terminated: other side closed (UND_ERR_SOCKET)');
    expect(formatted.modelStreamInterrupted).toBeUndefined();
    expect(formatted.errorDetail).toEqual({
      provider: 'lobsterai-server',
      model: 'gpt-6.1-sol-hc-YoudaoInner',
      modelSource: CoworkErrorModelSource.LobsterAIPlan,
      providerErrorType: DshStreamDropFailureCode.Transport,
    });
    expect(buildPersistedDshErrorMetadata(formatted)).toEqual({
      error: formatted.errorText,
      errorDetail: formatted.errorDetail,
    });
  });

  test('overrides exhausted reconnect errors with stream-interrupted copy and continue flag', () => {
    const formatted = formatDshTurnFailure({
      message: 'terminated: other side closed (UND_ERR_SOCKET)',
      code: DshStreamDropFailureCode.Transport,
      autoCompactionOutcome: TurnAutoCompactionOutcome.None,
      provider: 'lobsterai-server',
      model: 'gpt-6.1-sol-hc-YoudaoInner',
      reconnectState: {
        messageId: 'msg-reconnect',
        status: ModelReconnectStatus.Failed,
        attempt: 3,
        maxAttempts: 3,
        startedAt: 1000,
        error: 'terminated: other side closed (UND_ERR_SOCKET)',
        errorCode: DshStreamDropFailureCode.Transport,
      },
    });

    expect(formatted.errorText).toBe(t('coworkErrorModelStreamInterrupted', { attempts: 3 }));
    expect(formatted.modelStreamInterrupted).toBe(true);
    expect(formatted.errorDetail).toMatchObject({
      provider: 'lobsterai-server',
      model: 'gpt-6.1-sol-hc-YoudaoInner',
      modelSource: CoworkErrorModelSource.LobsterAIPlan,
      providerErrorType: DshStreamDropFailureCode.Transport,
    });
    expect(formatted.errorDetail?.rawErrorMessage).toContain('reconnectAttempts=3/3');
    expect(buildPersistedDshErrorMetadata(formatted)).toMatchObject({
      error: formatted.errorText,
      errorDetail: formatted.errorDetail,
      [MODEL_STREAM_INTERRUPTED_ERROR_METADATA_KEY]: true,
    });
  });

  test('keeps context overflow formatting precedence even when reconnect state exists', () => {
    const formatted = formatDshTurnFailure({
      message: 'pi-ai detected context overflow',
      code: ContextOverflowFailureCode.ContextWindowExceeded,
      autoCompactionOutcome: TurnAutoCompactionOutcome.Failed,
      autoCompactionError: 'summary failed',
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
    });

    expect(formatted.errorText).toContain(
      `[${ContextOverflowFailureCode.ContextWindowExceeded}:${ContextOverflowRecoveryOutcome.CompactionFailed}]`,
    );
    expect(formatted.errorDetail).toMatchObject({
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      modelSource: CoworkErrorModelSource.LobsterAIPlan,
      providerErrorType: ContextOverflowFailureCode.ContextWindowExceeded,
      failoverReason: ContextOverflowRecoveryOutcome.CompactionFailed,
      providerErrorMessagePreview: 'summary failed',
      rawErrorMessage: 'pi-ai detected context overflow',
    });
  });

  test('resolves LobsterAI plan model source only for LobsterAI providers', () => {
    expect(resolveDshModelErrorSource('lobsterai-server')).toBe(CoworkErrorModelSource.LobsterAIPlan);
    expect(resolveDshModelErrorSource('lobster')).toBe(CoworkErrorModelSource.LobsterAIPlan);
    expect(resolveDshModelErrorSource('deepseek')).toBeUndefined();
    expect(resolveDshModelErrorSource(null)).toBeUndefined();
  });
});
