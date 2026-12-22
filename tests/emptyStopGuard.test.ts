import { describe, expect, test, vi } from 'vitest';

// Pure ESM guard module inside LobsterAI's DSH host bundle.
import {
  classifyStreamRejection,
  DEFAULT_LOBSTER_RETRY_POLICY,
  EMPTY_RESPONSE_CODE,
  guardEmptyStopStream,
  PI_AI_ERROR_CODE,
  shouldReclassifyPiAiErrorAsStreamClosed,
  STREAM_CLOSED_CODE,
} from '../dsh-bundles/lobsterai-host/plugins/empty-stop-guard.mjs';

async function collectChunks(
  chunks: unknown[],
  options = { provider: 'lobsterai-server', model: 'deepseek-flash' },
  guardContext?: Record<string, unknown>,
) {
  const logger = { warn: vi.fn() };
  async function* source() {
    for (const chunk of chunks) {
      yield chunk;
    }
  }
  const output: unknown[] = [];
  for await (const chunk of guardEmptyStopStream(source(), options, logger, guardContext)) {
    output.push(chunk);
  }
  return { output, logger };
}

describe('guardEmptyStopStream', () => {
  test('reclassifies reasoning-only premature stop into retryable EMPTY_RESPONSE error', async () => {
    const { output, logger } = await collectChunks([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'User asks about Vietnam. Fetch CN' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'User asks about Vietnam. Fetch CN' } },
      { type: 'usage', usage: { inputTokens: 256, outputTokens: 18, totalTokens: 35090 } },
      {
        type: 'finish',
        reason: { kind: 'stop' },
        replayState: { response: { stopReason: 'stop' } },
      },
    ]);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(output[output.length - 1]).toEqual({
      type: 'finish',
      reason: {
        kind: 'error',
        failure: {
          code: EMPTY_RESPONSE_CODE,
          message: 'model "deepseek-flash" returned a completed response with no visible text or tool calls',
        },
      },
    });
  });

  test('reclassifies whitespace-only text stop into retryable EMPTY_RESPONSE error', async () => {
    const { output } = await collectChunks([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '   \n\t ' },
      { type: 'block-end', index: 0, block: { type: 'text', text: '   \n\t ' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]);

    expect(output[output.length - 1]).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { code: EMPTY_RESPONSE_CODE } },
    });
  });

  test('passes normal reasoning + visible text stop through unchanged', async () => {
    const finish = { type: 'finish', reason: { kind: 'stop' }, replayState: { ok: true } };
    const { output, logger } = await collectChunks([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'Thinking...' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Thinking...' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: '越南使用越南盾（VND）。' },
      { type: 'block-end', index: 1, block: { type: 'text', text: '越南使用越南盾（VND）。' } },
      finish,
    ]);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(output[output.length - 1]).toEqual(finish);
  });

  test('passes reasoning + tool-call step through unchanged even if finish reason is stop', async () => {
    const finish = { type: 'finish', reason: { kind: 'stop' } };
    const { output, logger } = await collectChunks([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'Need to run curl' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'Need to run curl' } },
      { type: 'block-start', index: 1, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 1, id: 'c1', name: 'bash', argumentsDelta: '{"command":"curl"}' },
      { type: 'block-end', index: 1, block: { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{"command":"curl"}' } },
      finish,
    ]);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(output[output.length - 1]).toEqual(finish);
  });

  test('passes max-tokens finish through unchanged without converting to EMPTY_RESPONSE', async () => {
    const finish = { type: 'finish', reason: { kind: 'max-tokens' } };
    const { output, logger } = await collectChunks([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'Very long reasoning...' },
      finish,
    ]);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(output[output.length - 1]).toEqual(finish);
  });

  test('DEFAULT_LOBSTER_RETRY_POLICY retries EMPTY_RESPONSE, STREAM_CLOSED, and MALFORMED_RESPONSE', () => {
    expect(DEFAULT_LOBSTER_RETRY_POLICY.mode).toBe('normal');
    expect(DEFAULT_LOBSTER_RETRY_POLICY.maxRetries).toBeGreaterThanOrEqual(2);
    expect(DEFAULT_LOBSTER_RETRY_POLICY.retryableCodes).toContain(EMPTY_RESPONSE_CODE);
    expect(DEFAULT_LOBSTER_RETRY_POLICY.retryableCodes).toContain(STREAM_CLOSED_CODE);
    expect(DEFAULT_LOBSTER_RETRY_POLICY.retryableCodes).toContain('MALFORMED_RESPONSE');
    expect(DEFAULT_LOBSTER_RETRY_POLICY.retryableCodes).toContain('INVALID_TOOL_ARGUMENTS');
  });

  test('reclassifies mid-stream incomplete-response PI_AI_ERROR into retryable STREAM_CLOSED', async () => {
    const { output, logger } = await collectChunks(
      [
        { type: 'block-start', index: 0, blockType: 'reasoning' },
        { type: 'reasoning-delta', index: 0, text: 'Drafting final reply...' },
        { type: 'block-start', index: 1, blockType: 'text' },
        { type: 'text-delta', index: 1, text: 'Here is the summary' },
        { type: 'usage', usage: { inputTokens: 531194, outputTokens: 120, totalTokens: 531314 } },
        {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: PI_AI_ERROR_CODE,
              message: 'The model failed to generate a complete response. Please retry.',
              requestId: 'req-6c7993b5',
            },
          },
        },
      ],
      { provider: 'lobsterai-server', model: 'deepseek-flash' },
      { getLastResponseStatus: () => 200 },
    );

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(output[output.length - 1]).toEqual({
      type: 'finish',
      reason: {
        kind: 'error',
        failure: {
          code: STREAM_CLOSED_CODE,
          message: 'The model failed to generate a complete response. Please retry.',
          requestId: 'req-6c7993b5',
        },
      },
    });
  });

  test('keeps error details for recovery but never logs the payload or provider identifiers', async () => {
    const marker = 'QA-LOG-CANARY';
    const failure = { code: PI_AI_ERROR_CODE, message: `Stream interrupted\nBearer ${marker}` };
    const { output, logger } = await collectChunks(
      [{ type: 'finish', reason: { kind: 'error', failure } }],
      { provider: marker, model: marker },
      { getLastResponseStatus: () => 200 },
    );
    expect(output[0]).toMatchObject({ reason: { failure: { code: STREAM_CLOSED_CODE, message: failure.message } } });
    expect(logger.warn).toHaveBeenCalledOnce();
    const logs = JSON.stringify(logger.warn.mock.calls);
    expect(logs).toContain('httpStatus=200');
    expect(logs).not.toMatch(/QA-LOG-CANARY|Bearer|Stream interrupted/);
  });

  test.each([
    ['invalid_api_key', undefined, 'AUTH', 'authentication_error'],
    [undefined, 'authentication_error', 'AUTH', 'authentication_error'],
    ['content_filter', 'invalid_request_error', 'CONTENT_REFUSED', 'content_filter'],
    ['opaque', 'insufficient_quota', 'QUOTA', 'insufficient_quota'],
    [40201, 'insufficient_quota', 'QUOTA', '40201'],
    ['context_length_exceeded', 'invalid_request_error', 'CONTEXT_WINDOW_EXCEEDED', 'context_window_exceeded'],
    ['unknown', 'invalid_request_error', 'INVALID_REQUEST', undefined],
  ])('honors structured error code %s and type %s ahead of transient wording', async (code, type, expected, hint) => {
    const message = 'The model failed to generate a complete response. Please retry.';
    for (const initialCode of [PI_AI_ERROR_CODE, 'TRANSPORT']) {
      const { output, logger } = await collectChunks([
        { type: 'text-delta', text: 'partial' },
        { type: 'finish', reason: { kind: 'error', failure: { code: initialCode, message } } },
      ], undefined, {
        getLastResponseStatus: () => 200,
        getStreamRejection: () => classifyStreamRejection(code, type),
      });
      expect(output.at(-1)).toMatchObject({
        reason: { failure: { code: expected, message: hint ? `[${hint}] ${message}` : message } },
      });
      expect(logger.warn).not.toHaveBeenCalled();
    }
  });

  test('unknown structured fields, transient errors and rate limits do not create terminal rejections', () => {
    expect(classifyStreamRejection('incomplete_response', 'server_error')).toBeUndefined();
    expect(classifyStreamRejection('rate_limit_exceeded', 'rate_limit_error')).toBeUndefined();
    expect(classifyStreamRejection('account-invalid_api_key-marker', { type: 'authentication_error' })).toBeUndefined();
  });

  test('reclassifies unrecognized mid-stream PI_AI_ERROR on HTTP 200 like DSH native DeepSeek adapter', async () => {
    const { output, logger } = await collectChunks(
      [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: 'Partial output' },
        {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: PI_AI_ERROR_CODE,
              message: 'Upstream generation halted unexpectedly.',
            },
          },
        },
      ],
      { provider: 'lobsterai-server', model: 'deepseek-flash' },
      { getLastResponseStatus: () => 200 },
    );

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(output[output.length - 1]).toMatchObject({
      type: 'finish',
      reason: {
        kind: 'error',
        failure: {
          code: STREAM_CLOSED_CODE,
          message: 'Upstream generation halted unexpectedly.',
        },
      },
    });
  });

  test('reuses injected pi-ai isRetryableAssistantError even before any chunk streams', async () => {
    const isRetryableAssistantError = vi.fn(() => true);
    const { output } = await collectChunks(
      [
        {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: PI_AI_ERROR_CODE,
              message: 'Provider is overloaded right now.',
            },
          },
        },
      ],
      { provider: 'lobsterai-server', model: 'deepseek-flash' },
      { isRetryableAssistantError },
    );

    expect(isRetryableAssistantError).toHaveBeenCalledWith({
      stopReason: 'error',
      errorMessage: 'Provider is overloaded right now.',
    });
    expect(output[output.length - 1]).toMatchObject({
      type: 'finish',
      reason: { kind: 'error', failure: { code: STREAM_CLOSED_CODE } },
    });
  });

  test('does not reclassify deterministic non-retryable PI_AI_ERROR failures even after HTTP 200', async () => {
    const nonRetryableMessages = [
      'Provider finish_reason: content_filter',
      '内容审核未通过，请修改后重试',
      'Incomplete response returned, reason: content_filter',
      'pi-ai stream for model "deepseek-flash" ended pending',
      'pi-ai deferred response for model "deepseek-flash" is not supported',
      'MALFORMED_FUNCTION_CALL',
      'Invalid request parameter: temperature',
      'Unauthorized: invalid api key',
      'Your API key has expired.',
      'Expired API key',
      'The access token has been revoked.',
      '本月积分已用完',
      'Maximum context length exceeded',
    ];

    for (const message of nonRetryableMessages) {
      const finish = {
        type: 'finish',
        reason: { kind: 'error', failure: { code: PI_AI_ERROR_CODE, message } },
      };
      const { output, logger } = await collectChunks(
        [
          { type: 'text-delta', index: 0, text: 'partial' },
          finish,
        ],
        { provider: 'lobsterai-server', model: 'deepseek-flash' },
        { getLastResponseStatus: () => 200 },
      );
      expect(logger.warn).not.toHaveBeenCalled();
      expect(output[output.length - 1]).toEqual(finish);
    }
  });
});

describe('shouldReclassifyPiAiErrorAsStreamClosed', () => {
  test('respects injected DSH quota and context-overflow guards', () => {
    expect(shouldReclassifyPiAiErrorAsStreamClosed(
      { code: PI_AI_ERROR_CODE, message: 'Some custom quota message' },
      { lastResponseStatus: 200, isQuotaExceededError: () => true },
    )).toBe(false);

    expect(shouldReclassifyPiAiErrorAsStreamClosed(
      { code: PI_AI_ERROR_CODE, message: 'Some custom overflow message' },
      { lastResponseStatus: 200, isContextWindowExceededError: () => true },
    )).toBe(false);
  });

  test('does not reclassify HTTP >= 400 responses, non-PI_AI_ERROR codes, or unestablished unknown errors', () => {
    expect(shouldReclassifyPiAiErrorAsStreamClosed(
      { code: PI_AI_ERROR_CODE, message: 'The model failed to generate a complete response. Please retry.' },
      { lastResponseStatus: 400 },
    )).toBe(false);

    expect(shouldReclassifyPiAiErrorAsStreamClosed(
      { code: PI_AI_ERROR_CODE, status: 400, message: 'The model failed to generate a complete response. Please retry.' },
      { lastResponseStatus: 200 },
    )).toBe(false);

    expect(shouldReclassifyPiAiErrorAsStreamClosed(
      { code: 'INVALID_REQUEST', message: 'The model failed to generate a complete response. Please retry.' },
      { lastResponseStatus: 200, hasStreamedOutput: true },
    )).toBe(false);

    expect(shouldReclassifyPiAiErrorAsStreamClosed(
      { code: PI_AI_ERROR_CODE, message: 'Unrecognized local SDK error' },
      { lastResponseStatus: undefined, hasStreamedOutput: false },
    )).toBe(false);
  });

  test('reclassifies explicit incomplete-response wording even when status and streamed output are absent', () => {
    expect(shouldReclassifyPiAiErrorAsStreamClosed(
      { code: PI_AI_ERROR_CODE, message: 'The model failed to generate a complete response. Please retry.' },
      {},
    )).toBe(true);
  });
});
