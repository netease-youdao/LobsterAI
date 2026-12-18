import { ChevronDownIcon, ChevronUpIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useRef, useState } from 'react';

import { PlanReviewProtocol } from '../../../../shared/cowork/constants';
import { coworkService } from '../../../services/cowork';
import { i18nService } from '../../../services/i18n';
import type { CoworkPermissionResult } from '../../../types/cowork';
import PlanModeIcon from '../../icons/PlanModeIcon';
import ProposedPlanBlock from '../ProposedPlanBlock';
import { readInteractionDraft, saveInteractionDraft } from './interactionDraft';
import type { DockQuestion, DockRequest } from './questionDockModel';

const noopImageClick = () => undefined;

interface PlanReviewCardProps {
  request: DockRequest;
  question: DockQuestion;
  queueCount?: number;
  onRespond?: (result: CoworkPermissionResult) => Promise<boolean | void> | boolean | void;
  onMinimize?: () => void;
  hidden?: boolean;
}

export default function PlanReviewCard({
  request,
  question,
  queueCount = 1,
  onRespond,
  onMinimize,
  hidden = false,
}: PlanReviewCardProps) {
  const storageKey = `plan-review:${request.key}`;
  const [feedback, setFeedback] = useState(() => {
    const draft = readInteractionDraft<{ feedback: string }>(storageKey);
    return typeof draft?.feedback === 'string' ? draft.feedback : '';
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const inFlight = useRef(false);

  if (hidden) return null;

  const approveLabel = question.intent?.approve || PlanReviewProtocol.ApproveLabel;
  const keepPlanningOption = question.options.find((opt) => opt.label !== approveLabel);
  const keepPlanningLabel = keepPlanningOption?.label || PlanReviewProtocol.KeepPlanningLabel;

  const send = async (result: CoworkPermissionResult) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const respond = onRespond ?? ((payload: CoworkPermissionResult) => coworkService.respondToPermission(request.requestId, payload));
      const ok = await respond(result) !== false;
      if (ok) saveInteractionDraft(storageKey, null);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const handleApprove = () => {
    // Strictly omit `custom` so DSH `dsh-plan-mode` treats this as approval rather than revision feedback.
    void send({
      behavior: 'allow',
      updatedInput: {
        answers: [{ id: question.id, selected: [approveLabel] }],
      },
    });
  };

  const handleRequestRevision = () => {
    const trimmed = feedback.trim();
    void send({
      behavior: 'allow',
      updatedInput: {
        answers: [{
          id: question.id,
          selected: [keepPlanningLabel],
          ...(trimmed ? { custom: trimmed } : {}),
        }],
      },
    });
  };

  const handleDismiss = () => {
    void send({
      behavior: 'deny',
      message: 'User dismissed plan review.',
    });
  };

  if (collapsed) {
    return (
      <section className="cowork-question-dock is-collapsed" aria-label={i18nService.t('coworkPlanReviewTitle')}>
        <button
          type="button"
          className="cowork-question-expand"
          aria-expanded={false}
          onClick={() => setCollapsed(false)}
        >
          <strong>{i18nService.t('coworkPlanReviewTitle')}</strong>
          <ChevronUpIcon aria-hidden="true" />
        </button>
      </section>
    );
  }

  return (
    <section
      className="cowork-question-dock"
      data-plan-review="true"
      aria-label={i18nService.t('coworkPlanReviewTitle')}
      aria-busy={busy}
    >
      <header>
        <h2 className="flex items-center gap-2">
          <PlanModeIcon className="h-4 w-4 shrink-0 text-primary" />
          <span>{i18nService.t('coworkPlanReviewTitle')}</span>
        </h2>
        <nav className="flex items-center gap-1">
          {queueCount > 1 && (
            <span className="text-xs text-muted">
              {i18nService.t('coworkQuestionDockQueue').replace('{count}', String(queueCount))}
            </span>
          )}
          <button
            type="button"
            className="cowork-question-collapse"
            disabled={busy}
            aria-expanded={true}
            aria-label={i18nService.t('coworkQuestionDockCollapse')}
            onClick={() => {
              setCollapsed(true);
              onMinimize?.();
            }}
          >
            <ChevronDownIcon />
          </button>
          <button
            type="button"
            className="cowork-question-collapse"
            disabled={busy}
            aria-label={i18nService.t('coworkPlanReviewDismiss')}
            title={i18nService.t('coworkPlanReviewDismiss')}
            onClick={handleDismiss}
          >
            <XMarkIcon />
          </button>
        </nav>
      </header>

      {question.detail && (
        <div className="cowork-question-page">
          <ProposedPlanBlock
            content={question.detail}
            onImageClick={noopImageClick}
            forceExpanded={true}
          />
        </div>
      )}
      <div className="shrink-0 space-y-3 pt-3">
        <textarea
          rows={2}
          value={feedback}
          disabled={busy}
          onChange={(event) => {
            const value = event.target.value;
            setFeedback(value);
            saveInteractionDraft(storageKey, value ? { feedback: value } : null);
          }}
          placeholder={i18nService.t('coworkPlanReviewFeedbackPlaceholder')}
          aria-label={i18nService.t('coworkPlanReviewFeedbackPlaceholder')}
          className="w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing && !busy) {
              event.preventDefault();
              handleRequestRevision();
            }
          }}
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleDismiss}
            className="rounded-lg px-3 py-1.5 text-xs font-medium text-secondary transition-colors hover:bg-surface-hover hover:text-foreground disabled:opacity-50"
          >
            {i18nService.t('coworkPlanReviewDismiss')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleRequestRevision}
            className="rounded-lg border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            {i18nService.t(feedback.trim() ? 'coworkPlanReviewSendFeedback' : 'coworkPlanReviewKeepPlanning')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleApprove}
            className="rounded-lg bg-action px-3.5 py-1.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:opacity-50"
          >
            {i18nService.t('coworkPlanReviewApprove')}
          </button>
        </div>
        {failed && (
          <p className="cowork-question-hint" role="alert">
            {i18nService.t('coworkNativeQuestionSubmitFailed')}
          </p>
        )}
      </div>
    </section>
  );
}
