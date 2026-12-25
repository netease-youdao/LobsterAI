import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DocumentArrowDownIcon,
  ExclamationTriangleIcon,
  FolderOpenIcon,
  ShieldCheckIcon,
  WrenchScrewdriverIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { RecoveryAction } from '../../../shared/dshEngine/pluginRecovery';
import { FeedbackUiEvent } from '../../../shared/feedback/constants';
import {
  OpenClawEnginePhase,
  OpenClawLoopbackRepairOutcome,
} from '../../../shared/openclawEngine/constants';
import { coworkService } from '../../services/cowork';
import { dshHostService } from '../../services/dshHost';
import { i18nService } from '../../services/i18n';
import { LogReporterAction, reportYdAnalyzer } from '../../services/logReporter';
import {
  resolveOpenClawLoopbackRepairMessage,
  resolveOpenClawRepairError,
} from '../../services/openclawRepair';
import type { OpenClawEngineStatus } from '../../types/cowork';
import {
  EngineDockPhase,
  EngineDockTone,
  EngineDoctorCheckStatus,
  EngineRecoveryAction,
  LOBSTERAI_DOWNLOAD_URL,
  resolveBlockingDockModel,
  resolveDoctorChecks,
  resolveNetworkPollDelayMs,
  shouldPollNetworkRecovery,
} from './engineRecoveryViewModel';

export interface ComposerEngineDockProps {
  compact?: boolean;
  /** External status if the parent already subscribes; falls back to coworkService. */
  engineStatus?: OpenClawEngineStatus | null;
  /** Incremented when user tries to send while blocked, gently nudging focus to recovery. */
  nudgeTick?: number;
  /** True when the active session has a failed/unsent trailing message ready to resend. */
  hasUnsentMessage?: boolean;
  onResendLastMessage?: () => void;
}

const TONE_CLASSES: Record<EngineDockTone, string> = {
  [EngineDockTone.Amber]:
    'border-amber-400/45 bg-amber-50/75 text-foreground dark:border-amber-500/35 dark:bg-amber-950/25',
  [EngineDockTone.Red]:
    'border-red-400/40 bg-red-50/75 text-foreground dark:border-red-500/35 dark:bg-red-950/25',
  [EngineDockTone.Emerald]:
    'border-emerald-500/35 bg-emerald-50/75 text-foreground dark:border-emerald-500/30 dark:bg-emerald-950/25',
};

const ICON_TONE_CLASSES: Record<EngineDockTone, string> = {
  [EngineDockTone.Amber]: 'text-amber-600 dark:text-amber-400',
  [EngineDockTone.Red]: 'text-red-600 dark:text-red-400',
  [EngineDockTone.Emerald]: 'text-emerald-600 dark:text-emerald-400',
};

export const ComposerEngineDock: React.FC<ComposerEngineDockProps> = ({
  compact = false,
  engineStatus: externalStatus,
  nudgeTick = 0,
  hasUnsentMessage = false,
  onResendLastMessage,
}) => {
  const [internalStatus, setInternalStatus] = useState<OpenClawEngineStatus | null>(
    () => externalStatus ?? coworkService.getOpenClawEngineStatusSnapshot(),
  );
  const status = externalStatus !== undefined ? externalStatus : internalStatus;

  const [isRecovering, setIsRecovering] = useState(false);
  const [recoveryFailedCount, setRecoveryFailedCount] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [backupPath, setBackupPath] = useState<string | null>(null);
  const [exportedLogPath, setExportedLogPath] = useState<string | null>(null);
  const [isExportingLogs, setIsExportingLogs] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [copiedDiagnostic, setCopiedDiagnostic] = useState(false);
  const [justRecovered, setJustRecovered] = useState(false);
  const [isNudging, setIsNudging] = useState(false);
  const [isWindowVisible, setIsWindowVisible] = useState(
    () => (typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'),
  );

  const primaryButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasBlockedRef = useRef(false);
  const networkPollAttemptRef = useRef(0);

  useEffect(() => {
    if (externalStatus !== undefined) return;
    coworkService.getOpenClawEngineStatus()
      .then((next) => { if (next) setInternalStatus(next); })
      .catch(() => { /* keep snapshot */ });
    return coworkService.onOpenClawEngineStatus((next) => {
      setInternalStatus(next);
    });
  }, [externalStatus]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibility = () => {
      setIsWindowVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Track Error -> Running transitions to display the brief green recovery confirmation.
  useEffect(() => {
    if (status?.phase === OpenClawEnginePhase.Error) {
      wasBlockedRef.current = true;
      setJustRecovered(false);
      return;
    }
    if (status?.phase === OpenClawEnginePhase.Running) {
      setActionError(null);
      setRecoveryFailedCount(0);
      setDetailsExpanded(false);
      setExportedLogPath(null);
      networkPollAttemptRef.current = 0;
      if (wasBlockedRef.current) {
        wasBlockedRef.current = false;
        setJustRecovered(true);
      }
    }
  }, [status?.phase]);

  // Auto-dismiss green recovered banner (2s normally, 6s when a resend button is offered).
  useEffect(() => {
    if (!justRecovered) return;
    const durationMs = hasUnsentMessage && onResendLastMessage ? 6000 : 2000;
    const timer = window.setTimeout(() => setJustRecovered(false), durationMs);
    return () => window.clearTimeout(timer);
  }, [justRecovered, hasUnsentMessage, onResendLastMessage]);

  // Gently nudge focus to the recovery button when user tries to submit while blocked.
  useEffect(() => {
    if (nudgeTick <= 0 || status?.phase !== OpenClawEnginePhase.Error) return;
    setIsNudging(true);
    primaryButtonRef.current?.focus();
    const timer = window.setTimeout(() => setIsNudging(false), 350);
    return () => window.clearTimeout(timer);
  }, [nudgeTick, status?.phase]);

  // Lazily discover automatic backup directory when user opens Details.
  useEffect(() => {
    if (!detailsExpanded || backupPath) return;
    void dshHostService.pluginRecovery(RecoveryAction.Status)
      .then((res) => {
        if (res?.backupPath) setBackupPath(res.backupPath);
      })
      .catch(() => { /* optional backup discovery */ });
  }, [detailsExpanded, backupPath]);

  // Background silent backoff polling for Windows ENOBUFS so the dock closes automatically once sockets free up.
  useEffect(() => {
    if (!shouldPollNetworkRecovery(status, isWindowVisible, isRecovering)) return;
    const delayMs = resolveNetworkPollDelayMs(networkPollAttemptRef.current);
    const timer = window.setTimeout(() => {
      networkPollAttemptRef.current += 1;
      void coworkService.restartOpenClawGateway().catch(() => {
        /* keep waiting on next backoff slot */
      });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [status, isWindowVisible, isRecovering]);

  const handleExportDiagnostics = useCallback(async () => {
    if (isExportingLogs) return;
    setIsExportingLogs(true);
    try {
      const result = await window.electron.log.exportZip();
      if (result?.success && result.path) {
        setExportedLogPath(result.path);
      }
    } catch (error) {
      console.error('[ComposerEngineDock] Failed to export diagnostic logs:', error);
    } finally {
      setIsExportingLogs(false);
    }
  }, [isExportingLogs]);

  const handleAction = useCallback(async (action: EngineRecoveryAction) => {
    if (action === EngineRecoveryAction.ExportDiagnostics) {
      await handleExportDiagnostics();
      return;
    }
    if (action === EngineRecoveryAction.DownloadInstaller) {
      void window.electron.shell.openExternal(LOBSTERAI_DOWNLOAD_URL);
      return;
    }
    if (isRecovering) return;

    setIsRecovering(true);
    setActionError(null);
    setExportedLogPath(null);
    try {
      if (action === EngineRecoveryAction.AllowLoopback) {
        const result = await coworkService.repairOpenClawLoopbackFirewall();
        const repaired = result.outcome === OpenClawLoopbackRepairOutcome.Repaired;
        void reportYdAnalyzer({
          action: LogReporterAction.AgentEngineMaintenanceAction,
          actionType: 'allow_loopback_firewall',
          result: repaired ? 'success' : 'failed',
          errorCode: repaired ? undefined : result.outcome,
          source: 'composer_engine_dock',
        });
        if (!repaired) {
          setRecoveryFailedCount(count => count + 1);
          setActionError(resolveOpenClawLoopbackRepairMessage(result) ?? i18nService.t('coworkOpenClawAllowLoopbackFailed'));
        }
        return;
      }

      if (action === EngineRecoveryAction.RecheckNetwork || action === EngineRecoveryAction.Retry) {
        await coworkService.restartOpenClawGateway();
        const latest = await coworkService.getOpenClawEngineStatus();
        if (latest?.phase === OpenClawEnginePhase.Error) {
          setRecoveryFailedCount(count => count + 1);
          setActionError(resolveOpenClawRepairError({ success: false, status: latest }));
        }
        return;
      }

      const result = await coworkService.repairOpenClawGatewayState();
      void reportYdAnalyzer({
        action: LogReporterAction.AgentEngineMaintenanceAction,
        actionType: 'repair_gateway_state',
        result: result.success ? 'success' : 'failed',
        errorCode: result.success ? undefined : result.errorCode ?? 'unknown',
        source: 'composer_engine_dock',
      });
      if (result.backupPath) setBackupPath(result.backupPath);
      if (!result.success) {
        setRecoveryFailedCount(count => count + 1);
        setActionError(resolveOpenClawRepairError(result));
      }
    } catch (error) {
      console.error('[ComposerEngineDock] Recovery action failed:', error);
      setRecoveryFailedCount(count => count + 1);
      const message = error instanceof Error ? error.message.trim() : '';
      setActionError(message || i18nService.t('openClawRepairFailed'));
    } finally {
      setIsRecovering(false);
    }
  }, [handleExportDiagnostics, isRecovering]);

  const model = resolveBlockingDockModel({
    status,
    isRecovering,
    recoveryFailedCount,
    actionError,
    justRecovered,
    hasUnsentMessage: hasUnsentMessage && Boolean(onResendLastMessage),
  });

  if (model.phase === EngineDockPhase.Hidden) return null;

  const handleCopyDiagnostics = () => {
    const lines = [
      `code: ${model.diagnosticCode}`,
      status?.version ? `runtime: ${status.version}` : null,
      model.actionError ? `lastError: ${model.actionError}` : null,
      model.safeRawDetail ? `detail: ${model.safeRawDetail}` : null,
    ].filter(Boolean).join('\n');
    void navigator.clipboard?.writeText(lines).then(() => {
      setCopiedDiagnostic(true);
      window.setTimeout(() => setCopiedDiagnostic(false), 1800);
    }).catch(() => { /* clipboard unavailable */ });
  };

  const renderPrimaryIcon = () => {
    if (model.phase === EngineDockPhase.Recovering || isExportingLogs) {
      return <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />;
    }
    switch (model.primaryAction) {
      case EngineRecoveryAction.AllowLoopback:
        return <ShieldCheckIcon className="h-3.5 w-3.5" aria-hidden="true" />;
      case EngineRecoveryAction.DownloadInstaller:
        return <ArrowDownTrayIcon className="h-3.5 w-3.5" aria-hidden="true" />;
      case EngineRecoveryAction.ExportDiagnostics:
        return <DocumentArrowDownIcon className="h-3.5 w-3.5" aria-hidden="true" />;
      case EngineRecoveryAction.RecheckNetwork:
      case EngineRecoveryAction.Retry:
        return <ArrowPathIcon className="h-3.5 w-3.5" aria-hidden="true" />;
      default:
        return <WrenchScrewdriverIcon className="h-3.5 w-3.5" aria-hidden="true" />;
    }
  };

  const isRecovered = model.phase === EngineDockPhase.Recovered;
  const isBusy = model.phase === EngineDockPhase.Recovering;

  return (
    <div
      role={isRecovered ? 'status' : 'alert'}
      aria-live={isRecovered ? 'polite' : 'assertive'}
      className={`${compact ? 'mx-3' : 'mx-5'} relative z-10 -mb-px rounded-t-2xl rounded-b-none border border-b-0 px-3.5 py-2.5 text-xs transition-all ${
        TONE_CLASSES[model.tone]
      } ${isNudging ? 'ring-2 ring-amber-500/50' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isRecovered ? (
            <CheckCircleIcon className={`h-4 w-4 shrink-0 ${ICON_TONE_CLASSES[model.tone]}`} aria-hidden="true" />
          ) : isBusy ? (
            <ArrowPathIcon className={`h-4 w-4 shrink-0 animate-spin ${ICON_TONE_CLASSES[model.tone]}`} aria-hidden="true" />
          ) : (
            <ExclamationTriangleIcon className={`h-4 w-4 shrink-0 ${ICON_TONE_CLASSES[model.tone]}`} aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1 font-medium leading-5 text-foreground">
            {i18nService.t(model.headlineKey)}
          </span>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {isRecovered ? (
            model.showResendAction && onResendLastMessage && (
              <button
                type="button"
                onClick={() => {
                  setJustRecovered(false);
                  onResendLastMessage();
                }}
                className="inline-flex h-7 items-center justify-center gap-1 rounded-lg bg-action px-2.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover active:scale-[0.98]"
              >
                {i18nService.t(model.primaryLabelKey)}
              </button>
            )
          ) : (
            <>
              {!isBusy && (
                <button
                  type="button"
                  aria-expanded={detailsExpanded}
                  onClick={() => setDetailsExpanded(prev => !prev)}
                  className="inline-flex h-7 items-center gap-0.5 rounded-lg px-2 text-xs text-secondary transition-colors hover:bg-surface/80 hover:text-foreground"
                >
                  <span>{i18nService.t(detailsExpanded ? 'dshDockHideDetails' : 'dshDockShowDetails')}</span>
                  {detailsExpanded
                    ? <ChevronUpIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    : <ChevronDownIcon className="h-3.5 w-3.5" aria-hidden="true" />}
                </button>
              )}
              {!isBusy && model.secondaryRetryAction && (
                <button
                  type="button"
                  onClick={() => { void handleAction(model.secondaryRetryAction!); }}
                  className="inline-flex h-7 items-center justify-center gap-1 rounded-lg border border-border bg-surface/90 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-raised active:scale-[0.98]"
                >
                  {i18nService.t(
                    model.secondaryRetryAction === EngineRecoveryAction.RecheckNetwork
                      ? 'coworkOpenClawLoopbackRecheck'
                      : 'retry',
                  )}
                </button>
              )}
              <button
                ref={primaryButtonRef}
                type="button"
                disabled={isBusy || isExportingLogs}
                onClick={() => { void handleAction(model.primaryAction); }}
                className="inline-flex h-7 items-center justify-center gap-1.5 rounded-lg bg-action px-3 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:cursor-not-allowed disabled:opacity-60 active:scale-[0.98]"
              >
                {renderPrimaryIcon()}
                <span>
                  {isExportingLogs
                    ? i18nService.t('dshDockExportingDiagnostics')
                    : i18nService.t(model.primaryLabelKey)}
                </span>
              </button>
            </>
          )}
        </div>
      </div>

      {!isRecovered && !isBusy && model.actionError && (
        <p className="mt-1.5 whitespace-pre-wrap break-words text-[11px] leading-4 text-red-600 dark:text-red-400">
          {model.actionError}
        </p>
      )}

      {exportedLogPath && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-surface/80 px-2.5 py-1.5 text-[11px]">
          <span className="min-w-0 flex-1 truncate text-secondary" title={exportedLogPath}>
            {i18nService.t('dshDockDiagnosticsExported')}: <span className="font-mono text-foreground">{exportedLogPath}</span>
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => { void window.electron.shell.showItemInFolder(exportedLogPath); }}
              className="font-medium text-foreground hover:underline"
            >
              {i18nService.t('showInFolder')}
            </button>
            <button
              type="button"
              onClick={() => { window.dispatchEvent(new CustomEvent(FeedbackUiEvent.Open)); }}
              className="font-medium text-primary hover:underline"
            >
              {i18nService.t('dshDockSendFeedback')}
            </button>
          </div>
        </div>
      )}

      {!isRecovered && !isBusy && detailsExpanded && (
        <div className="mt-2 space-y-2 border-t border-border/60 pt-2 text-[11px] text-secondary">
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {resolveDoctorChecks(status).map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-1.5 rounded-md bg-surface/65 px-2 py-1"
              >
                {item.status === EngineDoctorCheckStatus.Ok ? (
                  <CheckCircleIcon className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                ) : item.status === EngineDoctorCheckStatus.Error ? (
                  <XCircleIcon className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
                ) : item.status === EngineDoctorCheckStatus.Warning ? (
                  <ExclamationTriangleIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                ) : (
                  <ArrowPathIcon className="h-3.5 w-3.5 shrink-0 animate-spin text-secondary" aria-hidden="true" />
                )}
                <span className="min-w-0 truncate text-foreground">{i18nService.t(item.titleKey)}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono">
            <span>{i18nService.t('dshDockDiagnosticCodeLabel')}: {model.diagnosticCode}</span>
            {status?.version && <span>v{status.version}</span>}
          </div>
          {model.safeRawDetail && (
            <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-surface/70 p-2 font-mono text-[11px] leading-4 text-secondary">
              {model.safeRawDetail}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 pt-0.5">
            <button
              type="button"
              onClick={handleCopyDiagnostics}
              className="text-secondary transition-colors hover:text-foreground hover:underline"
            >
              {i18nService.t(copiedDiagnostic ? 'copied' : 'dshDockCopyDiagnostics')}
            </button>
            <button
              type="button"
              onClick={() => { void handleExportDiagnostics(); }}
              disabled={isExportingLogs}
              className="text-secondary transition-colors hover:text-foreground hover:underline disabled:opacity-50"
            >
              {i18nService.t('dshDockExportDiagnostics')}
            </button>
            <button
              type="button"
              onClick={() => { void dshHostService.openProfileDir(); }}
              className="inline-flex items-center gap-1 text-secondary transition-colors hover:text-foreground hover:underline"
            >
              <FolderOpenIcon className="h-3 w-3" aria-hidden="true" />
              <span>{i18nService.t('dshDockOpenDataDir')}</span>
            </button>
            {backupPath && (
              <button
                type="button"
                onClick={() => { void window.electron.shell.showItemInFolder(backupPath); }}
                className="text-secondary transition-colors hover:text-foreground hover:underline"
              >
                {i18nService.t('dshDoctorViewBackups')}
              </button>
            )}
            <button
              type="button"
              onClick={() => { window.dispatchEvent(new CustomEvent(FeedbackUiEvent.Open)); }}
              className="text-secondary transition-colors hover:text-foreground hover:underline"
            >
              {i18nService.t('dshDockSendFeedback')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default ComposerEngineDock;
