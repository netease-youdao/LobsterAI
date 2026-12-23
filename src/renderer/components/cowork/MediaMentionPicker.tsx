import { PhotoIcon, SpeakerWaveIcon, VideoCameraIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { isStagedAttachmentPath } from '../../../shared/attachments/constants';
import { i18nService } from '../../services/i18n';
import { AgentAvatar } from '../agentSidebar/AgentTreeNode';
import { type CollaboratorMentionAgent, filterCollaboratorAgents } from './agentMentionUtils';
import {
  filterMediaLabels,
  type MediaLabel,
  MediaMentionType,
} from './mediaMentionUtils';

const MentionPickerEntryKind = {
  Media: 'media',
  Collaborator: 'collaborator',
} as const;

type MentionPickerEntry =
  | { kind: typeof MentionPickerEntryKind.Media; item: MediaLabel }
  | { kind: typeof MentionPickerEntryKind.Collaborator; agent: CollaboratorMentionAgent };

interface MediaMentionPickerProps {
  items: MediaLabel[];
  collaborators?: CollaboratorMentionAgent[];
  filter: string;
  position: { top: number; left: number };
  onSelect: (item: MediaLabel) => void;
  onSelectCollaborator?: (agent: CollaboratorMentionAgent) => void;
  onDismiss: () => void;
}

const MediaMentionPicker: React.FC<MediaMentionPickerProps> = ({
  items,
  collaborators = [],
  filter,
  position,
  onSelect,
  onSelectCollaborator,
  onDismiss,
}) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const filteredMedia = useMemo(() => filterMediaLabels(items, filter), [filter, items]);
  const filteredCollaborators = useMemo(
    () => (onSelectCollaborator ? filterCollaboratorAgents(collaborators, filter) : []),
    [collaborators, filter, onSelectCollaborator],
  );
  const entries = useMemo<MentionPickerEntry[]>(() => [
    ...filteredMedia.map((item) => ({ kind: MentionPickerEntryKind.Media, item })),
    ...filteredCollaborators.map((agent) => ({ kind: MentionPickerEntryKind.Collaborator, agent })),
  ], [filteredCollaborators, filteredMedia]);
  const showGroupHeadings = filteredMedia.length > 0 && filteredCollaborators.length > 0;

  useEffect(() => {
    setSelectedIndex(0);
  }, [filter]);

  useEffect(() => {
    setSelectedIndex(i => Math.min(i, Math.max(entries.length - 1, 0)));
  }, [entries.length]);

  const selectEntry = useCallback((entry: MentionPickerEntry) => {
    if (entry.kind === MentionPickerEntryKind.Media) {
      onSelect(entry.item);
    } else {
      onSelectCollaborator?.(entry.agent);
    }
  }, [onSelect, onSelectCollaborator]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex(i => Math.min(i + 1, entries.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex(i => Math.max(i - 1, 0));
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      if (entries[selectedIndex]) {
        selectEntry(entries[selectedIndex]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onDismiss();
    }
  }, [entries, selectedIndex, selectEntry, onDismiss]);

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [handleKeyDown]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onDismiss();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onDismiss]);

  if (entries.length === 0) return null;

  const pickerWidth = filteredCollaborators.length > 0 ? 240 : 180;
  const left = Math.max(8, Math.min(position.left, window.innerWidth - pickerWidth - 8));
  const bottom = window.innerHeight - position.top + 4;

  return createPortal(
    <div
      ref={containerRef}
      role="listbox"
      aria-activedescendant={`media-mention-${selectedIndex}`}
      className="overflow-hidden rounded-lg border border-[#E8EBF4] bg-white p-1 shadow-lg dark:border-white/10 dark:bg-neutral-900 dark:shadow-black/40"
      style={{ position: 'fixed', left, bottom, width: pickerWidth, zIndex: 10000 }}
    >
      <div className="max-h-[240px] overflow-y-auto">
        {entries.map((entry, idx) => {
          const isFirstMedia = showGroupHeadings && idx === 0 && entry.kind === MentionPickerEntryKind.Media;
          const isFirstCollaborator = (
            entry.kind === MentionPickerEntryKind.Collaborator
            && (idx === 0 || entries[idx - 1]?.kind !== MentionPickerEntryKind.Collaborator)
          );
          return (
            <React.Fragment
              key={entry.kind === MentionPickerEntryKind.Media
                ? `media:${entry.item.mediaType}:${entry.item.index}:${entry.item.attachment.path}`
                : `agent:${entry.agent.id}`}
            >
              {isFirstMedia && (
                <div className="px-2 pb-1 pt-1 text-[11px] font-medium text-secondary/70">
                  {i18nService.t('mentionPickerMediaHeading')}
                </div>
              )}
              {isFirstCollaborator && (showGroupHeadings || filteredMedia.length === 0) && (
                <div className={`px-2 pb-1 text-[11px] font-medium text-secondary/70 ${idx > 0 ? 'mt-1 border-t border-border/60 pt-1.5' : 'pt-1'}`}>
                  {i18nService.t('mentionPickerCollaboratorHeading')}
                </div>
              )}
              <button
                id={`media-mention-${idx}`}
                role="option"
                aria-selected={idx === selectedIndex}
                type="button"
                onMouseEnter={() => setSelectedIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectEntry(entry);
                }}
                className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                  idx === selectedIndex
                    ? 'bg-primary/10 text-primary dark:bg-primary/20'
                    : 'text-foreground hover:bg-[#F7F8FC] dark:hover:bg-white/5'
                }`}
              >
                {entry.kind === MentionPickerEntryKind.Media ? (
                  <>
                    <MiniPreview item={entry.item} />
                    <span className="truncate font-medium">
                      {entry.item.label}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-raised text-foreground/80">
                      <AgentAvatar agent={entry.agent} className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium leading-tight">
                        {entry.agent.name}
                      </span>
                      {entry.agent.description?.trim() && (
                        <span className="block truncate text-[11px] leading-tight text-secondary">
                          {entry.agent.description}
                        </span>
                      )}
                    </span>
                  </>
                )}
              </button>
            </React.Fragment>
          );
        })}
      </div>
    </div>,
    document.body,
  );
};

export default MediaMentionPicker;

const MiniPreview: React.FC<{ item: MediaLabel }> = ({ item }) => {
  const [thumbUrl, setThumbUrl] = useState<string | null>(item.attachment.dataUrl ?? null);
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);

    if (item.mediaType !== MediaMentionType.Image) {
      setThumbUrl(null);
      return;
    }
    if (item.attachment.dataUrl) {
      setThumbUrl(item.attachment.dataUrl);
      return;
    }
    if (!item.attachment.path || item.attachment.path.startsWith('inline:') || isStagedAttachmentPath(item.attachment.path)) {
      setThumbUrl(null);
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const result = await window.electron?.dialog?.readFileAsDataUrl(item.attachment.path);
        if (!cancelled && result?.success && result.dataUrl) {
          setThumbUrl(result.dataUrl);
        }
      } catch {
        if (!cancelled) setThumbUrl(null);
      }
    })();

    return () => { cancelled = true; };
  }, [item.attachment.dataUrl, item.attachment.path, item.mediaType]);

  if (item.mediaType === MediaMentionType.Image && thumbUrl && !hasError) {
    return (
      <img
        src={thumbUrl}
        alt=""
        className="h-6 w-6 shrink-0 rounded object-cover"
        onError={() => setHasError(true)}
        draggable={false}
      />
    );
  }

  const Icon = item.mediaType === MediaMentionType.Video
    ? VideoCameraIcon
    : item.mediaType === MediaMentionType.Audio
      ? SpeakerWaveIcon
      : PhotoIcon;

  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#F1F2FA] text-[#777A92] dark:bg-white/10 dark:text-neutral-300">
      <Icon className="h-3.5 w-3.5" />
    </span>
  );
};
