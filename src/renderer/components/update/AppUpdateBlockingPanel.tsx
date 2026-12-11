import React, { useEffect } from 'react';

import { type AppUpdateRuntimeState, AppUpdateStatus } from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import AppUpdateInstallSteps from './AppUpdateInstallSteps';
import AppUpdateStageCard, { AppUpdateStageTone } from './AppUpdateStageCard';

interface AppUpdateBlockingPanelProps {
  updateState: AppUpdateRuntimeState;
  currentVersion?: string | null;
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
 * Blocking install stage shown from the moment the user confirms an install
 * until the app quits for the platform installer. Shares the same wide split
 * card shell as AppUpdateModal so confirming an update morphs in place.
 */
const AppUpdateBlockingPanel: React.FC<AppUpdateBlockingPanelProps> = ({
  updateState,
  currentVersion,
}) => {
  const updateInfo = updateState.info;
  const isInstalling = updateState.status === AppUpdateStatus.Installing;
  const title = isInstalling
    ? i18nService.t('updateInstallingStageTitle')
    : i18nService.t('updateReadyStageTitle');
  const subtitle = i18nService.t('updateInstallingHint');
  const version = updateInfo?.latestVersion ?? 'unknown';

  useEffect(() => {
    logBlockingPanelStatus(updateState.status, version);
  }, [updateState.status, version]);

  return (
    <AppUpdateStageCard
      title={title}
      subtitle={subtitle}
      ariaLabel={updateInfo ? `${title} v${updateInfo.latestVersion}` : title}
      ariaBusy
      currentVersion={currentVersion}
      updateInfo={updateInfo}
      tone={AppUpdateStageTone.Installing}
      canDismiss={false}
      animateEntrance={false}
      footer={(
        <AppUpdateInstallSteps
          status={updateState.status}
          installStage={updateState.installStage}
          progressLabel={title}
        />
      )}
    />
  );
};

export default AppUpdateBlockingPanel;
