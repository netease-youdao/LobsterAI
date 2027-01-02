/**
 * ConversationTurnsView — reusable conversation rendering component.
 * Used by both CoworkSessionDetail (main session) and SubagentSessionDetail.
 */
import type { TranscriptView } from '@shared/dshEngine/transcriptView';
import React, { useMemo } from 'react';

import type { Artifact } from '../../types/artifact';
import type { CoworkMessage, CoworkSessionStatus } from '../../types/cowork';
import type { MarketplaceKit } from '../../types/kit';
import type { Skill } from '../../types/skill';
import ConversationTurnList from './ConversationTurnList';
import { buildConversationTurns, buildDisplayItems } from './messageDisplayUtils';

const EMPTY_SKILLS: Skill[] = [];
const EMPTY_KITS: MarketplaceKit[] = [];
const EMPTY_ARTIFACTS: Artifact[] = [];

export interface ConversationTurnsViewProps {
  messages: CoworkMessage[];
  scrollContainerRef: React.RefObject<HTMLElement | null>;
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
  /** When true, enables the read-aloud speaker button on completed assistant turns */
  enableMessageSpeech?: boolean;
  /** When true, folds time/model/credits into a compact overflow popover on assistant replies */
  compactMeta?: boolean;
  /** When true, hides re-edit buttons and other interactive elements */
  readOnly?: boolean;
  /** Applies the same process/activity presentation used by the main conversation. */
  transcriptView?: TranscriptView;
  className?: string;
  /** Optional render props for additional per-turn attributes (e.g., data-rail-index, data-export-role) */
  renderTurnWrapper?: (props: {
    turn: ReturnType<typeof buildConversationTurns>[number];
    index: number;
    isLastTurn: boolean;
    children: React.ReactNode;
  }) => React.ReactNode;
}

const ConversationTurnsView: React.FC<ConversationTurnsViewProps> = ({
  messages,
  scrollContainerRef,
  isStreaming = false,
  sessionStatus,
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
  renderTurnWrapper,
}) => {
  const displayItems = useMemo(() => buildDisplayItems(messages), [messages]);
  const turns = useMemo(() => buildConversationTurns(displayItems), [displayItems]);
  return <ConversationTurnList
    turns={turns}
    scrollContainerRef={scrollContainerRef}
    isStreaming={isStreaming}
    sessionStatus={sessionStatus}
    skills={skills}
    marketplaceKits={marketplaceKits}
    artifacts={artifacts}
    resolveLocalFilePath={resolveLocalFilePath}
    mapDisplayText={mapDisplayText}
    localServiceDirectory={localServiceDirectory}
    onOpenLocalService={onOpenLocalService}
    onReEdit={onReEdit}
    onLocateSelectedText={onLocateSelectedText}
    enableMessageSpeech={enableMessageSpeech}
    compactMeta={compactMeta}
    readOnly={readOnly}
    transcriptView={transcriptView}
    className={className}
    renderTurn={renderTurnWrapper ? ({ turn, index, isLastTurn, defaultUserMessage, defaultAssistantBlock }) => (
      renderTurnWrapper({ turn, index, isLastTurn, children: <>{defaultUserMessage}{defaultAssistantBlock}</> })
    ) : undefined}
  />;
};

export default ConversationTurnsView;
