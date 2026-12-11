import React, { useId } from 'react';

import {
  type AppUpdateRuntimeState,
  AppUpdateStatus,
  isManualDownloadUrl,
} from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';
import { formatAppUpdateError } from './appUpdateErrorText';
import AppUpdateInstallSteps from './AppUpdateInstallSteps';
import { formatTransferProgress } from './appUpdateProgressText';
import AppUpdateStageCard, { AppUpdateStageTone } from './AppUpdateStageCard';
import { splitReleaseNotes } from './appUpdateStageModel';

interface AppUpdateModalProps {
  updateState: AppUpdateRuntimeState;
  currentVersion?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  onRetry: () => void;
}

const PRIMARY_BUTTON_CLASS_NAME =
  'inline-flex h-10 w-full items-center justify-center rounded-xl bg-action px-4 text-[13px] font-medium text-action-foreground transition-all hover:bg-action-hover active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1 focus-visible:ring-offset-surface';
const SECONDARY_BUTTON_CLASS_NAME =
  'inline-flex h-9 w-full items-center justify-center rounded-xl border border-foreground/12 bg-surface px-4 text-[12.5px] font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1 focus-visible:ring-offset-surface';

/**
 * Wide split-stage release-notes dialog. Confirming from "available" starts a
 * silent background download; confirming from "ready" morphs seamlessly into
 * AppUpdateBlockingPanel on the same stage shell to install and restart.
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

  const { url } = updateInfo;
  const isManualUrl = isManualDownloadUrl(url);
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
  const showInfoFooter = updateState.status === AppUpdateStatus.Available;
  const rawPercent = updateState.progress?.percent;
  const percent = typeof rawPercent === 'number' && Number.isFinite(rawPercent)
    ? Math.min(100, Math.max(0, Math.round(rawPercent * 100)))
    : null;

  const title = isError
    ? i18nService.t('updateDownloadFailed')
    : isInstallError
      ? i18nService.t('updateInstallFailed')
      : isInstalling
        ? i18nService.t('updateInstallingStageTitle')
        : canInstall
          ? i18nService.t('updateReadyTitle')
          : isDownloading
            ? i18nService.t('updateDownloadingBackground')
            : i18nService.t('updateAvailableTitle');

  const subtitle = isInstalling
    ? i18nService.t('updateInstallingHint')
    : canInstall
      ? i18nService.t('updateReadySubtitle')
      : isDownloading
        ? i18nService.t('updateDownloadingSubtitle')
        : isError
          ? i18nService.t('updateErrorSubtitle')
          : isManualUrl
            ? i18nService.t('updateAvailableMessage')
            : i18nService.t('updateAvailableSubtitle');

  const confirmLabel = canInstall
    ? i18nService.t(isInstallError ? 'updateRetry' : 'updateRestartNow')
    : isError
      ? i18nService.t('updateRetry')
      : i18nService.t('updateAvailableConfirm');

  const tone = hasFailure
    ? AppUpdateStageTone.Error
    : isInstalling
      ? AppUpdateStageTone.Installing
      : AppUpdateStageTone.Default;

  const hasSplitLayout = splitReleaseNotes(
    updateInfo.changeLog?.[i18nService.getLanguage()],
  ).hasReleaseNotes;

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

  let footer: React.ReactNode = null;

  if (isInstalling) {
    footer = (
      <AppUpdateInstallSteps
        status={updateState.status}
        installStage={updateState.installStage}
        progressLabel={title}
      />
    );
  } else if (isDownloading) {
    footer = (
      <div className="space-y-4">
        <div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-foreground/[0.08]"
            role="progressbar"
            aria-label={title}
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
              <div
                className="h-full rounded-full bg-foreground/60 animate-pulse motion-reduce:animate-none"
                style={{ width: '100%' }}
              />
            )}
          </div>
          <div className="mt-2 flex items-center justify-between gap-3 text-xs tabular-nums text-secondary">
            <span className="min-w-0 truncate">
              {formatTransferProgress(updateState.progress) ?? i18nService.t('updateDownloadingPill')}
            </span>
            {percent != null && <span className="shrink-0">{percent}%</span>}
          </div>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className={SECONDARY_BUTTON_CLASS_NAME}
        >
          {i18nService.t('updateDownloadingDismiss')}
        </button>
      </div>
    );
  } else if (showInfoFooter) {
    footer = (
      <div className="space-y-2">
        <button
          type="button"
          onClick={onConfirm}
          className={PRIMARY_BUTTON_CLASS_NAME}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className={SECONDARY_BUTTON_CLASS_NAME}
        >
          {i18nService.t('updateAvailableCancel')}
        </button>
      </div>
    );
  } else if (canInstall) {
    footer = (
      <div className="space-y-2">
        <button
          type="button"
          onClick={onConfirm}
          className={PRIMARY_BUTTON_CLASS_NAME}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className={SECONDARY_BUTTON_CLASS_NAME}
        >
          {i18nService.t('updateReadyLater')}
        </button>
      </div>
    );
  } else if (isError) {
    footer = (
      <div className="space-y-2">
        <button
          type="button"
          onClick={onRetry}
          className={PRIMARY_BUTTON_CLASS_NAME}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className={SECONDARY_BUTTON_CLASS_NAME}
        >
          {i18nService.t('updateAvailableCancel')}
        </button>
      </div>
    );
  }

  return (
    <Modal
      onClose={canDismiss ? onCancel : () => {}}
      onEscape={canDismiss ? onCancel : undefined}
      overlayClassName="app-update-frosted-overlay fixed inset-0 z-50 flex items-center justify-center px-5 pb-8 pt-11 animate-fade-in motion-reduce:animate-none"
      className={hasSplitLayout ? 'w-full max-w-[752px]' : 'w-full max-w-[440px]'}
    >
      <AppUpdateStageCard
        titleId={titleId}
        title={title}
        subtitle={subtitle}
        ariaBusy={isInstalling}
        currentVersion={currentVersion}
        updateInfo={updateInfo}
        tone={tone}
        canDismiss={canDismiss}
        onDismiss={onCancel}
        callout={callout}
        footer={footer}
      />
    </Modal>
  );
};

export default AppUpdateModal;
