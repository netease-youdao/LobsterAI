import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import React, { useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';

interface DeleteConfirmModalProps {
  taskName?: string;
  title?: string;
  description?: string;
  confirmLabel?: string;
  showDeleteSessionsOption?: boolean;
  defaultDeleteSessions?: boolean;
  onConfirm: (deleteSessions: boolean) => void;
  onCancel: () => void;
}

const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  taskName = '',
  title,
  description,
  confirmLabel,
  showDeleteSessionsOption = true,
  defaultDeleteSessions = true,
  onConfirm,
  onCancel,
}) => {
  const [deleteSessions, setDeleteSessions] = useState(defaultDeleteSessions);
  const resolvedTitle = title ?? i18nService.t('scheduledTasksDelete');
  const resolvedDescription =
    description ?? i18nService.t('scheduledTasksDeleteConfirm').replace('{name}', taskName);
  const resolvedConfirmLabel = confirmLabel ?? i18nService.t('scheduledTasksDelete');

  const modal = (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center"
      onClick={onCancel}
    >
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/40 dark:bg-black/60" />

      {/* Modal */}
      <div
        role="dialog"
        aria-modal="true"
        className="relative w-80 rounded-xl border border-border bg-surface p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30">
            <ExclamationTriangleIcon className="h-5 w-5 text-red-500" />
          </div>
          <h3 className="mb-2 text-sm font-semibold text-foreground">
            {resolvedTitle}
          </h3>
          <p className="mb-4 text-sm text-secondary">
            {resolvedDescription}
          </p>
          {showDeleteSessionsOption && (
            <label className="mb-5 flex w-full cursor-pointer items-start gap-2 rounded-lg border border-border/70 bg-surface-raised/40 px-3 py-2 text-left">
              <input
                type="checkbox"
                checked={deleteSessions}
                onChange={(e) => setDeleteSessions(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-accent"
              />
              <span className="min-w-0 text-xs">
                <span className="block font-medium text-foreground">
                  {i18nService.t('scheduledTasksDeleteWithSessions')}
                </span>
                <span className="mt-0.5 block text-[11px] leading-4 text-secondary">
                  {i18nService.t('scheduledTasksDeleteWithSessionsHint')}
                </span>
              </span>
            </label>
          )}
          <div className="flex w-full items-center gap-3">
            <button
              type="button"
              onClick={onCancel}
              className="flex-1 rounded-lg border border-border px-4 py-2 text-sm text-foreground transition-colors hover:bg-surface-raised"
            >
              {i18nService.t('cancel')}
            </button>
            <button
              type="button"
              onClick={() => onConfirm(showDeleteSessionsOption ? deleteSessions : false)}
              className="flex-1 rounded-lg bg-red-500 px-4 py-2 text-sm text-white transition-colors hover:bg-red-600"
            >
              {resolvedConfirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') {
    return modal;
  }

  return createPortal(modal, document.body);
};

export default DeleteConfirmModal;
