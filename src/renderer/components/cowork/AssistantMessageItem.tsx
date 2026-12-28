import './assistantMessageMeta.css';

import { ClockIcon, EllipsisHorizontalIcon } from '@heroicons/react/24/outline';
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { stripAssistantImageDiagnostic } from '../../../shared/cowork/assistantImageDiagnostic';
import {
  type CoworkGoal,
  formatCoworkGoalCompletionDuration,
} from '../../../shared/cowork/goal';
import { ModelPresetId, parseModelPresetId } from '../../../shared/modelPresets/constants';
import { i18nService } from '../../services/i18n';
import type { CoworkMessage, CoworkMessageMetadata } from '../../types/cowork';
import { formatMessageDateTime, formatMessageShortDateTime } from '../../utils/tokenFormat';
import BalancedModelIcon from '../icons/BalancedModelIcon';
import GoalIcon from '../icons/GoalIcon';
import MessageForkIcon from '../icons/MessageForkIcon';
import MarkdownContent from '../MarkdownContent';
import { reportConversationMessageAction } from './conversationAnalytics';
import ImagePreviewModal, { type ImagePreviewSource } from './ImagePreviewModal';
import {
  collectMarkdownPreviewGallery,
  type ImagePreviewGalleryState,
} from './imagePreviewNavigation';
import { MessageActionButton, MessageCopyButton } from './MessageActionButton';
import {
  getMessageModelLabel,
  getMessageModelLabelParts,
  MEDIA_TOKEN_DISPLAY_RE,
} from './messageDisplayUtils';
import MessageSpeechButton from './messageSpeech/MessageSpeechButton';
import { resolveFixedPopoverPlacement, resolvePopoverBoundaryBounds } from './popoverPlacement';
import ProposedPlanBlock from './ProposedPlanBlock';
import { parseProposedPlanBlock } from './proposedPlanParser';

export { MessageCopyButton as CopyButton } from './MessageActionButton';

// Stays on one line: a narrow column shortens the date (assistantMessageMeta.css),
// then the model inside the parentheses gives way; nothing wraps.
// Every visible gap in the row is 12px: clickable items (usage chip, action
// buttons) cancel their hover padding with a matching negative margin, and the
// 26px action buttons around 14px icons leave the same 12px between icons.
export const MESSAGE_META_CLASS_NAME = 'cowork-message-meta mt-1 flex min-w-0 items-center gap-3 whitespace-nowrap text-[12px] font-normal leading-5 text-secondary select-none';
const MESSAGE_META_ACTION_CLASS_NAME = 'inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5';

const ForkButton: React.FC<{
  message: CoworkMessage;
  onFork: () => void;
}> = ({ message, onFork }) => (
  <MessageActionButton
    label={i18nService.t('coworkForkFromMessage')}
    onClick={(event) => {
      event.stopPropagation();
      reportConversationMessageAction({
        actionType: 'fork_from_assistant_message',
        message,
      });
      onFork();
    }}
    className={MESSAGE_META_ACTION_CLASS_NAME}
  >
    <MessageForkIcon className="h-3.5 w-3.5 shrink-0" />
  </MessageActionButton>
);

/** Time and model of a turn's meta row. */
export const MessageMetaDetails: React.FC<{
  timestamp: number;
  turnMetadata?: CoworkMessageMetadata | null;
}> = ({ timestamp, turnMetadata }) => {
  const modelLabel = getMessageModelLabelParts(turnMetadata);
  const isBalancedPreset = parseModelPresetId(turnMetadata?.modelPresetId) === ModelPresetId.Balanced;
  return (
    <>
      <span className="shrink-0 tabular-nums" title={formatMessageDateTime(timestamp)}>
        <span className="cowork-message-meta-full-date">{formatMessageDateTime(timestamp)}</span>
        <span className="cowork-message-meta-short-date">{formatMessageShortDateTime(timestamp)}</span>
      </span>
      {modelLabel && (
        <span className="inline-flex min-w-0 items-center gap-1 overflow-hidden" title={getMessageModelLabel(turnMetadata) ?? undefined}>
          {isBalancedPreset && <BalancedModelIcon className="h-3.5 w-3.5 shrink-0" />}
          {modelLabel.detail ? (
            <span className="flex min-w-0">
              <span className="shrink-0">{modelLabel.name}（</span>
              <span className="min-w-0 truncate">{modelLabel.detail}</span>
              <span className="shrink-0">）</span>
            </span>
          ) : (
            <span className="min-w-0 truncate">{modelLabel.name}</span>
          )}
        </span>
      )}
    </>
  );
};

const COMPACT_META_POPOVER_WIDTH_PX = 240;
const COMPACT_META_POPOVER_ESTIMATED_HEIGHT_PX = 120;
const COMPACT_META_POPOVER_GAP_PX = 6;
const COMPACT_META_POPOVER_MARGIN_PX = 12;

const CompactMetaOverflowButton: React.FC<{
  timestamp: number;
  turnMetadata?: CoworkMessageMetadata | null;
  turnUsageSlot?: React.ReactNode;
  goalCompletionLabel?: string | null;
}> = ({ timestamp, turnMetadata, turnUsageSlot, goalCompletionLabel }) => {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<React.CSSProperties>({});
  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const fullModelLabel = getMessageModelLabel(turnMetadata);
  const isBalancedPreset = parseModelPresetId(turnMetadata?.modelPresetId) === ModelPresetId.Balanced;

  const updatePosition = useCallback(() => {
    const anchorEl = triggerRef.current;
    if (!anchorEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const boundary = resolvePopoverBoundaryBounds(anchorEl);
    const placement = resolveFixedPopoverPlacement({
      anchor: rect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      desiredWidth: COMPACT_META_POPOVER_WIDTH_PX,
      estimatedHeight: COMPACT_META_POPOVER_ESTIMATED_HEIGHT_PX,
      gap: COMPACT_META_POPOVER_GAP_PX,
      margin: COMPACT_META_POPOVER_MARGIN_PX,
      boundary,
    });
    setPosition({
      width: placement.width,
      left: placement.left,
      ...(placement.direction === 'up'
        ? { bottom: placement.bottom }
        : { top: placement.top }),
      maxHeight: placement.maxHeight,
    });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const isInsideTurnUsagePopover = (target: EventTarget | null): boolean => (
      target instanceof Element && Boolean(target.closest('[data-turn-usage-popover="true"]'))
    );
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        (target instanceof Node && (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)))
        || isInsideTurnUsagePopover(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    const handleViewportChange = (event: Event) => {
      const target = event.target;
      if (
        (target instanceof Node && popoverRef.current?.contains(target))
        || isInsideTurnUsagePopover(target)
      ) {
        return;
      }
      setOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open]);

  return (
    <div ref={triggerRef} className="inline-flex shrink-0 items-center">
      <MessageActionButton
        label={i18nService.t('more')}
        pressed={open}
        onClick={(event) => {
          event.stopPropagation();
          if (!open) {
            updatePosition();
          }
          setOpen((prev) => !prev);
        }}
        className={MESSAGE_META_ACTION_CLASS_NAME}
      >
        <EllipsisHorizontalIcon className="h-4 w-4 shrink-0" />
      </MessageActionButton>
      {open && createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={i18nService.t('more')}
          className="fixed z-[90] flex animate-scale-in flex-col gap-1.5 rounded-xl border border-border bg-surface px-3 py-2.5 text-[12px] font-normal leading-5 text-secondary shadow-popover"
          style={position}
        >
          {goalCompletionLabel && (
            <div className="flex items-center gap-1.5 text-secondary">
              <GoalIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{goalCompletionLabel}</span>
            </div>
          )}
          <div className="flex items-center gap-1.5 tabular-nums">
            <ClockIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
            <span>{formatMessageDateTime(timestamp)}</span>
          </div>
          {fullModelLabel && (
            <div className="flex items-start gap-1.5 text-foreground">
              {isBalancedPreset && <BalancedModelIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-secondary" />}
              <span className="min-w-0 break-words">{fullModelLabel}</span>
            </div>
          )}
          {turnUsageSlot && (
            <div className="border-t border-border/70 pt-1.5 pl-2">
              {turnUsageSlot}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
};

/** Shared by a text reply and a stopped turn that has no final text reply. */
export const AssistantMessageMeta: React.FC<{
  message: CoworkMessage;
  copyContent: string;
  timestamp?: number;
  turnMetadata?: CoworkMessageMetadata | null;
  turnUsageSlot?: React.ReactNode;
  onFork?: (messageId: string) => void;
  enableMessageSpeech?: boolean;
  compactMeta?: boolean;
  goalCompletionLabel?: string | null;
}> = ({ message, copyContent, timestamp = message.timestamp, turnMetadata, turnUsageSlot, onFork,
  enableMessageSpeech = false, compactMeta = false, goalCompletionLabel }) => {
  if (compactMeta) {
    return (
      <div
        className="cowork-message-meta mt-1 -ml-1.5 flex min-w-0 items-center gap-0.5 text-[12px] font-normal leading-5 text-secondary select-none"
        data-cowork-search-exclude="true"
      >
        {onFork && <ForkButton message={message} onFork={() => onFork(message.id)} />}
        <MessageCopyButton
          className={MESSAGE_META_ACTION_CLASS_NAME}
          content={copyContent}
          disabled={!copyContent.trim()}
          onCopy={(result) => reportConversationMessageAction({
            actionType: 'copy_message',
            message,
            params: {
              result,
              copySource: 'assistant_message',
              copiedLength: copyContent.length,
            },
          })}
        />
        {enableMessageSpeech && (
          <MessageSpeechButton
            messageId={message.id}
            content={copyContent}
            className={MESSAGE_META_ACTION_CLASS_NAME}
          />
        )}
        <CompactMetaOverflowButton
          timestamp={timestamp}
          turnMetadata={turnMetadata}
          turnUsageSlot={turnUsageSlot}
          goalCompletionLabel={goalCompletionLabel}
        />
      </div>
    );
  }
  return (
    <div className={MESSAGE_META_CLASS_NAME} data-cowork-search-exclude="true">
      {goalCompletionLabel && (
        <span className="inline-flex shrink-0 items-center gap-1 text-secondary">
          <GoalIcon className="h-3.5 w-3.5" />
          <span>{goalCompletionLabel}</span>
        </span>
      )}
      <MessageMetaDetails timestamp={timestamp} turnMetadata={turnMetadata} />
      {turnUsageSlot}
      <div className="-ml-1.5 flex shrink-0 items-center">
        {onFork && <ForkButton message={message} onFork={() => onFork(message.id)} />}
        <MessageCopyButton
          className={MESSAGE_META_ACTION_CLASS_NAME}
          content={copyContent}
          disabled={!copyContent.trim()}
          onCopy={(result) => reportConversationMessageAction({
            actionType: 'copy_message',
            message,
            params: {
              result,
              copySource: 'assistant_message',
              copiedLength: copyContent.length,
            },
          })}
        />
        {enableMessageSpeech && <MessageSpeechButton messageId={message.id} content={copyContent} className={MESSAGE_META_ACTION_CLASS_NAME} />}
      </div>
    </div>
  );
};

export const getAssistantMessageParts = (content: string) => {
  const proposedPlan = parseProposedPlanBlock(stripAssistantImageDiagnostic(content));
  const displayContent = proposedPlan.visibleText.replace(MEDIA_TOKEN_DISPLAY_RE, '').trimEnd();
  return { proposedPlan, displayContent, copyContent: [displayContent, proposedPlan.planText].filter(Boolean).join('\n\n') };
};

export const getAssistantMessageCopyContent = (content: string): string => getAssistantMessageParts(content).copyContent;

export const getGoalCompletionLabel = (completedGoal?: CoworkGoal | null): string | null => {
  const goalCompletionDuration = completedGoal
    ? formatCoworkGoalCompletionDuration(completedGoal)
    : null;
  return goalCompletionDuration
    ? i18nService.t('coworkGoalCompletedIn').replace('{duration}', goalCompletionDuration)
    : null;
};

// ── AssistantMessageItem ─────────────────────────────────────────────────────

const AssistantMessageItemImpl: React.FC<{
  message: CoworkMessage;
  isGalleryImage?: (src: string) => boolean;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  mapDisplayText?: (value: string) => string;
  showCopyButton?: boolean;
  enableMessageSpeech?: boolean;
  compactMeta?: boolean;
  onFork?: (messageId: string) => void;
  turnMetadata?: CoworkMessageMetadata | null;
  completedGoal?: CoworkGoal | null;
  /** Finished turn's credit usage, shown in the meta row of its final reply. */
  turnUsageSlot?: React.ReactNode;
  planConfirmationMessageId?: string | null;
  onConfirmPlan?: (messageId: string) => void;
  onAdjustPlan?: (messageId: string) => void;
  forceMarkdownExpanded?: boolean;
  isStreaming?: boolean;
}> = ({
  message,
  isGalleryImage,
  resolveLocalFilePath,
  mapDisplayText,
  showCopyButton = false,
  enableMessageSpeech = false,
  compactMeta = false,
  onFork,
  turnMetadata,
  completedGoal,
  turnUsageSlot,
  planConfirmationMessageId,
  onConfirmPlan,
  onAdjustPlan,
  forceMarkdownExpanded = false,
  isStreaming = false,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const messageRef = useRef(message);
  messageRef.current = message;
  const [previewGallery, setPreviewGallery] = useState<ImagePreviewGalleryState | null>(null);
  const rawContent = mapDisplayText ? mapDisplayText(message.content) : message.content;
  const { proposedPlan, displayContent, copyContent } = getAssistantMessageParts(rawContent);
  const goalCompletionLabel = getGoalCompletionLabel(completedGoal);
  const showPlanConfirmationActions = planConfirmationMessageId === message.id;
  const handleImageClick = useCallback((image: ImagePreviewSource, element?: HTMLImageElement) => {
    reportConversationMessageAction({
      actionType: 'open_message_image',
      message: messageRef.current,
      params: {
        messageRole: 'assistant',
      },
    });
    setPreviewGallery(collectMarkdownPreviewGallery(containerRef.current, element, image));
  }, []);
  useEffect(() => {
    if (!proposedPlan.didNormalizePlanText) return;
    window.electron?.log?.fromRenderer?.(
      'debug',
      'AssistantMessageItem',
      `Normalized inline section labels in proposed plan ${message.id}.`,
    );
  }, [message.id, proposedPlan.didNormalizePlanText]);
  useEffect(() => {
    if (!proposedPlan.ignoredInlineOpenTagCount) return;
    window.electron?.log?.fromRenderer?.(
      'debug',
      'AssistantMessageItem',
      `Ignored ${proposedPlan.ignoredInlineOpenTagCount} inline proposed plan tag mention(s) before block in message ${message.id}.`,
    );
  }, [message.id, proposedPlan.ignoredInlineOpenTagCount]);
  const metaRow = showCopyButton ? (
    <AssistantMessageMeta
      message={message}
      copyContent={copyContent}
      turnMetadata={turnMetadata}
      turnUsageSlot={turnUsageSlot}
      onFork={onFork}
      enableMessageSpeech={enableMessageSpeech}
      compactMeta={compactMeta}
      goalCompletionLabel={goalCompletionLabel}
    />
  ) : null;
  return (
    <div
      ref={containerRef}
      className="relative focus:outline-none"
      data-cowork-assistant-message-id={message.id}
      data-cowork-search-message-id={message.id}
      tabIndex={showCopyButton ? 0 : undefined}
    >
      <div className="text-foreground">
        {displayContent && (
          <div>
            <MarkdownContent
              content={displayContent}
              hideImage={isGalleryImage}
              messageId={message.id}
              className="prose dark:prose-invert max-w-none"
              resolveLocalFilePath={resolveLocalFilePath}
              forceExpanded={forceMarkdownExpanded}
              isStreaming={isStreaming}
              onImageClick={handleImageClick}
            />
            {metaRow}
          </div>
        )}
        {proposedPlan.planText && (
          <div className={displayContent ? 'mt-4' : undefined}>
            <ProposedPlanBlock
              content={proposedPlan.planText}
              resolveLocalFilePath={resolveLocalFilePath}
              onImageClick={handleImageClick}
              showConfirmationActions={showPlanConfirmationActions}
              onConfirmExecution={showPlanConfirmationActions ? () => onConfirmPlan?.(message.id) : undefined}
              onAdjustPlan={showPlanConfirmationActions ? () => onAdjustPlan?.(message.id) : undefined}
              forceExpanded={forceMarkdownExpanded}
              isStreaming={isStreaming}
            />
          </div>
        )}
      </div>
      {!displayContent && metaRow}
      <ImagePreviewModal
        images={previewGallery?.images}
        currentIndex={previewGallery?.index ?? null}
        onIndexChange={(index) => setPreviewGallery((current) => (current ? { ...current, index } : null))}
        onClose={() => setPreviewGallery(null)}
      />
    </div>
  );
};

const AssistantMessageItem = memo(AssistantMessageItemImpl);
AssistantMessageItem.displayName = 'AssistantMessageItem';

export default AssistantMessageItem;
