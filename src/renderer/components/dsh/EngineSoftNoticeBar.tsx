import {
  ArrowPathIcon,
  CheckCircleIcon,
  InformationCircleIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useState } from 'react';

import { DshProfileRecoveryState } from '../../../shared/dshEngine/pluginRecovery';
import { coworkService } from '../../services/cowork';
import { dshHostService } from '../../services/dshHost';
import { i18nService } from '../../services/i18n';
import { LogReporterAction, reportYdAnalyzer } from '../../services/logReporter';
import { resolveOpenClawRepairError } from '../../services/openclawRepair';
import type { OpenClawEngineStatus } from '../../types/cowork';
import {
  EngineSoftNoticeKind,
  resolveSoftNoticeModel,
} from './engineRecoveryViewModel';

export interface EngineSoftNoticeBarProps {
  suspended?: boolean;
}

/**
 * Unified L1 non-blocking status bar for degraded-but-chat-usable engine states
 * (IM channels unavailable, automatic base mode, stalled config apply, or
 * auto-restored configuration notice). Never blocks reading or chatting.
 */
export const EngineSoftNoticeBar: React.FC<EngineSoftNoticeBarProps> = ({
  suspended = false,
}) => {
  const [status, setStatus] = useState<OpenClawEngineStatus | null>(
    () => coworkService.getOpenClawEngineStatusSnapshot(),
  );
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [isRepairing, setIsRepairing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    coworkService.getOpenClawEngineStatus()
      .then((next) => { if (next) setStatus(next); })
      .catch(() => { /* keep snapshot */ });
    return coworkService.onOpenClawEngineStatus((next) => {
      setStatus(next);
    });
  }, []);

  const notice = resolveSoftNoticeModel(status);
  const noticeKey = notice?.key ?? null;

  useEffect(() => {
    setActionError(null);
    if (!noticeKey) {
      setDismissedKey(null);
    }
  }, [noticeKey]);

  useEffect(() => {
    if (!notice?.autoDismissMs || suspended || dismissedKey === notice.key) return;
    const timer = window.setTimeout(() => setDismissedKey(notice.key), notice.autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [notice?.autoDismissMs, notice?.key, suspended, dismissedKey]);

  if (suspended || !notice || dismissedKey === notice.key) return null;

  const handleAction = async () => {
    if (isRepairing) return;
    setIsRepairing(true);
    setActionError(null);
    try {
      const result = await coworkService.repairOpenClawGatewayState();
      void reportYdAnalyzer({
        action: LogReporterAction.AgentEngineMaintenanceAction,
        actionType: 'repair_gateway_state',
        result: result.success ? 'success' : 'failed',
        errorCode: result.success ? undefined : result.errorCode ?? 'unknown',
        source: 'engine_soft_notice_bar',
      });
      if (!result.success) {
        setActionError(resolveOpenClawRepairError(result));
      }
    } catch (error) {
      console.error('[EngineSoftNoticeBar] Failed to recover degraded component:', error);
      const message = error instanceof Error ? error.message.trim() : '';
      setActionError(message || i18nService.t('openClawRepairFailed'));
    } finally {
      setIsRepairing(false);
    }
  };

  const isSuccessToast = notice.autoDismissMs !== null;
  const Icon = isSuccessToast ? CheckCircleIcon : InformationCircleIcon;
  const showOpenDataDir = notice.kind === EngineSoftNoticeKind.ProfileRecovery
    && notice.profileState !== DshProfileRecoveryState.BaseBlocked
    && !isSuccessToast;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-12 z-[80] flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        className="non-draggable pointer-events-auto flex max-w-lg items-start gap-2.5 rounded-xl border border-border bg-surface/95 px-3.5 py-2.5 text-[13px] leading-5 text-foreground shadow-lg backdrop-blur-sm animate-fade-in-down"
      >
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          {notice.titleKey && (
            <p className="font-medium text-foreground">{i18nService.t(notice.titleKey)}</p>
          )}
          <p className={notice.titleKey ? 'mt-0.5 text-xs text-secondary' : 'text-xs text-foreground'}>
            {i18nService.t(notice.messageKey)}
          </p>
          {actionError && (
            <p className="mt-1 text-xs text-red-600 dark:text-red-400">{actionError}</p>
          )}
          {(notice.actionLabelKey || showOpenDataDir) && (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              {notice.actionLabelKey && (
                <button
                  type="button"
                  disabled={isRepairing}
                  onClick={() => { void handleAction(); }}
                  className="inline-flex h-6 items-center gap-1 rounded-lg bg-action px-2.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:opacity-60"
                >
                  {isRepairing && <ArrowPathIcon className="h-3 w-3 animate-spin" aria-hidden="true" />}
                  <span>
                    {i18nService.t(isRepairing ? 'dshDockRecoveringBtn' : notice.actionLabelKey)}
                  </span>
                </button>
              )}
              {showOpenDataDir && (
                <button
                  type="button"
                  onClick={() => { void dshHostService.openProfileDir(); }}
                  className="text-xs text-secondary transition-colors hover:text-foreground hover:underline"
                >
                  {i18nService.t('dshPluginsOpenDataDir')}
                </button>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => setDismissedKey(notice.key)}
          aria-label={i18nService.t('close')}
          className="shrink-0 rounded p-0.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
        >
          <XMarkIcon className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default EngineSoftNoticeBar;
