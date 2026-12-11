import React, { useEffect } from 'react';

import { type AppUpdateRuntimeState, AppUpdateStatus } from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import AppUpdateInstallSteps from './AppUpdateInstallSteps';
import { splitReleaseNotes } from './appUpdateStageModel';

interface AppUpdateBlockingPanelProps {
  updateState: AppUpdateRuntimeState;
}

const logBlockingPanelStatus = (status: string, version: string): void => {
  const message = `blocking panel rendered status=${status} version=${version}`;
  console.debug(`[AppUpdatePanel] ${message}`);
  try {
    window.electron?.log?.fromRenderer?.('debug', 'AppUpdatePanel', message);
  } catch {
    // Best-effort diagnostic only.
  }
};

/**
 * Full-window install scene shown from the moment the user confirms an
 * install until the app quits for the platform installer. The install only
 * lasts seconds, so it shows progress and the release highlight, not the
 * full changelog (that is shown after the restart instead).
 */
const AppUpdateBlockingPanel: React.FC<AppUpdateBlockingPanelProps> = ({ updateState }) => {
  const updateInfo = updateState.info;
  const version = updateInfo?.latestVersion ?? 'unknown';
  const title = updateInfo
    ? i18nService.t('updateInstallSceneTitle').replace('{version}', updateInfo.latestVersion)
    : i18nService.t('updateInstallingTitle');
  const { headline } = splitReleaseNotes(updateInfo?.changeLog?.[i18nService.getLanguage()]);
  const isInstalling = updateState.status === AppUpdateStatus.Installing;

  useEffect(() => {
    logBlockingPanelStatus(updateState.status, version);
  }, [updateState.status, version]);

  return (
    <section
      data-app-update-install-scene="true"
      role="dialog"
      aria-modal="true"
      aria-busy="true"
      aria-label={title}
      className="flex w-full max-w-[440px] flex-col items-center text-center animate-fade-in motion-reduce:animate-none"
    >
      <div className="relative">
        <div
          className="app-update-logo-aura motion-reduce:animate-none pointer-events-none absolute -inset-3 rounded-[28px]"
          aria-hidden="true"
        />
        <img
          src="logo.png"
          alt="LobsterAI"
          width={80}
          height={80}
          className="relative h-20 w-20 select-none rounded-[22px] shadow-elevated ring-1 ring-foreground/10 dark:ring-white/15"
          draggable={false}
        />
      </div>

      <h1 className="app-update-editorial-title mt-7 text-[28px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
        {title}
      </h1>
      <p className="mt-2 text-[13px] leading-relaxed text-secondary">
        {i18nService.t('updateInstallSceneSubtitle')}
      </p>

      <div className="mt-8 w-full max-w-[300px] text-left">
        <AppUpdateInstallSteps
          status={isInstalling ? AppUpdateStatus.Installing : updateState.status}
          installStage={updateState.installStage}
          progressLabel={title}
        />
      </div>

      {headline && (
        <p className="mt-10 max-w-full text-xs leading-relaxed text-muted">
          {i18nService.t('updateInstallSceneHighlight')}
          <span className="text-secondary">{headline}</span>
        </p>
      )}
    </section>
  );
};

export default AppUpdateBlockingPanel;
