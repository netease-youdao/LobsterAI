import {
  ChevronRightIcon,
  ClipboardDocumentListIcon,
  ClockIcon,
  CommandLineIcon,
  DocumentTextIcon,
  GlobeAltIcon,
  LightBulbIcon,
  MagnifyingGlassIcon,
  PhotoIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import React from 'react';

import ComposeIcon from '../icons/ComposeIcon';
import SubagentIcon from '../icons/SubagentIcon';
import { ActivityStepKind } from './constants';
import type { ActivityLiveDetail } from './messageDisplayUtils';

const STEP_ICONS: Record<
  ActivityStepKind,
  React.ComponentType<{ className?: string }>
> = {
  [ActivityStepKind.Thinking]: LightBulbIcon,
  [ActivityStepKind.Command]: CommandLineIcon,
  [ActivityStepKind.Read]: DocumentTextIcon,
  // The app's own compose icon (new task / new agent), so writing a file
  // looks like creating anything else in LobsterAI.
  [ActivityStepKind.Edit]: ComposeIcon,
  [ActivityStepKind.Search]: MagnifyingGlassIcon,
  [ActivityStepKind.Web]: GlobeAltIcon,
  [ActivityStepKind.Media]: PhotoIcon,
  // The subagent panel's icon, so spawning and waiting on a subagent match it.
  [ActivityStepKind.Agent]: SubagentIcon,
  [ActivityStepKind.Todo]: ClipboardDocumentListIcon,
  [ActivityStepKind.Schedule]: ClockIcon,
  [ActivityStepKind.Tool]: WrenchScrewdriverIcon,
};

// Icons are sized in em so they follow the user's UI font size; a line's
// text starts past its icon (1em of text-sm) and the 0.375rem gap.
const ICON_TEXT_INDENT_CLASS = 'pl-[calc(var(--lobster-text-sm)+0.375rem)]';

const hasStepIcon = (kind: ActivityStepKind | undefined): kind is ActivityStepKind => (
  kind !== undefined
);

/**
 * One line of agent activity: a light gray icon and phrase that darkens on
 * hover. The whole line toggles its detail; expandable disclosures (thinking
 * rows, folded runs, file changes) carry a fold arrow. Non-step lines (such as
 * the turn's duration line) carry no leading icon.
 */
export const ActivityStepLine: React.FC<{
  kind?: ActivityStepKind;
  label: string;
  /** Optional secondary preview beside the label (e.g. settled thought first line). */
  summary?: string | null;
  isLive?: boolean;
  hasError?: boolean;
  isExpanded: boolean;
  onToggle: () => void;
  /** Right after the label/summary: a fold arrow. */
  trailing?: React.ReactNode;
}> = ({ kind, label, summary, isLive = false, hasError = false, isExpanded, onToggle, trailing }) => {
  const Icon = hasStepIcon(kind) ? STEP_ICONS[kind] : null;
  const hasSummary = Boolean(summary);
  const labelTruncateClass = hasSummary ? 'flex-shrink-0' : 'min-w-0 truncate';
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex max-w-full items-center gap-1.5 py-0.5 text-left text-sm text-muted transition-colors hover:text-secondary"
      aria-expanded={isExpanded}
      data-activity-step-kind={kind}
    >
      {Icon && (
        <span
          className={`flex flex-shrink-0 ${hasError ? 'text-red-500/80' : ''}`}
          aria-hidden="true"
          data-activity-step-error={hasError ? 'true' : undefined}
        >
          <Icon className="h-[1em] w-[1em]" />
        </span>
      )}
      {/* Live and settled labels are separate elements. Toggling the shimmer
          class on one span made its text color transition from transparent,
          so every step that finished blinked for 150ms. */}
      {isLive ? (
        <span key="live" data-activity-label="live" className={`shimmer-text ${labelTruncateClass}`}>
          {label}
        </span>
      ) : (
        <span key="settled" data-activity-label="settled" className={labelTruncateClass}>
          {label}
        </span>
      )}
      {hasSummary && (
        <>
          <span
            className="h-[2px] w-[2px] flex-shrink-0 rounded-full bg-current opacity-50"
            aria-hidden="true"
          />
          <span className="min-w-0 truncate opacity-75" data-activity-step-summary>
            {summary}
          </span>
        </>
      )}
      {trailing}
    </button>
  );
};

/** Visible fold arrow inside the step button, without nesting another button. */
export const ActivityDetailDisclosure: React.FC<{ isExpanded: boolean; className?: string }> = ({
  isExpanded,
  className = '',
}) => (
  <ChevronRightIcon
    className={`h-[0.9em] w-[0.9em] flex-shrink-0 transition-transform duration-200 ${
      isExpanded ? 'rotate-90' : ''
    } ${className}`.trim()}
    aria-hidden="true"
  />
);

/**
 * Muted preview under a live step line of what it is doing right now: the
 * tail of streaming reasoning, or the latest line a command printed.
 */
export const ActivityLiveDetailLine: React.FC<{
  detail: ActivityLiveDetail;
  kind?: ActivityStepKind;
}> = ({ detail, kind }) => (
  <div
    className={`mt-0.5 max-w-full text-xs leading-5 text-muted ${hasStepIcon(kind) ? ICON_TEXT_INDENT_CLASS : ''} ${
      detail.kind === 'reasoning' ? 'line-clamp-2 italic' : 'truncate font-mono'
    }`}
    aria-live="polite"
    data-activity-live-detail={detail.kind}
  >
    {detail.text}
  </div>
);
