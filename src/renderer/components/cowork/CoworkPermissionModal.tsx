import {
  ChevronDownIcon,
  ChevronUpIcon,
  ExclamationTriangleIcon,
  FolderIcon,
  MinusIcon,
  ShieldExclamationIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import React, { useEffect, useMemo, useState } from 'react';

import { ASK_USER_QUESTION_TOOL_NAME } from '../../../shared/cowork/constants';
import {
  DshApprovalPermissionAction,
  isDshApprovalRequestId,
} from '../../../shared/dshEngine/hostConstants';
import { DSH_PERMISSION_PRESET_CHANGED_EVENT } from '../../services/dshHost';
import { i18nService } from '../../services/i18n';
import type { CoworkPermissionRequest, CoworkPermissionResult } from '../../types/cowork';
import FullAccessConfirmDialog from './FullAccessConfirmDialog';
import {
  type ApprovalDangerLevel,
  buildPermissionModalPresentation,
  buildSwitchFullAccessAction,
  confirmFullAccessPreset,
  detectDangerFromCommand,
} from './permissionModalPresentation';
import { stripQuestionRecommendation } from './questionOptionLabel';

type DangerLevel = ApprovalDangerLevel;

const POSITIVE_CONFIRM_PATTERNS = [
  /\ballow\b/i,
  /\bapprove\b/i,
  /\bconfirm\b/i,
  /\bcontinue\b/i,
  /\byes\b/i,
  /允许/,
  /确认/,
  /继续/,
  /同意/,
  /删除/,
] as const;

const NEGATIVE_CONFIRM_PATTERNS = [
  /\bcancel\b/i,
  /\bdeny\b/i,
  /\breject\b/i,
  /\babort\b/i,
  /\bno\b/i,
  /取消/,
  /拒绝/,
  /不同意/,
  /不允许/,
  /停止/,
] as const;

interface CoworkPermissionModalProps {
  permission: CoworkPermissionRequest;
  onRespond: (result: CoworkPermissionResult) => void | boolean | Promise<boolean>;
  onMinimize?: () => void;
  /** Keep the modal mounted (so in-progress answers survive) but visually hidden while minimized. */
  hidden?: boolean;
}

type QuestionOption = {
  label: string;
  description?: string;
};

const renderTextWithLinks = (text: string): React.ReactNode[] => {
  const pattern = /\[([^\]]+)\]\(([^)]+)\)|~~([^~]+)~~/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    if (match[1] && match[2]) {
      const linkText = match[1];
      const linkUrl = match[2];
      parts.push(
        <a
          key={match.index}
          href="#"
          onClick={(e) => {
            e.preventDefault();
            (window as any).electron?.shell?.openExternal(linkUrl);
          }}
          className="text-primary hover:underline cursor-pointer"
        >
          {linkText}
        </a>
      );
    } else if (match[3]) {
      parts.push(
        <span key={match.index} className="text-secondary">
          {match[3]}
        </span>
      );
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
};

const renderSubtitleWithHighlight = (text: string): React.ReactNode[] => {
  const boldPattern = /\*\*([^*]+)\*\*/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = boldPattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    parts.push(
      <span key={match.index} className="text-primary font-semibold">
        {match[1]}
      </span>
    );
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts;
};type QuestionItem = {
  question: string;
  header?: string;
  title?: string;
  subtitle?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
};

const looksPositiveConfirmOption = (label: string): boolean => {
  return POSITIVE_CONFIRM_PATTERNS.some((pattern) => pattern.test(label));
};

const looksNegativeConfirmOption = (label: string): boolean => {
  return NEGATIVE_CONFIRM_PATTERNS.some((pattern) => pattern.test(label));
};

const resolveConfirmModeButtons = (question: QuestionItem): { primary: QuestionOption; secondary: QuestionOption } => {
  const [firstOption, secondOption] = question.options;
  if (!firstOption || !secondOption) {
    throw new Error('Confirm mode requires exactly two options.');
  }

  const firstIsNegative = looksNegativeConfirmOption(firstOption.label);
  const secondIsNegative = looksNegativeConfirmOption(secondOption.label);
  if (firstIsNegative && !secondIsNegative) {
    return { primary: secondOption, secondary: firstOption };
  }

  const firstIsPositive = looksPositiveConfirmOption(firstOption.label);
  const secondIsPositive = looksPositiveConfirmOption(secondOption.label);
  if (!firstIsPositive && secondIsPositive) {
    return { primary: secondOption, secondary: firstOption };
  }

  return { primary: firstOption, secondary: secondOption };
};

const CoworkPermissionModal: React.FC<CoworkPermissionModalProps> = ({
  permission,
  onRespond,
  onMinimize,
  hidden = false,
}) => {
  const toolInput = useMemo(() => permission.toolInput ?? {}, [permission.toolInput]);
  // For native DSH approvals, `expiresAt` only bounds remote mobile submission;
  // desktop stays actionable until the user decides or cancels the turn.
  const expiresAt = isDshApprovalRequestId(permission.requestId) ? null : permission.approval?.expiresAt;
  const [deadlineReached, setDeadlineReached] = useState(
    () => Boolean(expiresAt && Date.parse(expiresAt) <= Date.now()),
  );
  useEffect(() => {
    if (!expiresAt) { setDeadlineReached(false); return; }
    const remaining = Date.parse(expiresAt) - Date.now();
    setDeadlineReached(remaining <= 0);
    if (remaining <= 0 || !Number.isFinite(remaining)) return;
    const timer = window.setTimeout(() => setDeadlineReached(true), Math.min(remaining, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [expiresAt, permission.requestId]);
  const phase = permission.approval?.resolution.phase;
  const decisionDisabled = Boolean(permission.submissionState || deadlineReached
    || permission.approval && (permission.approval.status !== 'pending' || phase !== 'idle'));
  const phaseMessage = phase === 'unknown' || permission.submissionState === 'unknown'
    ? i18nService.t('coworkApprovalUnknown')
    : phase === 'submitting' || permission.submissionState === 'submitting'
      ? i18nService.t('coworkApprovalSubmitting')
      : deadlineReached ? i18nService.t('coworkApprovalExpired') : permission.submissionError;


  const questions = useMemo<QuestionItem[]>(() => {
    if (permission.toolName !== ASK_USER_QUESTION_TOOL_NAME) return [];
    if (!toolInput || typeof toolInput !== 'object') return [];
    const rawQuestions = (toolInput as Record<string, unknown>).questions;
    if (!Array.isArray(rawQuestions)) return [];

    return rawQuestions
      .map((question) => {
        if (!question || typeof question !== 'object') return null;
        const record = question as Record<string, unknown>;
        const options = Array.isArray(record.options)
          ? record.options
              .map((option) => {
                if (!option || typeof option !== 'object') return null;
                const optionRecord = option as Record<string, unknown>;
                if (typeof optionRecord.label !== 'string') return null;
                return {
                  label: optionRecord.label,
                  description: typeof optionRecord.description === 'string'
                    ? optionRecord.description
                    : undefined,
                } as QuestionOption;
              })
              .filter(Boolean) as QuestionOption[]
          : [];

        if (typeof record.question !== 'string' || options.length === 0) {
          return null;
        }

        return {
          question: record.question,
          header: typeof record.header === 'string' ? record.header : undefined,
          title: typeof record.title === 'string' ? record.title : undefined,
          subtitle: typeof record.subtitle === 'string' ? record.subtitle : undefined,
          options,
          multiSelect: Boolean(record.multiSelect),
        } as QuestionItem;
      })
      .filter(Boolean) as QuestionItem[];
  }, [permission.toolName, toolInput]);

  const isQuestionTool = questions.length > 0;

  // Detect simple confirm mode: 1 question with exactly 2 options.
  // In this case, render a compact two-button dialog, but preserve the actual
  // option labels instead of assuming fixed allow/deny semantics.
  const isConfirmMode = isQuestionTool
    && questions.length === 1
    && questions[0].options.length === 2
    && !questions[0].multiSelect;

  const confirmModeButtons = useMemo(() => {
    if (!isConfirmMode) return null;
    return resolveConfirmModeButtons(questions[0]);
  }, [isConfirmMode, questions]);

  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);
  const [commandExpanded, setCommandExpanded] = useState(false);
  const [confirmFullAccessOpen, setConfirmFullAccessOpen] = useState(false);

  useEffect(() => {
    setShowTechnicalDetails(false);
    setCommandExpanded(false);
    setConfirmFullAccessOpen(false);
  }, [permission.requestId]);

  useEffect(() => {
    if (!isQuestionTool) {
      setAnswers({});
      return;
    }

    const rawAnswers = (toolInput as Record<string, unknown>).answers;
    if (rawAnswers && typeof rawAnswers === 'object') {
      const initial: Record<string, string> = {};
      Object.entries(rawAnswers as Record<string, unknown>).forEach(([key, value]) => {
        if (typeof value === 'string') {
          initial[key] = value;
        }
      });
      setAnswers(initial);
    } else {
      setAnswers({});
    }
  }, [isQuestionTool, permission.requestId, toolInput]);

  const requestedCommand = useMemo(() => {
    if (!toolInput || typeof toolInput !== 'object') {
      return '';
    }
    const context = (toolInput as Record<string, unknown>).context;
    if (!context || typeof context !== 'object') {
      return '';
    }
    const requestedToolInput = (context as Record<string, unknown>).requestedToolInput;
    if (!requestedToolInput || typeof requestedToolInput !== 'object') {
      return '';
    }
    const command = (requestedToolInput as Record<string, unknown>).command;
    return typeof command === 'string' ? command.trim() : '';
  }, [toolInput]);

  const buildQuestionAnswerResult = (question: string, answer: string): CoworkPermissionResult => {
    return {
      behavior: 'allow',
      updatedInput: {
        ...(toolInput && typeof toolInput === 'object' ? toolInput : {}),
        answers: { [question]: answer },
      },
    };
  };

  const approvalPresentation = useMemo(
    () => buildPermissionModalPresentation(
      permission.toolName,
      toolInput as Record<string, unknown>,
      (key) => i18nService.t(key),
    ),
    [permission.toolName, toolInput],
  );

  const { dangerLevel, dangerReasonText } = useMemo(() => {
    const questionText = isConfirmMode ? questions[0]?.question ?? '' : '';
    const looksLikeDeleteQuestion = requestedCommand
      ? detectDangerFromCommand(requestedCommand).level !== 'safe'
      : /\b(delete|remove|rm|unlink|rmdir|erase|del)\b/i.test(questionText) || /删除|移除/.test(questionText);

    if (permission.toolName === ASK_USER_QUESTION_TOOL_NAME && looksLikeDeleteQuestion) {
      return { dangerLevel: 'caution' as DangerLevel, dangerReasonText: i18nService.t('dangerReasonFileDelete') };
    }
    if (isQuestionTool) {
      return { dangerLevel: 'safe' as DangerLevel, dangerReasonText: '' };
    }
    return {
      dangerLevel: approvalPresentation.dangerLevel,
      dangerReasonText: approvalPresentation.dangerReasonText,
    };
  }, [
    approvalPresentation.dangerLevel,
    approvalPresentation.dangerReasonText,
    isConfirmMode,
    isQuestionTool,
    permission.toolName,
    questions,
    requestedCommand,
  ]);

  const getSelectedValues = (question: QuestionItem): string[] => {
    const rawValue = answers[question.question] ?? '';
    if (!rawValue) return [];
    if (!question.multiSelect) return [rawValue];
    return rawValue
      .split('|||')
      .map((value) => value.trim())
      .filter(Boolean);
  };

  const handleSelectOption = (question: QuestionItem, optionLabel: string) => {
    setAnswers((prev) => {
      if (!question.multiSelect) {
        return { ...prev, [question.question]: optionLabel };
      }

      const rawValue = prev[question.question] ?? '';
      const current = new Set(
        rawValue
          .split('|||')
          .map((value) => value.trim())
          .filter(Boolean)
      );
      if (current.has(optionLabel)) {
        current.delete(optionLabel);
      } else {
        current.add(optionLabel);
      }

      return {
        ...prev,
        [question.question]: Array.from(current).join('|||'),
      };
    });
  };

  const isComplete = isQuestionTool && !isConfirmMode
    ? questions.every((question) => (answers[question.question] ?? '').trim())
    : true;

  const commandLines = useMemo(
    () => (approvalPresentation.command ? approvalPresentation.command.split(/\r?\n/) : []),
    [approvalPresentation.command],
  );
  const isMultiLineCommand = commandLines.length > 1;
  const canExpandCommand = commandLines.length > 6 || approvalPresentation.command.length > 360;
  const showTriggeredSnippet = Boolean(
    !isQuestionTool
    && approvalPresentation.triggeredSnippet
    && (approvalPresentation.isEmbeddedInScript || isMultiLineCommand),
  );

  const denyButtonLabel = isQuestionTool && !isConfirmMode
    ? i18nService.t('coworkDenyRequest')
    : i18nService.t('coworkDeny');
  const allowedDecisions = toolInput && typeof toolInput === 'object'
    ? (toolInput as Record<string, unknown>).allowedDecisions : null;
  const allowsOnlyPersistent = Array.isArray(allowedDecisions)
    && !allowedDecisions.includes('allow-once') && allowedDecisions.includes('allow-always');
  const approveButtonLabel = isQuestionTool && !isConfirmMode
    ? i18nService.t('coworkConfirmSelection')
    : i18nService.t(allowsOnlyPersistent ? 'coworkApproveAlways' : 'coworkApprovalAllowOnce');

  const handleConfirmModeSelect = (optionLabel: string) => {
    if (!isConfirmMode || decisionDisabled) return;
    onRespond(buildQuestionAnswerResult(questions[0].question, optionLabel));
  };

  const handleApprove = () => {
    if (decisionDisabled) return;
    if (isConfirmMode) {
      handleConfirmModeSelect(confirmModeButtons?.primary.label ?? questions[0].options[0].label);
      return;
    }

    if (isQuestionTool) {
      if (!isComplete) return;
      onRespond({
        behavior: 'allow',
        updatedInput: {
          ...(toolInput && typeof toolInput === 'object' ? toolInput : {}),
          answers,
        },
      });
      return;
    }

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
          scope: approvalPresentation.approvalScopeKey,
        },
      ],
    });
  };

  const handleSwitchFullAccess = async () => {
    if (decisionDisabled) return;
    const action = buildSwitchFullAccessAction(permission.sessionId, toolInput);
    const detail = await confirmFullAccessPreset(action, onRespond, id => window.electron.dshHost.getPermissionPreset(id));
    if (detail) window.dispatchEvent(new CustomEvent(DSH_PERMISSION_PRESET_CHANGED_EVENT, { detail }));
  };

  const handleDeny = () => {
    if (decisionDisabled) return;
    onRespond({
      behavior: 'deny',
      message: 'Permission denied',
    });
  };

  return (
    <div className={`fixed inset-0 z-50 items-center justify-center modal-backdrop ${hidden ? 'hidden' : 'flex'}`}>
      <div className="modal-content w-full max-w-xl mx-4 bg-surface rounded-2xl shadow-modal overflow-hidden">
        {/* Header */}
        <div className="flex items-center gap-3 px-6 py-4 border-b border-border">
          <div
            className={`shrink-0 p-2 rounded-full ${
              isQuestionTool && !isConfirmMode
                ? 'bg-blue-100 dark:bg-blue-900/30'
                : dangerLevel === 'destructive'
                  ? 'bg-red-100 dark:bg-red-900/30'
                  : 'bg-yellow-100 dark:bg-yellow-900/30'
            }`}
          >
            {isConfirmMode && questions[0]?.title ? (
              <svg className="h-6 w-6 text-yellow-600 dark:text-yellow-500" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M12.2926 2.29317C12.683 1.90249 13.3162 1.90225 13.7068 2.29262L16.7115 5.29492C16.8993 5.48257 17.0047 5.7372 17.0046 6.00269C17.0045 6.26817 16.8989 6.52272 16.7109 6.71023L13.7063 9.70792C13.3153 10.098 12.6821 10.0973 12.2921 9.70629C11.902 9.31531 11.9027 8.68215 12.2937 8.29208L13.5785 7.01027C9.07988 7.22996 5.5 10.9469 5.5 15.5C5.5 20.1944 9.30558 24 14 24C18.5429 24 22.254 20.4356 22.4882 15.9515C22.517 15.3999 22.9875 14.9762 23.539 15.005C24.0906 15.0338 24.5143 15.5043 24.4855 16.0558C24.1961 21.5969 19.6126 26 14 26C8.20101 26 3.5 21.299 3.5 15.5C3.5 9.8368 7.98343 5.22075 13.5945 5.00769L12.2932 3.70738C11.9025 3.31701 11.9023 2.68384 12.2926 2.29317Z" fill="currentColor"/>
                <path d="M18.2071 12.2929C18.5976 12.6834 18.5976 13.3166 18.2071 13.7071L13.2071 18.7071C13.0196 18.8946 12.7652 19 12.5 19C12.2348 19 11.9804 18.8946 11.7929 18.7071L9.79289 16.7071C9.40237 16.3166 9.40237 15.6834 9.79289 15.2929C10.1834 14.9024 10.8166 14.9024 11.2071 15.2929L12.5 16.5858L16.7929 12.2929C17.1834 11.9024 17.8166 11.9024 18.2071 12.2929Z" fill="currentColor"/>
              </svg>
            ) : (
              <ExclamationTriangleIcon
                className={`h-6 w-6 ${
                  isQuestionTool && !isConfirmMode
                    ? 'text-blue-600 dark:text-blue-500'
                    : dangerLevel === 'destructive'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-yellow-600 dark:text-yellow-500'
                }`}
              />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-lg font-semibold text-foreground">
              {isConfirmMode && questions[0]?.title
                ? questions[0].title
                : isQuestionTool && !isConfirmMode
                  ? i18nService.t('coworkSelectionRequired')
                  : approvalPresentation.title}
            </h2>
            <p className="text-sm text-secondary">
              {isConfirmMode && questions[0]?.subtitle
                ? renderSubtitleWithHighlight(questions[0].subtitle)
                : isQuestionTool && !isConfirmMode
                  ? i18nService.t('coworkSelectionDescription')
                  : approvalPresentation.summary}
            </p>
          </div>
          {isQuestionTool && onMinimize && (
            <button
              type="button"
              onClick={onMinimize}
              className="p-2 rounded-lg hover:bg-surface-raised text-secondary transition-colors"
              aria-label={i18nService.t('coworkPermissionMinimize')}
              title={i18nService.t('coworkPermissionMinimize')}
            >
              <MinusIcon className="h-5 w-5" />
            </button>
          )}
          {isQuestionTool && (
            <button
              type="button"
              onClick={handleDeny}
              disabled={decisionDisabled}
              className="p-2 rounded-lg hover:bg-surface-raised text-secondary transition-colors"
              aria-label={i18nService.t('coworkPermissionCancel')}
              title={i18nService.t('coworkPermissionCancel')}
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Content */}
        <div className="px-6 py-4 space-y-4 max-h-[60vh] overflow-y-auto">
          {isConfirmMode ? (
            /* Simple confirm dialog — show question text + allow/deny buttons */
            <div className="px-3 py-2 rounded-lg bg-background">
              <p className="text-sm text-foreground whitespace-pre-wrap text-left">
                {renderTextWithLinks(questions[0].question)}
              </p>
              {requestedCommand && (
                <div className="mt-3">
                  <label className="block text-xs font-medium text-secondary uppercase tracking-wider mb-1">
                    {i18nService.t('coworkToolInput')}
                  </label>
                  <div className="px-3 py-2 rounded-lg bg-surface max-h-40 overflow-y-auto">
                    <pre className="text-code text-foreground whitespace-pre-wrap break-words font-mono">
                      {requestedCommand}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          ) : isQuestionTool ? (
            <>
              {questions.map((question) => {
                const selectedValues = getSelectedValues(question);
                return (
                  <div
                    key={question.question}
                    className="rounded-xl border border-border p-4 space-y-3"
                  >
                    {/* 问题 */}
                    <div className="text-sm font-medium text-foreground">
                      {question.header && (
                        <span className="inline-block text-[11px] uppercase tracking-wide px-2 py-0.5 mr-1.5 rounded-full bg-surface-raised text-secondary align-middle">
                          {question.header}
                        </span>
                      )}
                      {question.question}
                    </div>
                    {/* 命令详情 */}
                    {requestedCommand && (
                      <div>
                        <label className="block text-xs font-medium text-secondary uppercase tracking-wider mb-1">
                          {i18nService.t('coworkToolInput')}
                        </label>
                        <div className="px-3 py-2 rounded-lg bg-background max-h-40 overflow-y-auto">
                          <pre className="text-code text-foreground whitespace-pre-wrap break-words font-mono">
                            {requestedCommand}
                          </pre>
                        </div>
                      </div>
                    )}
                    {/* 选项 */}
                    <div className="space-y-2">
                      {question.options.map((option) => {
                        const isSelected = selectedValues.includes(option.label);
                        return (
                          <button
                            key={option.label}
                            type="button"
                            onClick={() => handleSelectOption(question, option.label)}
                            className={`w-full text-left rounded-lg border px-3 py-2 transition-colors ${
                              isSelected
                                ? 'border-primary bg-primary/10 text-foreground'
                                : 'border-border text-secondary hover:bg-surface-raised'
                            }`}
                          >
                            <div className="text-sm font-medium">{option.label}</div>
                            {option.description && (
                              <div className="text-xs mt-1 opacity-80">{option.description}</div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </>
          ) : (
            <div className="space-y-3">
              {approvalPresentation.modelNote && (
                <div className="px-3.5 py-2.5 rounded-xl bg-background">
                  {approvalPresentation.modelNoteLabel && (
                    <div className="text-[11px] font-medium text-secondary">
                      {approvalPresentation.modelNoteLabel}
                    </div>
                  )}
                  <div className="text-sm text-foreground leading-relaxed whitespace-pre-wrap break-words mt-0.5">
                    {approvalPresentation.modelNote}
                  </div>
                </div>
              )}

              {approvalPresentation.targetValue && (
                <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-background">
                  <FolderIcon className="h-4 w-4 text-secondary shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-medium text-secondary">
                      {approvalPresentation.targetLabel}
                    </div>
                    <div className="text-xs text-foreground break-words font-mono mt-0.5">
                      {approvalPresentation.targetValue}
                    </div>
                  </div>
                </div>
              )}

              {approvalPresentation.command && (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="block text-xs font-medium text-secondary">
                      {i18nService.t('coworkApprovalCommandLabel')}
                    </label>
                    {canExpandCommand && (
                      <button
                        type="button"
                        onClick={() => setCommandExpanded((prev) => !prev)}
                        className="inline-flex items-center gap-1 text-xs text-secondary hover:text-foreground transition-colors"
                      >
                        <span>
                          {commandExpanded
                            ? i18nService.t('coworkApprovalCommandCollapse')
                            : i18nService.t('coworkApprovalCommandExpand').replace(
                                '{lines}',
                                String(commandLines.length),
                              )}
                        </span>
                        {commandExpanded
                          ? <ChevronUpIcon className="h-3.5 w-3.5" />
                          : <ChevronDownIcon className="h-3.5 w-3.5" />}
                      </button>
                    )}
                  </div>
                  <div
                    className={`rounded-xl bg-background border border-border/60 overflow-y-auto ${
                      commandExpanded ? 'max-h-[42vh]' : 'max-h-44'
                    }`}
                  >
                    {isMultiLineCommand ? (
                      <div className="py-2 font-mono text-xs leading-relaxed">
                        {commandLines.map((line, index) => {
                          const lineNum = index + 1;
                          const isTriggeredLine =
                            approvalPresentation.triggeredLineNumber > 0
                            && lineNum === approvalPresentation.triggeredLineNumber;
                          const highlightClass = isTriggeredLine
                            ? dangerLevel === 'destructive'
                              ? 'bg-red-500/12 text-red-700 dark:bg-red-500/20 dark:text-red-300'
                              : 'bg-amber-500/15 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
                            : 'text-foreground';
                          return (
                            <div
                              key={`${lineNum}-${line.slice(0, 16)}`}
                              className={`flex gap-3 px-3.5 py-0.5 ${highlightClass}`}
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
                      <div className="px-3.5 py-2.5">
                        <pre className="text-xs text-foreground whitespace-pre-wrap break-words font-mono leading-relaxed">
                          {approvalPresentation.command}
                        </pre>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {approvalPresentation.technicalDetails && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowTechnicalDetails((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-xs text-secondary hover:text-foreground transition-colors"
                  >
                    {showTechnicalDetails
                      ? i18nService.t('coworkApprovalHideDetails')
                      : i18nService.t('coworkApprovalShowDetails')}
                    {showTechnicalDetails
                      ? <ChevronUpIcon className="h-3.5 w-3.5" />
                      : <ChevronDownIcon className="h-3.5 w-3.5" />}
                  </button>
                  {showTechnicalDetails && (
                    <div className="mt-1.5 px-3 py-2 rounded-lg bg-background max-h-40 overflow-y-auto">
                      <pre className="text-xs text-secondary whitespace-pre-wrap break-words font-mono">
                        {approvalPresentation.technicalDetails}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {approvalPresentation.canSwitchFullAccess && (
                <div className="pt-1">
                  <button
                    type="button"
                    disabled={decisionDisabled}
                    onClick={() => setConfirmFullAccessOpen(true)}
                    className="inline-flex items-center gap-1.5 text-xs text-secondary hover:text-primary transition-colors"
                  >
                    <ShieldExclamationIcon className="h-3.5 w-3.5 shrink-0" />
                    <span>{i18nService.t('coworkApprovalSwitchFullAccess')}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Warning for dangerous operations - 固定在滚动区域外，始终可见 */}
        {(!isQuestionTool || isConfirmMode) && dangerLevel === 'destructive' && (() => {
          const detailText = (!isQuestionTool && approvalPresentation.dangerDetailText)
            || (dangerReasonText ? i18nService.t('coworkDestructiveOperation') : '');
          return (
            <div className="flex items-start gap-2.5 p-3 mx-6 my-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800">
              <ExclamationTriangleIcon className="h-5 w-5 text-red-500 flex-shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium text-red-700 dark:text-red-400">
                  {dangerReasonText
                    ? i18nService.t('coworkApprovalWhyAskDestructive').replace('{reason}', dangerReasonText)
                    : i18nService.t('coworkDestructiveOperation')}
                </p>
                {detailText && (
                  <p className="text-xs text-red-600/90 dark:text-red-400/90 leading-relaxed">
                    {detailText}
                  </p>
                )}
                {showTriggeredSnippet && (
                  <div className="mt-1.5 rounded-lg bg-red-100/70 dark:bg-red-950/50 px-2.5 py-1.5 border border-red-200/80 dark:border-red-800/70">
                    <div className="text-[11px] font-medium text-red-700/85 dark:text-red-300">
                      {approvalPresentation.triggeredLineNumber > 0 && isMultiLineCommand
                        ? i18nService.t('coworkApprovalTriggeredLineLabel').replace(
                            '{line}',
                            String(approvalPresentation.triggeredLineNumber),
                          )
                        : i18nService.t('coworkApprovalTriggeredSnippetLabel')}
                    </div>
                    <code className="block mt-0.5 text-xs font-mono text-red-800 dark:text-red-200 break-words">
                      {approvalPresentation.triggeredSnippet}
                    </code>
                  </div>
                )}
              </div>
            </div>
          );
        })()}
        {(!isQuestionTool || isConfirmMode) && dangerLevel === 'caution' && (() => {
          const detailText = (!isQuestionTool && approvalPresentation.dangerDetailText)
            || (dangerReasonText ? i18nService.t('coworkCautionOperation') : '');
          return (
            <div className="flex items-start gap-2.5 p-3 mx-6 my-3 rounded-xl bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800">
              <ExclamationTriangleIcon className="h-5 w-5 text-yellow-500 flex-shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium text-yellow-800 dark:text-yellow-300">
                  {dangerReasonText
                    ? i18nService.t('coworkApprovalWhyAskCaution').replace('{reason}', dangerReasonText)
                    : i18nService.t('coworkCautionOperation')}
                </p>
                {detailText && (
                  <p className="text-xs text-yellow-700/90 dark:text-yellow-400/90 leading-relaxed">
                    {detailText}
                  </p>
                )}
                {showTriggeredSnippet && (
                  <div className="mt-1.5 rounded-lg bg-yellow-100/70 dark:bg-yellow-950/40 px-2.5 py-1.5 border border-yellow-200/80 dark:border-yellow-800/60">
                    <div className="text-[11px] font-medium text-yellow-800/85 dark:text-yellow-300">
                      {approvalPresentation.triggeredLineNumber > 0 && isMultiLineCommand
                        ? i18nService.t('coworkApprovalTriggeredLineLabel').replace(
                            '{line}',
                            String(approvalPresentation.triggeredLineNumber),
                          )
                        : i18nService.t('coworkApprovalTriggeredSnippetLabel')}
                    </div>
                    <code className="block mt-0.5 text-xs font-mono text-yellow-900 dark:text-yellow-200 break-words">
                      {approvalPresentation.triggeredSnippet}
                    </code>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {phaseMessage && (
          <p role="status" aria-live="polite" className="mx-6 my-3 text-sm text-secondary">
            {phaseMessage}
          </p>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center gap-3 px-6 py-4 border-t border-border">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {!isQuestionTool && onMinimize && (
              <button
                type="button"
                onClick={onMinimize}
                className="-ml-2 rounded-lg px-2 py-2 text-sm font-medium text-secondary transition-colors hover:bg-surface-raised hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
              >
                {i18nService.t('coworkPermissionMinimize')}
              </button>
            )}
            {!isQuestionTool && approvalPresentation.canAllowForSession && (
              <button
                type="button"
                onClick={handleAllowForSession}
                disabled={decisionDisabled}
                title={approvalPresentation.allowSessionHint}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-border text-foreground hover:bg-surface-raised transition-colors"
              >
                {approvalPresentation.allowSessionLabel}
              </button>
            )}
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">
            <button
              type="button"
              disabled={decisionDisabled}
              onClick={isConfirmMode && confirmModeButtons ? () => handleConfirmModeSelect(confirmModeButtons.secondary.label) : handleDeny}
              className="px-4 py-2 text-sm font-medium rounded-lg text-secondary hover:bg-surface-raised transition-colors"
            >
              {isConfirmMode && confirmModeButtons ? stripQuestionRecommendation(confirmModeButtons.secondary.label) : denyButtonLabel}
            </button>
            <button
              type="button"
              onClick={handleApprove}
              disabled={!isComplete || decisionDisabled}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-action hover:bg-action-hover text-action-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isConfirmMode && confirmModeButtons ? stripQuestionRecommendation(confirmModeButtons.primary.label) : approveButtonLabel}
            </button>
          </div>
        </div>
      </div>
      <FullAccessConfirmDialog
        isOpen={confirmFullAccessOpen && !hidden && !decisionDisabled}
        onCancel={() => setConfirmFullAccessOpen(false)}
        onConfirm={() => {
          setConfirmFullAccessOpen(false);
          void handleSwitchFullAccess();
        }}
      />
    </div>
  );
};

export default CoworkPermissionModal;
