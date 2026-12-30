import { describe, expect, test, vi } from 'vitest';

import type { Artifact } from '../../../renderer/types/artifact';
import { BlankDocumentKind } from '../../../shared/artifactPreview/blankDocument';
import { ArtifactContentView } from '../../../shared/artifactPreview/tabs';
import type { AgentBrowserHostState } from '../../../shared/browserWebAccess/constants';
import {
  ArtifactSurfaceAction,
  type ArtifactSurfaceEvent,
  type ArtifactSurfacePresentation,
  ArtifactSurfaceSessionAction,
} from '../../../shared/dshEngine/artifactSurface';
import {
  RightSidebarAgentBrowserCommand,
  RightSidebarGuideAction,
  RightSidebarGuideIconKind,
  RightSidebarSlotIpc,
  RightSidebarSlotLifecycleEvent,
  TrustedRightSidebarKind,
} from '../../../shared/dshEngine/rightSidebarSlots';
import { WordPanelAction, WordPanelSessionAction } from '../../../shared/office/word/constants';
import type { WordPanelExternalCallbacks } from '../../ipcHandlers/wordPanel';
import {
  type AgentBrowserProjectionPort,
  type ArtifactSurfaceProjectionPort,
  RightSidebarSlotCoordinator,
  type UnsavedCloseDecision,
  type WordPanelProjectionPort,
} from './rightSidebarSlotCoordinator';

function createFixture(surface?: ArtifactSurfaceProjectionPort) {
  let mounted: string | null = 'dsh-1';
  const sentToDsh: Array<{ channel: RightSidebarSlotIpc; payload: unknown }> = [];
  const sentToMain: Array<{ channel: string; args: unknown[] }> = [];
  let dshVisible = true;
  let dshBounds: { x: number; y: number; width: number; height: number } | null = {
    x: 260, y: 0, width: 1000, height: 760,
  };
  let wordDirty = false;
  let wordActiveToken: string | null = null;
  let wordCallbacks: WordPanelExternalCallbacks | undefined;
  let closeDecision: UnsavedCloseDecision = 'save';
  let saveResult = true;

  const browserState: AgentBrowserHostState = {
    tabs: [{
      pageId: 1,
      url: 'https://example.com',
      title: 'Example',
      loading: false,
      canGoBack: true,
      canGoForward: false,
    }],
    selectedPageId: 1,
    activeSessionId: 'cowork-1',
    visible: false,
    updatedAt: 1,
  } as unknown as AgentBrowserHostState;

  const wordPanel: WordPanelProjectionPort = {
    present: vi.fn(async (panel, callbacks) => {
      wordActiveToken = panel.token;
      wordCallbacks = callbacks;
    }),
    setBounds: vi.fn((token, bounds) => {
      if (token === wordActiveToken && bounds === null) {
        wordCallbacks?.onSnapshot?.('data:image/jpeg;base64,SNAP');
      }
    }),
    hide: vi.fn(token => {
      if (token === wordActiveToken) wordActiveToken = null;
    }),
    runSessionAction: vi.fn(async action => action === WordPanelSessionAction.Hold || saveResult),
    isActiveToken: vi.fn(token => token === wordActiveToken),
  };

  const agentBrowser: AgentBrowserProjectionPort = {
    setView: vi.fn(() => browserState),
    getState: vi.fn(() => browserState),
    navigate: vi.fn(async url => ({
      ...browserState,
      tabs: [{ ...browserState.tabs[0], url }],
    })),
    goBack: vi.fn(() => browserState),
    goForward: vi.fn(() => browserState),
    reload: vi.fn(() => browserState),
    captureActiveViewSnapshot: vi.fn(async () => 'data:image/jpeg;base64,BROWSER_SNAP'),
  };

  const revealPath = vi.fn();
  const openExternalPath = vi.fn();
  const onWordAction = vi.fn();
  const onSurfaceAction = vi.fn();
  const confirmUnsavedClose = vi.fn(async () => closeDecision);

  const coordinator = new RightSidebarSlotCoordinator({
    sendToDsh: (channel, payload) => sentToDsh.push({ channel, payload }),
    sendToMainWindow: (channel, ...args) => sentToMain.push({ channel, args }),
    getDshBounds: () => dshBounds,
    isDshVisible: () => dshVisible,
    getMountedViewId: () => 'view-1',
    getArtifactSurface: () => surface ?? null,
    resolveSession: id => (id === 'dsh-1' ? { coworkSessionId: 'cowork-1', cwd: '/work/project' } : null),
    getAppearance: () => ({ language: 'zh', theme: 'light', dark: false }),
    getWordPanel: () => wordPanel,
    isWordDirty: () => wordDirty,
    getAgentBrowser: () => agentBrowser,
    confirmUnsavedClose,
    createBlankWord: async cwd => ({ filePath: `${cwd}/untitled.docx`, title: 'untitled.docx' }),
    queryGuideItems: async () => ({
      items: [
        {
          title: 'report.docx',
          subtitle: '报告',
          iconKind: RightSidebarGuideIconKind.Word,
          target: { kind: 'file', filePath: '/work/project/report.docx' },
        },
        {
          title: 'index.html',
          iconKind: RightSidebarGuideIconKind.Html,
          target: { kind: 'file', filePath: '/work/project/index.html' },
        },
      ],
      isGitRepository: true,
      hasWorkingDirectory: true,
    }),
    revealPath,
    openExternalPath,
    onWordAction,
    onSurfaceAction,
    getMountedSessionId: () => mounted,
  });

  return {
    coordinator,
    sentToDsh,
    sentToMain,
    wordPanel,
    agentBrowser,
    confirmUnsavedClose,
    revealPath,
    openExternalPath,
    onWordAction,
    setMounted: (value: string | null) => { mounted = value; },
    setDshVisible: (value: boolean) => { dshVisible = value; },
    setDshBounds: (value: typeof dshBounds) => { dshBounds = value; },
    setWordDirty: (value: boolean) => { wordDirty = value; },
    setCloseDecision: (value: UnsavedCloseDecision) => { closeDecision = value; },
    setSaveResult: (value: boolean) => { saveResult = value; },
    onSurfaceAction,
    setDirty: (token: string, dirty: boolean) => wordCallbacks?.onAction?.({ token, action: WordPanelAction.Dirty, dirty }),
    triggerWordAction: (action: WordPanelAction, token: string, text?: string) => {
      wordCallbacks?.onAction?.({ token, action, text });
    },
  };
}

describe('RightSidebarSlotCoordinator', () => {
  test('opens Word slot, clamps translated bounds inside DSH container, and covers with snapshot when occluded', async () => {
    const f = createFixture();
    const ok = await f.coordinator.openWordSlot('dsh-1', '/work/project/demo.docx');
    expect(ok).toBe(true);

    const openMsg = f.sentToDsh.find(m => m.channel === RightSidebarSlotIpc.OpenSlot);
    expect(openMsg).toBeDefined();
    const slotToken = (openMsg!.payload as { slotToken: string }).slotToken;

    // Report bounds attempting to escape left of DSH view: must clamp to dshBounds.x (260).
    f.coordinator.handleBoundsReport({
      sessionId: 'dsh-1',
      slotToken,
      tabId: 'tab-word-1',
      occurrenceId: 'occ-1',
      bounds: { x: -50, y: 40, width: 500, height: 600 },
      visible: true,
      isFloating: false,
    });
    expect(f.wordPanel.setBounds).toHaveBeenLastCalledWith(slotToken, {
      x: 260, y: 40, width: 450, height: 600,
    });

    // Occluded by DSH menu/dropzone -> bounds null -> WordPanel triggers snapshot back to DSH.
    f.coordinator.handleBoundsReport({
      sessionId: 'dsh-1',
      slotToken,
      tabId: 'tab-word-1',
      occurrenceId: 'occ-1',
      bounds: null,
      visible: true,
      isFloating: false,
    });
    expect(f.wordPanel.setBounds).toHaveBeenLastCalledWith(slotToken, null);
    expect(f.sentToDsh.some(m => m.channel === RightSidebarSlotIpc.PushSnapshot
      && (m.payload as { dataUrl: string | null }).dataUrl === 'data:image/jpeg;base64,SNAP')).toBe(true);
  });

  test('intercepts dirty Word close, cancels cleanly, and forces close after save succeeds', async () => {
    const f = createFixture();
    await f.coordinator.openWordSlot('dsh-1', '/work/project/draft.docx');
    const slotToken = (f.sentToDsh[0].payload as { slotToken: string }).slotToken;

    f.coordinator.handleBoundsReport({
      sessionId: 'dsh-1',
      slotToken,
      tabId: 'tab-1',
      occurrenceId: 'occ-1',
      bounds: { x: 400, y: 40, width: 500, height: 600 },
      visible: true,
      isFloating: false,
    });

    f.setWordDirty(true);
    f.coordinator.handleWordUnsafeEditsChanged(true);
    expect(f.sentToDsh.some(m => m.channel === RightSidebarSlotIpc.UpdateSlotMeta
      && (m.payload as { dirty?: boolean }).dirty === true)).toBe(true);

    // Cancel keeps the tab open and restores projection.
    f.setCloseDecision('cancel');
    await f.coordinator.handleCloseConfirmRequest({ sessionId: 'dsh-1', slotToken, tabId: 'tab-1' });
    expect(f.sentToDsh.some(m => m.channel === RightSidebarSlotIpc.ForceCloseTab)).toBe(false);
    expect(f.wordPanel.setBounds).toHaveBeenLastCalledWith(slotToken, {
      x: 660, y: 40, width: 500, height: 600,
    });

    // Save succeeds -> calls Word Close session action, hides view, and sends ForceCloseTab.
    f.setCloseDecision('save');
    await f.coordinator.handleCloseConfirmRequest({ sessionId: 'dsh-1', slotToken, tabId: 'tab-1' });
    expect(f.wordPanel.runSessionAction).toHaveBeenCalledWith(WordPanelSessionAction.Close, '/work/project/draft.docx');
    expect(f.wordPanel.hide).toHaveBeenCalledWith(slotToken);
    expect(f.sentToDsh.some(m => m.channel === RightSidebarSlotIpc.ForceCloseTab
      && (m.payload as { tabId: string }).tabId === 'tab-1')).toBe(true);
  });

  test('accountChanged invalidates existing tokens and rejects forged/stale bounds reports', async () => {
    const f = createFixture();
    await f.coordinator.openWordSlot('dsh-1', '/work/project/secret.docx');
    const slotToken = (f.sentToDsh[0].payload as { slotToken: string }).slotToken;

    f.coordinator.accountChanged();
    expect(f.wordPanel.hide).toHaveBeenCalledWith(slotToken);

    f.sentToDsh.length = 0;
    f.coordinator.handleBoundsReport({
      sessionId: 'dsh-1',
      slotToken,
      tabId: 'tab-1',
      occurrenceId: 'occ-1',
      bounds: { x: 400, y: 40, width: 400, height: 500 },
      visible: true,
      isFloating: false,
    });
    expect(f.sentToDsh).toContainEqual({
      channel: RightSidebarSlotIpc.UpdateSlotMeta,
      payload: { slotToken, expired: true },
    });
  });

  test('routes GuideQuery without exposing raw paths and opens Word in-place while forwarding Phase-2 items', async () => {
    const f = createFixture();
    await f.coordinator.handleGuideQuery({ requestId: 'q1', sessionId: 'dsh-1', query: '' });
    const res = f.sentToDsh.find(m => m.channel === RightSidebarSlotIpc.GuideQueryResult);
    expect(res).toBeDefined();
    const payload = res!.payload as { items: Array<{ itemToken: string; title: string }> };
    expect(JSON.stringify(payload)).not.toContain('/work/project');
    expect(payload.items).toHaveLength(2);

    // Clicking the .docx item opens directly inside DSH right sidebar as lobster-word.
    await f.coordinator.handleGuideInvoke({
      sessionId: 'dsh-1',
      tabId: 'guide-tab',
      action: RightSidebarGuideAction.OpenItem,
      itemToken: payload.items[0].itemToken,
    });
    expect(f.sentToDsh.some(m => m.channel === RightSidebarSlotIpc.OpenSlot
      && (m.payload as { kind: string }).kind === TrustedRightSidebarKind.Word)).toBe(true);

    // Clicking the .html item falls back cleanly to main window until Phase 2.
    await f.coordinator.handleGuideInvoke({
      sessionId: 'dsh-1',
      action: RightSidebarGuideAction.OpenItem,
      itemToken: payload.items[1].itemToken,
    });
    expect(f.sentToMain).toContainEqual({
      channel: RightSidebarSlotIpc.FallbackAction,
      args: [{
        coworkSessionId: 'cowork-1',
        action: RightSidebarGuideAction.OpenItem,
        filePath: '/work/project/index.html',
      }],
    });

    // Creating blank Word opens directly in DSH right sidebar.
    await f.coordinator.handleGuideInvoke({
      sessionId: 'dsh-1',
      tabId: 'guide-tab-2',
      action: RightSidebarGuideAction.CreateBlankDocument,
      blankKind: BlankDocumentKind.Word,
    });
    expect(f.sentToDsh.filter(m => m.channel === RightSidebarSlotIpc.OpenSlot)).toHaveLength(2);
  });

  test('projects AgentBrowser slot, executes navigate commands, and hides when DSH view is covered', async () => {
    const f = createFixture();
    expect(f.coordinator.openAgentBrowserSlot('dsh-1')).toBe(true);
    const slotToken = (f.sentToDsh.find(m => m.channel === RightSidebarSlotIpc.OpenSlot)!.payload as { slotToken: string }).slotToken;

    f.coordinator.handleBoundsReport({
      sessionId: 'dsh-1',
      slotToken,
      tabId: 'tab-browser',
      occurrenceId: 'occ-b',
      bounds: { x: 400, y: 80, width: 500, height: 600 },
      visible: true,
      isFloating: false,
    });
    expect(f.agentBrowser.setView).toHaveBeenLastCalledWith({
      sessionId: 'cowork-1',
      visible: true,
      bounds: { x: 660, y: 80, width: 500, height: 600 },
    });

    await f.coordinator.handleAgentBrowserCommand({
      sessionId: 'dsh-1',
      slotToken,
      command: RightSidebarAgentBrowserCommand.Navigate,
      url: 'openai.com',
    });
    expect(f.agentBrowser.navigate).toHaveBeenCalledWith('https://openai.com/', 'cowork-1');

    // When main window covers/hides DSH view, AgentBrowser hides too.
    f.setDshVisible(false);
    f.coordinator.syncDshContainer();
    expect(f.agentBrowser.setView).toHaveBeenLastCalledWith({
      sessionId: 'cowork-1',
      visible: false,
    });

    // Lifecycle refresh triggers reload.
    await f.coordinator.handleLifecycleReport({
      sessionId: 'dsh-1',
      slotToken,
      tabId: 'tab-browser',
      occurrenceId: 'occ-b',
      event: RightSidebarSlotLifecycleEvent.Refresh,
    });
    expect(f.agentBrowser.reload).toHaveBeenCalled();

    // Word actions (AddToChat / OpenExternal / Reveal) route appropriately.
    await f.coordinator.openWordSlot('dsh-1', '/work/project/a.docx');
    const wordToken = (f.sentToDsh.filter(m => m.channel === RightSidebarSlotIpc.OpenSlot).at(-1)!.payload as { slotToken: string }).slotToken;
    f.triggerWordAction(WordPanelAction.OpenExternal, wordToken);
    f.triggerWordAction(WordPanelAction.Reveal, wordToken);
    f.triggerWordAction(WordPanelAction.AddToChat, wordToken, 'hello');
    expect(f.openExternalPath).toHaveBeenCalledWith('/work/project/a.docx');
    expect(f.revealPath).toHaveBeenCalledWith('/work/project/a.docx');
    expect(f.onWordAction).toHaveBeenCalledWith('cowork-1', '/work/project/a.docx', {
      token: wordToken, action: WordPanelAction.AddToChat, text: 'hello',
    });
  });

  test('Phase 2: routes Excel/Markdown/Files into ArtifactSurfaceHost pool and guards dirty surface close', async () => {
    const sentToDsh: Array<{ channel: RightSidebarSlotIpc; payload: unknown }> = [];
    const sentToMain: Array<{ channel: string; args: unknown[] }> = [];
    const surfaceCallbacks = new Map<string, {
      onSnapshot?: (dataUrl: string) => void;
      onAction?: (event: ArtifactSurfaceEvent) => void;
    }>();
    const activeSurfaceTokens = new Set<string>();
    const dirtyCategories = new Set<'sheet' | 'slides' | 'markdown'>();

    const surfacePort: ArtifactSurfaceProjectionPort = {
      present: vi.fn(async (panel: ArtifactSurfacePresentation, callbacks) => {
        activeSurfaceTokens.add(panel.token);
        if (callbacks) surfaceCallbacks.set(panel.token, callbacks);
      }),
      setBounds: vi.fn((token, bounds) => {
        if (bounds === null) surfaceCallbacks.get(token)?.onSnapshot?.('data:image/jpeg;base64,SURF_SNAP');
      }),
      hide: vi.fn(token => {
        activeSurfaceTokens.delete(token);
      }),
      runSessionAction: vi.fn(async () => true),
      isActiveToken: vi.fn(token => activeSurfaceTokens.has(token)),
      accountChanged: vi.fn(() => {
        activeSurfaceTokens.clear();
      }),
    };

    const loadFileArtifact = vi.fn(async (coworkSessionId: string, filePath: string): Promise<Artifact> => ({
      id: `surface-file:${filePath}`,
      messageId: '',
      sessionId: coworkSessionId,
      type: filePath.endsWith('.md') ? 'markdown' : 'document',
      title: filePath.split('/').pop() ?? filePath,
      fileName: filePath.split('/').pop() ?? filePath,
      filePath,
      content: '',
      source: 'file',
      createdAt: 1,
    }));

    const coordinator = new RightSidebarSlotCoordinator({
      sendToDsh: (channel, payload) => sentToDsh.push({ channel, payload }),
      sendToMainWindow: (channel, ...args) => sentToMain.push({ channel, args }),
      getDshBounds: () => ({ x: 260, y: 0, width: 1000, height: 760 }),
      isDshVisible: () => true,
      getMountedViewId: () => 'view-1',
      resolveSession: id => (id === 'dsh-1' ? { coworkSessionId: 'cowork-1', cwd: '/work/project' } : null),
      getAppearance: () => ({ language: 'zh', theme: 'light', dark: false }),
      getWordPanel: () => null,
      getMountedSessionId: () => 'dsh-1',
      getArtifactSurface: () => surfacePort,
      isWordDirty: () => false,
      isSurfaceCategoryDirty: cat => dirtyCategories.has(cat),
      getAgentBrowser: () => null,
      confirmUnsavedClose: vi.fn(async () => 'save'),
      createBlankDocument: async (cwd, kind) => ({
        filePath: `${cwd}/blank.${kind === BlankDocumentKind.Sheet ? 'xlsx' : kind}`,
        title: `blank.${kind === BlankDocumentKind.Sheet ? 'xlsx' : kind}`,
      }),
      loadFileArtifact,
      queryGuideItems: async () => ({ items: [], hasWorkingDirectory: true }),
    });

    // 1. Open Files tab and click an Excel file inside it -> opens lobster-office in-place.
    expect(await coordinator.openFilesSlot('dsh-1')).toBe(true);
    const filesOpen = sentToDsh.find(m => m.channel === RightSidebarSlotIpc.OpenSlot);
    expect((filesOpen!.payload as { kind: string }).kind).toBe(TrustedRightSidebarKind.Files);
    const filesToken = (filesOpen!.payload as { slotToken: string }).slotToken;

    const occurrence = { sessionId: 'dsh-1', slotToken: filesToken, tabId: 'files-tab', occurrenceId: 'current' };
    coordinator.handleBoundsReport({
      ...occurrence, bounds: { x: 400, y: 40, width: 500, height: 600 }, visible: true, isFloating: false,
    });
    await coordinator.handleLifecycleReport({
      ...occurrence, occurrenceId: 'old', event: RightSidebarSlotLifecycleEvent.Unmounted,
    });
    expect(surfacePort.isActiveToken(filesToken)).toBe(true);
    const fail = () => {
      activeSurfaceTokens.delete(filesToken);
      surfaceCallbacks.get(filesToken)?.onAction?.({ token: filesToken, action: ArtifactSurfaceAction.Failed });
    };
    fail();
    expect(surfacePort.isActiveToken(filesToken)).toBe(true);
    fail();
    expect(surfacePort.isActiveToken(filesToken)).toBe(false);
    expect(sentToDsh.at(-1)?.payload).toMatchObject({ slotToken: filesToken, failed: true });
    await coordinator.handleLifecycleReport({ ...occurrence, event: RightSidebarSlotLifecycleEvent.Retry });
    expect(surfacePort.isActiveToken(filesToken)).toBe(true);

    surfaceCallbacks.get(filesToken)?.onAction?.({
      token: filesToken,
      action: ArtifactSurfaceAction.OpenWorkspaceFile,
      filePath: '/work/project/budget.xlsx',
    });
    await new Promise(resolve => setTimeout(resolve, 0));

    const officeOpen = sentToDsh.filter(m => m.channel === RightSidebarSlotIpc.OpenSlot).at(-1);
    expect((officeOpen!.payload as { kind: string }).kind).toBe(TrustedRightSidebarKind.Office);
    const officeToken = (officeOpen!.payload as { slotToken: string }).slotToken;

    // 2. Mark Excel dirty -> updateSlotMeta propagates -> dirty close saves via ArtifactSurfaceSessionAction.Close.
    dirtyCategories.add('sheet');
    coordinator.handleSurfaceCategoryUnsafeEditsChanged('sheet', true);
    expect(sentToDsh.some(m => m.channel === RightSidebarSlotIpc.UpdateSlotMeta
      && (m.payload as { slotToken: string; dirty?: boolean }).slotToken === officeToken
      && (m.payload as { dirty?: boolean }).dirty === true)).toBe(true);

    await coordinator.handleCloseConfirmRequest({ sessionId: 'dsh-1', slotToken: officeToken, tabId: 'tab-xlsx' });
    expect(surfacePort.runSessionAction).toHaveBeenCalledWith(
      officeToken,
      ArtifactSurfaceSessionAction.Close,
      '/work/project/budget.xlsx',
    );
    expect(surfacePort.hide).toHaveBeenCalledWith(officeToken);
    expect(sentToDsh.some(m => m.channel === RightSidebarSlotIpc.ForceCloseTab
      && (m.payload as { tabId: string }).tabId === 'tab-xlsx')).toBe(true);

    // 3. Open Markdown file -> opens lobster-artifact.
    expect(await coordinator.openFileSlot('dsh-1', '/work/project/notes.md')).toBe(true);
    const mdOpen = sentToDsh.filter(m => m.channel === RightSidebarSlotIpc.OpenSlot).at(-1);
    expect((mdOpen!.payload as { kind: string }).kind).toBe(TrustedRightSidebarKind.Artifact);

    // 4. accountChanged tears down ArtifactSurfaceHostPool and resets layout without emitting fallbacks.
    coordinator.accountChanged();
    expect(surfacePort.accountChanged).toHaveBeenCalledTimes(1);
    expect(sentToMain.filter(m => m.channel === RightSidebarSlotIpc.FallbackAction)).toHaveLength(0);
  });

  test('replays per-session layout on mount confirmation and hides slots belonging to background sessions', async () => {
    const sentToMain: Array<{ channel: string; args: unknown[] }> = [];
    let mountedViewId: string | null = null;
    let mountedSessionId: string | null = null;
    const wordHide = vi.fn();
    const wordSetBounds = vi.fn();

    const coordinator = new RightSidebarSlotCoordinator({
      sendToDsh: () => {},
      sendToMainWindow: (channel, ...args) => sentToMain.push({ channel, args }),
      getDshBounds: () => ({ x: 260, y: 0, width: 1000, height: 760 }),
      isDshVisible: () => true,
      getMountedViewId: () => mountedViewId,
      getMountedSessionId: () => mountedSessionId,
      resolveSession: id => (id === 'dsh-1' || id === 'dsh-2'
        ? { coworkSessionId: `cowork-${id}`, cwd: '/work/project' } : null),
      getAppearance: () => ({ language: 'zh', theme: 'light', dark: false }),
      getWordPanel: () => ({
        present: vi.fn(async () => {}),
        setBounds: wordSetBounds,
        hide: wordHide,
        runSessionAction: vi.fn(async () => true),
        isActiveToken: () => true,
      }),
      isWordDirty: () => false,
      getAgentBrowser: () => null,
      confirmUnsavedClose: vi.fn(async () => 'cancel'),
      queryGuideItems: async () => ({ items: [], hasWorkingDirectory: true }),
    });

    // Layout report arrives BEFORE navigation confirms (mountedViewId is still null).
    coordinator.handleLayoutReport('dsh-1', { expanded: true, fullscreen: false, rightbarWidth: 460 });
    expect(sentToMain).toHaveLength(0);

    // Navigation confirms for dsh-1 -> syncDshContainer replays cached layout to view-1!
    mountedViewId = 'view-1';
    mountedSessionId = 'dsh-1';
    coordinator.syncDshContainer();
    expect(sentToMain).toContainEqual({
      channel: RightSidebarSlotIpc.LayoutChanged,
      args: ['view-1', { expanded: true, fullscreen: false, rightbarWidth: 460 }],
    });

    // The final drag event may have the same width as the last observed frame.
    const drag = { expanded: true, fullscreen: false, rightbarWidth: 460, userResized: true };
    coordinator.handleLayoutReport('dsh-1', drag);
    expect(sentToMain.at(-1)?.args).toEqual(['view-1', drag]);
    expect(coordinator.getLayout().userResized).toBeUndefined();

    // Switch to dsh-2 (never expanded) -> replays empty layout to view-2 and hides any slot from dsh-1.
    sentToMain.length = 0;
    mountedViewId = 'view-2';
    mountedSessionId = 'dsh-2';
    coordinator.syncDshContainer();
    expect(sentToMain).toContainEqual({
      channel: RightSidebarSlotIpc.LayoutChanged,
      args: ['view-2', { expanded: false, fullscreen: false, rightbarWidth: 0 }],
    });
  });
});

describe('projected desktop tabs', () => {
  function open(f: ReturnType<typeof createFixture>) {
    const tab = {
      id: 'preview-1', fileKey: '/work/draft.docx', title: 'draft.docx', kind: TrustedRightSidebarKind.Word,
      preview: { id: 'preview-1', artifactId: 'file-1', contentView: ArtifactContentView.Preview, openedAt: 1 },
      body: {
        values: { artifacts: [{ id: 'file-1', filePath: '/work/draft.docx', sessionId: 'cowork-1' }] },
        callbacks: ['onOpenFileListTab'],
      },
    };
    f.coordinator.syncDesktopTab('dsh-1', { tab, activate: true, sessionId: 'other-session' });
    expect(f.sentToDsh).toHaveLength(0);
    f.coordinator.syncDesktopTab('dsh-1', { tab, activate: true, sessionId: 'cowork-1' });
    expect(JSON.stringify(f.sentToDsh)).not.toContain('/work/');
    expect(f.wordPanel.present).not.toHaveBeenCalled();
    const slotToken = (f.sentToDsh[0].payload as { slotToken: string }).slotToken;
    const req = { sessionId: 'dsh-1', slotToken, tabId: 'native-tab-1' };
    f.coordinator.handleBoundsReport({
      ...req, occurrenceId: 'occurrence-1', bounds: { x: 400, y: 40, width: 500, height: 600 },
      visible: true, isFloating: false,
    });
    return req;
  }

  test('only resumes the bound, live editor on desktop after unmount and releases it before remount', () => {
    const surface: ArtifactSurfaceProjectionPort = {
      present: vi.fn(), hide: vi.fn(), setBounds: vi.fn(), runSessionAction: vi.fn(),
      isActiveToken: vi.fn(() => true), accountChanged: vi.fn(),
    };
    const f = createFixture(surface);
    const { coordinator } = f;
    const sessionId = 'cowork-1';
    const filePath = '/work/test.xlsx';
    const tabId = 'sheet';
    const update = { sessionId, tabId, filePath, bounds: { x: 680, y: 40, width: 450, height: 500 } };
    coordinator.syncDesktopTab('dsh-1', {
      sessionId, activate: true, tab: {
        id: tabId, kind: TrustedRightSidebarKind.Office, title: 'test.xlsx',
        preview: { id: tabId, artifactId: 'file', contentView: ArtifactContentView.Preview, openedAt: 5 },
        body: { callbacks: [], values: { artifacts: [{ id: 'file', filePath, sessionId }] } },
      },
    });
    const { slotToken } = f.sentToDsh[0].payload as { slotToken: string };
    expect(coordinator.resumeEditor(update)).toBe(false);
    f.setMounted(null);
    f.setDshVisible(false);
    expect(coordinator.resumeEditor({ ...update, sessionId: 'other' })).toBe(false);
    expect(coordinator.resumeEditor({ ...update, filePath: '/work/other.xlsx' })).toBe(false);
    expect(coordinator.resumeEditor({ ...update, tabId: 'other' })).toBe(false);
    vi.mocked(surface.isActiveToken).mockReturnValueOnce(false);
    expect(coordinator.resumeEditor(update)).toBe(false);
    expect(surface.setBounds).not.toHaveBeenCalled();
    expect(coordinator.resumeEditor(update)).toBe(true);
    expect(surface.setBounds).toHaveBeenCalledWith(slotToken, update.bounds);
    expect(coordinator.hasResumedEditor(slotToken)).toBe(true);
    expect(surface.present).not.toHaveBeenCalled();
    f.setMounted('dsh-1');
    coordinator.syncDshContainer();
    expect(surface.setBounds).toHaveBeenLastCalledWith(slotToken, null);
    expect(coordinator.hasResumedEditor(slotToken)).toBe(false);
    coordinator.accountChanged();
    f.setMounted(null);
    expect(coordinator.resumeEditor(update)).toBe(false);
  });

  test('a new reply identifying the same file replaces its binding without duplicating the dock tab', () => {
    const f = createFixture();
    const { slotToken } = open(f);
    f.coordinator.syncDesktopTab('dsh-1', {
      sessionId: 'cowork-1', activate: true, tab: {
        id: 'updated', fileKey: '/work/draft.docx', kind: TrustedRightSidebarKind.Word, title: 'draft.docx',
        preview: { id: 'updated', artifactId: 'reply', contentView: ArtifactContentView.Preview, openedAt: 5 },
        body: {
          values: { artifacts: [{ id: 'reply', filePath: '/work/draft.docx', sessionId: 'cowork-1' }] },
          callbacks: [],
        },
      },
    });
    const opened = f.sentToDsh.filter(message => message.channel === RightSidebarSlotIpc.OpenSlot);
    expect(opened).toHaveLength(2);
    expect(opened.at(-1)?.payload).toMatchObject({ slotToken });
    expect(JSON.stringify(opened)).not.toContain('/work/');
  });

  test('routes a Word toolbar action to the owning tab and ignores unrelated dirty notifications', async () => {
    const f = createFixture();
    const req = open(f);
    f.triggerWordAction(WordPanelAction.FileList, req.slotToken);
    expect(f.onSurfaceAction).toHaveBeenCalledWith('cowork-1', expect.objectContaining({
      tabId: 'preview-1', callback: 'onOpenFileListTab', action: ArtifactSurfaceAction.Call,
    }));
    f.coordinator.handleWordUnsafeEditsChanged(true);
    await f.coordinator.handleCloseConfirmRequest(req);
    expect(f.confirmUnsavedClose).not.toHaveBeenCalled();
    expect(f.onSurfaceAction).toHaveBeenLastCalledWith('cowork-1', expect.objectContaining({ action: ArtifactSurfaceAction.Closed }));
  });

  test('requests a missing desktop guide only for a visible authorized history and never grants a token early', async () => {
    const f = createFixture();
    const request = { sessionId: 'dsh-1', tabId: 'restored', action: RightSidebarGuideAction.OpenGuide };
    await f.coordinator.handleGuideInvoke({ ...request, sessionId: 'other' });
    f.setDshVisible(false);
    await f.coordinator.handleGuideInvoke(request);
    expect(f.sentToMain).toHaveLength(0);
    f.setDshVisible(true);
    await f.coordinator.handleGuideInvoke(request);
    expect(f.sentToMain).toEqual([{
      channel: RightSidebarSlotIpc.FallbackAction,
      args: [{ coworkSessionId: 'cowork-1', action: RightSidebarGuideAction.OpenGuide }],
    }]);
    expect(f.sentToDsh).toHaveLength(0);
  });

  test('issues independent opaque guide tokens for two panes and clears them on sign-out', async () => {
    const f = createFixture();
    const tab = { id: 'guide', kind: TrustedRightSidebarKind.Guide, title: 'Guide', body: { values: {}, callbacks: [] } };
    f.coordinator.syncDesktopTab('dsh-1', { sessionId: 'cowork-1', tab, activate: false });
    const request = (tabId: string) => f.coordinator.handleGuideInvoke({
      action: RightSidebarGuideAction.OpenGuide, sessionId: 'dsh-1', tabId,
    });
    await request('left');
    await request('right');
    const issued = () => f.sentToDsh.filter(entry => entry.channel === RightSidebarSlotIpc.OpenSlot)
      .map(entry => (entry.payload as { slotToken: string }).slotToken);
    expect(new Set(issued()).size).toBe(3);
    await request('left');
    expect(issued().at(-1)).toBe(issued()[1]);
    f.coordinator.accountChanged();
    await request('right');
    expect(issued()).toHaveLength(4);
  });

  test('preserves the tab on failed save, then explicitly discards the same document', async () => {
    const f = createFixture();
    const req = open(f);
    f.setDirty(req.slotToken, true);
    f.coordinator.handleWordUnsafeEditsChanged(false);
    f.setSaveResult(false);
    await f.coordinator.handleCloseConfirmRequest(req);
    expect(f.wordPanel.runSessionAction).toHaveBeenCalledWith(WordPanelSessionAction.Save, '/work/draft.docx');
    expect(f.wordPanel.hide).not.toHaveBeenCalled();
    f.setCloseDecision('discard');
    f.setSaveResult(true);
    await f.coordinator.handleCloseConfirmRequest(req);
    expect(f.wordPanel.runSessionAction).toHaveBeenLastCalledWith(WordPanelSessionAction.Discard, '/work/draft.docx');
    expect(f.wordPanel.hide).toHaveBeenCalledWith(req.slotToken);
  });
});
