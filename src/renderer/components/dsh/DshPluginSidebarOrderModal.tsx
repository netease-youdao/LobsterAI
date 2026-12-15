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
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { ArrowDownIcon, ArrowUpIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback } from 'react';

import { type DshPluginEntry } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { DshPluginHealth } from '../../../shared/dshEngine/hostConstants';
import Modal from '../common/Modal';
import { SETTINGS_DESCRIPTION_TEXT } from '../settings/settingsTypography';
import { PluginIconTile } from './PluginIconTile';
import {
  MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS,
  resolvePluginDisplayTitle,
  SidebarPluginPlacement,
} from './pluginViewModel';
import { SortablePluginRow } from './SortablePluginRow';

export interface DshPluginSidebarOrderModalProps {
  isOpen: boolean;
  plugins: readonly DshPluginEntry[];
  placementByName: Record<string, SidebarPluginPlacement>;
  language: 'zh' | 'en';
  disabled: boolean;
  onReorder: (nextPanelNames: string[]) => void;
  onClose: () => void;
}

/**
 * Compact vertical reorder dialog listing only sidebar-eligible enabled panel
 * plugins, so reordering stays accurate without adding drag handles to the 2D
 * card grid.
 */
export const DshPluginSidebarOrderModal: React.FC<DshPluginSidebarOrderModalProps> = ({
  isOpen,
  plugins,
  placementByName,
  language,
  disabled,
  onReorder,
  onClose,
}) => {
  const t = (key: string) => i18nService.t(key);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const canReorder = !disabled && plugins.length > 1;
  const hasOverflow = plugins.length > MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS;

  const moveByIndex = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (!canReorder || fromIndex === toIndex) return;
      if (fromIndex < 0 || toIndex < 0 || fromIndex >= plugins.length || toIndex >= plugins.length) {
        return;
      }
      onReorder(arrayMove(plugins.map((plugin) => plugin.name), fromIndex, toIndex));
    },
    [canReorder, onReorder, plugins],
  );

  const handleDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      if (!over || active.id === over.id || !canReorder) return;
      const ids = plugins.map((plugin) => plugin.name);
      moveByIndex(ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    },
    [canReorder, moveByIndex, plugins],
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      onEscape={onClose}
      overlayClassName="fixed inset-0 z-[60] flex items-center justify-center bg-black/45 p-4"
      className="flex max-h-[80vh] w-full max-w-md flex-col rounded-2xl border border-border bg-surface p-5 shadow-modal"
    >
      <div className="flex flex-shrink-0 items-center justify-between gap-3">
        <h3 className="text-base font-semibold text-foreground">
          {t('dshPluginsSidebarOrderTitle')}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('close')}
          className="rounded-lg p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
        >
          <XMarkIcon className="h-4 w-4" />
        </button>
      </div>

      <p className={`mt-1.5 flex-shrink-0 ${SETTINGS_DESCRIPTION_TEXT} text-secondary`}>
        {hasOverflow
          ? t('dshPluginsSidebarOrderHintOverflow')
          : t('dshPluginsSidebarOrderHintAllVisible').replace(
              /\{count\}/g,
              String(MAX_VISIBLE_SIDEBAR_PLUGIN_PANELS),
            )}
      </p>

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={plugins.map((plugin) => plugin.name)}
            strategy={verticalListSortingStrategy}
          >
            <div className="divide-y divide-border rounded-xl border border-border bg-background/50">
              {plugins.map((plugin, index) => {
                const title = resolvePluginDisplayTitle(plugin, language, t);
                const isPinned = hasOverflow && placementByName[plugin.name] === SidebarPluginPlacement.Pinned;
                const isFailed = plugin.health === DshPluginHealth.Failed;

                return (
                  <SortablePluginRow
                    key={plugin.name}
                    id={plugin.name}
                    showHandle={plugins.length > 1}
                    disabled={!canReorder}
                    dragHandleLabel={t('dshPluginsDragHandleLabel').replace('{name}', title)}
                    className="px-3 py-2.5"
                    handleClassName="mt-0"
                  >
                    {(dragHandle) => (
                      <div className="flex items-center justify-between gap-2.5">
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          {dragHandle}
                          <PluginIconTile
                            icon={plugin.icon}
                            className="h-7 w-7 rounded-lg"
                            iconClassName="h-3.5 w-3.5"
                          />
                          <span className="min-w-0 truncate text-xs font-medium text-foreground">
                            {title}
                          </span>
                          {isPinned && (
                            <span className="shrink-0 rounded bg-primary-muted px-1.5 py-0.5 text-[11px] font-medium text-primary">
                              {t('dshPluginsSidebarPinnedBadge')}
                            </span>
                          )}
                          {isFailed && (
                            <span className="shrink-0 rounded bg-red-500/10 px-1.5 py-0.5 text-[11px] font-medium text-red-600 dark:text-red-400">
                              {t('dshPluginHealth_failed')}
                            </span>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            disabled={!canReorder || index === 0}
                            onClick={() => moveByIndex(index, index - 1)}
                            aria-label={t('dshPluginsMoveUp')}
                            title={t('dshPluginsMoveUp')}
                            className="rounded-md p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <ArrowUpIcon className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={!canReorder || index === plugins.length - 1}
                            onClick={() => moveByIndex(index, index + 1)}
                            aria-label={t('dshPluginsMoveDown')}
                            title={t('dshPluginsMoveDown')}
                            className="rounded-md p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
                          >
                            <ArrowDownIcon className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </SortablePluginRow>
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
      </div>

      <div className="mt-4 flex flex-shrink-0 justify-end">
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl bg-action px-4 py-1.5 text-xs font-medium text-action-foreground transition-colors hover:bg-action-hover"
        >
          {t('dshPluginsDoneBtn')}
        </button>
      </div>
    </Modal>
  );
};
