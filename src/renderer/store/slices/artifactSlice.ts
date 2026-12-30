import { createSlice, PayloadAction } from '@reduxjs/toolkit';

import { type ArtifactActiveTab, ArtifactContentView, type ArtifactPreviewTab, type ArtifactSpecialTab } from '../../../shared/artifactPreview/tabs';
import {
  ShareDeploymentCandidateSource,
  type ShareDeploymentProjectCandidate,
} from '../../../shared/shareDeployment/constants';
import type { SessionBrowserTabsState } from '../../components/artifacts/browserPreviewTabs';
import {
  dedupeArtifactsForDisplay,
  dedupeArtifactsWithinMessages,
  getLocalServicePortIdentityKey,
  normalizeFilePathForDedup,
  normalizeProjectDirectoryForDedup,
  resolveArtifactIdForDisplay,
  shouldPreferArtifactForDisplay,
} from '../../services/artifactParser';
import { type Artifact, ArtifactTypeValue, CoworkArtifactScope } from '../../types/artifact';
import { resetAccountSessionData } from '../accountSessionBoundary';
import type { RootState } from '../index';

const DEFAULT_PANEL_WIDTH = 560;
const MIN_PANEL_WIDTH = 180;
const MAX_PANEL_WIDTH = 1000;
// Keep the active session, sessions with open preview tabs, plus a small LRU
// window of recently visited sessions warm so back-and-forth switching stays
// instant while browsing dozens of historical sessions never accumulates
// unbounded artifact payloads in Redux.
export const MAX_CACHED_ARTIFACT_SESSIONS = 4;
export const MAX_INACTIVE_ARTIFACT_CONTENT_BYTES = 16 * 1024 * 1024;

export {
  type ArtifactActiveTab,
  ArtifactContentView,
  type ArtifactPreviewTab,
  ArtifactSpecialTab,
} from '../../../shared/artifactPreview/tabs';

export interface AddArtifactPayload {
  sessionId: string;
  artifact: Artifact;
  defaultProjectDirectory?: string;
}

interface UpdateLocalServiceProjectMetadataPayload {
  sessionId: string;
  artifactId: string;
  projectDirectory: string;
  projectCandidates: ShareDeploymentProjectCandidate[];
}

interface HomeTabHandoff {
  sessionId: string;
  special: ArtifactSpecialTab;
  browsers: SessionBrowserTabsState;
  filesOpen: boolean;
  guideOpen: boolean;
}

interface ArtifactState {
  handoff?: HomeTabHandoff;
  artifactsBySession: Record<string, Artifact[]>;
  previewTabsBySession: Record<string, ArtifactPreviewTab[]>;
  activePreviewTabIdBySession: Record<string, string | null>;
  panelOpenBySession: Record<string, boolean>;
  activeSessionId: string | null;
  sessionAccessOrder: string[];
  selectedArtifactId: string | null;
  isPanelOpen: boolean;
  panelWidth: number;
}

const initialState: ArtifactState = {
  artifactsBySession: {},
  previewTabsBySession: {},
  activePreviewTabIdBySession: {},
  panelOpenBySession: {},
  activeSessionId: null,
  sessionAccessOrder: [],
  selectedArtifactId: null,
  isPanelOpen: false,
  panelWidth: DEFAULT_PANEL_WIDTH,
};

const estimateSessionArtifactContentBytes = (artifacts: readonly Artifact[] | undefined): number => {
  if (!artifacts || artifacts.length === 0) return 0;
  let total = 0;
  for (const item of artifacts) {
    if (typeof item.content === 'string') {
      total += item.content.length;
    }
  }
  return total;
};

const touchSessionAccessOrder = (state: ArtifactState, sessionId: string): void => {
  if (!sessionId) return;
  const idx = state.sessionAccessOrder.indexOf(sessionId);
  if (idx >= 0) {
    state.sessionAccessOrder.splice(idx, 1);
  }
  state.sessionAccessOrder.push(sessionId);
};

const pruneInactiveSessionArtifacts = (state: ArtifactState, protectedSessionId?: string | null): void => {
  const keepIds = new Set<string>();
  if (protectedSessionId) keepIds.add(protectedSessionId);
  if (state.activeSessionId) keepIds.add(state.activeSessionId);
  for (const [sessionId, tabs] of Object.entries(state.previewTabsBySession)) {
    if (tabs.length > 0) keepIds.add(sessionId);
  }

  // Sync access order with existing session keys.
  const presentKeys = Object.keys(state.artifactsBySession);
  for (const key of presentKeys) {
    if (!state.sessionAccessOrder.includes(key)) {
      state.sessionAccessOrder.unshift(key);
    }
  }
  state.sessionAccessOrder = state.sessionAccessOrder.filter(key => key in state.artifactsBySession);

  const countCached = () => Object.keys(state.artifactsBySession).length;
  const countInactiveBytes = () => {
    let bytes = 0;
    for (const [sid, artifacts] of Object.entries(state.artifactsBySession)) {
      if (keepIds.has(sid)) continue;
      bytes += estimateSessionArtifactContentBytes(artifacts);
    }
    return bytes;
  };

  for (const candidateId of [...state.sessionAccessOrder]) {
    if (keepIds.has(candidateId)) continue;
    const overSessionLimit = countCached() > MAX_CACHED_ARTIFACT_SESSIONS;
    const overByteBudget = countInactiveBytes() > MAX_INACTIVE_ARTIFACT_CONTENT_BYTES;
    if (!overSessionLimit && !overByteBudget) break;
    const evicted = state.artifactsBySession[candidateId];
    delete state.artifactsBySession[candidateId];
    const orderIdx = state.sessionAccessOrder.indexOf(candidateId);
    if (orderIdx >= 0) state.sessionAccessOrder.splice(orderIdx, 1);
    if (state.selectedArtifactId && evicted?.some(item => item.id === state.selectedArtifactId)) {
      state.selectedArtifactId = null;
    }
  }
};

const getPreviewTabId = (artifactId: string): string => `artifact:${artifactId}`;

const isMediaArtifact = (artifact: Artifact): boolean => (
  artifact.type === 'image' || artifact.type === 'video'
);

const isSameMessageArtifact = (left: Artifact, right: Artifact): boolean =>
  left.messageId === right.messageId;

const LOCAL_SERVICE_RESOLVED_CANDIDATE_SOURCES = new Set<string>([
  ShareDeploymentCandidateSource.Process,
  ShareDeploymentCandidateSource.ProcessCwd,
  ShareDeploymentCandidateSource.Cache,
  ShareDeploymentCandidateSource.ArtifactMetadata,
  ShareDeploymentCandidateSource.Workspace,
  ShareDeploymentCandidateSource.WorkspaceChild,
]);

const hasResolvedLocalServiceProjectMetadata = (artifact: Artifact): boolean => (
  artifact.type === ArtifactTypeValue.LocalService &&
  Boolean(artifact.localService?.projectCandidates?.some(candidate =>
    LOCAL_SERVICE_RESOLVED_CANDIDATE_SOURCES.has(candidate.source)
  ))
);

const getLocalServiceContextCandidateKey = (artifact: Artifact): string => (
  artifact.localService?.projectCandidates
    ?.filter(candidate => !LOCAL_SERVICE_RESOLVED_CANDIDATE_SOURCES.has(candidate.source))
    .map(candidate => [
      candidate.source,
      normalizeProjectDirectoryForDedup(candidate.directory),
      candidate.messageId || '',
      candidate.confidence,
    ].join(':'))
    .join('|') ?? ''
);

const preserveResolvedLocalServiceProjectMetadata = (
  current: Artifact,
  next: Artifact,
): Artifact => {
  if (
    current.type !== ArtifactTypeValue.LocalService ||
    next.type !== ArtifactTypeValue.LocalService ||
    !hasResolvedLocalServiceProjectMetadata(current) ||
    !current.localService ||
    !next.localService
  ) {
    return next;
  }
  if (getLocalServiceContextCandidateKey(current) !== getLocalServiceContextCandidateKey(next)) {
    return next;
  }
  return {
    ...next,
    localService: {
      ...next.localService,
      projectDirectory:
        current.localService.projectDirectory ?? next.localService?.projectDirectory,
      projectCandidates:
        current.localService.projectCandidates ?? next.localService?.projectCandidates,
    },
  };
};

const findArtifactSessionId = (state: ArtifactState, artifactId: string): string | null => {
  for (const [sessionId, artifacts] of Object.entries(state.artifactsBySession)) {
    if (artifacts.some(artifact => artifact.id === artifactId)) {
      return sessionId;
    }
  }
  return null;
};

const activatePreviewTab = (state: ArtifactState, sessionId: string, tabId: string | null) => {
  state.activePreviewTabIdBySession[sessionId] = tabId;
  if (!tabId) {
    state.selectedArtifactId = null;
    return;
  }

  const tab = state.previewTabsBySession[sessionId]?.find(item => item.id === tabId);
  state.selectedArtifactId = tab?.artifactId ?? null;
  state.isPanelOpen = true;
  state.panelOpenBySession[sessionId] = true;
};

const setPanelOpen = (state: ArtifactState, sessionId: string | undefined, isOpen: boolean) => {
  state.isPanelOpen = isOpen;
  if (sessionId) {
    state.panelOpenBySession[sessionId] = isOpen;
  }
};

const openPreviewTab = (state: ArtifactState, sessionId: string, artifactId: string) => {
  if (!state.previewTabsBySession[sessionId]) {
    state.previewTabsBySession[sessionId] = [];
  }

  const displayArtifactId = resolveArtifactIdForDisplay(
    state.artifactsBySession[sessionId] ?? [],
    artifactId,
  );
  const tabId = getPreviewTabId(displayArtifactId);
  const existing = state.previewTabsBySession[sessionId].find(tab => tab.id === tabId);
  if (!existing) {
    state.previewTabsBySession[sessionId].push({
      id: tabId,
      artifactId: displayArtifactId,
      contentView: ArtifactContentView.Preview,
      openedAt: Date.now(),
    });
  }

  activatePreviewTab(state, sessionId, tabId);
};

const replacePreviewTabArtifactId = (
  state: ArtifactState,
  sessionId: string,
  oldArtifactId: string,
  nextArtifactId: string,
) => {
  if (oldArtifactId === nextArtifactId) return;

  const oldTabId = getPreviewTabId(oldArtifactId);
  const nextTabId = getPreviewTabId(nextArtifactId);
  const tabs = state.previewTabsBySession[sessionId] ?? [];
  if (tabs.some(tab => tab.id === nextTabId)) {
    // The next artifact already has a tab: keep that one instead of a duplicate.
    state.previewTabsBySession[sessionId] = tabs.filter(tab => tab.artifactId !== oldArtifactId);
  } else {
    for (const tab of tabs) {
      if (tab.artifactId === oldArtifactId) {
        tab.id = nextTabId;
        tab.artifactId = nextArtifactId;
      }
    }
  }
  if (state.activePreviewTabIdBySession[sessionId] === oldTabId) {
    state.activePreviewTabIdBySession[sessionId] = nextTabId;
  }
  if (state.selectedArtifactId === oldArtifactId) {
    state.selectedArtifactId = nextArtifactId;
  }
};

/**
 * Keep every preview tab on the artifact the panel displays for its file.
 * A later reply that writes or links an open file adds a newer artifact,
 * which replaces the open one in the display list; a tab still naming the
 * older artifact would drop out and close the preview.
 */
const syncPreviewTabsToDisplayArtifacts = (
  state: ArtifactState,
  sessionId: string,
  defaultProjectDirectory?: string,
) => {
  const tabs = state.previewTabsBySession[sessionId];
  if (!tabs?.length) return;

  const artifacts = state.artifactsBySession[sessionId] ?? [];
  const options = { defaultProjectDirectory };
  const displayIds = new Set(dedupeArtifactsForDisplay(artifacts, options).map(artifact => artifact.id));
  const moves = tabs
    .filter(tab => !displayIds.has(tab.artifactId))
    .map(tab => ({
      from: tab.artifactId,
      to: resolveArtifactIdForDisplay(artifacts, tab.artifactId, options),
    }))
    .filter(move => move.from !== move.to);
  for (const move of moves) {
    replacePreviewTabArtifactId(state, sessionId, move.from, move.to);
  }
};

const artifactSlice = createSlice({
  name: 'artifact',
  initialState,
  reducers: {
    adoptHomeTabs(state, action: PayloadAction<HomeTabHandoff>) {
      const home = CoworkArtifactScope.Home;
      const { sessionId, browsers } = action.payload;
      if (!sessionId || sessionId === home || !state.panelOpenBySession[home]) return;
      const tabs = state.previewTabsBySession[home] ?? [];
      const ids = new Set(tabs.map(tab => tab.artifactId));
      for (const tab of browsers.tabs) if (tab.htmlPreviewArtifactId) ids.add(tab.htmlPreviewArtifactId);
      const moved = (state.artifactsBySession[home] ?? []).filter(item => ids.has(item.id));
      const existing = state.artifactsBySession[sessionId] ?? [];
      state.artifactsBySession[sessionId] = [
        ...existing, ...moved.filter(item => !existing.some(other => other.id === item.id)).map(item => ({ ...item, sessionId })),
      ];
      state.artifactsBySession[home] = (state.artifactsBySession[home] ?? []).filter(item => !ids.has(item.id));
      state.previewTabsBySession[sessionId] = tabs;
      state.activePreviewTabIdBySession[sessionId] = state.activePreviewTabIdBySession[home] ?? null;
      delete state.previewTabsBySession[home];
      delete state.activePreviewTabIdBySession[home];
      setPanelOpen(state, home, false);
      setPanelOpen(state, sessionId, true);
      state.handoff = action.payload;
    },
    consumeHomeTabs(state, action: PayloadAction<string>) {
      if (state.handoff?.sessionId === action.payload) delete state.handoff;
    },
    setSessionArtifacts(state, action: PayloadAction<{ sessionId: string; artifacts: Artifact[] }>) {
      const artifacts = dedupeArtifactsWithinMessages(action.payload.artifacts);
      state.artifactsBySession[action.payload.sessionId] = artifacts;
      touchSessionAccessOrder(state, action.payload.sessionId);
      const knownIds = new Set(artifacts.map(artifact => artifact.id));
      const tabs = state.previewTabsBySession[action.payload.sessionId] ?? [];
      state.previewTabsBySession[action.payload.sessionId] = tabs.filter(tab => knownIds.has(tab.artifactId));
      const activeTabId = state.activePreviewTabIdBySession[action.payload.sessionId];
      if (activeTabId && !state.previewTabsBySession[action.payload.sessionId].some(tab => tab.id === activeTabId)) {
        activatePreviewTab(
          state,
          action.payload.sessionId,
          state.previewTabsBySession[action.payload.sessionId][0]?.id ?? null,
        );
      }
      pruneInactiveSessionArtifacts(state, action.payload.sessionId);
    },

    touchArtifactSession(state, action: PayloadAction<string>) {
      const sessionId = action.payload;
      state.activeSessionId = sessionId || null;
      if (sessionId) {
        touchSessionAccessOrder(state, sessionId);
        pruneInactiveSessionArtifacts(state, sessionId);
      }
    },

    addArtifact(state, action: PayloadAction<AddArtifactPayload>) {
      const { sessionId, artifact, defaultProjectDirectory } = action.payload;
      if (!state.artifactsBySession[sessionId]) {
        state.artifactsBySession[sessionId] = [];
      }
      const existing = state.artifactsBySession[sessionId].findIndex(a => a.id === artifact.id);
      if (existing >= 0) {
        const old = state.artifactsBySession[sessionId][existing];
        if (artifact.content || !old.content || artifact.contentVersion !== old.contentVersion) {
          state.artifactsBySession[sessionId][existing] =
            preserveResolvedLocalServiceProjectMetadata(old, artifact);
        }
      } else {
        if (artifact.type === ArtifactTypeValue.LocalService) {
          const localServicePortKey = getLocalServicePortIdentityKey(artifact.url || artifact.content);
          const dupIndex = state.artifactsBySession[sessionId].findIndex(
            a => isSameMessageArtifact(a, artifact) &&
              a.type === ArtifactTypeValue.LocalService &&
              getLocalServicePortIdentityKey(a.url || a.content) === localServicePortKey
          );
          if (dupIndex >= 0) {
            const old = state.artifactsBySession[sessionId][dupIndex];
            if (shouldPreferArtifactForDisplay(artifact, old, { defaultProjectDirectory })) {
              state.artifactsBySession[sessionId][dupIndex] = artifact;
              replacePreviewTabArtifactId(state, sessionId, old.id, artifact.id);
            }
            return;
          }
        }

        // Deduplicate by filePath only within the same message. The conversation
        // stream intentionally keeps repeated resources in later replies visible.
        if (artifact.filePath) {
          const normalizedPath = normalizeFilePathForDedup(artifact.filePath);
          const dupIndex = state.artifactsBySession[sessionId].findIndex(
            a => isSameMessageArtifact(a, artifact) &&
              a.filePath &&
              normalizeFilePathForDedup(a.filePath) === normalizedPath
          );
          if (dupIndex >= 0) {
            const old = state.artifactsBySession[sessionId][dupIndex];
            if (artifact.content || !old.content || artifact.contentVersion !== old.contentVersion) {
              state.artifactsBySession[sessionId][dupIndex] = artifact;
              replacePreviewTabArtifactId(state, sessionId, old.id, artifact.id);
            }
            return;
          }
        }
        if (artifact.filePath && artifact.remoteUrl && isMediaArtifact(artifact)) {
          const dupIndex = state.artifactsBySession[sessionId].findIndex(
            a => isSameMessageArtifact(a, artifact) &&
              !a.filePath &&
              a.type === artifact.type &&
              a.content === artifact.remoteUrl
          );
          if (dupIndex >= 0) {
            const old = state.artifactsBySession[sessionId][dupIndex];
            state.artifactsBySession[sessionId][dupIndex] = artifact;
            replacePreviewTabArtifactId(state, sessionId, old.id, artifact.id);
            return;
          }
        }
        if (!artifact.filePath && isMediaArtifact(artifact) && artifact.content) {
          const localExists = state.artifactsBySession[sessionId].some(
            a => isSameMessageArtifact(a, artifact) &&
              a.type === artifact.type &&
              a.filePath &&
              a.remoteUrl === artifact.content
          );
          if (localExists) return;
          const dupIndex = state.artifactsBySession[sessionId].findIndex(
            a => isSameMessageArtifact(a, artifact) &&
              !a.filePath &&
              a.type === artifact.type &&
              a.content === artifact.content
          );
          if (dupIndex >= 0) {
            const old = state.artifactsBySession[sessionId][dupIndex];
            if (artifact.content || !old.content) {
              state.artifactsBySession[sessionId][dupIndex] = artifact;
            }
            return;
          }
        }
        state.artifactsBySession[sessionId].push(artifact);
      }
      syncPreviewTabsToDisplayArtifacts(state, sessionId, defaultProjectDirectory);
      touchSessionAccessOrder(state, sessionId);
      pruneInactiveSessionArtifacts(state, sessionId);
    },

    /**
     * Keep a file opened from a message link, which no card covers, in the
     * session so the panel can show it. Unlike addArtifact this is not a
     * detection, so the library does not index it.
     */
    addLinkedFileArtifact(state, action: PayloadAction<{ sessionId: string; artifact: Artifact }>) {
      const { sessionId, artifact } = action.payload;
      if (!state.artifactsBySession[sessionId]) {
        state.artifactsBySession[sessionId] = [];
      }
      const artifacts = state.artifactsBySession[sessionId];
      const existingIndex = artifacts.findIndex(item => item.id === artifact.id);
      if (existingIndex >= 0) {
        artifacts[existingIndex] = artifact;
      } else {
        artifacts.push(artifact);
      }
    },

    // A library preview and a conversation card may show the same document under different IDs.
    // Saving the file updates existing cards without registering a new artifact or retargeting a tab.
    syncMarkdownFileContent(state, action: PayloadAction<{
      sessionId: string; filePath: string; content: string; contentVersion: number;
    }>) {
      const { sessionId, filePath, content, contentVersion } = action.payload;
      const key = normalizeFilePathForDedup(filePath);
      for (const item of state.artifactsBySession[sessionId] ?? []) {
        if (item.type === ArtifactTypeValue.Markdown && item.filePath
          && normalizeFilePathForDedup(item.filePath) === key && item.content !== content) {
          item.content = content;
          item.contentVersion = contentVersion;
        }
      }
    },

    renameArtifactFile(state, action: PayloadAction<{
      sessionId: string; oldFilePath: string; newFilePath: string; newFileName: string;
    }>) {
      const { sessionId, oldFilePath, newFilePath, newFileName } = action.payload;
      const key = normalizeFilePathForDedup(oldFilePath);
      for (const item of state.artifactsBySession[sessionId] ?? []) {
        if (item.filePath && normalizeFilePathForDedup(item.filePath) === key) {
          item.filePath = newFilePath;
          item.fileName = newFileName;
          item.title = newFileName;
        }
      }
    },

    updateLocalServiceProjectMetadata(
      state,
      action: PayloadAction<UpdateLocalServiceProjectMetadataPayload>,
    ) {
      const { sessionId, artifactId, projectDirectory, projectCandidates } = action.payload;
      const artifact = state.artifactsBySession[sessionId]?.find(item => item.id === artifactId);
      if (artifact?.type !== ArtifactTypeValue.LocalService || !artifact.localService) return;
      artifact.localService.projectDirectory = projectDirectory;
      artifact.localService.projectCandidates = projectCandidates;
    },

    selectArtifact(state, action: PayloadAction<string | null>) {
      const artifactId = action.payload;
      if (!artifactId) {
        state.selectedArtifactId = null;
        for (const sessionId of Object.keys(state.activePreviewTabIdBySession)) {
          state.activePreviewTabIdBySession[sessionId] = null;
        }
        return;
      }
      const sessionId = findArtifactSessionId(state, artifactId);
      if (!sessionId) return;
      openPreviewTab(state, sessionId, artifactId);
    },

    openArtifactPreviewTab(state, action: PayloadAction<{ sessionId: string; artifactId: string }>) {
      openPreviewTab(state, action.payload.sessionId, action.payload.artifactId);
    },

    activateArtifactPreviewTab(state, action: PayloadAction<{ sessionId: string; tabId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, action.payload.tabId);
    },

    activateArtifactNewTab(state, action: PayloadAction<{ sessionId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, null);
      setPanelOpen(state, action.payload.sessionId, true);
    },

    activateArtifactFileListTab(state, action: PayloadAction<{ sessionId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, null);
      setPanelOpen(state, action.payload.sessionId, true);
    },

    activateArtifactBrowserTab(state, action: PayloadAction<{ sessionId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, null);
      setPanelOpen(state, action.payload.sessionId, true);
    },

    activateArtifactAgentBrowserTab(state, action: PayloadAction<{ sessionId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, null);
      setPanelOpen(state, action.payload.sessionId, true);
    },

    activateArtifactSubagentTab(state, action: PayloadAction<{ sessionId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, null);
      setPanelOpen(state, action.payload.sessionId, true);
    },

    activateArtifactUserAttachmentTab(state, action: PayloadAction<{ sessionId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, null);
      setPanelOpen(state, action.payload.sessionId, true);
    },

    activateArtifactTerminalTab(state, action: PayloadAction<{ sessionId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, null);
      setPanelOpen(state, action.payload.sessionId, true);
    },

    activateArtifactSideChatTab(state, action: PayloadAction<{ sessionId: string }>) {
      activatePreviewTab(state, action.payload.sessionId, null);
      setPanelOpen(state, action.payload.sessionId, true);
    },

    closeArtifactPreviewTab(state, action: PayloadAction<{ sessionId: string; tabId: string }>) {
      const { sessionId, tabId } = action.payload;
      const tabs = state.previewTabsBySession[sessionId] ?? [];
      const closingIndex = tabs.findIndex(tab => tab.id === tabId);
      if (closingIndex < 0) return;

      state.previewTabsBySession[sessionId] = tabs.filter(tab => tab.id !== tabId);
      if (state.activePreviewTabIdBySession[sessionId] !== tabId) return;

      const remainingTabs = state.previewTabsBySession[sessionId];
      const nextTab = remainingTabs[Math.min(closingIndex, remainingTabs.length - 1)] ?? null;
      activatePreviewTab(state, sessionId, nextTab?.id ?? null);
    },

    setPreviewTabContentView(state, action: PayloadAction<{ sessionId: string; tabId: string; contentView: ArtifactContentView }>) {
      const tab = state.previewTabsBySession[action.payload.sessionId]?.find(item => item.id === action.payload.tabId);
      if (tab) {
        tab.contentView = action.payload.contentView;
      }
    },

    togglePanel(state, action: PayloadAction<{ sessionId?: string } | undefined>) {
      const sessionId = action.payload?.sessionId;
      const currentOpen = sessionId
        ? state.panelOpenBySession[sessionId] ?? false
        : state.isPanelOpen;
      setPanelOpen(state, sessionId, !currentOpen);
    },

    closePanel(state, action: PayloadAction<{ sessionId?: string } | undefined>) {
      setPanelOpen(state, action.payload?.sessionId, false);
    },

    setActiveTab(state, action: PayloadAction<ArtifactActiveTab>) {
      const artifactId = state.selectedArtifactId;
      if (!artifactId) return;
      const sessionId = findArtifactSessionId(state, artifactId);
      if (!sessionId) return;
      const activeTabId = state.activePreviewTabIdBySession[sessionId];
      const tab = state.previewTabsBySession[sessionId]?.find(item => item.id === activeTabId);
      if (tab) {
        tab.contentView = action.payload;
      }
    },

    setPanelWidth(state, action: PayloadAction<number>) {
      state.panelWidth = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, action.payload));
    },

    clearSessionArtifacts(state, action: PayloadAction<string>) {
      delete state.artifactsBySession[action.payload];
      delete state.previewTabsBySession[action.payload];
      delete state.activePreviewTabIdBySession[action.payload];
      delete state.panelOpenBySession[action.payload];
      state.sessionAccessOrder = state.sessionAccessOrder.filter(id => id !== action.payload);
      if (state.activeSessionId === action.payload) {
        state.activeSessionId = null;
      }
      state.selectedArtifactId = null;
    },
  },
  extraReducers: builder => {
    builder.addCase(resetAccountSessionData, state => ({ ...initialState, panelWidth: state.panelWidth }));
  },
});

export const {
  adoptHomeTabs,
  consumeHomeTabs,
  setSessionArtifacts,
  touchArtifactSession,
  addArtifact,
  addLinkedFileArtifact,
  syncMarkdownFileContent,
  renameArtifactFile,
  updateLocalServiceProjectMetadata,
  selectArtifact,
  openArtifactPreviewTab,
  activateArtifactBrowserTab,
  activateArtifactAgentBrowserTab,
  activateArtifactSubagentTab,
  activateArtifactUserAttachmentTab,
  activateArtifactSideChatTab,
  activateArtifactTerminalTab,
  activateArtifactPreviewTab,
  activateArtifactNewTab,
  activateArtifactFileListTab,
  closeArtifactPreviewTab,
  setPreviewTabContentView,
  togglePanel,
  closePanel,
  setActiveTab,
  setPanelWidth,
  clearSessionArtifacts,
} = artifactSlice.actions;

export const selectSessionArtifacts = (state: RootState, sessionId: string): Artifact[] =>
  dedupeArtifactsForDisplay(state.artifact.artifactsBySession[sessionId] ?? []);

export const selectSelectedArtifact = (state: RootState): Artifact | null => {
  const id = state.artifact.selectedArtifactId;
  if (!id) return null;
  for (const artifacts of Object.values(state.artifact.artifactsBySession)) {
    const found = artifacts.find(a => a.id === id);
    if (found) return found;
  }
  return null;
};

export const selectIsPanelOpen = (state: RootState, sessionId?: string | null): boolean => {
  if (sessionId) {
    return state.artifact.panelOpenBySession[sessionId] ?? false;
  }
  return state.artifact.isPanelOpen;
};
export const selectPanelWidth = (state: RootState): number => state.artifact.panelWidth;

export const selectPreviewTabs = (state: RootState, sessionId: string): ArtifactPreviewTab[] =>
  state.artifact.previewTabsBySession[sessionId] ?? [];

export const selectActivePreviewTab = (state: RootState, sessionId: string): ArtifactPreviewTab | null => {
  const activeTabId = state.artifact.activePreviewTabIdBySession[sessionId];
  if (!activeTabId) return null;
  return state.artifact.previewTabsBySession[sessionId]?.find(tab => tab.id === activeTabId) ?? null;
};

export const selectActiveTab = (state: RootState): ArtifactActiveTab => {
  const artifactId = state.artifact.selectedArtifactId;
  if (!artifactId) return ArtifactContentView.Preview;
  for (const [sessionId, tabs] of Object.entries(state.artifact.previewTabsBySession)) {
    const activeTabId = state.artifact.activePreviewTabIdBySession[sessionId];
    const tab = tabs.find(item => item.id === activeTabId && item.artifactId === artifactId);
    if (tab) return tab.contentView;
  }
  return ArtifactContentView.Preview;
};

export { DEFAULT_PANEL_WIDTH, MAX_PANEL_WIDTH, MIN_PANEL_WIDTH };

export default artifactSlice.reducer;
