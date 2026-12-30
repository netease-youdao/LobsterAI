import {
  ArrowUpRightIcon,
  ChevronRightIcon,
  DocumentPlusIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  FolderIcon,
  FolderOpenIcon,
  GlobeAltIcon,
  MagnifyingGlassIcon,
  PresentationChartBarIcon,
  TableCellsIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { BlankDocumentKind } from '@shared/artifactPreview/blankDocument';
import {
  CoworkSideChatStatus,
  type CoworkSideChatSummary,
} from '@shared/cowork/sideChat';
import type { LocalArtifactItem } from '@shared/library/types';
import type { LocalWebService } from '@shared/localWebServices/constants';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  listRunningLocalWebServices,
  openWorkspaceDirectoryInSystem,
  type ProbeGitWorkspaceResponse,
  probeWorkspaceGitStatus,
  searchLocalLibraryFiles,
} from '@/services/artifactWorkspace';
import { i18nService } from '@/services/i18n';
import type { Artifact } from '@/types/artifact';
import { SubagentSessionStatus, type SubagentSessionSummary } from '@/types/cowork';

import { getSideChatDisplayTitle } from '../cowork/sideChatHelpers';
import { WorkbenchArtifactTools } from '../dsh/WorkbenchArtifactTools';
import ComposeIcon from '../icons/ComposeIcon';
import FileTypeIcon from '../icons/fileTypes/FileTypeIcon';
import SideChatIcon from '../icons/SideChatIcon';
import TerminalLauncher, { type TerminalLauncherProps } from '../terminal/TerminalLauncher';
import {
  ArtifactNewTabCardId,
  classifyOmniBarInput,
  dedupeLibraryItemsAgainstSession,
  extractSessionLocalServicePorts,
  filterSessionArtifactsForOmniBar,
  getWorkspaceDisplayName,
  NEW_TAB_PRIMARY_CARDS,
  OmniBarInputKind,
  resolveNewTabTools,
} from './artifactNewTabModel';
import {
  ArtifactBrowserIcon,
  ArtifactPreviewGlobeIcon,
  WorkspaceFilesIcon,
} from './ArtifactPreviewIdentity';
import { ArtifactToolButton } from './ArtifactToolButton';
import { toggleToolPin, useArtifactToolPins } from './artifactToolPins';
import { getPreviewCardDescriptor, PreviewCardIconKind } from './previewCardPolicy';

const t = (key: string) => i18nService.t(key);

const LIBRARY_SEARCH_DEBOUNCE_MS = 160;
const OMNI_RESULT_LIMIT = 5;
const QUICK_SESSION_FILES_LIMIT = 4;
const QUICK_LOCAL_SERVICES_LIMIT = 3;
const QUICK_SIDE_CHATS_LIMIT = 5;

const EMPTY_GIT_PROBE: ProbeGitWorkspaceResponse = {
  isGitRepository: false,
  changedFileCount: 0,
  branch: null,
};

const OmniResultType = {
  Url: 'url',
  SessionArtifact: 'sessionArtifact',
  LibraryItem: 'libraryItem',
  WebSearch: 'webSearch',
} as const;

type OmniResultItem =
  | { kind: typeof OmniResultType.Url; key: string; url: string; label: string }
  | { kind: typeof OmniResultType.SessionArtifact; key: string; artifact: Artifact }
  | { kind: typeof OmniResultType.LibraryItem; key: string; item: LocalArtifactItem }
  | { kind: typeof OmniResultType.WebSearch; key: string; url: string; query: string };

const WorkspaceDiffIcon: React.FC<{ className?: string }> = ({ className = 'h-[18px] w-[18px]' }) => (
  <svg
    viewBox="0 0 18 18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <rect x="2.5" y="2.5" width="13" height="13" rx="3" />
    <path d="M9 5.5v4M7 7.5h4M7 12.25h4" />
  </svg>
);

const SubagentMiniIcon: React.FC<{ className?: string }> = ({ className = 'h-[18px] w-[18px]' }) => (
  <svg
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M10 3v2.25" />
    <rect x="4" y="5.5" width="12" height="9.5" rx="3" />
    <circle cx="8" cy="10.25" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="12" cy="10.25" r="0.9" fill="currentColor" stroke="none" />
    <path d="M7.75 13h4.5M2.5 9.5v2M17.5 9.5v2" />
  </svg>
);

function formatShortPath(filePath: string): string {
  const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length > 2 ? `.../${parts.slice(-2).join('/')}` : parts.join('/');
}

export interface ArtifactNewTabContentProps {
  sessionId: string;
  toolPinScope: string | null;
  workingDirectory?: string;
  artifacts: Artifact[];
  subagents: SubagentSessionSummary[];
  sideChats?: CoworkSideChatSummary[];
  hasAgentBrowserActivity?: boolean;
  onSelectArtifact: (artifactId: string) => void;
  onOpenLocalFilePath: (filePath: string) => Promise<void> | void;
  onOpenLocalFilePicker: () => Promise<void> | void;
  onCreateBlankDocument: (kind: BlankDocumentKind) => Promise<void> | void;
  onOpenFileList: () => void;
  onOpenBrowserUrl: (url?: string) => void;
  onOpenAgentBrowser?: () => void;
  onOpenSubagents?: () => void;
  onOpenWorkspaceChanges?: () => Promise<void> | void;
  terminal?: TerminalLauncherProps;
  plugins?: React.ComponentProps<typeof WorkbenchArtifactTools>['plugins'];
  onCreateSideChat?: () => void;
  onOpenSideChat?: (sideChatId: string) => void;
  onRenameSideChat?: (sideChatId: string, nextTitle: string) => Promise<boolean> | boolean;
  onDeleteSideChat?: (sideChatId: string) => void;
}

const ArtifactNewTabContent: React.FC<ArtifactNewTabContentProps> = ({
  sessionId,
  toolPinScope,
  workingDirectory,
  artifacts,
  subagents,
  sideChats = [],
  hasAgentBrowserActivity = false,
  onSelectArtifact,
  onOpenLocalFilePath,
  onOpenLocalFilePicker,
  onCreateBlankDocument,
  onOpenFileList,
  onOpenBrowserUrl,
  onOpenAgentBrowser,
  onOpenSubagents,
  onOpenWorkspaceChanges,
  terminal,
  plugins,
  onCreateSideChat,
  onOpenSideChat,
  onRenameSideChat,
  onDeleteSideChat,
}) => {
  const [query, setQuery] = useState('');
  const [isOmniFocused, setIsOmniFocused] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [libraryItems, setLibraryItems] = useState<LocalArtifactItem[]>([]);
  const { pins, update } = useArtifactToolPins(toolPinScope);
  const [localServices, setLocalServices] = useState<LocalWebService[]>([]);
  const [showOverflowMenu, setShowOverflowMenu] = useState(false);
  const [busyCardId, setBusyCardId] = useState<ArtifactNewTabCardId | null>(null);
  const [openSideChatMenuId, setOpenSideChatMenuId] = useState<string | null>(null);
  const [renamingSideChatId, setRenamingSideChatId] = useState<string | null>(null);
  const [sideChatTitleDraft, setSideChatTitleDraft] = useState('');
  const [isSubmittingSideChatRename, setIsSubmittingSideChatRename] = useState(false);

  const omniContainerRef = useRef<HTMLDivElement>(null);
  const omniInputRef = useRef<HTMLInputElement>(null);
  const overflowMenuRef = useRef<HTMLDivElement>(null);
  const overflowButtonRef = useRef<HTMLButtonElement>(null);
  const sideChatMenuRef = useRef<HTMLDivElement>(null);
  const sideChatRenameInputRef = useRef<HTMLInputElement>(null);
  const sideChatRenameSettledRef = useRef(false);

  const language = i18nService.getLanguage();
  const runningSubagentCount = useMemo(
    () => subagents.filter(item => item.status === SubagentSessionStatus.Running).length,
    [subagents],
  );
  const hasRunningSideChat = useMemo(
    () => sideChats.some(item => item.status === CoworkSideChatStatus.Running),
    [sideChats],
  );

  const sessionLocalServicePorts = useMemo(
    () => extractSessionLocalServicePorts(artifacts),
    [artifacts],
  );
  const sessionLocalServicePortsKey = sessionLocalServicePorts.join(',');

  // Only surface local web services started/referenced in this session, and verify they are online.
  useEffect(() => {
    if (sessionLocalServicePorts.length === 0) {
      setLocalServices([]);
      return undefined;
    }
    const allowedPorts = new Set(sessionLocalServicePorts);
    let cancelled = false;
    void listRunningLocalWebServices(sessionLocalServicePorts).then(services => {
      if (!cancelled) {
        setLocalServices(
          services
            .filter(service => service.online && allowedPorts.has(service.port))
            .slice(0, QUICK_LOCAL_SERVICES_LIMIT),
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [sessionId, sessionLocalServicePorts, sessionLocalServicePortsKey]);

  const classification = useMemo(
    () => classifyOmniBarInput(query, language),
    [query, language],
  );

  // Debounced search across user's local Library ("我的文件") when typing in Omni-Bar.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setLibraryItems([]);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchLocalLibraryFiles(trimmed, OMNI_RESULT_LIMIT).then(items => {
        if (!cancelled) setLibraryItems(items);
      });
    }, LIBRARY_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const sessionMatches = useMemo(
    () => filterSessionArtifactsForOmniBar(artifacts, query, OMNI_RESULT_LIMIT),
    [artifacts, query],
  );

  const dedupedLibraryMatches = useMemo(
    () => dedupeLibraryItemsAgainstSession(libraryItems, sessionMatches, OMNI_RESULT_LIMIT),
    [libraryItems, sessionMatches],
  );

  const omniResults = useMemo<OmniResultItem[]>(() => {
    if (classification.kind === OmniBarInputKind.Empty) return [];
    const items: OmniResultItem[] = [];
    if (classification.kind === OmniBarInputKind.Url && classification.normalizedUrl) {
      items.push({
        kind: OmniResultType.Url,
        key: `url:${classification.normalizedUrl}`,
        url: classification.normalizedUrl,
        label: classification.normalizedUrl,
      });
    }
    for (const artifact of sessionMatches) {
      items.push({
        kind: OmniResultType.SessionArtifact,
        key: `artifact:${artifact.id}`,
        artifact,
      });
    }
    for (const item of dedupedLibraryMatches) {
      items.push({
        kind: OmniResultType.LibraryItem,
        key: `library:${item.itemId}`,
        item,
      });
    }
    if (classification.kind === OmniBarInputKind.Search && classification.normalizedUrl) {
      items.push({
        kind: OmniResultType.WebSearch,
        key: `search:${classification.query}`,
        url: classification.normalizedUrl,
        query: classification.query,
      });
    }
    return items;
  }, [classification, dedupedLibraryMatches, sessionMatches]);

  useEffect(() => {
    setHighlightedIndex(0);
  }, [query, omniResults.length]);

  // Close Omni-Bar dropdown, overflow menu, and recent side-chat menu on outside pointerdown or Escape.
  useEffect(() => {
    if (!isOmniFocused && !showOverflowMenu && !openSideChatMenuId) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (isOmniFocused && target && !omniContainerRef.current?.contains(target)) {
        setIsOmniFocused(false);
      }
      if (
        showOverflowMenu
        && target
        && !overflowMenuRef.current?.contains(target)
        && !overflowButtonRef.current?.contains(target)
      ) {
        setShowOverflowMenu(false);
      }
      if (
        openSideChatMenuId
        && target
        && !sideChatMenuRef.current?.contains(target)
      ) {
        setOpenSideChatMenuId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowOverflowMenu(false);
        setIsOmniFocused(false);
        setOpenSideChatMenuId(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOmniFocused, openSideChatMenuId, showOverflowMenu]);

  useEffect(() => {
    if (!renamingSideChatId) return undefined;
    sideChatRenameSettledRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      sideChatRenameInputRef.current?.focus();
      sideChatRenameInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [renamingSideChatId]);

  const startRecentSideChatRename = useCallback((sideChatId: string, currentTitle: string) => {
    setOpenSideChatMenuId(null);
    setSideChatTitleDraft(currentTitle);
    setRenamingSideChatId(sideChatId);
  }, []);

  const cancelRecentSideChatRename = useCallback(() => {
    if (sideChatRenameSettledRef.current || isSubmittingSideChatRename) return;
    sideChatRenameSettledRef.current = true;
    setRenamingSideChatId(null);
  }, [isSubmittingSideChatRename]);

  const commitRecentSideChatRename = useCallback(async (sideChatId: string, currentTitle: string) => {
    if (sideChatRenameSettledRef.current || isSubmittingSideChatRename) return;
    sideChatRenameSettledRef.current = true;
    const trimmed = sideChatTitleDraft.trim();
    if (!trimmed || trimmed === currentTitle || !onRenameSideChat) {
      setRenamingSideChatId(null);
      return;
    }
    setIsSubmittingSideChatRename(true);
    try {
      await onRenameSideChat(sideChatId, trimmed);
    } finally {
      setIsSubmittingSideChatRename(false);
      setRenamingSideChatId(null);
    }
  }, [isSubmittingSideChatRename, onRenameSideChat, sideChatTitleDraft]);

  const executeOmniResult = useCallback((item: OmniResultItem) => {
    setIsOmniFocused(false);
    setQuery('');
    switch (item.kind) {
      case OmniResultType.Url:
      case OmniResultType.WebSearch:
        onOpenBrowserUrl(item.url);
        break;
      case OmniResultType.SessionArtifact:
        onSelectArtifact(item.artifact.id);
        break;
      case OmniResultType.LibraryItem:
        void onOpenLocalFilePath(item.item.filePath);
        break;
    }
  }, [onOpenBrowserUrl, onOpenLocalFilePath, onSelectArtifact]);

  const handleOmniKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' && omniResults.length > 0) {
      event.preventDefault();
      setHighlightedIndex(prev => (prev + 1) % omniResults.length);
      return;
    }
    if (event.key === 'ArrowUp' && omniResults.length > 0) {
      event.preventDefault();
      setHighlightedIndex(prev => (prev - 1 + omniResults.length) % omniResults.length);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const target = omniResults[highlightedIndex] ?? omniResults[0];
      if (target) {
        executeOmniResult(target);
      } else if (classification.normalizedUrl) {
        setIsOmniFocused(false);
        setQuery('');
        onOpenBrowserUrl(classification.normalizedUrl);
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setIsOmniFocused(false);
      omniInputRef.current?.blur();
    }
  }, [classification.normalizedUrl, executeOmniResult, highlightedIndex, omniResults, onOpenBrowserUrl]);

  const runCardAction = useCallback(async (cardId: ArtifactNewTabCardId) => {
    if (busyCardId) return;
    setShowOverflowMenu(false);
    switch (cardId) {
      case ArtifactNewTabCardId.NewDocument:
        setBusyCardId(cardId);
        try {
          await onCreateBlankDocument(BlankDocumentKind.Word);
        } finally {
          setBusyCardId(null);
        }
        return;
      case ArtifactNewTabCardId.NewPresentation:
        setBusyCardId(cardId);
        try {
          await onCreateBlankDocument(BlankDocumentKind.Slides);
        } finally {
          setBusyCardId(null);
        }
        return;
      case ArtifactNewTabCardId.NewSpreadsheet:
        setBusyCardId(cardId);
        try {
          await onCreateBlankDocument(BlankDocumentKind.Sheet);
        } finally {
          setBusyCardId(null);
        }
        return;
      case ArtifactNewTabCardId.NewMarkdown:
        setBusyCardId(cardId);
        try {
          await onCreateBlankDocument(BlankDocumentKind.Markdown);
        } finally {
          setBusyCardId(null);
        }
        return;
      case ArtifactNewTabCardId.Files:
        onOpenFileList();
        return;
      case ArtifactNewTabCardId.Browser:
        if (hasAgentBrowserActivity && onOpenAgentBrowser) {
          onOpenAgentBrowser();
        } else {
          onOpenBrowserUrl();
        }
        return;
      case ArtifactNewTabCardId.SideChat:
        onCreateSideChat?.();
        return;
      case ArtifactNewTabCardId.Subagents:
        onOpenSubagents?.();
        return;
      case ArtifactNewTabCardId.OpenLocalFile:
        setBusyCardId(cardId);
        try {
          await onOpenLocalFilePicker();
        } finally {
          setBusyCardId(null);
        }
        return;
    }
  }, [
    busyCardId,
    hasAgentBrowserActivity,
    onCreateBlankDocument,
    onCreateSideChat,
    onOpenAgentBrowser,
    onOpenBrowserUrl,
    onOpenFileList,
    onOpenLocalFilePicker,
    onOpenSubagents,
  ]);

  const tools = resolveNewTabTools(pins.tools, Boolean(onCreateSideChat), Boolean(onOpenSubagents));
  const changePins = (patch: Parameters<typeof update>[0]) => {
    update(patch);
    setShowOverflowMenu(false);
    overflowButtonRef.current?.focus({ preventScroll: true });
  };
  const pluginTools = {
    sessionId, plugins, disabled: busyCardId !== null, pinnedIds: pins.plugins,
    onPinChange: (ids: string[]) => changePins({ plugins: ids }),
  };

  const quickSessionFiles = useMemo(
    () => filterSessionArtifactsForOmniBar(artifacts, '', QUICK_SESSION_FILES_LIMIT),
    [artifacts],
  );

  const getCardMeta = (cardId: ArtifactNewTabCardId): {
    renderIcon: (className: string) => React.ReactNode;
    iconColorClassName: string;
    label: string;
    badge?: React.ReactNode;
  } => {
    switch (cardId) {
      case ArtifactNewTabCardId.NewDocument:
        return {
          renderIcon: className => <DocumentPlusIcon className={className} strokeWidth={1.75} />,
          iconColorClassName: 'text-[#2B579A] dark:text-[#60A5FA]',
          label: t('artifactNewTabNewDocument'),
        };
      case ArtifactNewTabCardId.NewPresentation:
        return {
          renderIcon: className => <PresentationChartBarIcon className={className} strokeWidth={1.75} />,
          iconColorClassName: 'text-[#D24726] dark:text-[#FB923C]',
          label: t('artifactNewTabNewPresentation'),
        };
      case ArtifactNewTabCardId.NewSpreadsheet:
        return {
          renderIcon: className => <TableCellsIcon className={className} strokeWidth={1.75} />,
          iconColorClassName: 'text-[#217346] dark:text-[#34D399]',
          label: t('artifactNewTabNewSpreadsheet'),
        };
      case ArtifactNewTabCardId.NewMarkdown:
        return {
          renderIcon: className => <DocumentTextIcon className={className} strokeWidth={1.75} />,
          iconColorClassName: 'text-indigo-500 dark:text-indigo-400',
          label: t('artifactNewTabNewMarkdown'),
        };
      case ArtifactNewTabCardId.Files:
        return {
          renderIcon: className => <WorkspaceFilesIcon className={className} />,
          iconColorClassName: '',
          label: t('artifactNewTabFiles'),
        };
      case ArtifactNewTabCardId.Browser:
        return {
          renderIcon: className => <ArtifactBrowserIcon className={className} />,
          iconColorClassName: 'text-[#0EA5E9] dark:text-[#38BDF8]',
          label: t('artifactBrowserTab'),
          badge: (hasAgentBrowserActivity || localServices.length > 0) ? (
            <span
              className={`h-2 w-2 rounded-full ${hasAgentBrowserActivity ? 'bg-primary animate-pulse' : 'bg-emerald-500'}`}
              aria-hidden="true"
            />
          ) : undefined,
        };
      case ArtifactNewTabCardId.SideChat:
        return {
          renderIcon: className => <SideChatIcon className={className} />,
          iconColorClassName: 'text-violet-500 dark:text-violet-400',
          label: t('coworkSideChatTitle'),
          badge: hasRunningSideChat ? (
            <span className="h-2 w-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
          ) : undefined,
        };
      case ArtifactNewTabCardId.Subagents:
        return {
          renderIcon: className => <SubagentMiniIcon className={className} />,
          iconColorClassName: 'text-violet-500 dark:text-violet-400',
          label: t('subagentPanelTitle'),
          badge: runningSubagentCount > 0 ? (
            <span className="h-2 w-2 rounded-full bg-primary animate-pulse" aria-hidden="true" />
          ) : subagents.length > 0 ? (
            <span className="text-[11px] text-muted">{subagents.length}</span>
          ) : undefined,
        };
      case ArtifactNewTabCardId.OpenLocalFile:
        return {
          renderIcon: className => <FolderOpenIcon className={className} strokeWidth={1.6} />,
          iconColorClassName: 'text-secondary group-hover:text-foreground',
          label: t('artifactNewTabOpenLocalFile'),
        };
    }
  };

  const renderTool = (id: ArtifactNewTabCardId, pinned: boolean) => {
    const { label, renderIcon, iconColorClassName, badge } = getCardMeta(id);
    return (
      <ArtifactToolButton key={id} label={label} pinned={pinned} disabled={busyCardId !== null}
        icon={<span className={`shrink-0 ${iconColorClassName}`}>{renderIcon('h-4 w-4')}</span>}
        badge={badge} onOpen={() => void runCardAction(id)}
        onTogglePin={() => changePins({ tools: toggleToolPin(pins.tools, id) })}
      />
    );
  };

  const quickSideChats = useMemo(
    () => sideChats.slice(0, QUICK_SIDE_CHATS_LIMIT),
    [sideChats],
  );
  const showOmniDropdown = isOmniFocused && omniResults.length > 0;
  const showRunningSubagents = runningSubagentCount > 0 && Boolean(onOpenSubagents);
  const showSideChatSection = quickSideChats.length > 0 && Boolean(onOpenSideChat);
  const hasContextualItems = showSideChatSection || showRunningSubagents || localServices.length > 0 || quickSessionFiles.length > 0;

  return (
    // Center the cards on whole pixels even when the native and desktop
    // viewports have different odd and even dimensions.
    <div data-artifact-new-tab="" className="flex h-full max-h-[round(down,100%,2px)] min-h-0 w-full max-w-[round(down,100%,2px)] min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto bg-background">
      <div className="mx-auto flex w-full max-w-[460px] flex-1 flex-col justify-center px-[min(6%,24px)] py-7 pb-[round(nearest,10%,2px)]">
        {/* Centered Omni-Bar */}
        <div ref={omniContainerRef} className="relative mb-7">
          <div className="flex h-11 items-center gap-2.5 rounded-full border-[0.5px] border-black/[0.09] bg-background px-4 shadow-[0_2px_10px_rgba(15,23,42,0.045),0_0.5px_1.5px_rgba(15,23,42,0.04)] transition-all hover:border-black/[0.14] hover:shadow-[0_4px_16px_rgba(15,23,42,0.068),0_1px_2px_rgba(15,23,42,0.04)] focus-within:border-black/[0.18] focus-within:shadow-[0_6px_22px_rgba(15,23,42,0.09),0_0_0_3px_rgba(80,132,233,0.1)] dark:border-white/[0.11] dark:bg-white/[0.055] dark:shadow-[0_2px_12px_rgba(0,0,0,0.24)] dark:hover:border-white/[0.16] dark:focus-within:border-white/[0.18]">
            <MagnifyingGlassIcon className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
            <input
              ref={omniInputRef}
              type="text"
              value={query}
              onChange={event => setQuery(event.target.value)}
              onFocus={() => setIsOmniFocused(true)}
              onKeyDown={handleOmniKeyDown}
              placeholder={t('artifactNewTabOmniPlaceholder')}
              aria-label={t('artifactNewTabOmniPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              className="h-full min-w-0 flex-1 bg-transparent text-[13.5px] text-foreground outline-none placeholder:text-muted"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  omniInputRef.current?.focus();
                }}
                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-surface hover:text-foreground"
                aria-label={t('close')}
              >
                <XMarkIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {showOmniDropdown && (
            <div className="absolute inset-x-0 top-[calc(100%+8px)] z-30 max-h-[300px] overflow-y-auto rounded-2xl border border-border bg-background p-1.5 shadow-xl dark:bg-surface-raised">
              {omniResults.map((item, index) => {
                const isHighlighted = index === highlightedIndex;
                const rowClass = `flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-colors ${
                  isHighlighted ? 'bg-surface-raised text-foreground dark:bg-surface' : 'text-foreground/90 hover:bg-surface-raised dark:hover:bg-surface'
                }`;

                if (item.kind === OmniResultType.Url) {
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onMouseEnter={() => setHighlightedIndex(index)}
                      onMouseDown={event => event.preventDefault()}
                      onClick={() => executeOmniResult(item)}
                      className={rowClass}
                    >
                      <GlobeAltIcon className="h-4 w-4 shrink-0 text-primary" />
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      <span className="shrink-0 text-[11px] text-muted">{t('artifactNewTabOpenUrlHint')}</span>
                    </button>
                  );
                }

                if (item.kind === OmniResultType.WebSearch) {
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onMouseEnter={() => setHighlightedIndex(index)}
                      onMouseDown={event => event.preventDefault()}
                      onClick={() => executeOmniResult(item)}
                      className={rowClass}
                    >
                      <GlobeAltIcon className="h-4 w-4 shrink-0 text-secondary" />
                      <span className="min-w-0 flex-1 truncate">
                        {t('artifactNewTabSearchWebHint').replace('{query}', item.query)}
                      </span>
                      <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                    </button>
                  );
                }

                if (item.kind === OmniResultType.SessionArtifact) {
                  const descriptor = getPreviewCardDescriptor(item.artifact);
                  const fileName = item.artifact.fileName || item.artifact.title;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onMouseEnter={() => setHighlightedIndex(index)}
                      onMouseDown={event => event.preventDefault()}
                      onClick={() => executeOmniResult(item)}
                      className={rowClass}
                    >
                      {descriptor.iconKind === PreviewCardIconKind.Globe ? (
                        <ArtifactPreviewGlobeIcon className="h-4 w-4 shrink-0 text-primary" />
                      ) : (
                        <FileTypeIcon fileName={descriptor.iconFileName} className="h-4 w-4 shrink-0" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{fileName}</span>
                      <span className="shrink-0 text-[11px] text-muted">{t('artifactNewTabSessionBadge')}</span>
                    </button>
                  );
                }

                return (
                  <button
                    key={item.key}
                    type="button"
                    onMouseEnter={() => setHighlightedIndex(index)}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => executeOmniResult(item)}
                    className={rowClass}
                  >
                    <FileTypeIcon fileName={item.item.title || item.item.filePath} className="h-4 w-4 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{item.item.title}</div>
                      <div className="truncate text-[11px] text-muted">{formatShortPath(item.item.filePath)}</div>
                    </div>
                    <span className="shrink-0 text-[11px] text-muted">{t('artifactNewTabLibraryBadge')}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Section Header + Overflow Menu */}
        <div className="relative mb-2.5 flex items-center justify-between px-0.5">
          <span className="text-[12.5px] font-medium text-muted">
            {t('artifactNewTabOpenSection')}
          </span>
          <div className="flex">
            <button
              ref={overflowButtonRef}
              type="button"
              onClick={() => setShowOverflowMenu(open => !open)}
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
                showOverflowMenu
                  ? 'bg-surface-raised text-foreground'
                  : 'text-muted hover:bg-surface-raised hover:text-foreground'
              }`}
              aria-expanded={showOverflowMenu}
              aria-label={t('artifactNewTabMoreTools')}
              title={t('artifactNewTabMoreTools')}
            >
              <EllipsisHorizontalIcon className="h-4 w-4" />
            </button>

            {showOverflowMenu && (
              <div
                ref={overflowMenuRef}
                className="absolute right-0 top-8 z-30 max-h-[min(50vh,320px)] w-56 max-w-full overflow-y-auto rounded-xl border border-border bg-background p-1.5 shadow-xl dark:bg-surface-raised"
              >
                {tools.overflow.map(id => renderTool(id, false))}
                <WorkbenchArtifactTools {...pluginTools} compact />
                <span className="hidden px-2.5 py-2 text-xs text-muted only:block">{t('artifactNewTabAllPinned')}</span>
              </div>
            )}
          </div>
        </div>

        {/* 2x2 Bento Card Grid */}
        <div className="grid grid-cols-2 gap-2.5">
          {NEW_TAB_PRIMARY_CARDS.map(cardId => {
            const meta = getCardMeta(cardId);
            const isBusy = busyCardId === cardId;
            return (
              <button
                key={cardId}
                type="button"
                disabled={busyCardId !== null}
                onClick={() => void runCardAction(cardId)}
                className="group flex min-h-[84px] min-w-0 flex-col justify-between rounded-2xl border-0 bg-black/[0.038] px-[min(10%,16px)] py-3.5 text-left transition-all hover:bg-black/[0.072] active:scale-[0.982] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/45 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-white/[0.052] dark:hover:bg-white/[0.092]"
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className={`inline-flex transition-colors ${meta.iconColorClassName}`}>
                    {isBusy ? (
                      <span className="h-5 w-5 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
                    ) : (
                      meta.renderIcon('h-5 w-5')
                    )}
                  </span>
                  {meta.badge}
                </div>
                <span className="mt-3 max-w-full truncate text-[13.5px] font-medium text-foreground">
                  {meta.label}
                </span>
              </button>
            );
          })}
        </div>

        {terminal && <TerminalLauncher {...terminal} />}
        <div className="mt-3 grid grid-cols-2 gap-2.5 empty:hidden">
          {tools.pinned.map(id => renderTool(id, true))}
          <WorkbenchArtifactTools {...pluginTools} />
        </div>

        {/* Contextual Live Strip (shown only when relevant) */}
        {hasContextualItems && (
          <div className="mt-6 space-y-2">
            {quickSideChats.length > 0 && onOpenSideChat && (
              <div className="pt-1">
                <div className="mb-1.5 flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-medium text-muted">
                    {t('coworkSideChatRecentSection')}
                  </span>
                </div>
                <div className="space-y-1">
                  {quickSideChats.map(item => {
                    const itemTitle = getSideChatDisplayTitle(item.id, sideChats, t('coworkSideChatTitle'));
                    const isRenamingItem = renamingSideChatId === item.id;
                    const isMenuOpen = openSideChatMenuId === item.id;
                    const hasRowActions = Boolean(onRenameSideChat || onDeleteSideChat);

                    if (isRenamingItem) {
                      return (
                        <div
                          key={item.id}
                          className="flex w-full items-center gap-2.5 rounded-xl border border-primary/60 bg-background px-2.5 py-1.5 ring-2 ring-primary/15"
                        >
                          <SideChatIcon className="h-4 w-4 shrink-0 text-violet-500 dark:text-violet-400" />
                          <input
                            ref={sideChatRenameInputRef}
                            type="text"
                            value={sideChatTitleDraft}
                            disabled={isSubmittingSideChatRename}
                            onChange={(event) => setSideChatTitleDraft(event.target.value)}
                            onBlur={() => { void commitRecentSideChatRename(item.id, itemTitle); }}
                            onKeyDown={(event) => {
                              if (event.nativeEvent.isComposing) return;
                              if (event.key === 'Enter') {
                                event.preventDefault();
                                event.stopPropagation();
                                void commitRecentSideChatRename(item.id, itemTitle);
                              } else if (event.key === 'Escape') {
                                event.preventDefault();
                                event.stopPropagation();
                                cancelRecentSideChatRename();
                              }
                            }}
                            aria-label={t('coworkSideChatRename')}
                            data-recent-sidechat-rename-input={item.id}
                            className="h-6 min-w-0 flex-1 bg-transparent text-[13px] font-medium text-foreground outline-none"
                          />
                        </div>
                      );
                    }

                    return (
                      <div
                        key={item.id}
                        data-recent-sidechat-item={item.id}
                        className="group relative flex w-full items-center rounded-xl transition-colors hover:bg-surface-raised"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenSideChat(item.id)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-foreground/90 hover:text-foreground"
                        >
                          <SideChatIcon className="h-4 w-4 shrink-0 text-violet-500 dark:text-violet-400" />
                          <span className="min-w-0 flex-1 truncate">
                            {itemTitle}
                          </span>
                          {item.status === CoworkSideChatStatus.Running && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10.5px] font-medium text-primary">
                              <span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" aria-hidden="true" />
                              {t('coworkSideChatRunningStatus')}
                            </span>
                          )}
                        </button>
                        {hasRowActions ? (
                          <div ref={isMenuOpen ? sideChatMenuRef : undefined} className="relative mr-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation();
                                setOpenSideChatMenuId((current) => (current === item.id ? null : item.id));
                              }}
                              title={t('more')}
                              aria-label={t('more')}
                              aria-haspopup="menu"
                              aria-expanded={isMenuOpen}
                              data-recent-sidechat-more={item.id}
                              className={`inline-flex h-6 w-6 items-center justify-center rounded-lg transition-all ${
                                isMenuOpen
                                  ? 'bg-background text-foreground opacity-100'
                                  : 'text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-background hover:text-foreground'
                              }`}
                            >
                              <EllipsisHorizontalIcon className="h-4 w-4" />
                            </button>

                            {isMenuOpen && (
                              <div
                                role="menu"
                                className="popover-enter absolute right-0 top-7 z-30 min-w-40 overflow-hidden rounded-xl border border-border bg-surface p-1.5 shadow-popover"
                              >
                                {onRenameSideChat && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    data-recent-sidechat-menu-item="rename"
                                    onClick={() => startRecentSideChatRename(item.id, itemTitle)}
                                    className="flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[13px] leading-5 text-foreground transition-colors hover:bg-surface-raised"
                                  >
                                    <ComposeIcon className="h-[15px] w-[15px] shrink-0 text-foreground/75" />
                                    <span>{t('coworkSideChatRename')}</span>
                                  </button>
                                )}
                                {onRenameSideChat && onDeleteSideChat && (
                                  <div className="my-1 border-t border-border/70" role="separator" />
                                )}
                                {onDeleteSideChat && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    data-recent-sidechat-menu-item="delete"
                                    onClick={() => {
                                      setOpenSideChatMenuId(null);
                                      onDeleteSideChat(item.id);
                                    }}
                                    className="flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-[13px] leading-5 text-destructive transition-colors hover:bg-destructive/10"
                                  >
                                    <TrashIcon className="h-[15px] w-[15px] shrink-0" strokeWidth={1.7} />
                                    <span>{t('coworkSideChatDelete')}</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          <ChevronRightIcon className="mr-2.5 h-3.5 w-3.5 shrink-0 text-muted" />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {showRunningSubagents && (
              <button
                type="button"
                onClick={onOpenSubagents}
                className="flex w-full items-center gap-2.5 rounded-xl border border-border/70 bg-surface-raised/70 px-3.5 py-2.5 text-left text-xs transition-colors hover:border-foreground/15 hover:bg-surface-raised"
              >
                <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {t('artifactNewTabRunningSubagents').replace('{count}', String(runningSubagentCount))}
                </span>
                <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
              </button>
            )}

            {localServices.map(service => (
              <button
                key={service.id}
                type="button"
                onClick={() => onOpenBrowserUrl(service.url)}
                className="flex w-full items-center gap-2.5 rounded-xl border border-border/70 bg-surface-raised/70 px-3.5 py-2 text-left text-xs transition-colors hover:border-foreground/15 hover:bg-surface-raised"
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {service.title}
                </span>
                <span className="shrink-0 text-[11px] text-muted">
                  {service.host}:{service.port}
                </span>
                <ArrowUpRightIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
              </button>
            ))}

            {quickSessionFiles.length > 0 && (
              <div className="pt-1">
                <div className="mb-1.5 flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-medium text-muted">
                    {t('artifactNewTabRecentSessionFiles')}
                  </span>
                  {artifacts.length > QUICK_SESSION_FILES_LIMIT && (
                    <button
                      type="button"
                      onClick={onOpenFileList}
                      className="text-[11px] text-secondary transition-colors hover:text-foreground"
                    >
                      {t('artifactNewTabViewAllFiles').replace('{count}', String(artifacts.length))}
                    </button>
                  )}
                </div>
                <div className="space-y-1">
                  {quickSessionFiles.map(artifact => {
                    const descriptor = getPreviewCardDescriptor(artifact);
                    const fileName = artifact.fileName || artifact.title;
                    return (
                      <button
                        key={artifact.id}
                        type="button"
                        onClick={() => onSelectArtifact(artifact.id)}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[13px] text-foreground/90 transition-colors hover:bg-surface-raised hover:text-foreground"
                      >
                        {descriptor.iconKind === PreviewCardIconKind.Globe ? (
                          <ArtifactPreviewGlobeIcon className="h-4 w-4 shrink-0 text-primary" />
                        ) : (
                          <FileTypeIcon fileName={descriptor.iconFileName} className="h-4 w-4 shrink-0" />
                        )}
                        <span className="min-w-0 flex-1 truncate">{fileName}</span>
                        <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {workingDirectory && (
        <WorkspaceFooter key={JSON.stringify([toolPinScope, sessionId, workingDirectory])}
          sessionId={sessionId} cwd={workingDirectory} onReview={onOpenWorkspaceChanges} disabled={busyCardId !== null} />
      )}
    </div>
  );
};

// Keep the probe local to this keyed footer. A late response from another
// directory must never paint its branch or bind a review to the new task.
function WorkspaceFooter({ sessionId, cwd, onReview, disabled }: {
  sessionId: string;
  cwd: string;
  onReview?: ArtifactNewTabContentProps['onOpenWorkspaceChanges'];
  disabled: boolean;
}) {
  const [git, setGit] = useState<ProbeGitWorkspaceResponse>(EMPTY_GIT_PROBE);
  const [reviewing, setReviewing] = useState(false);
  useEffect(() => {
    let active = true;
    void probeWorkspaceGitStatus({ sessionId, cwd }).then(result => {
      if (active) setGit(result);
    });
    return () => { active = false; };
  }, [sessionId, cwd]);

  const review = async () => {
    if (!onReview || reviewing) return;
    setReviewing(true);
    try {
      await onReview();
    } finally {
      setReviewing(false);
    }
  };
  const label = t(git.changedFileCount === 1 ? 'artifactNewTabOneChange' : 'artifactNewTabWorkspaceChanges')
    .replace('{count}', String(git.changedFileCount));
  return (
    <div className="flex h-[54px] shrink-0 items-center justify-center px-3 pb-5 pt-2 text-[11.5px] leading-[18px] text-muted">
      <button type="button" onClick={() => void openWorkspaceDirectoryInSystem(cwd)} title={cwd}
        className="inline-flex min-w-0 items-center gap-1.5 rounded-full px-2 py-1 hover:bg-surface-raised hover:text-secondary">
        <FolderIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{getWorkspaceDisplayName(cwd) || cwd}</span>
        {git.isGitRepository && git.branch && (
          <span title={git.branch} className="truncate">· {git.branch}</span>
        )}
      </button>
      {git.isGitRepository && (
        <button type="button" onClick={() => void review()} disabled={!onReview || disabled || reviewing}
          title={onReview ? t('artifactNewTabReview') : t('artifactNewTabReviewAfterStart')}
          className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 enabled:hover:bg-surface-raised enabled:hover:text-foreground">
          {reviewing
            ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
            : <WorkspaceDiffIcon className={`h-3.5 w-3.5 ${git.changedFileCount > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}`} />}
          {label}
        </button>
      )}
    </div>
  );
}

export default ArtifactNewTabContent;
