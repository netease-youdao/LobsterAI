import { ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React from 'react';

import type { AttachmentIntakeError } from '../../services/attachmentIntake';
import { i18nService } from '../../services/i18n';

interface AttachmentPermissionBannerProps {
  error: AttachmentIntakeError;
  onOpenSettings: () => void;
  onPickViaDialog: () => void;
  onDismiss: () => void;
}

const AttachmentPermissionBanner: React.FC<AttachmentPermissionBannerProps> = ({
  error,
  onOpenSettings,
  onPickViaDialog,
  onDismiss,
}) => {
  const hintKey = error.isProtectedContainer
    ? 'coworkAttachmentPermissionContainerHint'
    : 'coworkAttachmentPermissionFolderHint';
  const hint = i18nService.t(hintKey).replace('{name}', error.fileName);

  return (
    <div
      className="mb-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
      role="alert"
    >
      <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-600 dark:text-amber-400" />
      <div className="min-w-0 flex-1">
        <p className="leading-relaxed [overflow-wrap:anywhere]">{hint}</p>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenSettings}
            className="rounded-md bg-amber-600 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-amber-700 dark:bg-amber-500 dark:text-amber-950 dark:hover:bg-amber-400"
          >
            {i18nService.t('coworkAttachmentOpenSettings')}
          </button>
          <button
            type="button"
            onClick={onPickViaDialog}
            className="rounded-md border border-amber-300 bg-white/80 px-2.5 py-1 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200 dark:hover:bg-amber-900/60"
          >
            {i18nService.t('coworkAttachmentPickViaDialog')}
          </button>
        </div>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="ml-auto flex-shrink-0 rounded-full p-0.5 text-amber-700 transition-colors hover:bg-amber-200/60 dark:text-amber-300 dark:hover:bg-amber-800/60"
        aria-label={i18nService.t('close')}
      >
        <XMarkIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

export default AttachmentPermissionBanner;
