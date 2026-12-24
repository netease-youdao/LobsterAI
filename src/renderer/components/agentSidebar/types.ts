import type { AgentSource } from '@shared/agent/constants';

import type { Platform } from '../../../shared/platform';
import type { CoworkSessionStatus, SubagentSessionSummary } from '../../types/cowork';
import type { AgentSidebarIndicator, AgentSidebarItemKind, PinnedTaskSortMode } from './constants';

export interface AgentSidebarAgentSummary {
  id: string;
  name: string;
  icon: string;
  iconCustomized?: boolean;
  workingDirectory?: string;
  source?: AgentSource;
  presetId?: string;
  updateRevision?: number;
  enabled: boolean;
  pinned: boolean;
  pinOrder?: number | null;
  sortOrder?: number | null;
}

export interface AgentSidebarTaskNode {
  id: string;
  agentId: string;
  title: string;
  isScheduledTask: boolean;
  status: CoworkSessionStatus;
  pinned: boolean;
  pinOrder?: number | null;
  cwd?: string;
  parentSessionId?: string | null;
  parentSessionTitle?: string | null;
  isForkedTask?: boolean;
  forkGitBranch?: string | null;
  imPlatform?: Platform | null;
  isExternalDshSession?: boolean;
  readOnlyHistory?: boolean;
  itemKind?: AgentSidebarItemKind;
  delegatedRun?: SubagentSessionSummary;
  callerAgentId?: string | null;
  callerAgentName?: string | null;
  rootAgentId?: string | null;
  rootAgentName?: string | null;
  promotedSessionId?: string | null;
  updatedAt: number;
  createdAt: number;
  indicator: AgentSidebarIndicator;
  isSelected: boolean;
}

export interface AgentSidebarAgentNode extends AgentSidebarAgentSummary {
  isExpanded: boolean;
  isTaskListExpanded: boolean;
  canExpandTasks: boolean;
  canCollapseTasks: boolean;
  isLoadingTasks: boolean;
  hasLoadError: boolean;
  hasRunningTask: boolean;
  tasks: AgentSidebarTaskNode[];
}

export interface AgentSidebarPreferenceState {
  expandedAgentIds: string[];
  expandedTaskListAgentIds: string[];
  isPinnedSectionCollapsed?: boolean;
  pinnedTaskSortMode?: PinnedTaskSortMode;
  selectedAgentId?: string;
  selectedTaskId?: string;
}
