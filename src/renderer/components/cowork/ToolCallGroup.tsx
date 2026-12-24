import Lottie from 'lottie-react';
import React, { useEffect, useMemo, useState } from 'react';
import { useSelector } from 'react-redux';

import { EXIT_PLAN_MODE_TOOL_NAME } from '../../../shared/cowork/constants';
import { ToolOutcome } from '../../../shared/cowork/toolOutcome';
import mediaGeneratingAnimation from '../../assets/lottie/media-generating.json';
import { i18nService } from '../../services/i18n';
import { selectIsStreaming } from '../../store/selectors/coworkSelectors';
import { ActivityPlanDetail } from './ActivityPlanDetail';
import { ActivityDetailDisclosure, ActivityLiveDetailLine, ActivityStepLine } from './ActivityStepLine';
import { ActivityEntryVariant, ActivityStepKind } from './constants';
import {
  bucketLength,
  getMessageLineCount,
  reportConversationBlockAction,
} from './conversationAnalytics';
import DiffView, { extractDiffFromToolInput } from './DiffView';
import MediaTaskCard from './MediaTaskCard';
import type { MediaTaskPresentation } from './mediaTaskPresentation';
import {
  type ConsolidatedItem,
  formatElapsedDuration,
  formatToolInput,
  getActivityCurrentActionText,
  getActivityLiveDetail,
  getActivityStepDoneLabel,
  getActivityStepKind,
  getLargeToolResultSummary,
  getRetainedMediaPollCount,
  getToolDisplayName,
  getToolInputSummary,
  getToolResultCollapsedDisplay,
  getToolResultDisplay,
  getToolResultLineCountSummary,
  hasText,
  isBashLikeToolName,
  isCronToolName,
  isMediaGenerateRunning,
  isMediaStatusPoll,
  isMediaStatusPollRunning,
  isPlanToolName,
  isTodoWriteToolName,
  isToolGroupSettled,
  normalizeToolName,
  parseActivityPlan,
  parseMediaStreamingInfo,
  type ToolGroupItem,
  truncatePreview,
} from './messageDisplayUtils';
import ProposedPlanBlock from './ProposedPlanBlock';
import { activityToolOutcome } from './toolOutcome';

// ── ToolCallGroup ────────────────────────────────────────────────────────────

// Live elapsed time for a running command, shown only inside its opened
// detail: the turn's status line owns the one clock that is always ticking,
// and a second counter on the step line read as a competing total. Appears
// after a short delay so quick calls don't flash a counter.
const TOOL_ELAPSED_APPEAR_DELAY_MS = 2000;

const ToolRunningElapsed: React.FC<{ startTimestamp: number }> = ({ startTimestamp }) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const intervalId = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(intervalId);
  }, []);

  const elapsedMs = now - startTimestamp;
  if (elapsedMs < TOOL_ELAPSED_APPEAR_DELAY_MS) return null;
  return <span className="tabular-nums"> · {formatElapsedDuration(elapsedMs)}</span>;
};

const ToolCallGroup: React.FC<{
  group: ToolGroupItem;
  mediaTaskPresentation?: MediaTaskPresentation;
  isLastInSequence?: boolean;
  mapDisplayText?: (value: string) => string;
  retainedMediaPollCounts?: Map<string, number>;
  footer?: React.ReactNode;
  /**
   * 'timeline' renders the classic dot row; 'row' the step's own line among
   * a run's steps, opening onto its content (the command and its output, a
   * diff, ...).
   */
  variant?: 'timeline' | ActivityEntryVariant;
  /** Whether the row reads as the step running right now; defaults to the step still running. */
  isLive?: boolean;
  awaitingStop?: boolean;
  /** Opening a file-change summary also reveals its file details. */
  defaultExpanded?: boolean;
}> = ({
  group,
  mediaTaskPresentation,
  isLastInSequence = true,
  mapDisplayText,
  retainedMediaPollCounts,
  footer,
  variant = 'timeline',
  isLive,
  awaitingStop = false,
  defaultExpanded = false,
}) => {
  const { toolUse, toolResult } = group;
  const shouldExpandByDefault = defaultExpanded || (isMediaStatusPoll(group) && !mediaTaskPresentation);
  const isSessionStreaming = useSelector(selectIsStreaming);
  const rawToolName = typeof toolUse.metadata?.toolName === 'string' ? toolUse.metadata.toolName : 'Tool';
  // Later calls on a task whose card is already shown are progress checks.
  const getMediaCallLabel = (live: boolean): string | null => {
    if (!mediaTaskPresentation || mediaTaskPresentation.showCard) return null;
    const isVideo = normalizeToolName(rawToolName) === 'lobsteraivideogenerate';
    if (live) return i18nService.t(isVideo ? 'mediaTaskCheckingVideo' : 'mediaTaskCheckingImage');
    return i18nService.t(isVideo ? 'mediaTaskCheckedVideo' : 'mediaTaskCheckedImage');
  };
  const toolName = getToolDisplayName(rawToolName);
  const toolInput = toolUse.metadata?.toolInput;
  const isCronTool = isCronToolName(rawToolName);
  const isTodoWriteTool = isTodoWriteToolName(rawToolName);
  const activityPlan = isPlanToolName(rawToolName) ? parseActivityPlan(rawToolName, toolInput) : null;
  const mapText = mapDisplayText ?? ((value: string) => value);
  const toolInputDisplayRaw = formatToolInput(rawToolName, toolInput);
  const toolInputDisplay = toolInputDisplayRaw ? mapText(toolInputDisplayRaw) : null;
  // A placeholder step whose arguments are still streaming has no input to
  // summarize yet; an empty "{}" would only look like a broken call.
  const isGenerating = Boolean(toolUse.metadata?.isGenerating);
  const toolInputSummaryRaw = isGenerating
    ? null
    : getToolInputSummary(rawToolName, toolInput) ?? toolInputDisplayRaw;
  const toolInputSummary = toolInputSummaryRaw ? mapText(toolInputSummaryRaw) : null;
  const [isExpanded, setIsExpanded] = useState(shouldExpandByDefault);
  const collapsedToolResult = useMemo(
    () => toolResult ? getToolResultCollapsedDisplay(toolResult) : null,
    [toolResult],
  );
  const toolResultDisplayRaw = useMemo(
    () => toolResult && isExpanded ? getToolResultDisplay(toolResult) : '',
    [isExpanded, toolResult],
  );
  const toolResultDisplay = toolResultDisplayRaw ? mapText(toolResultDisplayRaw) : '';
  const hasExpandedToolResultText = hasText(toolResultDisplay);
  const hasToolResultText = isExpanded
    ? hasExpandedToolResultText
    : Boolean(collapsedToolResult?.hasText);
  const stepItem: ConsolidatedItem = { type: 'tool_group', group };
  const outcome = activityToolOutcome(stepItem);
  const isToolError = outcome === ToolOutcome.Failed || outcome === ToolOutcome.Interrupted;
  const nonSuccess = outcome !== ToolOutcome.Succeeded;
  const showNoDetailError = isToolError && !hasToolResultText;
  const toolResultFallback = showNoDetailError ? i18nService.t('coworkToolNoErrorDetail') : '';
  const displayToolResult = hasExpandedToolResultText ? toolResultDisplay : toolResultFallback;
  const collapsedToolResultPreview = collapsedToolResult?.text
    ? mapText(collapsedToolResult.text)
    : '';
  const toolResultSummary = (() => {
    if (!collapsedToolResult?.hasText) return null;
    if (isCronTool && hasText(collapsedToolResultPreview)) {
      return truncatePreview(collapsedToolResultPreview.replace(/\s+/g, ' '));
    }
    if (collapsedToolResult.isLarge && collapsedToolResult.sizeLabel) {
      return getLargeToolResultSummary(collapsedToolResult.sizeLabel);
    }
    return getToolResultLineCountSummary(collapsedToolResult.lineCount);
  })();

  const isBashTool = isBashLikeToolName(rawToolName);

  const diffDataList = useMemo(
    () => extractDiffFromToolInput(rawToolName, toolInput as Record<string, unknown> | undefined),
    [rawToolName, toolInput],
  );
  const isEditWithDiff = diffDataList !== null && diffDataList.length > 0;
  const stepKind = getActivityStepKind(stepItem);
  const isFileChange = stepKind === ActivityStepKind.Edit;
  const fileContent = isFileChange && typeof toolInput?.content === 'string' ? toolInput.content : null;
  // A step is live until its result is final: a streaming result keeps the
  // pulse and shows the latest output line instead of a line count.
  const unsettled = !isToolGroupSettled(group);
  const stopping = awaitingStop && unsettled;
  const isRunning = !stopping && isSessionStreaming && unsettled;
  const liveDetail = isRunning ? getActivityLiveDetail({ type: 'tool_group', group }) : null;
  const fileDetailDisclosure = isFileChange && (
    <ActivityDetailDisclosure isExpanded={isExpanded} />
  );
  const reportToolToggle = (nextExpanded: boolean) => {
    const resultLength = toolResultDisplayRaw.length || collapsedToolResult?.text?.length || 0;
    reportConversationBlockAction({
      actionType: nextExpanded ? 'tool_expand' : 'tool_collapse',
      blockType: 'tool',
      params: {
        toolName: rawToolName,
        displayToolName: toolName,
        hasResult: Boolean(toolResult),
        hasResultText: Boolean(collapsedToolResult?.hasText || hasExpandedToolResultText),
        isError: isToolError,
        isStreaming: isSessionStreaming,
        resultLengthBucket: bucketLength(resultLength),
        resultLineCount: getMessageLineCount(toolResultDisplayRaw || collapsedToolResult?.text || ''),
        isBashTool,
        isTodoWriteTool,
        isEditWithDiff,
      },
    });
  };

  const handleToggle = () => {
    const nextExpanded = !isExpanded;
    reportToolToggle(nextExpanded);
    setIsExpanded(nextExpanded);
  };

  const renderMediaRunningIndicators = (containerClass: string) => mediaTaskPresentation || stopping ? null : (
    <>
      {isMediaGenerateRunning(group) && isSessionStreaming && (() => {
        const streamingInfo = parseMediaStreamingInfo(group);
        if (!streamingInfo.taskId) return null;
        const pollCount = streamingInfo.pollCount ?? getRetainedMediaPollCount(streamingInfo, retainedMediaPollCounts);
        return (
          <div className={`${containerClass} flex items-center gap-2`}>
            <Lottie
              animationData={mediaGeneratingAnimation}
              loop
              autoplay
              style={{ width: 36, height: 36 }}
            />
            <span className="text-sm font-medium text-secondary">
              {i18nService.t('mediaGeneratingVideo')}
            </span>
            {streamingInfo.taskId && (
              <span className="text-xs text-muted break-all">taskid:{streamingInfo.upstreamTaskId || streamingInfo.taskId}</span>
            )}
            {pollCount != null && (
              <span className="text-xs text-muted">
                {i18nService.t('mediaStatusQueryCount').replace('{count}', String(pollCount))}
              </span>
            )}
          </div>
        );
      })()}
      {isMediaStatusPollRunning(group) && isSessionStreaming && (() => {
        const streamingInfo = parseMediaStreamingInfo(group);
        const pollCount = streamingInfo.pollCount ?? getRetainedMediaPollCount(streamingInfo, retainedMediaPollCounts);
        const displayTaskId = streamingInfo.upstreamTaskId || streamingInfo.taskId;
        const mediaToolName = group.toolUse.metadata?.toolName || '';
        const isVideo = normalizeToolName(mediaToolName) === 'lobsteraivideogenerate';
        return (
          <div className={`${containerClass} flex items-center gap-2 flex-wrap`}>
            <Lottie
              animationData={mediaGeneratingAnimation}
              loop
              autoplay
              style={{ width: 36, height: 36 }}
            />
            <span className="text-sm font-medium text-secondary">
              {i18nService.t(isVideo ? 'mediaGeneratingVideo' : 'mediaGeneratingImage')}
            </span>
            {displayTaskId && (
              <span className="text-xs text-muted break-all">taskid:{displayTaskId}</span>
            )}
            {pollCount != null && (
              <span className="text-xs text-muted">
                {i18nService.t('mediaStatusQueryCount').replace('{count}', String(pollCount))}
              </span>
            )}
          </div>
        );
      })()}
    </>
  );

  const renderDetailBody = () => (
    <>
      {isBashTool ? (
            <div className="rounded-lg overflow-hidden border border-border">
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-surfaceInset">
                <div className="w-2.5 h-2.5 rounded-full bg-red-500" />
                <div className="w-2.5 h-2.5 rounded-full bg-yellow-500" />
                <div className="w-2.5 h-2.5 rounded-full bg-green-500" />
                <span className="ml-2 text-[10px] text-secondary font-medium">Terminal</span>
              </div>
              <div className="bg-surface-inset px-3 py-3 max-h-72 overflow-y-auto font-mono text-code">
                {toolInputDisplay && (
                  <div className="text-foreground">
                    <span className="text-primary select-none">$ </span>
                    <span className="whitespace-pre-wrap break-words">{toolInputDisplay}</span>
                  </div>
                )}
                {toolResult && (hasToolResultText || showNoDetailError) && (
                  <div className={`mt-1.5 whitespace-pre-wrap break-words ${
                    isToolError
                      ? 'text-red-400'
                      : hasToolResultText
                        ? 'text-secondary'
                        : 'text-muted italic'
                  }`}>
                    {displayToolResult}
                  </div>
                )}
                {!toolResult && !stopping && (
                  <div className="text-muted mt-1.5 italic">
                    {i18nService.t('coworkToolRunning')}
                    {isRunning && <ToolRunningElapsed startTimestamp={toolUse.timestamp} />}
                  </div>
                )}
              </div>
            </div>
          ) : activityPlan ? (
            <ActivityPlanDetail plan={activityPlan} mapDisplayText={mapDisplayText} />
          ) : isFileChange && nonSuccess && !unsettled ? (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-code text-red-500">
              {displayToolResult}
            </pre>
          ) : isEditWithDiff && diffDataList ? (
            <div className="space-y-2">
              {diffDataList.map((diff, idx) => (
                <DiffView
                  key={idx}
                  oldStr={diff.oldStr}
                  newStr={diff.newStr}
                  filePath={diff.filePath}
                />
              ))}
            </div>
          ) : fileContent !== null ? (
            <div className="overflow-hidden rounded-lg border border-border">
              <div className="flex items-center gap-2 bg-surfaceInset px-3 py-1.5 text-xs text-secondary">
                <span className="min-w-0 truncate">{toolInputSummary}</span>
                <span className="flex-shrink-0">{i18nService.t('coworkActivityWrittenContent')}</span>
              </div>
              <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-code text-foreground">
                {fileContent}
              </pre>
            </div>
          ) : (
            <div className="space-y-2">
              {toolInputDisplay && (
                <div>
                  <div className="text-[10px] font-medium text-muted uppercase tracking-wider mb-1">
                    {i18nService.t('coworkToolInput')}
                  </div>
                  <div className="max-h-48 overflow-y-auto">
                    <pre className="text-code text-foreground whitespace-pre-wrap break-words font-mono">
                      {toolInputDisplay}
                    </pre>
                  </div>
                </div>
              )}
              {toolResult && (hasToolResultText || showNoDetailError) && (
                <div>
                  <div className="text-[10px] font-medium text-muted uppercase tracking-wider mb-1">
                    {i18nService.t('coworkToolResult')}
                  </div>
                  <div className="max-h-64 overflow-y-auto">
                    <pre className={`text-code whitespace-pre-wrap break-words font-mono ${
                      isToolError
                        ? 'text-red-500'
                        : hasToolResultText
                          ? 'text-foreground'
                          : 'text-secondary italic'
                    }`}>
                      {displayToolResult}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          )}
    </>
  );

  if (mediaTaskPresentation?.showCard) {
    return <MediaTaskCard details={mediaTaskPresentation.details} startedAt={mediaTaskPresentation.startedAt}
      input={toolInput && typeof toolInput === 'object' ? toolInput as Record<string, unknown> : undefined} />;
  }

  if (rawToolName === EXIT_PLAN_MODE_TOOL_NAME) {
    const planMarkdown = toolInput && typeof toolInput === 'object' && typeof (toolInput as Record<string, unknown>).plan === 'string'
      ? ((toolInput as Record<string, unknown>).plan as string).trim()
      : '';
    if (planMarkdown) {
      const resultText = typeof displayToolResult === 'string' ? displayToolResult.toLowerCase() : '';
      const statusLabel = !toolResult
        ? i18nService.t('coworkPlanStatusPending')
        : isToolError
          ? i18nService.t('coworkPlanStatusRevision')
          : resultText.includes('dismissed')
            ? i18nService.t('coworkPlanStatusDismissed')
            : i18nService.t('coworkPlanStatusApproved');
      return (
        <div className="my-2">
          <ProposedPlanBlock
            content={planMarkdown}
            onImageClick={() => undefined}
            statusLabel={statusLabel}
          />
        </div>
      );
    }
  }

  if (variant === ActivityEntryVariant.Row) {
    const isRowLive = !stopping && (isLive ?? isRunning);
    const rowLiveDetail = isRowLive && !isExpanded ? getActivityLiveDetail(stepItem) : null;
    // Terminal output and diffs carry their own frame; anything else gets one
    // so it does not float loose under the step line.
    const hasOwnFrame = isBashTool || (!nonSuccess && (isEditWithDiff || fileContent !== null));
    return (
      <div>
        <ActivityStepLine
          kind={stepKind}
          label={stopping ? i18nService.t('coworkStopStepDetails')
            : !isRowLive && nonSuccess ? mapText(getActivityStepDoneLabel(stepItem))
              : getMediaCallLabel(isRowLive) ?? mapText(isRowLive ? getActivityCurrentActionText(stepItem) : getActivityStepDoneLabel(stepItem))}
          isLive={isRowLive}
          hasError={isToolError}
          isExpanded={isExpanded}
          onToggle={handleToggle}
          trailing={fileDetailDisclosure}
        />
        {rowLiveDetail && (
          <ActivityLiveDetailLine
            detail={{ ...rowLiveDetail, text: mapText(rowLiveDetail.text) }}
            kind={stepKind}
          />
        )}
        {footer && (
          <div className="mt-2">
            {footer}
          </div>
        )}
        {renderMediaRunningIndicators('mt-1')}
        {isExpanded && (
          <div className={`activity-row-detail mt-1.5 ${hasOwnFrame ? '' : 'rounded-lg border border-border px-4 py-3'}`}>
            {renderDetailBody()}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative py-1">
      {!isLastInSequence && (
        <div className="absolute left-[3.5px] top-[14px] bottom-[-8px] w-px bg-border" />
      )}
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={isExpanded}
        className="w-full flex items-start gap-2 text-left group relative z-10"
      >
        <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${
          isRunning
            ? 'bg-blue-500 animate-pulse'
            : !toolResult
              ? 'bg-blue-500'
              : isToolError
                ? 'bg-red-500'
                : 'bg-green-500'
        }`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`text-sm font-medium text-secondary ${isRunning ? 'shimmer-text' : ''}`}>
              {stopping ? i18nService.t('coworkStopStepDetails') : isFileChange || (!isRunning && nonSuccess)
                ? mapText(isRunning ? getActivityCurrentActionText(stepItem) : getActivityStepDoneLabel(stepItem))
                : getMediaCallLabel(isRunning) ?? toolName}
            </span>
            {toolInputSummary && !isFileChange && (
              <code className="text-code text-muted font-mono truncate max-w-full">
                {toolInputSummary}
              </code>
            )}
            {isFileChange && (
              <ActivityDetailDisclosure
                isExpanded={isExpanded}
                className="text-sm text-muted group-hover:text-secondary"
              />
            )}
          </div>
          {toolResult && !isRunning && !isTodoWriteTool && !isFileChange && (hasToolResultText || showNoDetailError) && (
            <div className={`text-xs mt-0.5 ${
              hasToolResultText
                ? 'text-muted'
                : showNoDetailError
                  ? 'text-red-500/80'
                  : 'text-muted'
            }`}>
              {hasToolResultText
                ? toolResultSummary
                : toolResultFallback}
            </div>
          )}
          {isRunning && (
            <div className="mt-0.5 flex min-w-0 items-baseline text-xs text-muted">
              {liveDetail?.kind === 'output' ? (
                <span className="min-w-0 truncate font-mono" data-activity-live-detail="output">
                  {liveDetail.text}
                </span>
              ) : (
                <span className="flex-shrink-0">
                  {i18nService.t(isGenerating ? 'coworkActivityLiveGenerating' : 'coworkToolRunning')}
                </span>
              )}
            </div>
          )}
        </div>
      </button>
      {footer && (
        <div className="ml-4 mt-2">
          {footer}
        </div>
      )}
      {renderMediaRunningIndicators('ml-4 mt-2')}
      {isExpanded && (
        <div className="ml-4 mt-2">
          {renderDetailBody()}
        </div>
      )}
    </div>
  );
};

export default ToolCallGroup;
