import React, { useId } from 'react';

import {
  type AppUpdateRuntimeState,
  AppUpdateStatus,
  isManualDownloadUrl,
} from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';
import AppUpdateDialog, {
  APP_UPDATE_PRIMARY_BUTTON_CLASS_NAME,
  APP_UPDATE_SECONDARY_BUTTON_CLASS_NAME,
  AppUpdateDialogStatus,
  AppUpdateDialogStatusTone,
  AppUpdateDialogTone,
} from './AppUpdateDialog';
import { formatAppUpdateError } from './appUpdateErrorText';
import { formatTransferProgress } from './appUpdateProgressText';
import { InstallStepState, resolveInstallSteps } from './appUpdateStageModel';

interface AppUpdateModalProps {
  updateState: AppUpdateRuntimeState;
  currentVersion?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  onRetry: () => void;
}

/**
 * Release-notes dialog for a pending update. Confirming from "available"
 * starts a silent background download; confirming from "ready" installs and
 * restarts through the full-window install scene.
 */
const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  updateState,
  currentVersion,
  onConfirm,
  onCancel,
  onRetry,
}) => {
  const titleId = useId();
  const updateInfo = updateState.info;
  if (!updateInfo) return null;

  const isManualUrl = isManualDownloadUrl(updateInfo.url);
  const isInstalling = updateState.status === AppUpdateStatus.Installing;
  const canDismiss = !isInstalling;
  const canInstall = updateState.status === AppUpdateStatus.Ready && updateState.readyFilePath != null;
  const isError = updateState.status === AppUpdateStatus.Error;
  // A failed install keeps the verified file and returns to Ready with an
  // error message, so retrying installs the existing file without re-downloading.
  const isInstallError = canInstall && updateState.errorMessage != null;
  const hasFailure = isError || isInstallError;
  const isDownloading =
    updateState.status === AppUpdateStatus.Downloading
    || updateState.status === AppUpdateStatus.Checking;
  const isAvailable = updateState.status === AppUpdateStatus.Available;
  const rawPercent = updateState.progress?.percent;
  const percent = typeof rawPercent === 'number' && Number.isFinite(rawPercent)
    ? Math.min(100, Math.max(0, Math.round(rawPercent * 100)))
    : null;

  const eyebrow = isError
    ? i18nService.t('updateDownloadFailed')
    : isInstallError
      ? i18nService.t('updateInstallFailed')
      : isInstalling
        ? i18nService.t('updateInstallingTitle')
        : canInstall
          ? i18nService.t('updateReadyTitle')
          : isDownloading
            ? i18nService.t('updateDownloadingBackground')
            : i18nService.t('updateAvailableTitle');
  const title = i18nService.t('updateDialogTitle').replace('{version}', updateInfo.latestVersion);

  const callout = (updateState.installIncomplete && canInstall) || updateState.errorMessage ? (
    <>
      {updateState.installIncomplete && canInstall && (
        <p className="rounded-xl border border-amber-500/25 bg-amber-500/[0.08] px-3.5 py-2.5 text-xs leading-relaxed text-amber-700 dark:text-amber-300">
          {i18nService.t('updateInstallIncomplete')}
        </p>
      )}
      {updateState.errorMessage && (
        <p className="break-words rounded-xl border border-destructive/25 bg-destructive/[0.07] px-3.5 py-2.5 text-xs leading-relaxed text-foreground">
          {formatAppUpdateError(updateState.errorMessage)}
        </p>
      )}
    </>
  ) : null;

  let footerStatus: React.ReactNode = null;
  let footerActions: React.ReactNode = null;

  if (isInstalling) {
    const activeStep = resolveInstallSteps(updateState.status, updateState.installStage)
      .find((step) => step.state === InstallStepState.Active);
    footerStatus = (
      <AppUpdateDialogStatus tone={AppUpdateDialogStatusTone.Busy}>
        {activeStep ? i18nService.t(activeStep.labelKey) : i18nService.t('updateInstallingShort')}
      </AppUpdateDialogStatus>
    );
  } else if (isDownloading) {
    footerStatus = (
      <div className="flex min-w-0 items-center gap-3">
        <div
          className="h-1.5 w-32 shrink-0 overflow-hidden rounded-full bg-foreground/[0.08]"
          role="progressbar"
          aria-label={eyebrow}
          aria-valuenow={percent ?? undefined}
          aria-valuemin={percent != null ? 0 : undefined}
          aria-valuemax={percent != null ? 100 : undefined}
        >
          {percent != null ? (
            <div
              className="h-full rounded-full bg-foreground transition-all duration-300"
              style={{ width: `${percent}%` }}
            />
          ) : (
            <div className="h-full w-full rounded-full bg-foreground/60 animate-pulse motion-reduce:animate-none" />
          )}
        </div>
        <span className="min-w-0 truncate text-xs tabular-nums text-secondary">
          {formatTransferProgress(updateState.progress) ?? i18nService.t('updateDownloadingPill')}
          {percent != null && ` · ${percent}%`}
        </span>
      </div>
    );
    footerActions = (
      <button type="button" onClick={onCancel} className={APP_UPDATE_SECONDARY_BUTTON_CLASS_NAME}>
        {i18nService.t('updateDownloadingDismiss')}
      </button>
    );
  } else if (canInstall) {
    if (!isInstallError) {
      footerStatus = (
        <AppUpdateDialogStatus tone={AppUpdateDialogStatusTone.Success}>
          {i18nService.t('updateReadyStatus')}
        </AppUpdateDialogStatus>
      );
    }
    footerActions = (
      <>
        <button type="button" onClick={onCancel} className={APP_UPDATE_SECONDARY_BUTTON_CLASS_NAME}>
          {i18nService.t('updateReadyLater')}
        </button>
        <button type="button" onClick={onConfirm} className={APP_UPDATE_PRIMARY_BUTTON_CLASS_NAME}>
          {i18nService.t(isInstallError ? 'updateRetry' : 'updateRestartNow')}
        </button>
      </>
    );
  } else if (isError) {
    footerActions = (
      <>
        <button type="button" onClick={onCancel} className={APP_UPDATE_SECONDARY_BUTTON_CLASS_NAME}>
          {i18nService.t('updateAvailableCancel')}
        </button>
        <button type="button" onClick={onRetry} className={APP_UPDATE_PRIMARY_BUTTON_CLASS_NAME}>
          {i18nService.t('updateRetry')}
        </button>
      </>
    );
  } else if (isAvailable) {
    footerStatus = (
      <AppUpdateDialogStatus tone={AppUpdateDialogStatusTone.Info}>
        {isManualUrl ? i18nService.t('updateAvailableMessage') : i18nService.t('updateAvailableStatus')}
      </AppUpdateDialogStatus>
    );
    footerActions = (
      <>
        <button type="button" onClick={onCancel} className={APP_UPDATE_SECONDARY_BUTTON_CLASS_NAME}>
          {i18nService.t('updateReadyLater')}
        </button>
        <button type="button" onClick={onConfirm} className={APP_UPDATE_PRIMARY_BUTTON_CLASS_NAME}>
          {i18nService.t('updateAvailableConfirm')}
        </button>
      </>
    );
  }

  return (
    <Modal
      onClose={canDismiss ? onCancel : () => {}}
      onEscape={canDismiss ? onCancel : undefined}
      overlayClassName="app-update-frosted-overlay fixed inset-0 z-50 flex items-center justify-center px-5 pb-8 pt-11 animate-fade-in motion-reduce:animate-none"
      className="flex w-full justify-center"
    >
      <AppUpdateDialog
        titleId={titleId}
        eyebrow={eyebrow}
        title={title}
        updateInfo={updateInfo}
        currentVersion={currentVersion}
        tone={hasFailure ? AppUpdateDialogTone.Error : AppUpdateDialogTone.Default}
        ariaBusy={isInstalling}
        canDismiss={canDismiss}
        onDismiss={onCancel}
        callout={callout}
        footerStatus={footerStatus}
        footerActions={footerActions}
      />
    </Modal>
  );
};

export default AppUpdateModal;
