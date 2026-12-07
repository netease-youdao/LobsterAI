import './approvalDock.css';

import {
  ChevronDownIcon,
  ChevronUpIcon,
  ExclamationTriangleIcon,
  FolderIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';

import { CommandDangerLevel } from '../../../../common/commandDanger';
import { DshApprovalPermissionAction } from '../../../../shared/dshEngine/hostConstants';
import { i18nService } from '../../../services/i18n';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../../types/cowork';
import MessageCopiedIcon from '../../icons/MessageCopiedIcon';
import MessageCopyIcon from '../../icons/MessageCopyIcon';
import {
  buildPermissionModalPresentation,
  splitCommandHighlight,
} from '../permissionModalPresentation';
import {
  allowsOnlyPersistentDecision,
  ApprovalCardVariant,
  resolveApprovalDecisionLock,
} from './approvalDockModel';
import { readInteractionDraft, saveInteractionDraft } from './interactionDraft';

export interface ApprovalCardProps {
  permission: CoworkPermissionRequest;
  variant: ApprovalCardVariant;
  queueCount?: number;
  onRespond: (result: CoworkPermissionResult) => void | boolean | Promise<boolean>;
  onMinimize?: () => void;
  defaultCollapsed?: boolean;
}

interface ApprovalDockDraft {
  collapsed?: boolean;
}

const COPY_FEEDBACK_MS = 1600;
const COLLAPSED_COMMAND_LINE_LIMIT = 6;
const COLLAPSED_COMMAND_CHAR_LIMIT = 360;

export const ApprovalCard: React.FC<ApprovalCardProps> = ({
  permission,
  variant,
  queueCount = 1,
  onRespond,
  onMinimize,
  defaultCollapsed,
}) => {
  const t = (key: string) => i18nService.t(key);
  const titleId = useId();
  const isDock = variant === ApprovalCardVariant.Dock;
  const toolInput = useMemo(() => permission.toolInput ?? {}, [permission.toolInput]);
  const storageKey = `approval-dock:${permission.sessionId}:${permission.requestId}`;

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (!isDock) return false;
    if (typeof defaultCollapsed === 'boolean') return defaultCollapsed;
    return Boolean(readInteractionDraft<ApprovalDockDraft>(storageKey)?.collapsed);
  });
  const [commandExpanded, setCommandExpanded] = useState(false);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  const compositionEndedRef = useRef(false);

  const presentation = useMemo(
    () => buildPermissionModalPresentation(
      permission.toolName,
      toolInput as Record<string, unknown>,
      (key) => i18nService.t(key),
    ),
    [permission.toolName, toolInput],
  );

  const initialLock = resolveApprovalDecisionLock(permission, false, t);
  const expiresAt = initialLock.expiresAt;
  const [deadlineReached, setDeadlineReached] = useState(
    () => Boolean(expiresAt && Date.parse(expiresAt) <= Date.now()),
  );

  useEffect(() => {
    if (!expiresAt) {
      setDeadlineReached(false);
      return undefined;
    }
    const remaining = Date.parse(expiresAt) - Date.now();
    setDeadlineReached(remaining <= 0);
    if (remaining <= 0 || !Number.isFinite(remaining)) return undefined;
    const timer = window.setTimeout(
      () => setDeadlineReached(true),
      Math.min(remaining, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt, permission.requestId]);

  useEffect(() => {
    setCommandExpanded(false);
    setShowTechnicalDetails(false);
    setCopied(false);
  }, [permission.requestId]);

  useEffect(() => {
    if (!isDock) return;
    saveInteractionDraft(storageKey, { collapsed });
  }, [collapsed, isDock, storageKey]);

  useEffect(() => () => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
  }, []);

  const { decisionDisabled, phaseMessage } = resolveApprovalDecisionLock(
    permission,
    deadlineReached,
    t,
  );
  const allowsOnlyPersistent = allowsOnlyPersistentDecision(toolInput);
  const isDestructive = presentation.dangerLevel === CommandDangerLevel.Destructive;
  const isCaution = presentation.dangerLevel === CommandDangerLevel.Caution;

  const commandLines = useMemo(
    () => (presentation.command ? presentation.command.split(/\r?\n/) : []),
    [presentation.command],
  );
  const isMultiLineCommand = commandLines.length > 1;
  const canExpandCommand = commandLines.length > COLLAPSED_COMMAND_LINE_LIMIT
    || presentation.command.length > COLLAPSED_COMMAND_CHAR_LIMIT;
  const singleLineHighlight = useMemo(
    () => (!isMultiLineCommand && presentation.command && presentation.triggeredSnippet
      ? splitCommandHighlight(presentation.command, presentation.triggeredSnippet)
      : null),
    [isMultiLineCommand, presentation.command, presentation.triggeredSnippet],
  );
  const hasInlineHighlight = Boolean(
    (isMultiLineCommand && presentation.triggeredLineNumber > 0)
    || singleLineHighlight,
  );
  const showFallbackTriggeredSnippet = Boolean(
    presentation.triggeredSnippet
    && !hasInlineHighlight
    && (presentation.isEmbeddedInScript || isMultiLineCommand),
  );

  const approveButtonLabel = t(
    allowsOnlyPersistent ? 'coworkApproveAlways' : 'coworkApprovalAllowOnce',
  );
  const showAllowForSession = presentation.canAllowForSession && !allowsOnlyPersistent;

  const handleApproveOnce = () => {
    if (decisionDisabled) return;
    onRespond({
      behavior: 'allow',
      updatedInput: toolInput && typeof toolInput === 'object' ? toolInput : {},
    });
  };

  const handleAllowForSession = () => {
    if (decisionDisabled) return;
    onRespond({
      behavior: 'allow',
      updatedInput: toolInput && typeof toolInput === 'object' ? toolInput : {},
      updatedPermissions: [
        {
          type: DshApprovalPermissionAction.AllowSession,
          scope: presentation.approvalScopeKey,
        },
      ],
    });
  };

  const handleDeny = () => {
    if (decisionDisabled) return;
    onRespond({
      behavior: 'deny',
      message: 'Permission denied',
    });
  };

  const handleCopyCommand = () => {
    if (!presentation.command || typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(presentation.command).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
    }).catch(() => undefined);
  };

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
      return;
    }
    if (
      event.repeat
      || composingRef.current
      || compositionEndedRef.current
      || event.nativeEvent.isComposing
      || event.keyCode === 229
    ) {
      return;
    }

    if (event.key === 'Escape') {
      if (isDock && !collapsed) {
        event.preventDefault();
        event.stopPropagation();
        setCollapsed(true);
      } else if (!isDock && onMinimize) {
        event.preventDefault();
        event.stopPropagation();
        onMinimize();
      }
      return;
    }

    // Align with DSH & Claude Code: Enter in the body grants minimum scope
    // (`allow once`) for non-destructive approvals, and never auto-approves
    // destructive commands or triggers persistent session grants.
    if (event.key === 'Enter' && !isDestructive && !decisionDisabled) {
      if (target?.closest('button, a[href], [role="button"]')) return;
      event.preventDefault();
      event.stopPropagation();
      handleApproveOnce();
    }
  };

  const cardBorderClass = isDestructive
    ? 'border border-red-500/35 dark:border-red-500/45'
    : isCaution
      ? 'border border-amber-500/35 dark:border-amber-500/40'
      : 'border border-border';

  const headerTintClass = isDestructive
    ? 'bg-red-500/[0.07] dark:bg-red-500/[0.14] border-b border-red-500/15 dark:border-red-500/25'
    : isCaution
      ? 'bg-amber-500/[0.08] dark:bg-amber-500/[0.14] border-b border-amber-500/15 dark:border-amber-500/25'
      : 'bg-surface-raised/60 border-b border-border/70';

  const statusDotClass = isDestructive
    ? 'bg-red-500'
    : isCaution
      ? 'bg-amber-500'
      : 'bg-primary';

  const riskBadgeText = isDestructive
    ? t('coworkApprovalBadgeDestructive')
    : isCaution
      ? t('coworkApprovalBadgeCaution')
      : '';

  const riskBadgeClass = isDestructive
    ? 'bg-red-500/15 text-red-700 dark:bg-red-500/25 dark:text-red-300'
    : 'bg-amber-500/15 text-amber-800 dark:bg-amber-500/25 dark:text-amber-300';

  const riskNoticeClass = isDestructive
    ? 'text-red-700 dark:text-red-300'
    : isCaution
      ? 'text-amber-800 dark:text-amber-200/90'
      : 'text-secondary';

  const highlightMarkClass = isDestructive
    ? 'rounded bg-red-500/15 px-1 py-0.5 text-red-700 ring-1 ring-red-500/25 dark:bg-red-500/25 dark:text-red-200 dark:ring-red-400/30'
    : 'rounded bg-amber-500/15 px-1 py-0.5 text-amber-900 ring-1 ring-amber-500/25 dark:bg-amber-500/25 dark:text-amber-200 dark:ring-amber-400/30';

  const queueBadgeLabel = queueCount > 1
    ? t('coworkApprovalDockQueue').replace('{count}', String(queueCount))
    : '';

  if (isDock && collapsed) {
    return (
      <section
        className={`cowork-approval-dock cowork-approval-card ${cardBorderClass} p-1`}
        aria-label={t('coworkApprovalDockWaiting')}
      >
        <button
          type="button"
          className="cowork-approval-collapsed"
          aria-expanded={false}
          title={t('coworkApprovalDockExpand')}
          onClick={() => setCollapsed(false)}
        >
          <span className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`} aria-hidden="true" />
          {riskBadgeText && (
            <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${riskBadgeClass}`}>
              {riskBadgeText}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {presentation.title}
          </span>
          {queueBadgeLabel && (
            <span className="shrink-0 text-xs text-secondary">{queueBadgeLabel}</span>
          )}
          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-secondary">
            {t('coworkPermissionRestore')}
            <ChevronUpIcon className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        </button>
      </section>
    );
  }

  return (
    <section
      role={isDock ? 'region' : undefined}
      aria-labelledby={titleId}
      aria-busy={decisionDisabled || undefined}
      tabIndex={-1}
      onKeyDown={handleCardKeyDown}
      onKeyUpCapture={() => { compositionEndedRef.current = false; }}
      onCompositionStartCapture={() => { composingRef.current = true; }}
      onCompositionEndCapture={() => {
        composingRef.current = false;
        compositionEndedRef.current = true;
      }}
      className={`${isDock ? 'cowork-approval-dock ' : ''}cowork-approval-card ${
        isDock ? '' : 'is-modal w-full max-w-xl mx-4 shadow-modal '
      }${cardBorderClass}`}
    >
      {/* Top Semantic Header Strip */}
      <div className={`flex items-center gap-2.5 px-4 py-2.5 ${headerTintClass}`}>
        {isDestructive || isCaution ? (
          <ExclamationTriangleIcon
            className={`h-4 w-4 shrink-0 ${
              isDestructive
                ? 'text-red-600 dark:text-red-400'
                : 'text-amber-600 dark:text-amber-400'
            }`}
            aria-hidden="true"
          />
        ) : (
          <ShieldCheckIcon className="h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
        )}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          {riskBadgeText && (
            <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium leading-none ${riskBadgeClass}`}>
              {riskBadgeText}
            </span>
          )}
          <h2 id={titleId} className="min-w-0 truncate text-sm font-semibold text-foreground">
            {presentation.title}
          </h2>
        </div>
        {queueBadgeLabel && (
          <span className="shrink-0 rounded-full bg-surface/80 px-2 py-0.5 text-[11px] font-medium text-secondary">
            {queueBadgeLabel}
          </span>
        )}
        {isDock ? (
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-label={t('coworkApprovalDockCollapse')}
            title={t('coworkApprovalDockCollapse')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface/80 hover:text-foreground"
          >
            <ChevronDownIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : onMinimize ? (
          <button
            type="button"
            onClick={onMinimize}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-secondary transition-colors hover:bg-surface/80 hover:text-foreground"
          >
            {t('coworkPermissionMinimize')}
          </button>
        ) : null}
      </div>

      {/* Pure Inspection Body — never mixes permission-mode switches here */}
      <div className="cowork-approval-body px-4 py-3 space-y-2.5">
        {presentation.riskNotice && (
          <p className={`text-xs leading-relaxed ${riskNoticeClass}`}>
            {presentation.riskNotice}
          </p>
        )}

        {(presentation.modelNote || presentation.targetValue) && (
          <div className="rounded-xl border border-border/60 bg-surface-raised/50 px-3 py-2 space-y-1.5">
            {presentation.modelNote && (
              <div>
                {presentation.modelNoteLabel && (
                  <div className="text-[11px] font-medium text-secondary">
                    {presentation.modelNoteLabel}
                  </div>
                )}
                <div className="mt-0.5 text-[13px] leading-relaxed text-foreground whitespace-pre-wrap break-words">
                  {presentation.modelNote}
                </div>
              </div>
            )}
            {presentation.targetValue && (
              <div className="flex items-start gap-2 pt-0.5">
                <FolderIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-secondary" aria-hidden="true" />
                <div className="min-w-0 flex-1 text-xs">
                  <span className="font-medium text-secondary">
                    {presentation.targetLabel}
                    {' · '}
                  </span>
                  <code className="font-mono text-foreground break-all">
                    {presentation.targetValue}
                  </code>
                </div>
              </div>
            )}
          </div>
        )}

        {presentation.command && (
          <div className="overflow-hidden rounded-xl border border-border/70 bg-surface-raised/65">
            <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-surface-raised/40 px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-[11px] font-medium text-secondary">
                  {t('coworkApprovalCommandLabel')}
                </span>
                {isMultiLineCommand && presentation.triggeredLineNumber > 0 && (
                  <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium leading-none ${riskBadgeClass}`}>
                    {t('coworkApprovalTriggeredLineBadge').replace(
                      '{line}',
                      String(presentation.triggeredLineNumber),
                    )}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {canExpandCommand && (
                  <button
                    type="button"
                    onClick={() => setCommandExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-0.5 text-[11px] text-secondary transition-colors hover:text-foreground"
                  >
                    <span>
                      {commandExpanded
                        ? t('coworkApprovalCommandCollapse')
                        : t('coworkApprovalCommandExpand').replace(
                            '{lines}',
                            String(commandLines.length),
                          )}
                    </span>
                    {commandExpanded
                      ? <ChevronUpIcon className="h-3 w-3" aria-hidden="true" />
                      : <ChevronDownIcon className="h-3 w-3" aria-hidden="true" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopyCommand}
                  aria-label={copied ? t('coworkApprovalCopied') : t('coworkApprovalCopyCommand')}
                  title={copied ? t('coworkApprovalCopied') : t('coworkApprovalCopyCommand')}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-secondary transition-colors hover:bg-surface hover:text-foreground"
                >
                  {copied
                    ? <MessageCopiedIcon className="h-3.5 w-3.5 text-success" />
                    : <MessageCopyIcon className="h-3.5 w-3.5" />}
                  <span>{copied ? t('coworkApprovalCopied') : t('coworkApprovalCopyCommand')}</span>
                </button>
              </div>
            </div>
            <div
              className={`overflow-y-auto ${
                commandExpanded ? 'max-h-[38vh]' : 'max-h-36'
              }`}
            >
              {isMultiLineCommand ? (
                <div className="py-2 font-mono text-xs leading-relaxed">
                  {commandLines.map((line, index) => {
                    const lineNum = index + 1;
                    const isTriggeredLine = presentation.triggeredLineNumber > 0
                      && lineNum === presentation.triggeredLineNumber;
                    const highlightClass = isTriggeredLine
                      ? isDestructive
                        ? 'bg-red-500/12 text-red-700 dark:bg-red-500/20 dark:text-red-200'
                        : 'bg-amber-500/15 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                      : 'text-foreground';
                    return (
                      <div
                        key={`${lineNum}-${line.slice(0, 16)}`}
                        className={`flex gap-3 px-3 py-0.5 ${highlightClass}`}
                      >
                        <span className="w-6 shrink-0 select-none text-right text-[11px] opacity-55">
                          {lineNum}
                        </span>
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                          {line || ' '}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="px-3 py-2.5">
                  <code className="block font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-words">
                    {singleLineHighlight ? (
                      <>
                        {singleLineHighlight.before}
                        <mark className={highlightMarkClass}>{singleLineHighlight.match}</mark>
                        {singleLineHighlight.after}
                      </>
                    ) : (
                      presentation.command
                    )}
                  </code>
                </div>
              )}
            </div>
          </div>
        )}

        {showFallbackTriggeredSnippet && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs ${
              isDestructive
                ? 'border-red-500/25 bg-red-500/[0.06] text-red-700 dark:text-red-200'
                : 'border-amber-500/25 bg-amber-500/[0.06] text-amber-800 dark:text-amber-200'
            }`}
          >
            <div className="text-[11px] font-medium opacity-85">
              {presentation.triggeredLineNumber > 0 && isMultiLineCommand
                ? t('coworkApprovalTriggeredLineLabel').replace(
                    '{line}',
                    String(presentation.triggeredLineNumber),
                  )
                : t('coworkApprovalTriggeredSnippetLabel')}
            </div>
            <code className="mt-0.5 block font-mono break-words">
              {presentation.triggeredSnippet}
            </code>
          </div>
        )}

        {presentation.technicalDetails && (
          <div>
            <button
              type="button"
              onClick={() => setShowTechnicalDetails((prev) => !prev)}
              className="inline-flex items-center gap-1 text-xs text-secondary transition-colors hover:text-foreground"
            >
              {showTechnicalDetails
                ? t('coworkApprovalHideDetails')
                : t('coworkApprovalShowDetails')}
              {showTechnicalDetails
                ? <ChevronUpIcon className="h-3.5 w-3.5" aria-hidden="true" />
                : <ChevronDownIcon className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
            {showTechnicalDetails && (
              <div className="mt-1.5 max-h-40 overflow-y-auto rounded-xl border border-border/60 bg-surface-raised/50 px-3 py-2">
                <code className="block font-mono text-xs text-secondary whitespace-pre-wrap break-words">
                  {presentation.technicalDetails}
                </code>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Decision Footer — strictly decisions for this request */}
      <div className="cowork-approval-footer border-t border-border/70 px-4 py-2.5">
        {phaseMessage && (
          <p role="status" aria-live="polite" className="min-w-0 text-xs text-secondary">
            {phaseMessage}
          </p>
        )}
        <div className="cowork-approval-actions">
          <button
            type="button"
            disabled={decisionDisabled}
            onClick={handleDeny}
            className="rounded-lg border border-border bg-surface px-3.5 py-1.5 text-[13px] font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('coworkDeny')}
          </button>
          {showAllowForSession && (
            <button
              type="button"
              disabled={decisionDisabled}
              onClick={handleAllowForSession}
              title={presentation.allowSessionHint}
              className="rounded-lg border border-border bg-surface-raised/60 px-3 py-1.5 text-[13px] font-medium text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
            >
              {presentation.allowSessionLabel}
            </button>
          )}
          <button
            type="button"
            disabled={decisionDisabled}
            onClick={handleApproveOnce}
            className={`rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              isDestructive
                ? 'bg-red-600 text-white hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-500'
                : 'bg-action text-action-foreground hover:bg-action-hover'
            }`}
          >
            {approveButtonLabel}
          </button>
        </div>
      </div>
    </section>
  );
};

export default ApprovalCard;
