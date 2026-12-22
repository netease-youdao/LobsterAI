import { ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { i18nService } from '../../services/i18n';
import { getAgentDisplayName, isDefaultAgentId, shouldUseDefaultAgentIcon, usesManagedPresetAvatar } from '../../utils/agentDisplay';
import AgentAvatarIcon from '../agent/AgentAvatarIcon';
import AgentConfirmDialog from '../agent/AgentConfirmDialog';
import { AgentConfirmDialogVariant } from '../agent/constants';
import ComposeIcon from '../icons/ComposeIcon';
import DefaultAgentIcon from '../icons/DefaultAgentIcon';
import EditIcon from '../icons/EditIcon';
import EllipsisHorizontalIcon from '../icons/EllipsisHorizontalIcon';
import LoadingIcon from '../icons/LoadingIcon';
import PushPinIcon from '../icons/PushPinIcon';
import TrashIcon from '../icons/TrashIcon';
import AgentTaskRow from './AgentTaskRow';
import { createSessionBatchKey } from './batchSelection';
import { AgentSidebarItemKind } from './constants';
import ExpandAgentTasksRow from './ExpandAgentTasksRow';
import ExpertUpdateBadge from './ExpertUpdateBadge';
import type { AgentSidebarAgentNode, AgentSidebarAgentSummary, AgentSidebarTaskNode } from './types';

interface AgentTreeNodeProps {
  agent: AgentSidebarAgentNode;
  isCurrentAgent?: boolean;
  isBatchMode: boolean;
  batchAgentId: string | null;
  selectedKeys: Set<string>;
  showBatchOption?: boolean;
  onToggleExpanded: (agentId: string) => void;
  onEditAgent: (agent: AgentSidebarAgentNode) => void;
  onCreateTask: (agent: AgentSidebarAgentNode) => void;
  onDeleteAgent: (agent: AgentSidebarAgentNode) => Promise<void>;
  onToggleAgentPin: (agent: AgentSidebarAgentNode, pinned: boolean) => Promise<void>;
  onRetryLoadTasks: (agentId: string) => void;
  onLoadMoreTasks: (agentId: string) => void;
  onCollapseTasks: (agentId: string) => void;
  onSelectTask: (task: AgentSidebarTaskNode) => void;
  onDeleteTask: (task: AgentSidebarTaskNode) => Promise<void>;
  onShareTask: (task: AgentSidebarTaskNode) => Promise<void>;
  onToggleTaskPin: (task: AgentSidebarTaskNode, pinned: boolean) => Promise<void>;
  onRenameTask: (task: AgentSidebarTaskNode, title: string) => Promise<void>;
  onToggleSelection: (selectionKey: string, agentId: string) => void;
  onEnterBatchMode: (task: AgentSidebarTaskNode) => void;
  onOpenDelegatedSource?: (task: AgentSidebarTaskNode) => void;
  onPromoteDelegatedRun?: (task: AgentSidebarTaskNode) => void;
  onSidebarAction?: (actionType: string, params?: {
    agentType?: 'main' | 'custom';
    hasActiveSubagent?: boolean;
    isCurrentSession?: boolean;
    isCurrentSubagent?: boolean;
    isExpanded?: boolean;
    isPinned?: boolean;
    subagentStatus?: string;
    targetPinned?: boolean;
    taskStatus?: string;
    visibleTaskCount?: number;
  }) => void;
  getTaskActionParams?: (task: AgentSidebarTaskNode, hasActiveSubagent?: boolean) => {
    agentType: 'main' | 'custom';
    hasActiveSubagent?: boolean;
    isCurrentSession: boolean;
    isPinned: boolean;
    taskStatus: string;
  };
}

const ACTION_MENU_VIEWPORT_PADDING = 8;
const ACTION_MENU_VERTICAL_GAP = 4;
const ACTION_MENU_HEIGHT = 168;
const AGENT_TASKS_TRANSITION_MS = 200;

export const AgentAvatar: React.FC<{
  agent: Pick<AgentSidebarAgentSummary, 'id' | 'icon' | 'iconCustomized' | 'source' | 'presetId'>;
  className?: string;
}> = ({ agent, className = 'h-[17px] w-[17px]' }) => {
  if (shouldUseDefaultAgentIcon(agent)) {
    return <DefaultAgentIcon className={className} />;
  }

  return (
    <AgentAvatarIcon
      value={agent.icon}
      expertFallback={usesManagedPresetAvatar(agent)}
      inheritColor
      className={className}
      iconClassName={className}
    />
  );
};

const AgentTreeNode: React.FC<AgentTreeNodeProps> = ({
  agent,
  isCurrentAgent = false,
  isBatchMode,
  batchAgentId,
  selectedKeys,
  showBatchOption = false,
  onToggleExpanded,
  onEditAgent,
  onCreateTask,
  onDeleteAgent,
  onToggleAgentPin,
  onRetryLoadTasks,
  onLoadMoreTasks,
  onCollapseTasks,
  onSelectTask,
  onDeleteTask,
  onShareTask,
  onToggleTaskPin,
  onRenameTask,
  onToggleSelection,
  onEnterBatchMode,
  onOpenDelegatedSource,
  onPromoteDelegatedRun,
  onSidebarAction,
  getTaskActionParams,
}) => {
  const [menuPosition, setMenuPosition] = useState<{ right: number; top: number } | null>(null);
  const [showConfirmDelete, setShowConfirmDelete] = useState(false);
  const [shouldRenderTasks, setShouldRenderTasks] = useState(agent.isExpanded);
  const [isTaskGroupVisible, setIsTaskGroupVisible] = useState(agent.isExpanded);
  const [isTaskGroupTransitioning, setIsTaskGroupTransitioning] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const previousExpandedRef = useRef(agent.isExpanded);
  const isMenuOpen = menuPosition !== null;
  const isMainAgent = isDefaultAgentId(agent.id);
  const isBatchAgent = isBatchMode && batchAgentId === agent.id;
  const isOutsideBatchAgent = isBatchMode && batchAgentId !== null && batchAgentId !== agent.id;
  const agentName = getAgentDisplayName(agent);
  const rowButton = useRef<HTMLButtonElement>(null);
  const hasVisibleTasks = agent.tasks.length > 0;
  const visibleItems = agent.tasks.map((task) => ({
    kind: task.itemKind ?? AgentSidebarItemKind.Session,
    id: `${task.itemKind === AgentSidebarItemKind.DelegatedRun ? 'delegated' : 'session'}:${task.id}`,
    task,
  }));
  const isHighlighted = isCurrentAgent;
  const showCollapsedRunningIndicator = !agent.isExpanded && agent.hasRunningTask;
  const runningLabel = i18nService.t('myAgentSidebarRunning');
  const menuItemClassName =
    'flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[13px] text-foreground transition-colors hover:bg-surface-raised';
  const dangerMenuItemClassName =
    'flex w-full items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[13px] text-red-500 transition-colors hover:bg-red-500/10';
  const disabledMenuItemClassName =
    'flex w-full cursor-not-allowed items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[13px] text-secondary/40';
  const rowActionButtonClassName =
    'inline-flex h-6 w-6 items-center justify-center rounded-md text-secondary transition-colors hover:bg-[var(--lobster-sidebar-item-hover)] hover:text-foreground';
  const rowEditActionButtonClassName =
    'inline-flex h-6 w-6 items-center justify-center rounded-md text-secondary transition-colors hover:bg-[var(--lobster-sidebar-item-hover)] hover:text-foreground';
  const menuIconClassName = 'h-3.5 w-3.5';

  const calculateMenuPosition = useCallback(() => {
    const rect = menuButtonRef.current?.getBoundingClientRect();
    if (!rect) return null;

    const right = Math.max(ACTION_MENU_VIEWPORT_PADDING, window.innerWidth - rect.right);
    const top = Math.max(
      ACTION_MENU_VIEWPORT_PADDING,
      Math.min(
        rect.bottom + ACTION_MENU_VERTICAL_GAP,
        window.innerHeight - ACTION_MENU_HEIGHT - ACTION_MENU_VIEWPORT_PADDING,
      ),
    );

    return { right, top };
  }, []);

  const closeMenu = useCallback(() => {
    setMenuPosition(null);
  }, []);

  useEffect(() => {
    if (!isMenuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !menuButtonRef.current?.contains(target)) {
        closeMenu();
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [closeMenu, isMenuOpen]);

  useEffect(() => {
    if (!isMenuOpen) return;
    const updateMenuPosition = () => {
      const position = calculateMenuPosition();
      if (position) {
        setMenuPosition(position);
      } else {
        closeMenu();
      }
    };
    window.addEventListener('resize', updateMenuPosition);
    window.addEventListener('scroll', updateMenuPosition, true);
    return () => {
      window.removeEventListener('resize', updateMenuPosition);
      window.removeEventListener('scroll', updateMenuPosition, true);
    };
  }, [calculateMenuPosition, closeMenu, isMenuOpen]);

  useEffect(() => {
    let animationFrame: number | undefined;
    let transitionTimeout: number | undefined;
    const wasExpanded = previousExpandedRef.current;

    previousExpandedRef.current = agent.isExpanded;

    if (wasExpanded === agent.isExpanded) {
      return undefined;
    }

    if (agent.isExpanded) {
      setShouldRenderTasks(true);
      setIsTaskGroupVisible(false);
      setIsTaskGroupTransitioning(true);
      animationFrame = window.requestAnimationFrame(() => {
        animationFrame = window.requestAnimationFrame(() => {
          setIsTaskGroupVisible(true);
          transitionTimeout = window.setTimeout(() => {
            setIsTaskGroupTransitioning(false);
          }, AGENT_TASKS_TRANSITION_MS);
        });
      });
    } else {
      setIsTaskGroupTransitioning(true);
      setIsTaskGroupVisible(false);
      transitionTimeout = window.setTimeout(() => {
        setShouldRenderTasks(false);
        setIsTaskGroupTransitioning(false);
      }, AGENT_TASKS_TRANSITION_MS);
    }

    return () => {
      if (animationFrame !== undefined) {
        window.cancelAnimationFrame(animationFrame);
      }
      if (transitionTimeout !== undefined) {
        window.clearTimeout(transitionTimeout);
      }
    };
  }, [agent.isExpanded]);

  const handleEditAgent = (event: React.MouseEvent) => {
    event.stopPropagation();
    closeMenu();
    onEditAgent(agent);
  };

  const handleCreateTask = (event: React.MouseEvent) => {
    event.stopPropagation();
    closeMenu();
    onCreateTask(agent);
  };

  const handleAgentClick = (event: React.MouseEvent) => {
    onSidebarAction?.('agent_header_click', {
      agentType: isMainAgent ? 'main' : 'custom',
      isExpanded: agent.isExpanded,
      isPinned: agent.pinned,
    });
    onToggleExpanded(agent.id);
    handleCreateTask(event);
  };

  // The disclosure only folds the task list; unlike the row it does not start a new task.
  const handleToggleExpanded = (event: React.MouseEvent) => {
    event.stopPropagation();
    onSidebarAction?.('agent_expand_toggle', {
      agentType: isMainAgent ? 'main' : 'custom',
      isExpanded: agent.isExpanded,
      isPinned: agent.pinned,
    });
    onToggleExpanded(agent.id);
  };

  const handleDeleteMenuClick = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (isMainAgent) return;
    closeMenu();
    onSidebarAction?.('agent_delete_confirm_open', {
      agentType: 'custom',
      isExpanded: agent.isExpanded,
      isPinned: agent.pinned,
    });
    setShowConfirmDelete(true);
  };

  const handleToggleAgentPin = (event: React.MouseEvent) => {
    event.stopPropagation();
    closeMenu();
    void onToggleAgentPin(agent, !agent.pinned);
  };

  const actionMenu = menuPosition ? (
    <div
      ref={menuRef}
      className="fixed z-[60] w-max min-w-[120px] max-w-[calc(100vw-16px)] overflow-hidden rounded-xl border border-border bg-surface p-1 shadow-popover"
      style={{ top: menuPosition.top, right: menuPosition.right }}
      role="menu"
    >
      <button
        type="button"
        onClick={handleEditAgent}
        className={menuItemClassName}
        role="menuitem"
      >
        <EditIcon className={menuIconClassName} />
        {i18nService.t('edit')}
      </button>
      <button
        type="button"
        onClick={handleToggleAgentPin}
        className={menuItemClassName}
        role="menuitem"
      >
        <PushPinIcon slashed={agent.pinned} className={menuIconClassName} />
        {agent.pinned ? i18nService.t('agentUnpin') : i18nService.t('agentPin')}
      </button>
      {isMainAgent ? (
        <button
          type="button"
          disabled
          className={disabledMenuItemClassName}
          role="menuitem"
          title={i18nService.t('agentDefaultCannotDelete')}
        >
          <TrashIcon className={menuIconClassName} />
          {i18nService.t('delete')}
        </button>
      ) : (
        <button
          type="button"
          onClick={handleDeleteMenuClick}
          className={dangerMenuItemClassName}
          role="menuitem"
        >
          <TrashIcon className={menuIconClassName} />
          {i18nService.t('delete')}
        </button>
      )}
    </div>
  ) : null;

  return (
    <div className="group/agent-section space-y-0.5">
      <div className="group/agent-header sticky top-9 z-20 -mx-2.5 flex min-h-[34px] bg-[var(--lobster-sidebar-bg)] px-2.5">
        <div className="relative flex flex-1 min-w-0 items-center gap-1 rounded-[10px] pr-14 transition-colors group-hover/agent-header:bg-[var(--lobster-sidebar-item-hover)]">
          <button
            type="button"
            ref={rowButton}
            onClick={handleAgentClick}
            className={`flex min-h-[34px] py-1 min-w-0 items-center gap-2.5 rounded-[10px] pl-2.5 text-left text-[length:var(--lobster-text-sidebarCompact)] transition-colors ${
              isHighlighted
                ? 'font-medium text-foreground'
                : 'font-normal text-foreground/90 group-hover/agent-header:text-foreground'
            } ${agent.updateRevision ? '' : 'flex-1'}`}
            role="treeitem"
            aria-level={1}
            aria-expanded={agent.isExpanded}
          >
            <span
              className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center leading-none transition-all group-hover/agent-header:opacity-0 group-has-[:focus-visible]/agent-header:opacity-0 ${
                isHighlighted ? 'text-foreground' : 'text-foreground/65'
              }`}
            >
              <AgentAvatar agent={agent} />
            </span>
            <span className="min-w-0 flex-1 truncate">
              {agentName}
            </span>
          </button>
          {agent.updateRevision !== undefined && <ExpertUpdateBadge key={agent.updateRevision} agentId={agent.id}
            name={agentName} revision={agent.updateRevision} focusRow={() => rowButton.current?.focus({ preventScroll: true })} />}

          <button
            type="button"
            onClick={handleToggleExpanded}
            className="absolute left-[5px] top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-secondary opacity-0 transition-opacity hover:text-foreground group-hover/agent-header:opacity-100 group-has-[:focus-visible]/agent-header:opacity-100"
            aria-label={agent.isExpanded ? i18nService.t('collapse') : i18nService.t('expand')}
            aria-expanded={agent.isExpanded}
          >
            <ChevronRightIcon
              className={`h-3.5 w-3.5 transition-transform duration-200 motion-reduce:transition-none ${
                agent.isExpanded ? 'rotate-90' : ''
              }`}
              strokeWidth={2}
            />
          </button>

          {showCollapsedRunningIndicator && (
            <span
              className={`pointer-events-none absolute right-2 top-1/2 inline-flex h-3 w-3 -translate-y-1/2 items-center justify-center transition-opacity ${
                isMenuOpen
                  ? 'opacity-0'
                  : 'opacity-100 group-hover/agent-section:opacity-0 group-has-[:focus-visible]/agent-header:opacity-0'
              }`}
              role="img"
              title={runningLabel}
              aria-label={runningLabel}
            >
              <LoadingIcon className="h-3 w-3 animate-spin text-secondary" aria-hidden="true" />
            </span>
          )}

          <div
            className={`absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 transition-opacity ${
              isMenuOpen
                ? 'opacity-100'
                : 'opacity-0 group-hover/agent-section:opacity-100 group-has-[:focus-visible]/agent-header:opacity-100'
            }`}
          >
            <button
              ref={menuButtonRef}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                if (isMenuOpen) {
                  closeMenu();
                  return;
                }
                const position = calculateMenuPosition();
                if (position) {
                  onSidebarAction?.('agent_menu_open', {
                    agentType: isMainAgent ? 'main' : 'custom',
                    isExpanded: agent.isExpanded,
                    isPinned: agent.pinned,
                  });
                  setMenuPosition(position);
                }
              }}
              className={rowActionButtonClassName}
              aria-label={i18nService.t('coworkSessionActions')}
            >
              <EllipsisHorizontalIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleCreateTask}
              className={rowEditActionButtonClassName}
              aria-label={i18nService.t('myAgentSidebarNewTask')}
            >
              <ComposeIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {actionMenu && (typeof document !== 'undefined' ? createPortal(actionMenu, document.body) : actionMenu)}

        {showConfirmDelete && (
          <AgentConfirmDialog
            variant={AgentConfirmDialogVariant.Delete}
            title={i18nService.t('agentDeleteConfirmTitle')}
            message={i18nService.t('agentDeleteConfirmMessage').replace('{name}', agentName)}
            cancelLabel={i18nService.t('cancel')}
            confirmLabel={i18nService.t('delete')}
            onCancel={() => {
              onSidebarAction?.('agent_delete_cancel', {
                agentType: 'custom',
                isExpanded: agent.isExpanded,
                isPinned: agent.pinned,
              });
              setShowConfirmDelete(false);
            }}
            onConfirm={() => {
              onSidebarAction?.('agent_delete_submit', {
                agentType: 'custom',
                isExpanded: agent.isExpanded,
                isPinned: agent.pinned,
              });
              setShowConfirmDelete(false);
              void onDeleteAgent(agent);
            }}
          />
        )}
      </div>

      {shouldRenderTasks && (
        <div
          className={`grid w-full min-w-0 max-w-full transition-all duration-200 ease-out motion-reduce:transition-none ${
            isTaskGroupVisible ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
          }`}
        >
          <div
            className={`min-h-0 min-w-0 max-w-full ${
              isTaskGroupVisible && !isTaskGroupTransitioning ? 'overflow-visible' : 'overflow-hidden'
            } ${isTaskGroupVisible ? '' : 'pointer-events-none'}`}
            role="group"
            aria-hidden={!agent.isExpanded}
          >
            {/* Bottom padding closes the group so the next agent reads as a new section. */}
            <div className="min-w-0 max-w-full space-y-0.5 pb-2.5 pt-0.5">
              {agent.hasLoadError && !hasVisibleTasks && (
                <button
                  type="button"
                  onClick={() => onRetryLoadTasks(agent.id)}
                  className="flex min-h-[32px] py-1 w-full items-center rounded-[9px] pl-[38px] pr-2.5 text-left text-[length:var(--lobster-text-sidebarTask)] text-red-500 transition-colors hover:bg-red-500/10"
                >
                  {i18nService.t('myAgentSidebarLoadFailed')}
                </button>
              )}

              {agent.isLoadingTasks && !hasVisibleTasks && (
                <div className="flex min-h-[32px] py-1 w-full items-center pl-[38px] pr-2.5 text-[length:var(--lobster-text-sidebarTask)] text-secondary">
                  {i18nService.t('loading')}
                </div>
              )}

              {!agent.isLoadingTasks && !agent.hasLoadError && !hasVisibleTasks && (
                <div className="flex min-h-[32px] py-1 w-full items-center pl-[38px] pr-2.5 text-[length:var(--lobster-text-sidebarTask)] text-secondary">
                  {i18nService.t('myAgentSidebarNoTasks')}
                </div>
              )}

              {visibleItems.map((item) => (
                <AgentTaskRow
                  key={item.id}
                  task={item.task}
                  isBatchMode={isBatchAgent}
                  isSelected={selectedKeys.has(createSessionBatchKey(item.task.id))}
                  hoverMeta={{
                    agentName,
                    agentIcon: <AgentAvatar agent={agent} className="h-3.5 w-3.5" />,
                    agentWorkingDirectory: agent.workingDirectory,
                  }}
                  isSelectionDisabled={isOutsideBatchAgent}
                  showBatchOption={showBatchOption && !isBatchMode}
                  onSelect={() => onSelectTask(item.task)}
                  onDelete={() => onDeleteTask(item.task)}
                  onShare={() => onShareTask(item.task)}
                  onTogglePin={(pinned) => onToggleTaskPin(item.task, pinned)}
                  onRename={(title) => onRenameTask(item.task, title)}
                  onToggleSelection={() => onToggleSelection(createSessionBatchKey(item.task.id), item.task.agentId)}
                  onEnterBatchMode={() => onEnterBatchMode(item.task)}
                  onOpenDelegatedSource={item.task.itemKind === AgentSidebarItemKind.DelegatedRun
                    ? () => onOpenDelegatedSource?.(item.task)
                    : undefined}
                  onPromoteDelegatedRun={onPromoteDelegatedRun && (() => onPromoteDelegatedRun(item.task))}
                  onSidebarAction={onSidebarAction}
                  analyticsParams={getTaskActionParams?.(item.task)}
                />
              ))}

              {agent.hasLoadError && hasVisibleTasks && (
                <button
                  type="button"
                  onClick={() => onRetryLoadTasks(agent.id)}
                  className="flex min-h-[32px] py-1 w-full items-center rounded-[9px] pl-[38px] pr-2.5 text-left text-[length:var(--lobster-text-sidebarTask)] text-red-500 transition-colors hover:bg-red-500/10"
                >
                  {i18nService.t('myAgentSidebarLoadFailed')}
                </button>
              )}

              {(agent.canExpandTasks || agent.canCollapseTasks) && (
                <ExpandAgentTasksRow
                  isLoading={agent.isLoadingTasks}
                  label={agent.canExpandTasks
                    ? i18nService.t('myAgentSidebarExpandMore')
                    : i18nService.t('myAgentSidebarCollapse')}
                  onClick={() => {
                    if (agent.canExpandTasks) {
                      onLoadMoreTasks(agent.id);
                    } else {
                      onCollapseTasks(agent.id);
                    }
                  }}
                  secondaryLabel={agent.canExpandTasks && agent.canCollapseTasks
                    ? i18nService.t('myAgentSidebarCollapse')
                    : undefined}
                  onSecondaryClick={agent.canExpandTasks && agent.canCollapseTasks
                    ? () => onCollapseTasks(agent.id)
                    : undefined}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AgentTreeNode;
