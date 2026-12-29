import { describe, expect, test, vi } from 'vitest';

import {
  ContextOverflowFailureCode,
  ContextOverflowRecoveryOutcome,
} from '../../../common/coworkErrorClassify';
import {
  MODEL_STREAM_INTERRUPTED_ERROR_METADATA_KEY,
  ModelReconnectStatus,
} from '../../../common/coworkSystemMessages';
import { CoworkErrorModelSource } from '../../../shared/cowork/errorDetail';
import { MODEL_SERVER_ERROR } from '../../../shared/cowork/modelGateway';
import { t } from '../../i18n';
import { ModelRetryPhase } from './constants';
import {
  buildPersistedDshErrorMetadata,
  DshStreamDropFailureCode,
  formatDshTurnFailure,
  getDshFailureLogCode,
  logGatewayRetry,
  normalizedGatewayMessage,
  parseDshLlmRetryEvent,
  resolveDshModelErrorSource,
  shouldSettleDshReconnectAsFailed,
  TurnAutoCompactionOutcome,
} from './dshTurnFailure';
import type { ModelReconnectState } from './modelReconnect';

describe('parseDshLlmRetryEvent', () => {
  test('keeps only the HTTP status for a gateway response and never includes its HTML', () => {
    const failure = { code: MODEL_SERVER_ERROR, status: 503, message: '502 <html>internal error</html>' };
    expect(parseDshLlmRetryEvent({ step: 7, retry: 4, maxRetries: 5, delayMs: 8020, failure })).toEqual({
      phase: ModelRetryPhase.Retrying,
      step: 7,
      attempt: 4,
      maxAttempts: 5,
      delayMs: 8020,
      httpCode: '503',
      errorCode: MODEL_SERVER_ERROR,
    });
    expect(normalizedGatewayMessage(failure.code, failure.status, failure.message)).toBe('HTTP 503');
    expect(normalizedGatewayMessage(failure.code, 500, failure.message)).toBe('HTTP 500');
    expect(normalizedGatewayMessage(failure.code, undefined, failure.message)).toBe('HTTP 502');
    expect(normalizedGatewayMessage(failure.code, 500, '<html>upstream</html>')).toBe('HTTP 500');
    expect(normalizedGatewayMessage(failure.code, 500, '500 internal')).toBeUndefined();
    expect(parseDshLlmRetryEvent({ retry: 1, maxRetries: 3, failure: { ...failure, status: 500 } })).toMatchObject({ httpCode: '500' });
  });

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
      retryId: 'r-1',
      step: 1,
      errorCode: code,
    });
  });

  test.each(['EMPTY_RESPONSE', 'RATE_LIMIT', 'INVALID_TOOL_ARGUMENTS'])('shows %s without provider data', code => {
    const event = parseDshLlmRetryEvent({
      retryId: 'chain', retry: 1, mode: 'always', delayMs: 200, failure: { code, message: 'private' },
    });
    expect(event).toMatchObject({ retryId: 'chain', attempt: 1, maxAttempts: 0, delayMs: 200, errorCode: code });
    expect(event).not.toHaveProperty('error');
  });

  test.each([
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

  test('only allows known DSH codes in failure logs', () => {
    expect(getDshFailureLogCode(DshStreamDropFailureCode.StreamClosed)).toBe(DshStreamDropFailureCode.StreamClosed);
    expect(getDshFailureLogCode('QA-LOG-CANARY')).toBe('other');
    expect(getDshFailureLogCode('AUTH\nsecret')).toBe('other');
    expect(getDshFailureLogCode(null)).toBe('none');
  });

  test('logs gateway timing by step without provider name, URL or response body', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    try {
      logGatewayRetry(
        { provider: 'private-provider', traceId: 'trace-1', modelRequestStartedAt: 3200 },
        { ...activeReconnect, step: 8, error: 'https://invalid.test <html>', httpCode: '502', errorCode: MODEL_SERVER_ERROR },
        3300,
        4000,
      );
      expect(debug).toHaveBeenCalledTimes(1);
      const line = debug.mock.calls[0].join(' ');
      expect(line).toContain('trace=trace-1');
      expect(line).toContain('step=8 status=retrying httpCode=502');
      expect(line).toContain('requestElapsedMs=100 delayMs=4000 recoveryElapsedMs=2300');
      expect(line).not.toMatch(/private-provider|https|html/);
    } finally {
      debug.mockRestore();
    }
  });

  test('returns false when final failure is an unrelated auth or context error', () => {
    const gateway = { ...activeReconnect, httpCode: '502', errorCode: MODEL_SERVER_ERROR };
    expect(shouldSettleDshReconnectAsFailed(gateway, MODEL_SERVER_ERROR, 'HTTP 504')).toBe(true);
    expect(shouldSettleDshReconnectAsFailed(gateway, MODEL_SERVER_ERROR, '500 internal error')).toBe(false);
    expect(shouldSettleDshReconnectAsFailed(gateway, 'AUTH', '401 Unauthorized')).toBe(false);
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

  test('handles reclassified STREAM_CLOSED incomplete-response retries and exhausted failure cleanly', () => {
    const retry = parseDshLlmRetryEvent({
      retry: 1,
      maxRetries: 3,
      delayMs: 500,
      failure: {
        code: DshStreamDropFailureCode.StreamClosed,
        message: 'The model failed to generate a complete response. Please retry.',
      },
    });
    expect(retry).toMatchObject({
      attempt: 1,
      maxAttempts: 3,
      errorCode: DshStreamDropFailureCode.StreamClosed,
    });

    const formatted = formatDshTurnFailure({
      message: 'The model failed to generate a complete response. Please retry.',
      code: DshStreamDropFailureCode.StreamClosed,
      autoCompactionOutcome: TurnAutoCompactionOutcome.None,
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      reconnectState: {
        messageId: 'msg-reconnect',
        status: ModelReconnectStatus.Failed,
        attempt: 3,
        maxAttempts: 3,
        startedAt: 1000,
        error: 'The model failed to generate a complete response. Please retry.',
        errorCode: DshStreamDropFailureCode.StreamClosed,
      },
    });
    expect(formatted.errorText).toBe(t('coworkErrorModelStreamInterrupted', { attempts: 3 }));
    expect(formatted.modelStreamInterrupted).toBe(true);
    expect(formatted.errorDetail).toMatchObject({
      provider: 'lobsterai-server',
      model: 'deepseek-flash',
      modelSource: CoworkErrorModelSource.LobsterAIPlan,
      providerErrorType: DshStreamDropFailureCode.StreamClosed,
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
