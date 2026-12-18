import { AuthRefreshFailureKind, AuthSessionStatus } from '../../shared/auth/constants';
import { AuthSessionRequestError } from '../libs/authSessionManager';
import { type RemoteNetworkFailure, remoteNetworkFailureValue, remoteTransportSystemCode } from './remoteNetworkProtocol';

export class RemoteNetworkError extends Error {
  constructor(readonly code: RemoteNetworkFailure) { super(code); this.name = 'RemoteNetworkError'; }
}
/** Unwrap only our authenticated transport boundary, never an arbitrary server/ACK error object. */
export function remoteTransportCause(error: unknown): unknown {
  return error instanceof AuthSessionRequestError && error.status === AuthSessionStatus.TemporarilyUnavailable
    && error.failureKind === AuthRefreshFailureKind.Network && error.originalError !== undefined ? error.originalError : error;
}
export function remoteNetworkFailureCode(error: unknown): RemoteNetworkFailure | null {
  const cause = remoteTransportCause(error);
  if (cause instanceof RemoteNetworkError) return cause.code;
  // Plain local Errors from older/injected transports retain their exact finite identity. A RemoteApiError is excluded.
  return cause instanceof Error && cause.constructor === Error ? remoteNetworkFailureValue(cause.message) : null;
}
/** Fixed diagnostics only; originalError/cause may contain URLs, tokens and machine paths. */
export function remoteTransportErrorMetadata(error: unknown): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  if (error instanceof AuthSessionRequestError) {
    if (Object.values(AuthSessionStatus).some(value => value === error.status)) metadata.authStatus = error.status;
    if (Object.values(AuthRefreshFailureKind).some(value => value === error.failureKind)) metadata.authFailureKind = error.failureKind;
  }
  const failure = remoteNetworkFailureCode(error);
  if (failure) metadata.transportFailure = failure;
  const cause = remoteTransportCause(error);
  if (cause !== error && cause instanceof Error) {
    metadata.transportErrorType = ['Error','TypeError','AbortError','TimeoutError','RemoteNetworkError'].includes(cause.name) ? cause.name : 'Error';
  }
  const value = cause as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = remoteTransportSystemCode(value?.code) ?? remoteTransportSystemCode(value?.cause?.code);
  if (code) metadata.transportSystemCode = code;
  return metadata;
}
