import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';

import { ScheduledTaskRetentionPolicy } from '../../../scheduledTask/constants';
import {
  getRetentionPolicyDays,
  MANUAL_FOREVER_FALLBACK_RUN_DAYS,
  SCHEDULED_TASK_RETENTION_OPTIONS,
} from '../../../scheduledTask/retention';
import type {
  ScheduledTaskRetentionSettings,
  ScheduledTaskStorageSummary,
} from '../../../scheduledTask/types';
import { i18nService } from '../../services/i18n';
import { scheduledTaskService } from '../../services/scheduledTask';
import type { RootState } from '../../store';
import Modal from '../common/Modal';
import {
  SETTINGS_ACTION_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
  SettingsRow,
} from './SettingsLayout';
import {
  SETTINGS_DESCRIPTION_TEXT,
  SETTINGS_ITEM_TITLE_TEXT,
  SETTINGS_META_TEXT,
} from './settingsTypography';

const RETENTION_LABEL_KEY: Record<ScheduledTaskRetentionPolicy, string> = {
  [ScheduledTaskRetentionPolicy.Days14]: 'scheduledStorageRetention14d',
  [ScheduledTaskRetentionPolicy.Days30]: 'scheduledStorageRetention30d',
  [ScheduledTaskRetentionPolicy.Days90]: 'scheduledStorageRetention90d',
  [ScheduledTaskRetentionPolicy.Forever]: 'scheduledStorageRetentionForever',
};

interface ScheduledTaskStorageRowProps {
  formatSize: (sizeBytes?: number) => string;
}

function formatUsageSummary(
  summary: ScheduledTaskStorageSummary,
  formatSize: (sizeBytes?: number) => string,
): string {
  const total = formatSize(summary.scheduledMessagesBytes) || '0 B';
  if (summary.cleanableBytes > 0) {
    const cleanable = formatSize(summary.cleanableBytes) || '0 B';
    const key = summary.reclaimableDbBytes > 0
      ? 'scheduledStorageUsageReclaimable'
      : 'scheduledStorageUsageCleanable';
    return i18nService.t(key)
      .replace('{total}', total)
      .replace('{cleanable}', cleanable);
  }
  const expiredCount = summary.prunableRunsCount + summary.duplicateArchiveCount + summary.orphanSessionCount;
  if (expiredCount > 0) {
    return i18nService.t('scheduledStorageUsageExpired')
      .replace('{total}', total)
      .replace('{count}', String(expiredCount));
  }
  if (summary.pendingVacuum && summary.reclaimableDbBytes > 0) {
    return i18nService.t('scheduledStorageUsagePendingVacuum')
      .replace('{total}', total)
      .replace('{reclaimable}', formatSize(summary.reclaimableDbBytes) || '0 B');
  }
  return i18nService.t('scheduledStorageUsageNothing').replace('{total}', total);
}

const ScheduledTaskStorageRow: React.FC<ScheduledTaskStorageRowProps> = ({ formatSize }) => {
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
  const [summary, setSummary] = useState<ScheduledTaskStorageSummary | null>(null);
  const [retention, setRetention] = useState<ScheduledTaskRetentionSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [cleaning, setCleaning] = useState(false);
  const [showCleanConfirm, setShowCleanConfirm] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [resultMessage, setResultMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([
        scheduledTaskService.getStorageSummary().then((nextSummary) => {
          if (nextSummary) setSummary(nextSummary);
        }),
        scheduledTaskService.getRetentionPolicy().then((nextRetention) => {
          if (nextRetention) setRetention(nextRetention);
        }),
      ]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setResultMessage(null);
    setShowCleanConfirm(false);
    void load();
  }, [accountGeneration, load]);

  const handlePolicyChange = async (policy: ScheduledTaskRetentionPolicy) => {
    if (savingPolicy || !retention || policy === retention.policy) return;
    setSavingPolicy(true);
    setResultMessage(null);
    try {
      const updated = await scheduledTaskService.setRetentionPolicy(policy);
      if (updated) setRetention(updated);
      const nextSummary = await scheduledTaskService.getStorageSummary();
      if (nextSummary) setSummary(nextSummary);
    } catch {
      setResultMessage(i18nService.t('scheduledStorageCleanFailed'));
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleClean = async () => {
    if (cleaning) return;
    setCleaning(true);
    setResultMessage(null);
    try {
      const result = await scheduledTaskService.cleanStorage();
      if (!result) {
        setResultMessage(i18nService.t('scheduledStorageCleanFailed'));
        return;
      }
      setSummary(result.summary);
      const cleanedCount = result.deletedArchiveSessions + result.deletedOrphanSessions + result.prunedRuns;
      if (result.deferredVacuum && result.summary.reclaimableDbBytes > 0) {
        const pending = formatSize(result.summary.reclaimableDbBytes) || '0 B';
        setResultMessage(
          (cleanedCount > 0
            ? i18nService.t('scheduledStorageCleanedAndDeferred').replace('{count}', String(cleanedCount))
            : i18nService.t('scheduledStorageDeferredOnly'))
            .replace('{reclaimable}', pending),
        );
        return;
      }
      if (cleanedCount === 0 && result.bytesReclaimed === 0) {
        setResultMessage(i18nService.t('scheduledStorageNothingToClean'));
        return;
      }
      if (cleanedCount === 0) {
        setResultMessage(
          i18nService.t('scheduledStorageFreedOnly')
            .replace('{reclaimed}', formatSize(result.bytesReclaimed) || '0 B'),
        );
        return;
      }
      if (result.bytesReclaimed === 0) {
        setResultMessage(
          i18nService.t('scheduledStorageCleanedItemsOnly')
            .replace('{count}', String(cleanedCount)),
        );
        return;
      }
      setResultMessage(
        i18nService.t('scheduledStorageCleanDone')
          .replace('{count}', String(cleanedCount))
          .replace('{reclaimed}', formatSize(result.bytesReclaimed) || '0 B'),
      );
    } catch {
      setResultMessage(i18nService.t('scheduledStorageCleanFailed'));
    } finally {
      setCleaning(false);
      setShowCleanConfirm(false);
    }
  };

  const hasCleanableItems = Boolean(
    summary
    && (summary.cleanableBytes > 0
      || summary.duplicateArchiveCount > 0
      || summary.orphanSessionCount > 0
      || summary.prunableRunsCount > 0),
  );

  const isForever = retention?.policy === ScheduledTaskRetentionPolicy.Forever;
  const manualRunDays =
    (retention ? getRetentionPolicyDays(retention.policy) : null) ?? MANUAL_FOREVER_FALLBACK_RUN_DAYS;
  const cleanableSessionsCount = (summary?.duplicateArchiveCount ?? 0) + (summary?.orphanSessionCount ?? 0);
  const cleanableSpaceBytes = summary && !summary.pendingVacuum ? summary.reclaimableDbBytes : 0;

  return (
    <>
      <SettingsRow>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <h4 className={`${SETTINGS_ITEM_TITLE_TEXT} font-medium text-foreground`}>
              {i18nService.t('scheduledStorageTitle')}
            </h4>
            <p className={`mt-1 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
              {loading && !summary
                ? i18nService.t('coworkTempUsageLoading')
                : summary
                  ? formatUsageSummary(summary, formatSize)
                  : i18nService.t('scheduledStorageLoadFailed')}
            </p>
            {isForever && (
              <p className={`mt-1 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
                {i18nService.t('scheduledStorageForeverManualNote').replace(
                  '{days}',
                  String(MANUAL_FOREVER_FALLBACK_RUN_DAYS),
                )}
              </p>
            )}
            {resultMessage && (
              <p className={`mt-2 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`} role="status">
                {resultMessage}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <select
              aria-label={i18nService.t('scheduledStorageRetentionLabel')}
              value={retention?.policy ?? ''}
              disabled={!retention || savingPolicy || cleaning}
              onChange={(event) => void handlePolicyChange(event.target.value as ScheduledTaskRetentionPolicy)}
              className="h-8 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            >
              {!retention && <option value="" disabled hidden />}
              {SCHEDULED_TASK_RETENTION_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {i18nService.t(RETENTION_LABEL_KEY[option])}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowCleanConfirm(true)}
              disabled={loading || cleaning || !retention || !hasCleanableItems}
              className={SETTINGS_ACTION_BUTTON_CLASS}
            >
              {cleaning
                ? i18nService.t('scheduledStorageCleaning')
                : i18nService.t('coworkTempCleanNow')}
            </button>
          </div>
        </div>
      </SettingsRow>
      {showCleanConfirm && summary && retention && (
        <Modal
          onClose={() => {
            if (!cleaning) setShowCleanConfirm(false);
          }}
          onEscape={() => {
            if (!cleaning) setShowCleanConfirm(false);
          }}
          overlayClassName="fixed inset-0 z-[70] flex items-center justify-center bg-black/35 px-4"
          className="w-full max-w-[440px] rounded-2xl border border-border bg-background p-5 shadow-modal"
        >
          <h3 className="text-base font-semibold text-foreground">
            {i18nService.t('scheduledStorageCleanDialogTitle')}
          </h3>
          <p className={`mt-2 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
            {i18nService.t(
              isForever
                ? 'scheduledStorageCleanDialogForeverDesc'
                : 'scheduledStorageCleanDialogRetentionDesc',
            ).replace('{days}', String(manualRunDays))}
          </p>
          {(summary.prunableRunsCount > 0 || cleanableSessionsCount > 0 || cleanableSpaceBytes > 0) && (
            <ul className={`mt-3 list-disc space-y-1 pl-5 ${SETTINGS_DESCRIPTION_TEXT} text-foreground`}>
              {summary.prunableRunsCount > 0 && (
                <li>
                  {i18nService.t('scheduledStorageCleanDialogRunsItem')
                    .replace('{count}', String(summary.prunableRunsCount))
                    .replace('{days}', String(manualRunDays))}
                </li>
              )}
              {cleanableSessionsCount > 0 && (
                <li>
                  {i18nService.t('scheduledStorageCleanDialogSessionsItem')
                    .replace('{count}', String(cleanableSessionsCount))}
                </li>
              )}
              {cleanableSpaceBytes > 0 && (
                <li>
                  {i18nService.t('scheduledStorageCleanDialogSpaceItem')
                    .replace('{size}', formatSize(cleanableSpaceBytes) || '0 B')}
                </li>
              )}
            </ul>
          )}
          <p className={`mt-3 ${SETTINGS_META_TEXT} text-secondary`}>
            {i18nService.t('scheduledStorageCleanDialogProtectedNote')}
          </p>
          <div className="mt-5 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCleanConfirm(false)}
              disabled={cleaning}
              className={SETTINGS_ACTION_BUTTON_CLASS}
            >
              {i18nService.t('cancel')}
            </button>
            <button
              type="button"
              onClick={() => void handleClean()}
              disabled={cleaning}
              className={SETTINGS_PRIMARY_BUTTON_CLASS}
            >
              {cleaning
                ? i18nService.t('scheduledStorageCleaning')
                : i18nService.t('scheduledStorageCleanConfirm')}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
};

export default ScheduledTaskStorageRow;
