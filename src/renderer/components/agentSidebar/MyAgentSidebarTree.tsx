import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { AgentId, AgentSource } from '@shared/agent';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { agentService } from '../../services/agent';
import { coworkService } from '../../services/cowork';
import { i18nService } from '../../services/i18n';
import { RootState } from '../../store';
import {
  selectActiveDelegatedRun,
  selectCompletedUnreadSessionIds,
  selectCurrentSessionId,
  selectPendingPermissionSessionIds,
} from '../../store/selectors/coworkSelectors';
import { dismissDeletedDelegatedRun, setActiveDelegatedRun, setDraftCollaborationMode } from '../../store/slices/coworkSlice';
import { CoworkCollaborationMode } from '../../types/cowork';
import { getAgentDisplayName, isDefaultAgentId } from '../../utils/agentDisplay';
import AgentCreateModal from '../agent/AgentCreateModal';
import AgentSettingsPanel from '../agent/AgentSettingsPanel';
import {
  type CoworkOpenAgentTaskSlotEventDetail,
  type CoworkOpenShareOptionsEventDetail,
  CoworkShortcutDirection,
  type CoworkSwitchAgentEventDetail,
  CoworkUiEvent,
} from '../cowork/constants';
import { requestSubagentSelection } from '../cowork/pendingSubagentSelection';
import AgentSidebarFilteredView from './AgentSidebarFilteredView';
import AgentTaskRow from './AgentTaskRow';
import AgentTreeNode, { AgentAvatar } from './AgentTreeNode';
import {
  type AgentSidebarBatchItem,
  createSessionBatchItem,
  createSessionBatchKey,
} from './batchSelection';
import { AgentSidebarItemKind, AgentTaskRowVariant } from './constants';
import MyAgentSidebarHeader from './MyAgentSidebarHeader';
import PinnedTasksSection from './PinnedTasksSection';
import {
  type AgentSidebarActivityItem,
  isSidebarTaskFilterActive,
  type SidebarTaskFilter,
} from './taskFilter';
import type { AgentSidebarAgentNode, AgentSidebarTaskNode } from './types';
import { buildDelegatedTaskNode, mergeAgentSidebarTaskNodes } from './useAgentDelegatedRuns';
import { toAgentSidebarTaskNode, useAgentSidebarState } from './useAgentSidebarState';
import { useSidebarTaskFilterResults } from './useSidebarTaskFilterResults';

interface MyAgentSidebarTreeProps {
  isBatchMode: boolean;
  batchAgentId: string | null;
  deletedSessionIds: string[];
  selectedKeys: Set<string>;
  taskFilter: SidebarTaskFilter;
  onTaskFilterChange: (filter: SidebarTaskFilter) => void;
  onClearTaskFilter: () => void;
  onShowCowork: () => void;
  onTaskSelected?: (params: {
    agentType: 'main' | 'custom';
    isCurrentSession: boolean;
    taskStatus: string;
  }) => void;
  onSidebarAction?: (actionType: string, params?: {
    agentType?: 'main' | 'custom';
    hasActiveSubagent?: boolean;
    isCurrentSession?: boolean;
    isCurrentSubagent?: boolean;
    isExpanded?: boolean;
    isPinned?: boolean;
    result?: 'success' | 'failed';
    subagentStatus?: string;
    targetPinned?: boolean;
    taskStatus?: string;
    visibleTaskCount?: number;
  }) => void;
  onToggleSelection: (selectionKey: string, agentId: string) => void;
  onEnterBatchMode: (sessionId: string, agentId: string) => void;
  onBatchSelectableItemsChange: (items: AgentSidebarBatchItem[]) => void;
}

const logTaskNavigationIssue = (
  level: 'warn' | 'error',
  message: string,
  error?: unknown,
): void => {
  if (level === 'error') {
    console.error(`[AgentSidebar] ${message}`, error);
  } else {
    console.warn(`[AgentSidebar] ${message}`);
  }
  const persistedMessage = error === undefined
    ? message
    : `${message} error=${error instanceof Error ? error.message : String(error)}`;
  try {
    window.electron?.log?.fromRenderer?.(level, 'AgentSidebar', persistedMessage);
  } catch {
    // Best-effort renderer diagnostics only.
  }
};

const SortableAgentNode: React.FC<{
  agent: AgentSidebarAgentNode;
  disabled: boolean;
  children: React.ReactNode;
}> = ({ agent, disabled, children }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: agent.id, disabled });
  const verticalTransform = transform
    ? `translate3d(0, ${Math.round(transform.y)}px, 0)`
    : undefined;

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: verticalTransform,
        transition,
      }}
      className={`${disabled ? '' : 'cursor-grab active:cursor-grabbing'} ${isDragging ? 'relative z-50 opacity-80' : ''}`}
      {...(disabled ? {} : attributes)}
      {...listeners}
    >
      {children}
    </div>
  );
};

const MyAgentSidebarTree: React.FC<MyAgentSidebarTreeProps> = ({
  isBatchMode,
  batchAgentId,
  deletedSessionIds,
  selectedKeys,
  taskFilter,
  onTaskFilterChange,
  onClearTaskFilter,
  onShowCowork,
  onTaskSelected,
  onSidebarAction,
  onToggleSelection,
  onEnterBatchMode,
  onBatchSelectableItemsChange,
}) => {
  const hasInstalledExperts = useSelector((state: RootState) => state.agent.agents.some(agent => agent.source === AgentSource.Preset));
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const dispatch = useDispatch();
  const currentSessionId = useSelector(selectCurrentSessionId);
  const activeDelegatedRun = useSelector(selectActiveDelegatedRun);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createAgentSource, setCreateAgentSource] = useState<'home_agent_sidebar' | 'home_agent_sidebar_empty'>(
    'home_agent_sidebar',
  );
  const [settingsAgentId, setSettingsAgentId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const {
    agentNodes,
    pinnedTaskItems,
    isPinnedSectionCollapsed,
    pinnedTaskSortMode,
    taskStatusCounts,
    patchTaskPreview,
    removeTaskPreview,
    removeTaskPreviews,
    removeDelegatedRunPreview,
    reorderPinnedTasks,
    removeAgentTaskPreviews,
    retryLoadTasks,
    loadMoreTasks,
    expandAgent,
    collapseAgent,
    expandTasks,
    collapseTasks,
    toggleAgentExpanded,
    togglePinnedSectionCollapsed,
    expandPinnedSection,
    setPinnedTaskSortMode,
  } = useAgentSidebarState(taskFilter.showScheduled !== false, taskFilter.showDelegated !== false);
  const isTaskFilterActive = isSidebarTaskFilterActive(taskFilter);
  const filterResults = useSidebarTaskFilterResults(taskFilter);
  const completedUnreadSessionIds = useSelector(selectCompletedUnreadSessionIds);
  const pendingPermissionSessionIds = useSelector(selectPendingPermissionSessionIds);
  const filteredItems = useMemo<AgentSidebarActivityItem[]>(() => {
    if (!isTaskFilterActive) return [];
    const agentById = new Map(agentNodes.map(agent => [agent.id, agent]));
    const deletedIds = new Set(deletedSessionIds);
    const completedUnreadSet = new Set(completedUnreadSessionIds);
    const pendingPermissionSet = new Set(pendingPermissionSessionIds);
    const sessions = filterResults.sessions
      .filter(session => !deletedIds.has(session.id))
      .map(session => toAgentSidebarTaskNode(session, currentSessionId, completedUnreadSet, pendingPermissionSet));
    const delegated = filterResults.delegatedRuns
      .filter(run => !deletedIds.has(run.parentSessionId))
      .map(run => buildDelegatedTaskNode(run, activeDelegatedRun?.id ?? null, agentNodes));
    return mergeAgentSidebarTaskNodes(sessions, delegated).flatMap(task => {
      // Tasks of disabled or removed agents have no row in the sidebar either.
      const agent = agentById.get(task.agentId);
      return agent ? [{ agent, task }] : [];
    });
  }, [
    activeDelegatedRun?.id,
    agentNodes,
    completedUnreadSessionIds,
    currentSessionId,
    deletedSessionIds,
    filterResults.delegatedRuns,
    filterResults.sessions,
    isTaskFilterActive,
    pendingPermissionSessionIds,
  ]);

  const getAgentType = useCallback((agentId: string): 'main' | 'custom' => (
    isDefaultAgentId(agentId) ? 'main' : 'custom'
  ), []);

  const getTaskActionParams = useCallback((task: AgentSidebarTaskNode, hasActiveSubagent?: boolean) => ({
    agentType: getAgentType(task.agentId),
    hasActiveSubagent,
    isCurrentSession: task.id === currentSessionId,
    isPinned: task.pinned,
    taskStatus: task.status,
  }), [currentSessionId, getAgentType]);

  useEffect(() => {
    void agentService.loadAgents();
  }, []);

  useEffect(() => {
    if (!hasInstalledExperts) return undefined;
    // ExpertStore coalesces requests and caches results across focus changes.
    const refresh = () => { void agentService.loadExpertCatalog().catch(() => {}); };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [hasInstalledExperts]);

  const handleSelectTask = useCallback(async (task: AgentSidebarTaskNode) => {
    if (task.itemKind === AgentSidebarItemKind.DelegatedRun && task.delegatedRun) {
      onTaskSelected?.({
        agentType: isDefaultAgentId(task.agentId) ? 'main' : 'custom',
        isCurrentSession: activeDelegatedRun?.id === task.id,
        taskStatus: task.status,
      });
      if (task.agentId !== currentAgentId) {
        agentService.switchAgent(task.agentId);
        void coworkService.loadSessions(task.agentId);
      }
      dispatch(setActiveDelegatedRun(task.delegatedRun));
      onShowCowork();
      return null;
    }

    onTaskSelected?.({
      agentType: isDefaultAgentId(task.agentId) ? 'main' : 'custom',
      isCurrentSession: task.id === currentSessionId,
      taskStatus: task.status,
    });
    try {
      if (task.agentId !== currentAgentId) {
        agentService.switchAgent(task.agentId, { targetSessionId: task.id });
        await coworkService.loadSessions(task.agentId);
      }
      onShowCowork();
      // Clear subagent detail view so the main session detail is shown
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.SelectSubagent, { detail: null }));
      const session = await coworkService.loadSession(task.id);
      if (!session) {
        logTaskNavigationIssue(
          'warn',
          `failed to open task session ${task.id} for agent ${task.agentId}.`,
        );
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: i18nService.t('sidebarTaskOpenFailed'),
        }));
      }
      return session;
    } catch (error) {
      logTaskNavigationIssue(
        'error',
        `task navigation rejected for session ${task.id} and agent ${task.agentId}.`,
        error,
      );
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('sidebarTaskOpenFailed'),
      }));
      return null;
    } finally {
      coworkService.finishSessionNavigation(task.id);
    }
  }, [activeDelegatedRun?.id, currentAgentId, currentSessionId, dispatch, onShowCowork, onTaskSelected]);

  const handleOpenDelegatedSource = useCallback(async (task: AgentSidebarTaskNode) => {
    const run = task.delegatedRun;
    if (!run?.parentSessionId) return;
    const sourceAgentId = run.rootAgentId?.trim() || run.parentAgentId?.trim() || AgentId.Main;
    try {
      if (sourceAgentId !== currentAgentId) {
        agentService.switchAgent(sourceAgentId, { targetSessionId: run.parentSessionId });
        await coworkService.loadSessions(sourceAgentId);
      }
      onShowCowork();
      await coworkService.loadSession(run.parentSessionId, {
        beforeApply: () => requestSubagentSelection(run),
      });
    } finally {
      coworkService.finishSessionNavigation(run.parentSessionId);
    }
  }, [currentAgentId, onShowCowork]);

  const handlePromoteDelegatedRun = useCallback((task: AgentSidebarTaskNode) => {
    const run = task.delegatedRun;
    if (!run) return;
    onShowCowork();
    void coworkService.promoteDelegatedRun({ parentSessionId: run.parentSessionId, runId: run.id });
  }, [onShowCowork]);

  useEffect(() => {
    const handleSwitchAgent = (event: Event) => {
      const detail = (event as CustomEvent<CoworkSwitchAgentEventDetail>).detail;
      const direction = detail?.direction;
      if (!direction || agentNodes.length === 0) return;

      const currentIndex = agentNodes.findIndex((agent) => agent.id === currentAgentId);
      const fallbackIndex = direction === CoworkShortcutDirection.Next ? 0 : agentNodes.length - 1;
      const nextIndex = currentIndex < 0
        ? fallbackIndex
        : direction === CoworkShortcutDirection.Next
          ? (currentIndex + 1) % agentNodes.length
          : (currentIndex - 1 + agentNodes.length) % agentNodes.length;
      const targetAgent = agentNodes[nextIndex];
      if (!targetAgent) return;

      void (async () => {
        if (targetAgent.id !== currentAgentId) {
          agentService.switchAgent(targetAgent.id);
          await coworkService.loadSessions(targetAgent.id);
        }
        expandAgent(targetAgent.id);
        onShowCowork();
        window.dispatchEvent(new CustomEvent(CoworkUiEvent.SelectSubagent, { detail: null }));
      })();
    };

    const handleShowCurrentAgentTasks = () => {
      // Equivalent to clicking the agent title while collapsed: reveal the preview task list only.
      expandAgent(currentAgentId);
      onShowCowork();
    };

    const handleCollapseCurrentAgentTasks = () => {
      // Fold every expansion under the agent: the "show more" state and the agent node itself.
      collapseTasks(currentAgentId);
      collapseAgent(currentAgentId);
      onShowCowork();
    };

    let cancelled = false;
    const handleOpenAgentTaskSlot = (event: Event) => {
      const slot = (event as CustomEvent<CoworkOpenAgentTaskSlotEventDetail>).detail?.slot;
      if (!Number.isInteger(slot) || slot < 1) return;

      void (async () => {
        expandAgent(currentAgentId);
        void expandTasks(currentAgentId);
        const result = await coworkService.listSessionsForAgentPreview(currentAgentId, slot, 0, taskFilter.showScheduled !== false);
        if (cancelled) return;
        const session = result.sessions?.[slot - 1];
        if (!result.success || !session) {
          window.dispatchEvent(new CustomEvent('app:showToast', {
            detail: i18nService.t('shortcutAgentTaskSlotUnavailable').replace('{slot}', String(slot)),
          }));
          return;
        }

        const agentId = session.agentId?.trim() || AgentId.Main;
        try {
          if (agentId !== currentAgentId) {
            agentService.switchAgent(agentId, { targetSessionId: session.id });
            await coworkService.loadSessions(agentId);
          }
          onShowCowork();
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.SelectSubagent, { detail: null }));
          await coworkService.loadSession(session.id);
        } finally {
          coworkService.finishSessionNavigation(session.id);
        }
      })();
    };

    window.addEventListener(CoworkUiEvent.ShortcutSwitchAgent, handleSwitchAgent);
    window.addEventListener(CoworkUiEvent.ShortcutShowCurrentAgentTasks, handleShowCurrentAgentTasks);
    window.addEventListener(CoworkUiEvent.ShortcutCollapseCurrentAgentTasks, handleCollapseCurrentAgentTasks);
    window.addEventListener(CoworkUiEvent.ShortcutOpenAgentTaskSlot, handleOpenAgentTaskSlot);
    return () => {
      cancelled = true;
      window.removeEventListener(CoworkUiEvent.ShortcutSwitchAgent, handleSwitchAgent);
      window.removeEventListener(CoworkUiEvent.ShortcutShowCurrentAgentTasks, handleShowCurrentAgentTasks);
      window.removeEventListener(CoworkUiEvent.ShortcutCollapseCurrentAgentTasks, handleCollapseCurrentAgentTasks);
      window.removeEventListener(CoworkUiEvent.ShortcutOpenAgentTaskSlot, handleOpenAgentTaskSlot);
    };
  }, [taskFilter.showScheduled, agentNodes, collapseAgent, collapseTasks, currentAgentId, expandAgent, expandTasks, onShowCowork]);

  const handleDeleteTask = async (task: AgentSidebarTaskNode) => {
    if (task.itemKind === AgentSidebarItemKind.DelegatedRun && task.delegatedRun) {
      const result = await coworkService.deleteDelegatedRun(task.delegatedRun.parentSessionId, task.delegatedRun.id);
      onSidebarAction?.(result.success ? 'task_delete_success' : 'task_delete_failed', {
        ...getTaskActionParams(task),
        result: result.success ? 'success' : 'failed',
      });
      if (!result.success) throw new Error(result.error || i18nService.t('deleteTaskFailed'));
      removeDelegatedRunPreview(task.id);
      dispatch(dismissDeletedDelegatedRun(task.id));
      return;
    }

    const result = await coworkService.deleteSessionWithResult(task.id);
    onSidebarAction?.(result.success ? 'task_delete_success' : 'task_delete_failed', {
      ...getTaskActionParams(task),
      result: result.success ? 'success' : 'failed',
    });
    if (!result.success) throw new Error(result.error || i18nService.t('deleteTaskFailed'));
    removeTaskPreview(task.id);
  };

  const handleToggleTaskPin = async (task: AgentSidebarTaskNode, pinned: boolean) => {
    const result = await coworkService.setSessionPinned(task.id, pinned);
    onSidebarAction?.('task_pin_toggle', {
      ...getTaskActionParams(task),
      result: result.success ? 'success' : 'failed',
      targetPinned: pinned,
    });
    if (result.success) {
      patchTaskPreview(
        task.id,
        { pinned, pinOrder: result.pinOrder },
        { preserveUpdatedAt: true, fallbackTask: task },
      );
      if (pinned) {
        expandPinnedSection();
      }
    }
  };

  const handleReorderPinnedTasks = useCallback(async (orderedSessionIds: string[]) => {
    const updated = await reorderPinnedTasks(orderedSessionIds);
    onSidebarAction?.('task_pin_reorder', {
      result: updated ? 'success' : 'failed',
      visibleTaskCount: orderedSessionIds.length,
    });
    if (!updated) {
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('myAgentSidebarPinnedReorderFailed'),
      }));
    }
  }, [onSidebarAction, reorderPinnedTasks]);

  const handleRenameTask = async (task: AgentSidebarTaskNode, title: string) => {
    const renamed = await coworkService.renameSession(task.id, title);
    onSidebarAction?.('task_rename_submit', {
      ...getTaskActionParams(task),
      result: renamed ? 'success' : 'failed',
    });
    if (renamed) {
      patchTaskPreview(task.id, { title }, { preserveUpdatedAt: true });
    }
  };

  const handleShareTask = async (task: AgentSidebarTaskNode) => {
    onSidebarAction?.('task_share_open', getTaskActionParams(task));
    const session = await handleSelectTask(task);
    if (!session) return;

    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent<CoworkOpenShareOptionsEventDetail>(
        CoworkUiEvent.OpenShareOptions,
        { detail: { sessionId: task.id } },
      ));
    }, 0);
  };

  const handleEnterBatchMode = (task: AgentSidebarTaskNode) => {
    if (task.agentId !== currentAgentId) {
      agentService.switchAgent(task.agentId);
      void coworkService.loadSessions(task.agentId);
    }
    onEnterBatchMode(task.id, task.agentId);
  };

  const handleCreateTask = async (agent: AgentSidebarAgentNode) => {
    onSidebarAction?.('agent_create_task', {
      agentType: getAgentType(agent.id),
      isExpanded: agent.isExpanded,
      isPinned: agent.pinned,
    });
    if (agent.id !== currentAgentId) {
      agentService.switchAgent(agent.id);
      await coworkService.loadSessions(agent.id);
    }
    coworkService.clearSession({ restoreAgentSkills: true });
    dispatch(setDraftCollaborationMode({
      draftKey: '__home__',
      mode: CoworkCollaborationMode.Default,
    }));
    onShowCowork();
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, {
        detail: { clear: false, resetCollaborationMode: true },
      }));
    }, 0);
  };

  const handleDeleteAgent = async (agent: AgentSidebarAgentNode) => {
    if (isDefaultAgentId(agent.id)) return;
    const deleted = await agentService.deleteAgent(agent.id);
    onSidebarAction?.(deleted ? 'agent_delete_success' : 'agent_delete_failed', {
      agentType: getAgentType(agent.id),
      isPinned: agent.pinned,
      result: deleted ? 'success' : 'failed',
    });
    if (deleted) {
      removeAgentTaskPreviews(agent.id);
    }
    if (deleted && settingsAgentId === agent.id) {
      setSettingsAgentId(null);
    }
    if (!deleted) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('agentDeleteFailed') }));
    }
  };

  const handleToggleAgentPin = async (agent: AgentSidebarAgentNode, pinned: boolean) => {
    const updated = await agentService.updateAgent(agent.id, { pinned });
    onSidebarAction?.('agent_pin_toggle', {
      agentType: getAgentType(agent.id),
      isPinned: agent.pinned,
      result: updated ? 'success' : 'failed',
      targetPinned: pinned,
    });
    if (!updated) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('agentPinFailed') }));
    }
  };

  const pinnedAgentNodes = agentNodes.filter((agent) => agent.pinned);
  const projectAgentNodes = agentNodes.filter((agent) => !agent.pinned);
  const hasPinnedAgents = pinnedAgentNodes.length > 0;

  const handleReorderAgents = useCallback(async (
    activeId: string,
    overId: string,
    groupAgents: AgentSidebarAgentNode[],
  ) => {
    const oldIndex = groupAgents.findIndex((agent) => agent.id === activeId);
    const newIndex = groupAgents.findIndex((agent) => agent.id === overId);
    if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;

    const reorderedGroupIds = arrayMove(groupAgents.map((agent) => agent.id), oldIndex, newIndex);
    const pinnedIds = groupAgents[0]?.pinned
      ? reorderedGroupIds
      : pinnedAgentNodes.map((agent) => agent.id);
    const projectIds = groupAgents[0]?.pinned
      ? projectAgentNodes.map((agent) => agent.id)
      : reorderedGroupIds;
    const updated = await agentService.reorderAgents([...pinnedIds, ...projectIds]);
    if (!updated) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: i18nService.t('agentReorderFailed') }));
    }
  }, [pinnedAgentNodes, projectAgentNodes]);

  const renderAgentNode = (agent: AgentSidebarAgentNode) => (
    <SortableAgentNode
      key={agent.id}
      agent={agent}
      disabled={agent.isExpanded || isBatchMode}
    >
      <AgentTreeNode
        agent={agent}
        isCurrentAgent={agent.id === currentAgentId}
        isBatchMode={isBatchMode}
        batchAgentId={batchAgentId}
        selectedKeys={selectedKeys}
        showBatchOption
        onToggleExpanded={toggleAgentExpanded}
        onEditAgent={(agent) => {
          onSidebarAction?.('agent_edit', {
            agentType: getAgentType(agent.id),
            isExpanded: agent.isExpanded,
            isPinned: agent.pinned,
          });
          setSettingsAgentId(agent.id);
        }}
        onCreateTask={(agent) => void handleCreateTask(agent)}
        onDeleteAgent={handleDeleteAgent}
        onToggleAgentPin={handleToggleAgentPin}
        onRetryLoadTasks={(agentId) => {
          const targetAgent = agentNodes.find((item) => item.id === agentId);
          onSidebarAction?.('task_list_retry_load', {
            agentType: getAgentType(agentId),
            visibleTaskCount: targetAgent?.tasks.length,
          });
          void retryLoadTasks(agentId);
        }}
        onLoadMoreTasks={(agentId) => {
          const targetAgent = agentNodes.find((item) => item.id === agentId);
          onSidebarAction?.('task_list_expand_more', {
            agentType: getAgentType(agentId),
            visibleTaskCount: targetAgent?.tasks.length,
          });
          void loadMoreTasks(agentId);
        }}
        onCollapseTasks={(agentId) => {
          const targetAgent = agentNodes.find((item) => item.id === agentId);
          onSidebarAction?.('task_list_collapse', {
            agentType: getAgentType(agentId),
            visibleTaskCount: targetAgent?.tasks.length,
          });
          collapseTasks(agentId);
        }}
        onSelectTask={(task) => void handleSelectTask(task)}
        onDeleteTask={handleDeleteTask}
        onShareTask={handleShareTask}
        onToggleTaskPin={handleToggleTaskPin}
        onRenameTask={handleRenameTask}
        onToggleSelection={onToggleSelection}
        onEnterBatchMode={handleEnterBatchMode}
        onOpenDelegatedSource={(task) => void handleOpenDelegatedSource(task)}
        onPromoteDelegatedRun={handlePromoteDelegatedRun}
        onSidebarAction={onSidebarAction}
        getTaskActionParams={getTaskActionParams}
      />
    </SortableAgentNode>
  );

  const renderPinnedTask = (item: AgentSidebarActivityItem) => {
    const { agent, task } = item;
    const agentName = getAgentDisplayName(agent);

    return (
      <AgentTaskRow
        key={`pinned:${task.id}`}
        task={task}
        variant={AgentTaskRowVariant.Pinned}
        isBatchMode={false}
        isSelected={false}
        hoverMeta={{
          agentName,
          agentIcon: <AgentAvatar agent={agent} className="h-3.5 w-3.5" />,
          agentWorkingDirectory: agent.workingDirectory,
        }}
        isSelectionDisabled={isBatchMode}
        showBatchOption={false}
        onSelect={() => void handleSelectTask(task)}
        onDelete={() => handleDeleteTask(task)}
        onShare={() => handleShareTask(task)}
        onTogglePin={(pinned) => handleToggleTaskPin(task, pinned)}
        onRename={(title) => handleRenameTask(task, title)}
        onToggleSelection={() => onToggleSelection(createSessionBatchKey(task.id), task.agentId)}
        onEnterBatchMode={() => handleEnterBatchMode(task)}
        onSidebarAction={onSidebarAction}
        analyticsParams={getTaskActionParams(task)}
      />
    );
  };

  const renderActivityTask = (item: AgentSidebarActivityItem) => {
    const { agent, task } = item;
    const agentName = getAgentDisplayName(agent);
    const isBatchAgent = isBatchMode && batchAgentId === agent.id;
    const isOutsideBatchAgent = isBatchMode && batchAgentId !== null && batchAgentId !== agent.id;

    return (
      <AgentTaskRow
        key={task.id}
        task={task}
        variant={AgentTaskRowVariant.Activity}
        isBatchMode={isBatchAgent}
        isSelected={selectedKeys.has(createSessionBatchKey(task.id))}
        contextLabel={agentName}
        contextIcon={<AgentAvatar agent={agent} className="h-3.5 w-3.5" />}
        hoverMeta={{
          agentName,
          agentIcon: <AgentAvatar agent={agent} className="h-3.5 w-3.5" />,
          agentWorkingDirectory: agent.workingDirectory,
        }}
        isSelectionDisabled={isOutsideBatchAgent}
        showBatchOption={!isBatchMode}
        onOpenDelegatedSource={() => void handleOpenDelegatedSource(task)}
        onPromoteDelegatedRun={() => handlePromoteDelegatedRun(task)}
        onSelect={() => void handleSelectTask(task)}
        onDelete={() => handleDeleteTask(task)}
        onShare={() => handleShareTask(task)}
        onTogglePin={(pinned) => handleToggleTaskPin(task, pinned)}
        onRename={(title) => handleRenameTask(task, title)}
        onToggleSelection={() => onToggleSelection(createSessionBatchKey(task.id), task.agentId)}
        onEnterBatchMode={() => handleEnterBatchMode(task)}
        onSidebarAction={onSidebarAction}
        analyticsParams={getTaskActionParams(task)}
      />
    );
  };

  const renderSortableAgentGroup = (agents: AgentSidebarAgentNode[]) => (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={(event: DragEndEvent) => {
        const activeId = String(event.active.id);
        const overId = event.over?.id ? String(event.over.id) : '';
        if (!overId) return;
        void handleReorderAgents(activeId, overId, agents);
      }}
    >
      <SortableContext
        items={agents.map((agent) => agent.id)}
        strategy={verticalListSortingStrategy}
      >
        {agents.map(renderAgentNode)}
      </SortableContext>
    </DndContext>
  );

  useEffect(() => {
    if (deletedSessionIds.length === 0) return;
    removeTaskPreviews(deletedSessionIds);
  }, [deletedSessionIds, removeTaskPreviews]);

  useEffect(() => {
    if (!batchAgentId) {
      onBatchSelectableItemsChange([]);
      return;
    }

    const batchAgent = agentNodes.find((agent) => agent.id === batchAgentId);
    if (!batchAgent) {
      onBatchSelectableItemsChange([]);
      return;
    }

    const items = batchAgent.tasks
      .filter((task) => task.itemKind !== AgentSidebarItemKind.DelegatedRun)
      .map((task): AgentSidebarBatchItem => createSessionBatchItem(task.id));
    onBatchSelectableItemsChange(items);
  }, [agentNodes, batchAgentId, onBatchSelectableItemsChange]);

  return (
    <div className="pb-3">
      {!isTaskFilterActive && pinnedTaskItems.length > 0 && (
        <PinnedTasksSection
          items={pinnedTaskItems}
          isCollapsed={isPinnedSectionCollapsed}
          sortMode={pinnedTaskSortMode}
          isBatchMode={isBatchMode}
          onToggleCollapsed={togglePinnedSectionCollapsed}
          onSortModeChange={setPinnedTaskSortMode}
          onReorder={handleReorderPinnedTasks}
          renderTask={renderPinnedTask}
        />
      )}

      <MyAgentSidebarHeader
        taskFilter={taskFilter}
        taskStatusCounts={taskStatusCounts}
        onTaskFilterChange={onTaskFilterChange}
        onCreateAgent={() => {
          setCreateAgentSource('home_agent_sidebar');
          setIsCreateOpen(true);
        }}
      />

      {isTaskFilterActive ? (
        <AgentSidebarFilteredView
          filter={taskFilter}
          items={filteredItems}
          isLoading={filterResults.isLoading}
          hasError={filterResults.hasError}
          onClear={onClearTaskFilter}
          renderTask={renderActivityTask}
        />
      ) : (
        <div role="tree" aria-label={i18nService.t('myAgents')}>
          {hasPinnedAgents && (
            <div className="mb-1.5 space-y-0.5">
              {renderSortableAgentGroup(pinnedAgentNodes)}
              {projectAgentNodes.length > 0 && (
                <div className="mx-2.5 !mt-1.5 border-t border-border/60" role="separator" />
              )}
            </div>
          )}

          {agentNodes.length === 0 ? (
            <div className="px-3 py-6 text-center">
              <p className="text-xs font-medium text-secondary">
                {i18nService.t('myAgentSidebarNoAgents')}
              </p>
              <button
                type="button"
                onClick={() => {
                  setCreateAgentSource('home_agent_sidebar_empty');
                  setIsCreateOpen(true);
                }}
                className="mt-3 rounded-lg bg-action px-3 py-1.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover"
              >
                {i18nService.t('createNewAgent')}
              </button>
            </div>
          ) : projectAgentNodes.length > 0 ? (
            <div className="space-y-0.5 px-0">
              {renderSortableAgentGroup(projectAgentNodes)}
            </div>
          ) : null}
        </div>
      )}

      <AgentCreateModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        source={createAgentSource}
      />
      <AgentSettingsPanel
        agentId={settingsAgentId}
        onClose={() => setSettingsAgentId(null)}
      />
    </div>
  );
};

export default MyAgentSidebarTree;
