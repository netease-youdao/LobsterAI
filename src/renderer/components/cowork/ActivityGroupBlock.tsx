import { TranscriptView } from '@shared/dshEngine/transcriptView';
import React, { useMemo, useState } from 'react';

import { i18nService } from '../../services/i18n';
import { ActivityDetailDisclosure, ActivityStepLine } from './ActivityStepLine';
import { ActivityStepKind } from './constants';
import { bucketCount, reportConversationBlockAction } from './conversationAnalytics';
import {
  type ActivityChunkEntry,
  getActivityCurrentActionText,
  getActivityGroupHeaderLabel,
  getActivityGroupStepKind,
  getActivityGroupSummary,
  getActivityLiveStatusText,
  getActivityStepKind,
  getConsolidatedItemKey,
  getLiveActivityWindow,
  isActivityItemLive,
  shouldFoldActivityGroup,
} from './messageDisplayUtils';

/**
 * One run of consecutive agent work items (tool calls, thinking) between
 * pieces of reply text. Match DSH's stepGrouping while a desktop task is
 * loading. Other surfaces keep the original window of recent live steps.
 */
const ActivityGroupBlock: React.FC<{
  entries: ActivityChunkEntry[];
  transcriptView?: TranscriptView;
  isStreamingTurn?: boolean;
  /** The running turn's tail run: its latest steps stay on their own lines. */
  isLiveRun?: boolean;
  /** The tail's streaming text stopped growing, so its step no longer reads as live. */
  isTailStalled?: boolean;
  renderEntry: (entry: ActivityChunkEntry, isLive: boolean, expandFileDetails?: boolean) => React.ReactNode;
}> = ({ entries, transcriptView, isStreamingTurn, isLiveRun = false, isTailStalled = false, renderEntry }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isEarlierExpanded, setIsEarlierExpanded] = useState(false);

  const liveWindow = useMemo(
    () => (!transcriptView && isLiveRun ? getLiveActivityWindow(entries) : null),
    [entries, isLiveRun, transcriptView],
  );
  const entryItems = useMemo(() => entries.map((entry) => entry.item), [entries]);
  const isFolded = transcriptView
    ? transcriptView !== TranscriptView.Verbose && !(transcriptView === TranscriptView.Detailed && isStreamingTurn)
    : !isLiveRun && shouldFoldActivityGroup(entryItems);
  const folded = useMemo(() => (isFolded ? entries : []), [entries, isFolded]);
  const visible = isFolded ? [] : entries;
  const foldedItems = useMemo(() => (isFolded ? entryItems : []), [entryItems, isFolded]);
  const summary = useMemo(() => getActivityGroupSummary(foldedItems), [foldedItems]);
  const fileSteps = foldedItems.filter((item) => getActivityStepKind(item) === ActivityStepKind.Edit);
  const hasFileError = fileSteps.some((item) => item.type === 'tool_group'
    && Boolean(item.group.toolResult?.metadata?.isError || item.group.toolResult?.metadata?.error));

  const lastEntry = entries[entries.length - 1];
  // Only the running turn's tail run has live steps; its last step stops
  // reading as live once its streaming text has gone quiet.
  const isEntryLive = (entry: ActivityChunkEntry): boolean => (
    isLiveRun
    && isActivityItemLive(entry.item)
    && !(entry === lastEntry && isTailStalled)
  );
  const renderStep = (entry: ActivityChunkEntry) => (
    <React.Fragment key={getConsolidatedItemKey(entry.item)}>
      {renderEntry(entry, isEntryLive(entry), isFolded && getActivityStepKind(entry.item) === ActivityStepKind.Edit)}
    </React.Fragment>
  );

  const handleToggle = () => {
    const nextExpanded = !isExpanded;
    reportConversationBlockAction({
      actionType: nextExpanded ? 'activity_group_expand' : 'activity_group_collapse',
      blockType: 'activity_group',
      params: {
        stepCount: summary.stepCount,
        stepCountBucket: bucketCount(summary.stepCount),
        itemCount: folded.length,
        isStreaming: isLiveRun,
      },
    });
    setIsExpanded(nextExpanded);
  };

  if (liveWindow) {
    const { earlier, earlierStepCount, recent } = liveWindow;
    const handleEarlierToggle = () => {
      const nextExpanded = !isEarlierExpanded;
      reportConversationBlockAction({
        actionType: nextExpanded ? 'activity_earlier_expand' : 'activity_earlier_collapse',
        blockType: 'activity_group',
        params: {
          stepCount: earlierStepCount,
          stepCountBucket: bucketCount(earlierStepCount),
          itemCount: earlier.length,
          isStreaming: true,
        },
      });
      setIsEarlierExpanded(nextExpanded);
    };
    const earlierLabelKey = isEarlierExpanded
      ? (earlierStepCount === 1 ? 'coworkActivityHideEarlierStep' : 'coworkActivityHideEarlierSteps')
      : (earlierStepCount === 1 ? 'coworkActivityShowEarlierStep' : 'coworkActivityShowEarlierSteps');
    return (
      <div className="space-y-1" data-activity-run="live">
        {earlierStepCount > 0 && (
          <div data-activity-earlier-steps={earlierStepCount}>
            <ActivityStepLine
              label={i18nService.t(earlierLabelKey).replace('{count}', String(earlierStepCount))}
              isExpanded={isEarlierExpanded}
              onToggle={handleEarlierToggle}
              trailing={<ActivityDetailDisclosure isExpanded={isEarlierExpanded} />}
            />
            {isEarlierExpanded && (
              <div
                className="mt-2 max-h-[min(400px,50vh)] space-y-1 overflow-y-auto overscroll-y-auto text-sm"
                data-activity-folded-steps
              >
                {earlier.map(renderStep)}
              </div>
            )}
          </div>
        )}
        {recent.map(renderStep)}
      </div>
    );
  }

  const live = Boolean(transcriptView && isFolded && lastEntry && isEntryLive(lastEntry));
  const headerKind = live ? getActivityStepKind(lastEntry.item) : getActivityGroupStepKind(foldedItems);
  const headerLabel = () => {
    if (transcriptView && headerKind === ActivityStepKind.Thinking) {
      return i18nService.t(live ? 'coworkAnalyzingRequest' : 'coworkAnalyzedRequest');
    }
    if (!live) return getActivityGroupHeaderLabel(foldedItems);
    return transcriptView === TranscriptView.Compact
      ? getActivityLiveStatusText(lastEntry.item)
      : getActivityCurrentActionText(lastEntry.item);
  };

  return (
    <div className="space-y-1" data-activity-run={isLiveRun ? 'live' : 'settled'}>
      {folded.length > 0 && (
        <div data-activity-run-summary>
          <ActivityStepLine
            kind={headerKind}
            label={headerLabel()}
            isLive={live}
            hasError={hasFileError}
            isExpanded={isExpanded}
            onToggle={handleToggle}
            trailing={<ActivityDetailDisclosure isExpanded={isExpanded} />}
          />
          {isExpanded && (
            <div
              className="mt-2 max-h-[min(400px,50vh)] space-y-1 overflow-y-auto overscroll-y-auto text-sm"
              data-activity-folded-steps
            >
              {folded.map(renderStep)}
            </div>
          )}
        </div>
      )}
      {visible.map(renderStep)}
    </div>
  );
};

export default ActivityGroupBlock;
