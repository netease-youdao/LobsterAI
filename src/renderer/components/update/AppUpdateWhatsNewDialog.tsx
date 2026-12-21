import React, { useId } from 'react';

import { type AppUpdateInfo } from '../../../shared/appUpdate/constants';
import { i18nService } from '../../services/i18n';
import Modal from '../common/Modal';
import AppUpdateDialog, {
  APP_UPDATE_PRIMARY_BUTTON_CLASS_NAME,
  AppUpdateDialogStatus,
  AppUpdateDialogStatusTone,
} from './AppUpdateDialog';

interface AppUpdateWhatsNewDialogProps {
  updateInfo: AppUpdateInfo;
  onClose: () => void;
}

/**
 * One-time "what's new" dialog shown after the app relaunches on a freshly
 * installed version, when the new features are actually available to try.
 */
const AppUpdateWhatsNewDialog: React.FC<AppUpdateWhatsNewDialogProps> = ({ updateInfo, onClose }) => {
  const titleId = useId();

  return (
    <Modal
      onClose={onClose}
      onEscape={onClose}
      overlayClassName="app-update-frosted-overlay fixed inset-0 z-50 flex items-center justify-center px-5 pb-8 pt-11 animate-fade-in motion-reduce:animate-none"
      className="flex w-full justify-center"
    >
      <AppUpdateDialog
        titleId={titleId}
        eyebrow={i18nService.t('updateWhatsNewDialogEyebrow')}
        title={i18nService.t('updateWhatsNewDialogTitle').replace('{version}', updateInfo.latestVersion)}
        updateInfo={updateInfo}
        showVersionTransition={false}
        canDismiss
        onDismiss={onClose}
        footerStatus={(
          <AppUpdateDialogStatus tone={AppUpdateDialogStatusTone.Success}>
            {i18nService.t('updateWhatsNewDialogStatus')}
          </AppUpdateDialogStatus>
        )}
        footerActions={(
          <button type="button" onClick={onClose} className={APP_UPDATE_PRIMARY_BUTTON_CLASS_NAME}>
            {i18nService.t('updateWhatsNewDialogConfirm')}
          </button>
        )}
      />
    </Modal>
  );
};

export default AppUpdateWhatsNewDialog;
