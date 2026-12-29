import { createHash } from 'node:crypto';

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
import { gatewayFailureLabel, getGatewayHttpCode, MODEL_SERVER_ERROR } from '../../../shared/cowork/modelGateway';
import { OpenClawProviderId, ProviderName } from '../../../shared/providers';
import type { CoworkMessageMetadata } from '../../coworkStore';
import { t } from '../../i18n';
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

// Arbitrary provider codes can include request data. Keep diagnostics on a
// closed vocabulary, independent of what the user can inspect in the UI.
const DSH_FAILURE_LOG_CODES = new Set<string>([
  ...DSH_STREAM_DROP_FAILURE_CODES, MODEL_SERVER_ERROR, ContextOverflowFailureCode.ContextWindowExceeded,
  'PI_AI_ERROR', 'AUTH', 'INVALID_CREDENTIAL', 'INVALID_REQUEST', 'QUOTA', 'ACCOUNT_QUOTA',
  'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID', 'CLIENT_UPGRADE_REQUIRED', 'UNKNOWN_MODEL',
  'MODEL_UNSUPPORTED', 'INVALID_RESPONSE', 'UNSUPPORTED_CONTENT', 'UNSUPPORTED_OPTION', 'MISSING_CREDENTIAL',
  'RATE_LIMIT', 'EMPTY_RESPONSE', 'MALFORMED_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'CONTENT_REFUSED', 'ABORTED',
]);

export function getDshFailureLogCode(code: string | null): string {
  if (!code) return 'none';
  return DSH_FAILURE_LOG_CODES.has(code) || /^HTTP_[45]\d\d$/.test(code) ? code : 'other';
}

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

/** Keep the response status authoritative when DSH passes only text to the turn formatter. */
export function normalizedGatewayMessage(code: unknown, status: unknown, message: unknown): string | undefined {
  const gateway = getGatewayHttpCode(code, status, message);
  if (gateway) return `HTTP ${gateway}`;
  if (code === MODEL_SERVER_ERROR && /^5\d\d$/.test(String(status))
    && typeof message === 'string' && /<(?:!doctype|html|body)\b/i.test(message)) {
    return 'HTTP ' + String(status);
  }
  if (status != null && getGatewayHttpCode(code, undefined, message)) {
    return /^(?:4|5)\d\d$/.test(String(status)) ? `HTTP ${status}` : undefined;
  }
  return undefined;
}

/** The DSH producer decides which failures to retry. Never persist provider bodies here. */
export function parseDshLlmRetryEvent(data: unknown): ModelRetryEvent | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const attempt = readPositiveInteger(record.retry);
  const maxAttempts = record.mode === 'always' ? 0 : readPositiveInteger(record.maxRetries);
  if (attempt === null || maxAttempts === null) return null;

  const failure = record.failure;
  if (!failure || typeof failure !== 'object' || Array.isArray(failure)) return null;
  const failureRecord = failure as Record<string, unknown>;
  const code = readNonEmptyString(failureRecord.code);
  if (!code) return null;
  const errorCode = getDshFailureLogCode(code);
  const retryId = readNonEmptyString(record.retryId);
  const httpCode = /^[45]\d{2}$/.test(String(failureRecord.status))
    ? String(failureRecord.status)
    : getGatewayHttpCode(code, failureRecord.status, failureRecord.message);
  const step = readPositiveInteger(record.step);
  const delayMs = typeof record.delayMs === 'number' && Number.isFinite(record.delayMs)
    ? Math.max(0, Math.round(record.delayMs))
    : undefined;

  return {
    phase: ModelRetryPhase.Retrying,
    attempt,
    maxAttempts,
    ...(delayMs !== undefined ? { delayMs } : {}),
    ...(step ? { step } : {}),
    ...(httpCode ? { httpCode } : {}),
    ...(retryId ? { retryId } : {}),
    errorCode,
  };
}

/**
 * DSH associates the final retry with the turn outcome. Legacy connection
 * rows only describe failures caused by a dropped stream or gateway.
 */
export function shouldSettleDshReconnectAsFailed(
  reconnectState: ModelReconnectState | undefined,
  errorCode: string | null | undefined,
  errorMessage: string,
): boolean {
  if (reconnectState?.status !== ModelReconnectStatus.Retrying) return false;
  if (reconnectState.retryId) return true;
  if (getGatewayHttpCode(errorCode, undefined, errorMessage)) return true;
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

/** Keep provider bodies, headers and URLs out of desktop diagnostics. */
export function logGatewayRetry(
  turn: { traceId: string; provider?: string; modelRequestStartedAt?: number },
  state: ModelReconnectState,
  now: number,
  delayMs?: number,
): void {
  if (!getGatewayHttpCode(state.errorCode, state.httpCode)) return;
  const providerHash = turn.provider ? createHash('sha256').update(turn.provider).digest('hex').slice(0, 12) : 'unknown';
  const elapsed = turn.modelRequestStartedAt === undefined ? undefined : Math.max(0, now - turn.modelRequestStartedAt);
  console.debug(
    `[DSH] Gateway retry trace=${turn.traceId} providerHash=${providerHash} step=${state.step ?? 'unknown'} `
    + `status=${state.status} httpCode=${state.httpCode} `
    + `attempt=${state.attempt}/${state.maxAttempts} requestElapsedMs=${elapsed ?? 'unknown'} `
    + `delayMs=${delayMs ?? 0} recoveryElapsedMs=${now - state.startedAt}`,
  );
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
  const httpCode = getGatewayHttpCode(normalizedCode, undefined, rawMessage);
  if (httpCode) {
    const reconnect = params.reconnectState;
    const retryAttempts = reconnect?.status === ModelReconnectStatus.Failed ? String(reconnect.attempt) : undefined;
    return {
      errorText: gatewayFailureLabel(httpCode, retryAttempts, t),
      errorDetail: buildCoworkErrorDetail({
        metadata: {
          provider,
          model,
          httpCode,
          providerErrorType: normalizedCode,
          retryAttempts,
        },
        modelSource,
        providerDisplayName,
      }),
    };
  }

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
    ...(params.reconnectState?.retryId && isDshStreamDropFailureCode(normalizedCode)
      ? { modelStreamInterrupted: true } : {}),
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
