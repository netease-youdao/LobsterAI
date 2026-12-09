import {
  ContextOverflowFailureCode,
  ContextOverflowRecoveryOutcome,
} from '../../../common/coworkErrorClassify';
import {
  MODEL_STREAM_INTERRUPTED_ERROR_METADATA_KEY,
  ModelReconnectStatus,
} from '../../../common/coworkSystemMessages';
import {
  buildCoworkErrorDetail,
  type CoworkErrorDetail,
  CoworkErrorModelSource,
} from '../../../shared/cowork/errorDetail';
import { OpenClawProviderId, ProviderName } from '../../../shared/providers';
import type { CoworkMessageMetadata } from '../../coworkStore';
import { ModelRetryPhase } from './constants';
import {
  type ModelReconnectState,
  type ModelRetryEvent,
  resolveModelReconnectErrorOverride,
} from './modelReconnect';

export const TurnAutoCompactionOutcome = {
  None: 'none',
  Completed: 'completed',
  Failed: 'failed',
} as const;
export type TurnAutoCompactionOutcome =
  typeof TurnAutoCompactionOutcome[keyof typeof TurnAutoCompactionOutcome];

export const DshStreamDropFailureCode = {
  Transport: 'TRANSPORT',
  StreamClosed: 'STREAM_CLOSED',
  Timeout: 'TIMEOUT',
} as const;
export type DshStreamDropFailureCode =
  typeof DshStreamDropFailureCode[keyof typeof DshStreamDropFailureCode];

const DSH_STREAM_DROP_FAILURE_CODES: ReadonlySet<string> = new Set(
  Object.values(DshStreamDropFailureCode),
);

export const DSH_CONTEXT_OVERFLOW_MESSAGE_PATTERN =
  /context[_ ]?overflow|context_window_exceeded|lobsterai context preflight|lobster-preflight-context-overflow/i;

const readPositiveInteger = (value: unknown): number | null => (
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null
);

const readNonEmptyString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
);

export function isDshStreamDropFailureCode(code: unknown): code is DshStreamDropFailureCode {
  if (typeof code !== 'string') return false;
  return DSH_STREAM_DROP_FAILURE_CODES.has(code.trim().toUpperCase());
}

/**
 * Translate a DSH `llm/retry` session event into a Cowork `ModelRetryEvent`
 * when the retry was triggered by a dropped or timed-out model stream.
 * Non-transport retries (such as `EMPTY_RESPONSE` or `RATE_LIMIT`) stay
 * silent so we never show "Connection dropped" for an unrelated retry.
 */
export function parseDshLlmRetryEvent(data: unknown): ModelRetryEvent | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const attempt = readPositiveInteger(record.retry);
  const maxAttempts = readPositiveInteger(record.maxRetries);
  if (attempt === null || maxAttempts === null) return null;

  const failure = record.failure;
  if (!failure || typeof failure !== 'object' || Array.isArray(failure)) return null;
  const failureRecord = failure as Record<string, unknown>;
  const errorCode = readNonEmptyString(failureRecord.code);
  if (!isDshStreamDropFailureCode(errorCode)) return null;

  const error = readNonEmptyString(failureRecord.message);
  const delayMs = typeof record.delayMs === 'number' && Number.isFinite(record.delayMs)
    ? Math.max(0, Math.round(record.delayMs))
    : undefined;

  return {
    phase: ModelRetryPhase.Retrying,
    attempt,
    maxAttempts,
    ...(delayMs !== undefined ? { delayMs } : {}),
    ...(error ? { error } : {}),
    errorCode,
  };
}

/**
 * Whether an active reconnect row should settle as Failed (and replace the
 * final error copy with the stream-interrupted prompt + Continue action) vs.
 * Stopped (when the final retry failed for an unrelated reason such as 401 or
 * context overflow).
 */
export function shouldSettleDshReconnectAsFailed(
  reconnectState: ModelReconnectState | undefined,
  errorCode: string | null | undefined,
  errorMessage: string,
): boolean {
  if (reconnectState?.status !== ModelReconnectStatus.Retrying) return false;
  if (isDshStreamDropFailureCode(errorCode)) return true;
  const normalizedCode = readNonEmptyString(errorCode);
  if (!normalizedCode) {
    return resolveModelReconnectErrorOverride(reconnectState, errorMessage) !== null;
  }
  return false;
}

export function resolveDshModelErrorSource(provider?: string | null): CoworkErrorModelSource | undefined {
  const normalized = provider?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (
    normalized === ProviderName.LobsteraiServer
    || normalized === OpenClawProviderId.Lobster
    || normalized === 'lobsterai'
  ) {
    return CoworkErrorModelSource.LobsterAIPlan;
  }
  return undefined;
}

export interface FormatDshTurnFailureParams {
  message: string;
  code?: string | null;
  autoCompactionOutcome: TurnAutoCompactionOutcome;
  autoCompactionError?: string | null;
  provider?: string | null;
  model?: string | null;
  modelSource?: CoworkErrorModelSource;
  providerDisplayName?: string | null;
  reconnectState?: ModelReconnectState;
}

export interface FormattedDshTurnFailure {
  errorText: string;
  errorDetail?: CoworkErrorDetail;
  modelStreamInterrupted?: boolean;
}

export function formatDshTurnFailure(params: FormatDshTurnFailureParams): FormattedDshTurnFailure {
  const rawMessage = params.message.trim();
  const normalizedCode = readNonEmptyString(params.code);
  const provider = readNonEmptyString(params.provider);
  const model = readNonEmptyString(params.model);
  const providerDisplayName = readNonEmptyString(params.providerDisplayName);
  const modelSource = params.modelSource ?? resolveDshModelErrorSource(provider);

  const isContextOverflow =
    normalizedCode === ContextOverflowFailureCode.ContextWindowExceeded
    || DSH_CONTEXT_OVERFLOW_MESSAGE_PATTERN.test(rawMessage);
  if (isContextOverflow) {
    let errorText: string;
    let failoverReason: string;
    if (params.autoCompactionOutcome === TurnAutoCompactionOutcome.Failed) {
      errorText = `[${ContextOverflowFailureCode.ContextWindowExceeded}:${ContextOverflowRecoveryOutcome.CompactionFailed}] ${rawMessage}`;
      failoverReason = ContextOverflowRecoveryOutcome.CompactionFailed;
    } else if (params.autoCompactionOutcome === TurnAutoCompactionOutcome.Completed) {
      errorText = `[${ContextOverflowFailureCode.ContextWindowExceeded}:${ContextOverflowRecoveryOutcome.StillTooLarge}] ${rawMessage}`;
      failoverReason = ContextOverflowRecoveryOutcome.StillTooLarge;
    } else {
      errorText = `[${ContextOverflowFailureCode.ContextWindowExceeded}] ${rawMessage}`;
      failoverReason = ContextOverflowFailureCode.ContextWindowExceeded;
    }

    const compactionErrorPreview = readNonEmptyString(params.autoCompactionError)?.slice(0, 200);
    const errorDetail = buildCoworkErrorDetail({
      rawErrorMessage: rawMessage,
      displayMessage: errorText,
      metadata: {
        provider,
        model,
        providerErrorType: normalizedCode ?? ContextOverflowFailureCode.ContextWindowExceeded,
        failoverReason,
        ...(compactionErrorPreview ? { providerErrorMessagePreview: compactionErrorPreview } : {}),
      },
      modelSource,
      providerDisplayName,
    });

    return { errorText, ...(errorDetail ? { errorDetail } : {}) };
  }

  const reconnectOverride = resolveModelReconnectErrorOverride(params.reconnectState, rawMessage);
  if (reconnectOverride) {
    const errorDetail = buildCoworkErrorDetail({
      rawErrorMessage: reconnectOverride.detailRawErrorMessage,
      displayMessage: reconnectOverride.errorMessage,
      metadata: {
        provider,
        model,
        providerErrorType: normalizedCode,
      },
      modelSource,
      providerDisplayName,
    });
    return {
      errorText: reconnectOverride.errorMessage,
      ...(errorDetail ? { errorDetail } : {}),
      modelStreamInterrupted: true,
    };
  }

  const errorDetail = buildCoworkErrorDetail({
    rawErrorMessage: rawMessage,
    displayMessage: rawMessage,
    metadata: {
      provider,
      model,
      providerErrorType: normalizedCode,
    },
    modelSource,
    providerDisplayName,
  });

  return {
    errorText: rawMessage,
    ...(errorDetail ? { errorDetail } : {}),
  };
}

export function buildPersistedDshErrorMetadata(formatted: FormattedDshTurnFailure): CoworkMessageMetadata {
  return {
    error: formatted.errorText,
    ...(formatted.errorDetail ? { errorDetail: formatted.errorDetail } : {}),
    ...(formatted.modelStreamInterrupted ? { [MODEL_STREAM_INTERRUPTED_ERROR_METADATA_KEY]: true } : {}),
  };
}
