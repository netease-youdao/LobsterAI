/**
 * @lobsterai/dsh-bundle — Empty Stop & Transient In-Stream Failure Guard
 *
 * 1. Some OpenAI-compatible reasoning models (including proxied DeepSeek routes)
 *    occasionally terminate a turn prematurely with `finish_reason: "stop"` after
 *    streaming only a partial `reasoning_content` block and zero visible text or
 *    tool calls. DSH's `dsh-llm-pi-ai` only classifies zero-block completions as
 *    `EMPTY_RESPONSE`, letting reasoning-only premature stops end the turn blank.
 * 2. OpenAI-compatible proxies/gateways (including `lobsterai-server`) can emit an
 *    in-band SSE error frame after an HTTP 200 response has already opened (e.g.
 *    "The model failed to generate a complete response. Please retry."). Because
 *    OpenAI SDK throws `APIError(status=undefined, ...)` and `pi-ai` drops the
 *    structured error body when `status` is absent, `dsh-llm-pi-ai` falls back to
 *    non-retryable `PI_AI_ERROR` instead of DSH's native DeepSeek adapter rule
 *    (`status === undefined` -> retryable after excluding deterministic failures).
 *
 * This wrapper inspects each `llm/stream` attempt and reclassifies:
 * - reasoning-only / empty-content `stop` completions as `EMPTY_RESPONSE`
 * - transient in-stream `PI_AI_ERROR` failures (excluding deterministic auth,
 *   quota, context-overflow, content-safety, and invalid-request errors) as
 *   `STREAM_CLOSED` so `dsh-llm-retry` automatically retries and Cowork surfaces
 *   reconnect progress and continuation recovery.
 */

export const EMPTY_RESPONSE_CODE = 'EMPTY_RESPONSE';
export const STREAM_CLOSED_CODE = 'STREAM_CLOSED';
export const PI_AI_ERROR_CODE = 'PI_AI_ERROR';

export const DEFAULT_LOBSTER_RETRY_POLICY = Object.freeze({
  mode: 'normal',
  maxRetries: 3,
  retryableCodes: [
    EMPTY_RESPONSE_CODE,
    STREAM_CLOSED_CODE,
    'MALFORMED_RESPONSE',
    'INVALID_TOOL_ARGUMENTS',
    'RATE_LIMIT',
    'SERVER',
    'TIMEOUT',
    'TRANSPORT',
  ],
});

// Keep only fixed categories, never arbitrary provider fields. The specific
// code takes precedence over a generic type such as invalid_request_error.
// The hint also lets Cowork localize an otherwise opaque provider message.
export function classifyStreamRejection(code, type) {
  for (const field of [code, type]) {
    if (typeof field !== 'string' && typeof field !== 'number') continue;
    const key = String(field).trim().toLowerCase();
    if (/^(?:invalid_api_key|expired_api_key|api_key_expired|authentication_error|invalid_token|token_expired|unauthorized|401)$/.test(key)) {
      return { code: 'AUTH', hint: 'authentication_error' };
    }
    if (/^(?:access_denied|permission_denied|permission_error|forbidden|403)$/.test(key)) {
      return { code: 'AUTH', hint: 'permission denied' };
    }
    if (/^(?:content_filter(?:ed)?|content_policy_violation|content_moderation|safety_filter|data_?inspection_?failed|451)$/.test(key)) {
      return { code: 'CONTENT_REFUSED', hint: 'content_filter' };
    }
    if (/^(?:4020[0-2]|4160[678])$/.test(key)) return { code: 'QUOTA', hint: key };
    if (/^(?:insufficient_(?:quota|balance|credits?)|quota_exceeded|billing_hard_limit_reached|402)$/.test(key)) {
      return { code: 'QUOTA', hint: 'insufficient_quota' };
    }
    if (/^context_(?:length|window)_exceeded$/.test(key)) {
      return { code: 'CONTEXT_WINDOW_EXCEEDED', hint: 'context_window_exceeded' };
    }
    if (/^(?:invalid_request(?:_error)?|invalid_parameter|model_not_found|unsupported_parameter|400|404|422)$/.test(key)) {
      return { code: 'INVALID_REQUEST' };
    }
  }
  return undefined;
}

// Deterministic / non-retryable errors that must never be promoted from
// `PI_AI_ERROR` to `STREAM_CLOSED`, even if emitted mid-stream on HTTP 200.
const NON_RETRYABLE_PI_AI_ERROR_PATTERN = new RegExp([
  // Content safety, moderation, and policy refusals
  'content[_\\s-]*(?:filter|policy|review|moderation)',
  'safety[_\\s-]*(?:filter|review|policy)',
  'inappropriate[_\\s-]+content',
  'data_?inspection_?failed',
  '\\bsensitive\\b',
  '\\brefusal\\b',
  '(?:cyber|bio|misalignment)[_\\s-]*policy',
  'inference_hook_denied',
  '审核未通过',
  '未通过.*审核',
  // DSH pi-ai non-retryable terminal / output-protocol states
  'pi-ai stream for model .* ended pending',
  'pi-ai deferred response for model .* is not supported',
  'malformed_function_call',
  // Auth, permission, billing, quota, and spend limits
  'authentication[_\\s-]*(?:error|fails?)',
  'permission[_\\s-]*denied',
  'access[_\\s-]*(?:denied|forbidden)',
  '\\bunauthorized\\b',
  '\\bforbidden\\b',
  '(?:invalid|expired|incorrect)[_\\s-]*(?:api[_\\s-]*key|token|credential)',
  '(?:api[_\\s-]*key|token|credential)(?:[_\\s-]+(?:is|has|has been|was))?[_\\s-]+(?:expired|invalid|revoked|inactive)',
  'insufficient[_\\s-]*(?:quota|balance|credits?)',
  '(?:spend|usage)[_\\s-]*limit',
  'quota[_\\s-]*(?:exceeded|exhausted)',
  '\\bbilling\\b',
  '\\barrearage\\b',
  '余额不足',
  '免费额度.*(?:用完|耗尽)',
  '积分.*(?:用完|耗尽)',
  '\\b4020[0-2]\\b',
  // Request / model / context rejections and explicit 4xx status codes
  'invalid[_\\s-]*(?:request|prompt|parameter|argument|model|audio|image)',
  'model[_\\s-]*(?:not[_\\s-]*(?:found|exist)|unsupported)',
  'unsupported[_\\s-]*(?:parameter|option|model|media|content|access)',
  'bad[_\\s-]*request',
  'max_output_tokens',
  'context[_\\s_-]*(?:length|window)',
  'prompt[_\\s-]+is[_\\s-]+too[_\\s-]+long',
  '\\b(?:400|401|402|403|404|413|422|451)\\b',
].join('|'), 'i');

// Explicit incomplete-response / mid-stream interruption wordings emitted as
// in-band SSE error frames without an HTTP status code.
const TRANSIENT_INCOMPLETE_STREAM_PATTERN = new RegExp([
  'failed to generate a complete response',
  'ended the response before it was complete',
  'stopped before completing the response',
  'reported a failure while generating the response',
  'incomplete response returned',
  'stream (?:was )?interrupted',
  'stream disconnected before completion',
  'cut short after the reply had begun',
  'provider finish_reason:\\s*(?:error|network_error)',
  'provider stopped with:\\s*error',
  'unable to forward upstream',
  'upstream[_\\s-]+(?:stream[_\\s-]+read[_\\s-]+error|request[_\\s-]+failed)',
].join('|'), 'i');

/**
 * Determine whether a `PI_AI_ERROR` failure represents a transient mid-stream
 * failure that should be reclassified as `STREAM_CLOSED` for automatic retry.
 *
 * Mirrors DSH's native DeepSeek adapter (`status === undefined` -> retryable
 * after excluding deterministic failures) and reuses DSH's quota/context
 * classifiers plus `pi-ai`'s `isRetryableAssistantError` when supplied.
 */
export function shouldReclassifyPiAiErrorAsStreamClosed(failure, context = {}) {
  if (!failure || typeof failure !== 'object') return false;
  if (failure.code !== PI_AI_ERROR_CODE) return false;
  if (failure.status !== undefined && failure.status !== null) return false;

  const lastResponseStatus = context?.lastResponseStatus;
  if (typeof lastResponseStatus === 'number' && lastResponseStatus >= 400) {
    return false;
  }

  const message = typeof failure.message === 'string' ? failure.message.trim() : '';
  if (message.length > 0) {
    if (context?.isQuotaExceededError?.(message)) return false;
    if (context?.isContextWindowExceededError?.(message)) return false;
    if (NON_RETRYABLE_PI_AI_ERROR_PATTERN.test(message)) return false;
    if (TRANSIENT_INCOMPLETE_STREAM_PATTERN.test(message)) return true;
    if (context?.isRetryableAssistantError?.({ stopReason: 'error', errorMessage: message })) {
      return true;
    }
  }

  const streamEstablished = typeof lastResponseStatus === 'number'
    && lastResponseStatus >= 200
    && lastResponseStatus < 300;
  return streamEstablished || Boolean(context?.hasStreamedOutput);
}

/**
 * Determine whether a single `StreamChunk` carries actionable non-reasoning
 * output (visible non-whitespace text, a tool call, or another non-reasoning
 * content block such as image/file).
 */
export function chunkHasActionableOutput(chunk) {
  if (!chunk || typeof chunk !== 'object') return false;
  switch (chunk.type) {
    case 'text-delta':
      return typeof chunk.text === 'string' && chunk.text.trim().length > 0;
    case 'tool-call-delta':
      return true;
    case 'block-start':
      return typeof chunk.blockType === 'string'
        && chunk.blockType !== 'reasoning'
        && chunk.blockType !== 'text';
    case 'block-end': {
      const block = chunk.block;
      if (!block || typeof block !== 'object') return false;
      if (block.type === 'reasoning') return false;
      if (block.type === 'text') {
        return typeof block.text === 'string' && block.text.trim().length > 0;
      }
      return typeof block.type === 'string';
    }
    default:
      return false;
  }
}

function chunkHasStreamedContent(chunk) {
  if (!chunk || typeof chunk !== 'object') return false;
  switch (chunk.type) {
    case 'text-delta':
    case 'reasoning-delta':
      return typeof chunk.text === 'string' && chunk.text.length > 0;
    case 'tool-call-delta':
      return true;
    case 'block-end': {
      const block = chunk.block;
      if (!block || typeof block !== 'object') return false;
      if (block.type === 'text' || block.type === 'reasoning') {
        return typeof block.text === 'string' && block.text.length > 0;
      }
      return typeof block.type === 'string';
    }
    default:
      return false;
  }
}

/**
 * Wrap one DSH `llm/stream` async iterable so:
 * - a `finish` chunk with `reason.kind === 'stop'` and zero actionable output
 *   becomes a retryable `EMPTY_RESPONSE` error finish chunk;
 * - a `finish` chunk with `reason.kind === 'error'` and a transient in-stream
 *   `PI_AI_ERROR` becomes a retryable `STREAM_CLOSED` error finish chunk.
 */
export async function* guardEmptyStopStream(source, options, logger, guardContext) {
  let hasActionableOutput = false;
  let hasReasoningOutput = false;
  let hasStreamedOutput = false;

  for await (const chunk of source) {
    if (chunk && typeof chunk === 'object') {
      if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string' && chunk.text.length > 0) {
        hasReasoningOutput = true;
      } else if (
        chunk.type === 'block-end'
        && chunk.block?.type === 'reasoning'
        && typeof chunk.block.text === 'string'
        && chunk.block.text.length > 0
      ) {
        hasReasoningOutput = true;
      }
      if (!hasStreamedOutput && chunkHasStreamedContent(chunk)) {
        hasStreamedOutput = true;
      }
      if (!hasActionableOutput && chunkHasActionableOutput(chunk)) {
        hasActionableOutput = true;
      }

      if (
        chunk.type === 'finish'
        && chunk.reason?.kind === 'stop'
        && !hasActionableOutput
      ) {
        const model = options?.model ?? 'unknown';
        const detail = hasReasoningOutput
          ? 'reasoning-only stop with no visible text or tool calls'
          : 'empty stop with no visible text or tool calls';
        logger?.warn?.(
          `[LobsterAI:ModelBridge] ${detail}; reclassifying as ${EMPTY_RESPONSE_CODE} for automatic retry`,
        );
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              message: `model "${model}" returned a completed response with no visible text or tool calls`,
              code: EMPTY_RESPONSE_CODE,
            },
          },
        };
        continue;
      }

      if (chunk.type === 'finish' && chunk.reason?.kind === 'error') {
        const lastResponseStatus = guardContext?.getLastResponseStatus?.();
        const failure = chunk.reason.failure;
        const rejection = guardContext?.getStreamRejection?.();
        if (rejection && failure?.status == null && lastResponseStatus >= 200 && lastResponseStatus < 300
          && (failure?.code === PI_AI_ERROR_CODE || DEFAULT_LOBSTER_RETRY_POLICY.retryableCodes.includes(failure?.code))) {
          const message = failure.message ?? '';
          const hint = rejection.hint;
          yield {
            ...chunk,
            reason: {
              ...chunk.reason,
              failure: {
                ...failure,
                code: rejection.code,
                message: hint && !message.includes(hint) ? `[${hint}] ${message}` : message,
              },
            },
          };
          continue;
        }
        if (shouldReclassifyPiAiErrorAsStreamClosed(failure, {
          lastResponseStatus,
          hasStreamedOutput,
          isQuotaExceededError: guardContext?.isQuotaExceededError,
          isContextWindowExceededError: guardContext?.isContextWindowExceededError,
          isRetryableAssistantError: guardContext?.isRetryableAssistantError,
        })) {
          logger?.warn?.(
            `[LobsterAI:ModelBridge] transient in-stream ${PI_AI_ERROR_CODE} `
            + `(httpStatus=${lastResponseStatus ?? 'none'}, streamed=${hasStreamedOutput}); `
            + `reclassifying as ${STREAM_CLOSED_CODE} for automatic retry`,
          );
          yield {
            ...chunk,
            reason: {
              ...chunk.reason,
              failure: {
                ...failure,
                code: STREAM_CLOSED_CODE,
              },
            },
          };
          continue;
        }
      }
    }
    yield chunk;
  }
}
