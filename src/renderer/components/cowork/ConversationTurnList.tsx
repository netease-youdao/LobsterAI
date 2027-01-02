import { TranscriptView } from '@shared/dshEngine/transcriptView';
import React, { useMemo } from 'react';

import type { Artifact } from '../../types/artifact';
import { isConversationPreview } from '../../types/artifact';
import { type CoworkMessage, type CoworkSessionStatus, CoworkSessionStatusValue } from '../../types/cowork';
import type { MarketplaceKit } from '../../types/kit';
import type { Skill } from '../../types/skill';
import AssistantTurnBlock from './AssistantTurnBlock';
import LazyRenderTurn from './LazyRenderTurn';
import { buildMediaTaskPresentations } from './mediaTaskPresentation';
import type { ConversationTurn } from './messageDisplayUtils';
import {
  getTurnMessageIds,
} from './messageDisplayUtils';
import { getLastMessageSpeechTurnIndex, isMessageSpeechTurnCompleted } from './messageSpeech/eligibility';
import { getDisplayableConversationTurnUsage } from './turnUsageDisplay';
import UserMessageItem from './UserMessageItem';

export interface ConversationTurnRenderContext {
  turn: ConversationTurn;
  index: number;
  isLastTurn: boolean;
  turnMessageIds: Set<string>;
  turnArtifacts: Artifact[];
  mediaTaskPresentations: ReturnType<typeof buildMediaTaskPresentations>;
  showActivityIndicator: boolean;
  showAssistantBlock: boolean;
  turnCompleted: boolean;
  hasRunningSubagents: boolean;
  defaultUserMessage: React.ReactNode;
  defaultAssistantBlock: React.ReactNode;
}

export interface ConversationTurnPresentation {
  showActivityIndicator?: boolean;
  showAssistantBlock?: boolean;
  hasRunningSubagents?: boolean;
}

export interface ConversationTurnListProps {
  turns: ConversationTurn[];
  scrollContainerRef: React.RefObject<HTMLElement | null>;
  sessionId?: string;
  isStreaming?: boolean;
  sessionStatus?: CoworkSessionStatus;
  skills?: Skill[];
  marketplaceKits?: MarketplaceKit[];
  artifacts?: Artifact[];
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  mapDisplayText?: (value: string) => string;
  localServiceDirectory?: string;
  onOpenLocalService?: (artifact: Artifact) => void;
  onReEdit?: (message: CoworkMessage) => void;
  onLocateSelectedText?: (sourceMessageId: string) => void;
  enableMessageSpeech?: boolean;
  compactMeta?: boolean;
  readOnly?: boolean;
  transcriptView?: TranscriptView;
  className?: string;
  renderTurn?: (context: ConversationTurnRenderContext) => React.ReactNode;
  renderUserMessage?: (context: ConversationTurnRenderContext) => React.ReactNode;
  renderAssistantBlock?: (context: ConversationTurnRenderContext) => React.ReactNode;
  renderAfterTurn?: (context: ConversationTurnRenderContext) => React.ReactNode;
  getTurnActivityState?: (turn: ConversationTurn, index: number, isLastTurn: boolean) => {
    showActivityIndicator?: boolean;
    activityStartedAt?: number | null;
    activityStatusOverride?: string | null;
    awaitingRunStart?: boolean;
    isStoppingTurn?: boolean;
    hasRunningSubagents?: boolean;
    continuationMessageId?: string | null;
  } | undefined;
  renderEmpty?: React.ReactNode;
  renderTurnKey?: (turn: ConversationTurn, index: number) => string;
  shouldAlwaysRender?: (turn: ConversationTurn, index: number) => boolean;
  getTurnClassName?: (turn: ConversationTurn, index: number) => string | undefined;
  getTurnPresentation?: (
    turn: ConversationTurn,
    index: number,
    isLastTurn: boolean,
  ) => ConversationTurnPresentation | undefined;
}

const EMPTY_SKILLS: Skill[] = [];
const EMPTY_KITS: MarketplaceKit[] = [];
const EMPTY_ARTIFACTS: Artifact[] = [];

const ConversationTurnList: React.FC<ConversationTurnListProps> = ({
  turns,
  scrollContainerRef,
  sessionId,
  isStreaming = false,
  sessionStatus = isStreaming ? CoworkSessionStatusValue.Running : CoworkSessionStatusValue.Completed,
  skills = EMPTY_SKILLS,
  marketplaceKits = EMPTY_KITS,
  artifacts = EMPTY_ARTIFACTS,
  resolveLocalFilePath,
  mapDisplayText,
  localServiceDirectory,
  onOpenLocalService,
  onReEdit,
  onLocateSelectedText,
  enableMessageSpeech = false,
  compactMeta = false,
  readOnly = false,
  transcriptView,
  className,
  renderTurn,
  renderUserMessage,
  renderAssistantBlock,
  renderAfterTurn,
  getTurnActivityState,
  renderEmpty,
  renderTurnKey,
  shouldAlwaysRender,
  getTurnClassName,
  getTurnPresentation,
}) => {
  const mediaTaskPresentations = useMemo(() => buildMediaTaskPresentations(turns), [turns]);
  const lastMessageSpeechTurnIndex = useMemo(() => getLastMessageSpeechTurnIndex(turns), [turns]);

  if (turns.length === 0) {
    if (renderEmpty !== undefined) return renderEmpty;
    if (!isStreaming) return null;
    return (
      <div className={className} data-export-role="assistant-block">
        <AssistantTurnBlock
          turn={{ id: 'streaming-only', userMessage: null, assistantItems: [] }}
          resolveLocalFilePath={resolveLocalFilePath}
          showActivityIndicator
          transcriptView={transcriptView}
          showCopyButtons={false}
          isStreamingTurn
        />
      </div>
    );
  }

  return (
    <div className={className}>
      {turns.map((turn, index) => {
        const isLastTurn = index === turns.length - 1;
        const presentation = getTurnPresentation?.(turn, index, isLastTurn);
        const activityState = getTurnActivityState?.(turn, index, isLastTurn);
        const showActivityIndicator = activityState?.showActivityIndicator
          ?? presentation?.showActivityIndicator
          ?? (isStreaming && isLastTurn);
        const hasRunningSubagents = activityState?.hasRunningSubagents
          ?? presentation?.hasRunningSubagents
          ?? false;
        const turnCompleted = isMessageSpeechTurnCompleted(turn, {
          isLastTurn: index === lastMessageSpeechTurnIndex,
          sessionStatus,
          isStreaming,
          hasRunningSubagents,
        });
        const showAssistantBlock = presentation?.showAssistantBlock ?? (turn.assistantItems.length > 0
          || showActivityIndicator
          || Boolean(getDisplayableConversationTurnUsage(turn)));
        const turnMessageIds = getTurnMessageIds(turn);
        const turnArtifacts = artifacts.filter(
          artifact => turnMessageIds.has(artifact.messageId) && isConversationPreview(artifact),
        );
        const defaultUserMessage = turn.userMessage ? (
          <div data-export-role="user-message" className={isLastTurn ? 'animate-message-in' : undefined}>
            <UserMessageItem
              message={turn.userMessage}
              skills={skills}
              marketplaceKits={marketplaceKits}
              onReEdit={readOnly ? undefined : onReEdit}
              onLocateSelectedText={onLocateSelectedText}
            />
          </div>
        ) : null;
        const defaultAssistantBlock = showAssistantBlock ? (
          <div data-export-role="assistant-block" className={isLastTurn ? 'animate-message-in' : undefined}>
            <AssistantTurnBlock
              turn={turn}
              mediaTaskPresentations={mediaTaskPresentations}
              artifacts={turnArtifacts}
              resolveLocalFilePath={resolveLocalFilePath}
              mapDisplayText={mapDisplayText}
              localServiceDirectory={localServiceDirectory}
              onOpenLocalService={onOpenLocalService}
              transcriptView={transcriptView}
              turnCompleted={turnCompleted}
              showActivityIndicator={showActivityIndicator}
              activityStartedAt={activityState?.activityStartedAt ?? undefined}
              activityStatusOverride={activityState?.activityStatusOverride ?? undefined}
              awaitingRunStart={activityState?.awaitingRunStart ?? false}
              showCopyButtons={!isStreaming || !isLastTurn}
              isStreamingTurn={isStreaming && isLastTurn}
              isStoppingTurn={activityState?.isStoppingTurn ?? false}
              hasRunningSubagents={hasRunningSubagents}
              continuationMessageId={activityState?.continuationMessageId ?? undefined}
              compactMeta={compactMeta}
              enableMessageSpeech={enableMessageSpeech && turnCompleted}
            />
          </div>
        ) : null;
        const context: ConversationTurnRenderContext = {
          turn,
          index,
          isLastTurn,
          turnMessageIds,
          turnArtifacts,
          mediaTaskPresentations,
          showActivityIndicator,
          showAssistantBlock,
          turnCompleted,
          hasRunningSubagents,
          defaultUserMessage,
          defaultAssistantBlock,
        };
        const turnBody = renderTurn?.(context) ?? (
          <>
            {renderUserMessage?.(context) ?? defaultUserMessage}
            {renderAssistantBlock?.(context) ?? defaultAssistantBlock}
            {renderAfterTurn?.(context)}
          </>
        );
        const turnId = renderTurnKey?.(turn, index) ?? turn.id;
        const alwaysRender = shouldAlwaysRender?.(turn, index) ?? index >= turns.length - 3;
        return (
          <LazyRenderTurn
            key={turnId}
            sessionId={sessionId}
            turnId={turnId}
            alwaysRender={alwaysRender}
            data-turn-index={index}
            scrollContainerRef={scrollContainerRef}
            lastMessageId={Array.from(turnMessageIds).pop() ?? turn.userMessage?.id}
            className={getTurnClassName?.(turn, index)}
          >
            {turnBody}
          </LazyRenderTurn>
        );
      })}
    </div>
  );
};

export default ConversationTurnList;
