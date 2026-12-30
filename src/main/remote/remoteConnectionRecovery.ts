import { AuthSessionStatus } from '../../shared/auth/constants';
import {
  type RemoteConnectionsSnapshot, RemoteDeviceAdmissionState, RemoteDeviceConnectionState,
} from '../../shared/remote/connections';
import { REMOTE_DEVICE_RETIRED_CODE, RemoteConnectionReason, type RemoteConnectionReasonValue } from '../../shared/remote/constants';
import { AuthSessionRequestError } from '../libs/authSessionManager';

interface RetryHint {
  retryAfterMs?: number;
  data?: { retryAfterMs?: number; syncDiagnostic?: { version?: number; retryAfterMs?: number } } | null;
}

/** An invalid optional hint must not turn a timer into NaN or shorten another valid deadline. */
export function connectionRetryAfterMs(error: RetryHint): number {
  const diagnostic = error.data?.syncDiagnostic;
  const hints = [error.retryAfterMs, error.data?.retryAfterMs, diagnostic?.version === 1 ? diagnostic.retryAfterMs : undefined];
  return Math.max(0, ...hints.filter((value): value is number => typeof value === 'number'
    && Number.isSafeInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER - Date.now()));
}

export interface RemoteDeviceCheck {
  deviceId: string;
  denied: boolean;
}

export const DeviceCheckAction = {
  Retry: 'retry', Pause: 'pause', Removed: 'removed', Quota: 'quota', Reconnect: 'reconnect',
} as const;

type DeviceCheckDecision =
  | { action: typeof DeviceCheckAction.Retry | typeof DeviceCheckAction.Quota; retryAfterMs: number }
  | { action: typeof DeviceCheckAction.Pause; reason: RemoteConnectionReasonValue }
  | { action: typeof DeviceCheckAction.Removed }
  | { action: typeof DeviceCheckAction.Reconnect };

/** Only a fresh authoritative read can disambiguate 4403 on older servers. Never call resume here. */
export function checkDeviceAdmission(check: RemoteDeviceCheck, snapshot: RemoteConnectionsSnapshot, version: string): DeviceCheckDecision {
  const device = snapshot.currentDevice;
  const retry = { action: DeviceCheckAction.Retry, retryAfterMs: device ? connectionRetryAfterMs(device) : 0 } as const;
  const pause = { action: DeviceCheckAction.Pause, reason: RemoteConnectionReason.DeviceUnavailable } as const;
  if (!snapshot.supported) return pause;
  if (!device || device.deviceId !== check.deviceId || (device.isCurrent !== undefined && device.isCurrent !== true)
    || !/^[1-9]\d{0,18}$/u.test(device.connectionVersion) || BigInt(device.connectionVersion) < BigInt(version)) return retry;
  if (device.connectionState === RemoteDeviceConnectionState.Removed) return { action: DeviceCheckAction.Removed };
  if (device.remoteEnabled === false || device.admissionState === RemoteDeviceAdmissionState.Disabled) {
    return { action: DeviceCheckAction.Pause, reason: RemoteConnectionReason.DeviceDisabled };
  }
  if (check.denied) return pause;
  if (device.connectionState !== RemoteDeviceConnectionState.Allowed || !snapshot.presenceAvailable
    || (device.remoteEnabled !== undefined && device.remoteEnabled !== true)) return retry;
  if (device.admissionState === RemoteDeviceAdmissionState.QuotaBlocked) {
    return { action: DeviceCheckAction.Quota, retryAfterMs: Math.max(30_000, retry.retryAfterMs) };
  }
  // An online route may belong to another instance. Do not displace it with a new ticket.
  if (device.blockReason || (device.admissionState === RemoteDeviceAdmissionState.Offline && device.slotOccupied === true)
    || (device.admissionState !== RemoteDeviceAdmissionState.Offline
    && device.admissionState !== RemoteDeviceAdmissionState.Reconnecting)) return retry;
  return { action: DeviceCheckAction.Reconnect };
}

/** Applies only to the authority read or ticket request after an ambiguous close. */
export function deviceCheckDenial(error: unknown): number | undefined {
  if (error instanceof AuthSessionRequestError) {
    return error.status === AuthSessionStatus.Expired || error.status === AuthSessionStatus.Unauthenticated ? 401 : undefined;
  }
  const { code, httpStatus } = (error ?? {}) as { code?: number; httpStatus?: number };
  if (code === 40100 || code === 401 || httpStatus === 401) return 401;
  if (code === 47013 || code === REMOTE_DEVICE_RETIRED_CODE || code === 47002) return code;
  if (httpStatus === 429 || (httpStatus ?? 0) >= 500 || code === 47011 || code === 47022) return undefined;
  if (code === 403 || httpStatus === 403 || code === 47003 || code === 47000 || httpStatus === 404 || httpStatus === 426) {
    return code || httpStatus;
  }
  return undefined;
}
