import { i18nService } from '../../services/i18n';
import { remoteSettingsService } from '../../services/remoteSettings';
import { remoteConnectionFailure } from '../settings/remoteControlState';
import { APP_SHOW_TOAST_EVENT, type ToastEventDetail } from '../Toast';

function dispatchToast(detail: ToastEventDetail): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent<ToastEventDetail>(APP_SHOW_TOAST_EVENT, { detail }));
}

export function resolveEnableRemoteErrorKey(): string {
  const { state, error } = remoteSettingsService.getSnapshot();
  const remoteErrorKey = state?.initializationFailure ? remoteConnectionFailure(state) : null;
  if (remoteErrorKey) return remoteErrorKey;
  if (error) return error;
  return 'remoteSaveFailed';
}

export function notifyRemoteEnabledWithCloudSync(): void {
  dispatchToast({
    message: i18nService.t('remoteEnabledBothToast'),
  });
}
