import { ArrowUturnLeftIcon } from '@heroicons/react/24/outline';
import { CoworkSessionStatusValue, getPersistedCoworkSessionId } from '@shared/cowork/constants';
import { isSpeechActive } from '@shared/desktopCompanion/languageTools';
import { DshHostPhase } from '@shared/dshEngine/hostConstants';
import { EMPTY_RIGHT_SIDEBAR_LAYOUT, type RightSidebarLayoutState } from '@shared/dshEngine/rightSidebarSlots';
import { PreviewAction, type PreviewQuestion, PreviewTurnCommandKind, WorkbenchColors, WorkbenchOffice, type WorkbenchTab } from '@shared/dshEngine/workbench';
import { HOME_SHOWCASE_PRIMARY_ORDER, type HomeShowcasePrimaryEntryId } from '@shared/homeShowcase/constants';
import { type CSSProperties, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { selectEnterpriseAccountContext } from '@/features/enterpriseAccount/selectors';
import { useSkin } from '@/providers/SkinProvider';
import { coworkService } from '@/services/cowork';
import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';
import { messageSpeechService } from '@/services/messageSpeech';
import { type RootState, store } from '@/store';
import { closePanel, setPanelWidth } from '@/store/slices/artifactSlice';

import { OPEN_CUA_SETTINGS } from '../../../shared/computerUse/constants';
import { CoworkUiEvent } from '../cowork/constants';
import { revealFileAttachment } from '../cowork/fileAttachmentPresentation';
import { getMessageSpeechText } from '../cowork/messageSpeech/text';
import { useTranscriptView } from './useTranscriptView';
import { findSubmittedFile } from './workbenchAttachment';
import { SetCommandAccessContext } from './WorkbenchCommandContext';
import { useWorkbenchComposer, watchComposerMenus, workbenchShortcuts } from './workbenchComposer';
import { waitForPreviewHost } from './workbenchHostReady';
import { watchIdlePreview } from './workbenchIdle';
import { hasBlockingModalPortal, WorkbenchPreviewZIndex } from './workbenchOverlays';
import { useWorkbenchPreference } from './workbenchPreference';
import { isWorkbenchPreviewSession, type PreparedSwitch, watchWorkbenchSwitch } from './workbenchSwitch';
import { buildPreviewTurnFooterState } from './workbenchTurnMeta';

const t = (key: string) => i18nService.t(key);
const WARM_RETRY_MS = 500;
const WARM_MAX_ATTEMPTS = 40;
let warmedKey: string | null = null;

export function WorkbenchOfficeSettings() {
  const { state, changeOffice } = useWorkbenchPreference();
  if (!state || dshHostService.nativeChat) return null;
  return (
    <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-secondary">
      <legend className="float-left">{t('workbenchOffice')}</legend>
      {Object.values(WorkbenchOffice).map(format => {
        const checked = state.office.includes(format);
        return (
          <label key={format} className="flex items-center gap-1.5">
            <input type="checkbox" checked={checked} onChange={() => {
              void changeOffice(checked ? state.office.filter(value => value !== format) : [...state.office, format]);
            }} />
            {format.toUpperCase()}
          </label>
        );
      })}
    </fieldset>
  );
}

interface PreviewProps {
  currentSessionId?: string;
  onSettings: () => void;
  onNewTask: () => void;
  onCategory: (entry: HomeShowcasePrimaryEntryId) => void;
  onSearch: () => void;
  onToggleSidebar: () => void;
}

// Native child views paint above React portals. Detach while product dialogs
// such as task search are open and keep the same DSH document for the return.
function observePortals(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.body, { childList: true });
  return () => observer.disconnect();
}
const hasPortal = () => hasBlockingModalPortal(document);

export function WorkbenchPreview(props: PreviewProps) {
  const { enabled, key } = useWorkbenchPreference();
  return enabled && !dshHostService.nativeChat ? <ComposerPreview preferenceKey={key} {...props} /> : null;
}

interface ComposerPreviewProps extends PreviewProps {
  preferenceKey: string;
}

function ComposerPreview(props: ComposerPreviewProps) {
  const marker = useRef<HTMLSpanElement>(null);
  const composer = useWorkbenchComposer(marker, props.currentSessionId);
  const blocked = useSyncExternalStore(observePortals, hasPortal);
  const setAccess = useContext(SetCommandAccessContext);
  const { currentSessionId, preferenceKey } = props;
  const transcriptView = useTranscriptView();
  const staged = useRef<PreparedSwitch | null>(null);
  const hasShownTranscript = useRef(false);

  useLayoutEffect(() => {
    if (blocked || currentSessionId) return;
    return watchWorkbenchSwitch(store, dshHostService.workbench, () => {
      const root = marker.current?.closest<HTMLElement>('[data-skin-cowork]');
      if (!root || warmedKey !== preferenceKey || hasPortal()) return null;
      return {
        top: 0, left: 0, bottom: 0, nativeInput: false,
        language: currentLanguage(), transcriptView, palette: readPalette(root),
        dark: document.documentElement.classList.contains('dark'), shortcuts: workbenchShortcuts(),
      };
    }, staged, () => {});
  }, [blocked, currentSessionId, preferenceKey, transcriptView]);

  useLayoutEffect(() => () => {
    if (staged.current) dshHostService.workbench.hide(staged.current.viewId);
    staged.current = null;
  }, [preferenceKey]);

  useLayoutEffect(() => {
    const pending = staged.current;
    if (!pending || (composer && !blocked && pending.sessionId === currentSessionId)) return;
    // The dock is discovered by a layout effect after the transcript mounts.
    // If that commit has no eligible dock, drop the hidden navigation.
    const cancel = () => {
      if (pending !== staged.current) return;
      dshHostService.workbench.hide(pending.viewId);
      staged.current = null;
    };
    if (blocked || pending.sessionId !== currentSessionId) return cancel();
    const frame = requestAnimationFrame(cancel);
    return () => cancelAnimationFrame(frame);
  }, [blocked, composer, currentSessionId]);

  // Pre-warm the hidden preview WebContentsView as soon as DSH Host is ready
  // on startup/Home so opening the first history record does not cold-boot Chromium.
  useEffect(() => {
    if (warmedKey === preferenceKey) return;
    let active = true;
    let attempts = 0;
    let timer: number | undefined;
    const warm = async () => {
      if (!active || warmedKey === preferenceKey) return;
      attempts += 1;
      try {
        const status = await dshHostService.getStatus();
        if (!active) return;
        if (status?.phase === DshHostPhase.Ready) {
          const ok = await dshHostService.workbench.warmPreview();
          if (active && ok) {
            warmedKey = preferenceKey;
            return;
          }
        }
      } catch {
        // Retry once DSH Host and account runtime are ready.
      }
      if (active && attempts < WARM_MAX_ATTEMPTS) {
        timer = window.setTimeout(() => { void warm(); }, WARM_RETRY_MS);
      }
    };
    const stopWarmed = dshHostService.workbench.onPreviewWarmed?.(() => {
      if (!active) return;
      warmedKey = preferenceKey;
      window.clearTimeout(timer);
    });
    const stopConn = dshHostService.onConnectionChanged(() => {
      attempts = 0;
      window.clearTimeout(timer);
      void warm();
    });
    void warm();
    return () => {
      active = false;
      window.clearTimeout(timer);
      stopWarmed?.();
      stopConn();
    };
  }, [preferenceKey]);

  useEffect(() => {
    if (currentSessionId || blocked) return;
    return watchIdlePreview(dshHostService.workbench, () => warmedKey === preferenceKey, ready => {
      warmedKey = ready ? preferenceKey : null;
      // Hover can recreate a released view before its first transcript.
      if (!ready) hasShownTranscript.current = false;
    });
  }, [currentSessionId, blocked, preferenceKey]);

  useLayoutEffect(() => {
    if (!blocked) {
      setAccess(prev => (prev && prev.sessionId === currentSessionId ? prev : { sessionId: currentSessionId }));
    }
    return () => setAccess(null);
  }, [blocked, currentSessionId, setAccess]);
  return (
    <>
      <span ref={marker} hidden />
      {composer && getPersistedCoworkSessionId(currentSessionId) && !blocked && (
        <PreviewFrame {...props} transcriptView={transcriptView} dock={composer} staged={staged} hasShownTranscript={hasShownTranscript} />
      )}
    </>
  );
}

const Phase = { Loading: 'loading', Switching: 'switching', Ready: 'ready', Error: 'error', Original: 'original' } as const;

function observeAppearance(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  return () => observer.disconnect();
}

const selectedTheme = () => document.documentElement.dataset.theme;
const currentLanguage = () => i18nService.getLanguage();
const observeLanguage = (notify: () => void) => i18nService.subscribe(notify);

function readPalette(dock: HTMLElement) {
  // Immersive themes scope their colors to the product composer.
  const style = getComputedStyle(dock.querySelector('[data-skin-prompt-input]') ?? document.documentElement);
  return Object.fromEntries(WorkbenchColors.map(key => [key, style.getPropertyValue('--lobster-' + key).trim()]));
}

interface FrameProps extends ComposerPreviewProps {
  staged: { current: PreparedSwitch | null };
  hasShownTranscript: { current: boolean };
  dock: HTMLElement;
  transcriptView: ReturnType<typeof useTranscriptView>;
}

function PreviewFrame(props: FrameProps) {
  const dispatch = useDispatch();
  const dark = useSyncExternalStore(observeAppearance, () => document.documentElement.classList.contains('dark'));
  const speech = useSyncExternalStore(
    messageSpeechService.subscribe,
    messageSpeechService.getSnapshot,
    messageSpeechService.getSnapshot,
  );
  const isLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  const currentSession = useSelector((state: RootState) => state.cowork.currentSession);
  const enterpriseContext = useSelector(selectEnterpriseAccountContext);
  const { currentSessionId, dock, preferenceKey, transcriptView } = props;
  const setAccess = useContext(SetCommandAccessContext);
  const anchor = useRef<HTMLDivElement>(null);
  const handlers = useRef(props);
  handlers.current = props;
  const authLoggedIn = useRef(isLoggedIn);
  authLoggedIn.current = isLoggedIn;
  const currentSessionRef = useRef(currentSession);
  currentSessionRef.current = currentSession;
  const liveViewIds = useRef<Set<string>>(new Set());
  const { staged, hasShownTranscript } = props;
  const inertSiblings = useRef<HTMLElement[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [editorSession, setEditorSession] = useState<string>();
  const nativeInput = !!currentSessionId && editorSession === currentSessionId;
  const [still, setStill] = useState<{ src: string; style?: CSSProperties } | null>(null);
  const [activeView, setActiveView] = useState<{ id: string; sessionId?: string } | null>(null);
  const [phase, setPhase] = useState<typeof Phase[keyof typeof Phase]>(Phase.Loading);
  const editorVisible = nativeInput && phase === Phase.Ready;
  useLayoutEffect(() => {
    if (!editorVisible) return;
    const previous = dock.style.visibility;
    dock.style.visibility = 'hidden';
    dock.inert = true;
    return () => {
      dock.style.visibility = previous;
      dock.inert = false;
    };
  }, [dock, editorVisible]);
  useEffect(() => { setEditorSession(undefined); }, [currentSessionId]);
  const running = useRef(false);
  running.current = currentSession?.status === CoworkSessionStatusValue.Running;
  const language = useSyncExternalStore(observeLanguage, currentLanguage);
  const theme = useSyncExternalStore(observeAppearance, selectedTheme);
  const skinId = useSkin().activeSkin?.id;
  const turnMetaDepsRef = useRef({
    language,
    isLoggedIn,
    enterpriseId: enterpriseContext?.enterpriseId ?? null,
    speechMessageId: speech.messageId,
    speechStatus: speech.status,
  });
  turnMetaDepsRef.current = {
    language,
    isLoggedIn,
    enterpriseId: enterpriseContext?.enterpriseId ?? null,
    speechMessageId: speech.messageId,
    speechStatus: speech.status,
  };
  // A recovered ledger can arrive while the local transcript is still
  // visible. Keep the pending view's first footer in sync through handoff.
  useEffect(() => {
    if (phase === Phase.Error || phase === Phase.Original || !activeView || !currentSession
      || currentSession.id !== currentSessionId || currentSession.id !== activeView.sessionId) return;
    const footer = buildPreviewTurnFooterState({
      session: currentSession,
      language,
      isLoggedIn,
      enterpriseId: enterpriseContext?.enterpriseId ?? null,
      speechMessageId: speech.messageId,
      speechStatus: speech.status,
      t,
    });
    dshHostService.workbench.syncPreviewTurnMeta(activeView.id, footer);
  }, [phase, activeView, currentSession, currentSessionId, language, isLoggedIn, enterpriseContext?.enterpriseId,
    speech.messageId, speech.status]);

  // Keep the composer dock (and inline menus such as the "+" menu) above the
  // preview still anchor, while staying below the sidebar resize handle and z-50 portals.
  useLayoutEffect(() => {
    const previousZ = dock.style.zIndex;
    dock.style.zIndex = String(WorkbenchPreviewZIndex.ComposerDock);
    return () => { dock.style.zIndex = previousZ; };
  }, [dock]);

  // Pending navigation belongs to ComposerPreview. A StrictMode mount probe
  // can clean up this frame before its surviving layout claims the request.
  useLayoutEffect(() => () => {
    liveViewIds.current.forEach(id => dshHostService.workbench.hide(id));
    liveViewIds.current.clear();
    inertSiblings.current.forEach(node => { node.inert = false; });
    inertSiblings.current = [];
  }, []);

  useLayoutEffect(() => {
    const bar = anchor.current;
    const root = bar?.parentElement;
    if (!bar || !root) return;
    // Only cover the conversation column. The adjacent titlebar hosts the
    // trusted Office tabs and remains keyboard-accessible while editing.
    const targets = Array.from(root.querySelectorAll('[data-session-header-left], [data-workbench-transcript]'));
    const siblings = targets.filter((node): node is HTMLElement =>
      node instanceof HTMLElement && node !== bar && (!node.inert || inertSiblings.current.includes(node)));
    inertSiblings.current.forEach(node => { if (!siblings.includes(node)) node.inert = false; });
    inertSiblings.current = siblings;
    const api = dshHostService.workbench;
    if (staged.current && (staged.current.sessionId !== currentSessionId || nativeInput)) {
      api.hide(staged.current.viewId);
      staged.current = null;
    }
    const viewId = staged.current?.viewId ?? crypto.randomUUID();
    let stopWatch: (() => void) | undefined;
    const warm = warmedKey === preferenceKey;
    let active = true;
    let stopMenus: (() => void) | undefined;
    const hideLiveViews = () => {
      liveViewIds.current.forEach(id => api.hide(id));
      liveViewIds.current.clear();
    };
    const fail = () => {
      if (!active) return;
      active = false;
      stopWatch?.();
      warmedKey = null;
      hasShownTranscript.current = false;
      liveViewIds.current.clear();
      api.closePreview();
      siblings.forEach(node => { node.inert = false; });
      setActiveView(null);
      setAccess({ sessionId: currentSessionId });
      setPhase(Phase.Error);
    };
    const stopClosed = api.onClosed(id => {
      if (id === viewId && !staged.current) fail();
    });
    let question: PreviewQuestion | null = null;
    let tabs: WorkbenchTab[] | undefined;
    let chineseSlash = false;
    let unifiedRightbar = false;
    let rightSidebarLayout: RightSidebarLayoutState = EMPTY_RIGHT_SIDEBAR_LAYOUT;
    let confirmed = false;
    const openEditor = () => {
      if (active && !running.current && currentSessionRef.current?.id === currentSessionId) {
        setEditorSession(currentSessionId);
      }
    };
    const followSubmission = () => {
      if (active && confirmed && !nativeInput && currentSessionRef.current?.id === currentSessionId) {
        api.followPreviewSubmission?.(viewId);
      }
    };
    const toggleRightSidebar = () => {
      if (active && confirmed) api.toggleRightSidebar?.(viewId);
    };
    const openWordInRightSidebar = (filePath: string) => (
      active && confirmed && api.openRightSidebarWord
        ? api.openRightSidebarWord(viewId, filePath)
        : Promise.resolve(false)
    );
    const openFileInRightSidebar = (filePath: string) => (
      active && confirmed && api.openRightSidebarFile
        ? api.openRightSidebarFile(viewId, filePath)
        : Promise.resolve(false)
    );
    const openFilesInRightSidebar = () => (
      active && confirmed && api.openRightSidebarFiles
        ? api.openRightSidebarFiles(viewId)
        : Promise.resolve(false)
    );
    const openAgentBrowserInRightSidebar = () => (
      active && confirmed && api.openRightSidebarAgentBrowser
        ? api.openRightSidebarAgentBrowser(viewId)
        : Promise.resolve(false)
    );
    // Read once per mounted view. Custom skins scope colors to the composer.
    const appearance = { language, dark, theme: theme ?? (dark ? 'dark' : 'light'), palette: readPalette(dock) };
    const publish = () => setAccess({
      sessionId: currentSessionId, viewId, question, tabs, openEditor, chineseSlash, followSubmission,
      ...(unifiedRightbar ? {
        appearance, rightSidebarLayout,
        toggleRightSidebar,
        openWordInRightSidebar,
        openFileInRightSidebar,
        openFilesInRightSidebar,
        openAgentBrowserInRightSidebar,
      } : {}),
    });
    const stopRightSidebarLayout = api.onRightSidebarLayout?.((id, nextLayout) => {
      if (!active || id !== viewId || !liveViewIds.current.has(id)) return;
      if (unifiedRightbar && nextLayout.userResized) dispatch(setPanelWidth(nextLayout.rightbarWidth));
      if (rightSidebarLayout.expanded === nextLayout.expanded
        && rightSidebarLayout.fullscreen === nextLayout.fullscreen
        && rightSidebarLayout.rightbarWidth === nextLayout.rightbarWidth) return;
      rightSidebarLayout = nextLayout;
      if (confirmed) publish();
    });
    const stopInteraction = api.onPreviewInteraction((id, value) => {
      if (!active || id !== viewId || !liveViewIds.current.has(id)) return;
      if ('attachmentHint' in value) {
        const session = store.getState().cowork.currentSession;
        if (!confirmed || !session || session.id !== currentSessionId) return;
        const file = findSubmittedFile(session.messages, value.attachmentHint);
        if (file) void revealFileAttachment(file);
        return;
      }
      if ('pluginPanelOpen' in value) {
        if (!unifiedRightbar && value.pluginPanelOpen && currentSessionId && currentSessionRef.current?.id === currentSessionId) {
          dispatch(closePanel({ sessionId: currentSessionId }));
        }
        return;
      }
      if ('tabs' in value) {
        if (tabs?.length === value.tabs.length && tabs.every((tab, index) =>
          tab.id === value.tabs[index].id && tab.title === value.tabs[index].title)) return;
        tabs = value.tabs;
      } else if ('question' in value) {
        if (question === value.question || (question?.requestId && question.requestId === value.question?.requestId)) return;
        question = value.question;
      } else if ('chineseSlash' in value) {
        if (chineseSlash === value.chineseSlash) return;
        chineseSlash = value.chineseSlash;
      } else return;
      if (confirmed) publish();
    });
    const stopActions = api.onPreviewAction((id, action) => {
      if (!active || id !== viewId) return;
      const current = handlers.current;
      const entry = HOME_SHOWCASE_PRIMARY_ORDER.find(value => value === action);
      if (entry && !current.currentSessionId) return current.onCategory(entry);
      const sessionShortcut = (name: string) => {
        if (current.currentSessionId && currentSessionRef.current?.id === current.currentSessionId) {
          window.dispatchEvent(new Event(name));
        }
      };
      const actions: Partial<Record<PreviewAction, () => void>> = {
        [PreviewAction.Artifacts]: () => sessionShortcut(CoworkUiEvent.ShortcutToggleArtifacts),
        [PreviewAction.ConversationSearch]: () => sessionShortcut(CoworkUiEvent.ShortcutConversationSearch),
        [PreviewAction.ComputerUse]: () => window.dispatchEvent(new Event(OPEN_CUA_SETTINGS)),
        [PreviewAction.Settings]: current.onSettings,
        [PreviewAction.FocusInput]: () => {
          window.dispatchEvent(new CustomEvent(CoworkUiEvent.FocusInput, { detail: { clear: false } }));
        },
        [PreviewAction.ToggleSidebar]: current.onToggleSidebar,
        [PreviewAction.NewTask]: current.onNewTask,
        [PreviewAction.Search]: current.onSearch,
      };
      actions[action]?.();
    });
    const stopTurnCommands = api.onPreviewTurnCommand((id, command) => {
      if (!active || id !== viewId) return;
      if (command.kind === PreviewTurnCommandKind.ToggleSpeech) {
        const snapshot = messageSpeechService.getSnapshot();
        if (snapshot.messageId === command.messageId && isSpeechActive(snapshot.status)) {
          messageSpeechService.stop();
          return;
        }
        if (!authLoggedIn.current) {
          messageSpeechService.requestLogin();
          return;
        }
        const sourceText = currentSessionRef.current?.messages.find(item => item.id === command.messageId)?.content
          ?? command.text;
        const speechText = getMessageSpeechText(sourceText);
        if (speechText) messageSpeechService.toggle(command.messageId, speechText);
      } else if (command.kind === PreviewTurnCommandKind.RefreshTurnUsage && currentSessionId) {
        void coworkService.refreshTurnUsage(currentSessionId, command.userMessageId).catch(error => {
          console.warn('[WorkbenchPreview] Failed to refresh turn usage:', error);
        });
      }
    });
    const stopStarted = api.onPreviewStarted((id, sessionId) => {
      if (active && id === viewId) void coworkService.loadSession(sessionId, { isCurrent: () => active });
    });
    const bounds = () => {
      const { left, top, bottom: edge, right: rootRight } = root.getBoundingClientRect();
      const column = dock.getBoundingClientRect();
      const dockHidden = column.height <= 0 || column.width <= 0;
      const bottom = nativeInput ? 36 : (dockHidden ? 0 : Math.max(0, edge - column.top));
      const right = dockHidden
        ? Math.max(0, window.innerWidth - rootRight)
        : Math.max(0, window.innerWidth - column.right);
      bar.style.bottom = bottom + 'px';
      bar.style.right = right + 'px';
      return { left: Math.max(0, left), top: Math.max(0, top), bottom, right };
    };
    let layout: ReturnType<typeof bounds> | undefined;
    const sidebar = document.querySelector<HTMLElement>('[data-skin-sidebar]');
    let sidebarFrame: CSSProperties | undefined;
    const resize = () => {
      if (sidebarFrame) return;
      const next = bounds();
      // On expand the border can resize the host one frame before transitionrun.
      if (confirmed && !nativeInput && next.left !== layout?.left && sidebar?.getAnimations().some(
        animation => animation instanceof CSSTransition && animation.transitionProperty === 'width',
      )) return;
      if (layout && next.top === layout.top && next.left === layout.left
        && next.bottom === layout.bottom && next.right === layout.right) return;
      layout = next;
      api.resize(viewId, next.top, next.left, next.bottom, next.right);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(root);
    observer.observe(dock);
    // Warming creates a WebContentsView before the client has loaded. Only
    // hide intermediate local turns on switches after a confirmed transcript.
    const switching = warm && hasShownTranscript.current && currentSessionRef.current?.id === currentSessionId
      && isWorkbenchPreviewSession(currentSessionRef.current);
    layout = bounds();
    siblings.forEach(node => { node.inert = false; });
    setStill(null);
    setActiveView(null);
    setPhase(switching ? Phase.Switching : Phase.Loading);
    setAccess({ sessionId: currentSessionId, switching });
    const pushInitialTurnMeta = (targetViewId: string) => {
      const session = currentSessionRef.current;
      if (!session || session.id !== currentSessionId) return;
      const deps = turnMetaDepsRef.current;
      api.syncPreviewTurnMeta(targetViewId, buildPreviewTurnFooterState({
        session,
        language: deps.language,
        isLoggedIn: deps.isLoggedIn,
        enterpriseId: deps.enterpriseId,
        speechMessageId: deps.speechMessageId,
        speechStatus: deps.speechStatus,
        t,
      }));
    };
    const controller = new AbortController();
    const open = async () => {
      const deadline = Date.now() + 25_000;
      const waitHostReady = () => waitForPreviewHost(
        async () => (await dshHostService.getStatus())?.phase === DshHostPhase.Ready,
        api.onPreviewWarmed, controller.signal, deadline,
      );
      let bindingDelay = 100;
      let hostReady = warm;
      if (!hostReady && !(await waitHostReady())) return fail();
      while (active) {
        liveViewIds.current.add(viewId);
        layout = bounds();
        const request = {
          viewId, ...layout, language, transcriptView, palette: readPalette(dock),
          currentSessionId, dark, nativeInput, shortcuts: workbenchShortcuts(),
        };
        const prepared = staged.current;
        if (prepared) {
          if (prepared.viewId !== viewId || dock.dataset.workbenchComposer !== currentSessionId
            || store.getState().cowork.currentSessionId !== currentSessionId) return;
          staged.current = null;
          api.resize(viewId, request.top, request.left, request.bottom, request.right);
          pushInitialTurnMeta(viewId);
          api.commitPreview(viewId);
        }
        const pendingResult = prepared?.result ?? api.preview(request);
        setActiveView({ id: viewId, sessionId: currentSessionId });
        if (!prepared) pushInitialTurnMeta(viewId);
        const result = await pendingResult;
        if (!active) return;
        if (!result.ok) {
          if (hostReady && (await dshHostService.getStatus())?.phase !== DshHostPhase.Ready) {
            hostReady = false;
            warmedKey = null;
            setActiveView(null);
            if (!(await waitHostReady())) return fail();
            continue;
          }
          return fail();
        }
        if (!result.useOriginal) {
          warmedKey = preferenceKey;
          hasShownTranscript.current = true;
          liveViewIds.current.clear();
          liveViewIds.current.add(viewId);
          siblings.forEach(node => { node.inert = true; });
          setActiveView({ id: viewId, sessionId: currentSessionId });
          setPhase(Phase.Ready);
          tabs ??= result.tabs;
          unifiedRightbar = result.unifiedRightbar === true;
          confirmed = true;
          publish();
          stopWatch = watchWorkbenchSwitch(store, api, request, staged, () => setAttempt(value => value + 1));
          if (!nativeInput) stopMenus = watchComposerMenus(dock, viewId, src => {
            setStill(src ? { src, style: sidebarFrame } : null);
          }, bar, sidebar, moving => {
            // Match the live view in window coordinates until the new layout
            // is painted. Moving or stretching this image would jump twice.
            sidebarFrame = moving && layout ? {
              position: 'fixed', top: layout.top, left: layout.left,
              width: window.innerWidth - layout.left - layout.right,
            } : undefined;
            if (!moving) resize();
          });
          return;
        }
        // New Cowork tasks can render before their DSH binding has been persisted.
        hideLiveViews();
        siblings.forEach(node => { node.inert = false; });
        setActiveView(null);
        setAccess({ sessionId: currentSessionId });
        setPhase(Phase.Original);
        if (!running.current || Date.now() >= deadline) return;
        await new Promise(resolve => window.setTimeout(resolve, bindingDelay));
        bindingDelay = Math.min(bindingDelay + 50, 250);
      }
    };
    // A layout effect can be replaced within the same commit (including
    // StrictMode's mount probe). Only dispatch the surviving navigation.
    queueMicrotask(() => {
      if (active) void open().catch(fail);
    });
    return () => {
      active = false;
      controller.abort();
      stopWatch?.();
      stopMenus?.();
      setAccess(null);
      observer.disconnect();
      stopRightSidebarLayout?.();
      stopInteraction();
      stopActions();
      stopTurnCommands();
      stopStarted();
      stopClosed();
    };
  }, [attempt, currentSessionId, dark, dispatch, dock, hasShownTranscript, language, nativeInput, preferenceKey, setAccess, skinId, staged, theme, transcriptView]);

  const showAnchor = phase === Phase.Ready || phase === Phase.Switching;

  return (
    <>
      <div ref={anchor} hidden={!showAnchor}
        className={!showAnchor ? 'hidden' : 'non-draggable absolute inset-x-0 top-0 z-[35] flex flex-col overflow-hidden bg-background text-foreground'}>
        {phase === Phase.Switching && (
          <div role="status" className="m-auto flex items-center gap-2 text-sm text-secondary motion-safe:animate-[fade-in_120ms_ease-out_200ms_both]">
            <span aria-hidden="true" className="h-4 w-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />
            {t('workbenchPreviewLoading')}
          </div>
        )}
        {still && <img alt="" draggable={false} className="pointer-events-none block h-auto w-full max-w-none shrink-0"
          style={still.style} src={still.src} />}
      </div>
      {editorVisible && (
        <div className="non-draggable absolute bottom-0 left-0 z-[43] flex h-9 items-center gap-2 px-4 text-xs text-secondary">
          <button type="button" className="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-surface-raised hover:text-foreground"
            onClick={() => setEditorSession(undefined)}>
            <ArrowUturnLeftIcon className="h-3.5 w-3.5" />{t('workbenchStandardInput')}
          </button>
        </div>
      )}
      {phase === Phase.Error && (
        <div role="status" className="non-draggable absolute right-4 top-14 z-[38] flex items-center gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-xs text-secondary shadow-popover">
          <span>{t('workbenchPreviewError')}</span>
          <button type="button" className="rounded-md bg-action px-2.5 py-1 text-xs font-medium text-action-foreground" onClick={() => setAttempt(value => value + 1)}>{t('retry')}</button>
        </div>
      )}
    </>
  );
}
