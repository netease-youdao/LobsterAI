import { ArrowLeftIcon, ArrowTopRightOnSquareIcon, PuzzlePieceIcon } from '@heroicons/react/24/outline';
import { type PluginPanel, PluginPanelSource } from '@shared/dshEngine/pluginPanel';
import { WebUiSource } from '@shared/dshEngine/webUiDiagnostics';
import { type PluginToolChoice, PluginToolMode, WorkbenchModelSource, type WorkbenchResult } from '@shared/dshEngine/workbench';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import { type AssistantTurnItem, COWORK_DETAIL_CONTENT_CLASS, COWORK_DETAIL_GUTTER_CLASS } from '../cowork/messageDisplayUtils';
import { MAC_TRAFFIC_LIGHT_INSET_CLASS } from '../window/windowZoom';
import { SetCommandAccessContext } from './WorkbenchCommandContext';
import { pluginCards, WorkbenchResultKind, workbenchResultKind } from './workbenchResults';

interface Props {
  sessionId: string;
  history?: WorkbenchResultKind;
  initialTabId?: string;
  panel?: PluginPanel;
}

const t = (key: string) => i18nService.t(key);
const GameShelfTab = '@zseven-w/dsh-game-studio/shelf';
const control = 'non-draggable inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs text-secondary hover:bg-surface-raised hover:text-foreground disabled:opacity-50';

function PluginToolOptions({ viewId }: { viewId: string }) {
  const [choices, setChoices] = useState<PluginToolChoice[]>([]);
  const [source, setSource] = useState<WorkbenchModelSource>(WorkbenchModelSource.Unknown);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void dshHostService.workbench.modelSource?.(viewId).then(value => {
      if (current) setSource(value);
    }).catch(() => undefined);
    void dshHostService.workbench.toolGroups?.(viewId).then(items => {
      if (current && items) setChoices(items);
    }).catch(() => undefined);
    return () => { current = false; };
  }, [viewId]);
  const change = async (item: PluginToolChoice, mode: PluginToolMode) => {
    setSaving(true);
    const updated = await dshHostService.workbench.toolGroups(viewId, item.id, mode).catch(() => null);
    if (updated) setChoices(updated);
    setSaving(false);
    setFailed(!updated?.some(entry => entry.id === item.id && entry.mode === mode));
  };
  return (
    <div className="mb-2 flex flex-wrap items-center gap-3">
      <p className="w-full">{t(`dshWorkbenchModel_${source}`)} {t('dshWorkbenchModelHelp')}</p>
      {!!choices.length && <span className="font-medium text-foreground">{t('dshPluginToolsScope')}</span>}
      {choices.map(item => (
        <label key={item.id} className="flex items-center gap-1.5">
          {t(`dshPluginTools_${item.id}`)}
          <select className="rounded border border-border bg-surface-raised px-1.5 py-1 text-foreground"
            disabled={saving} value={item.mode}
            onChange={event => void change(item, event.target.value as PluginToolMode)}>
            {Object.values(PluginToolMode).map(mode => (
              <option key={mode} value={mode}>{t(`dshPluginTools_${mode}`)}</option>
            ))}
          </select>
          {item.open && item.mode === PluginToolMode.Auto && t('dshPluginToolsExpanded')}
        </label>
      ))}
      {failed && <span role="alert" className="text-red-500">{t('dshPluginToolsFailed')}</span>}
    </div>
  );
}

function CommandList({ viewId }: { viewId: string }) {
  const [commands, setCommands] = useState<string[] | null>();
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    let current = true;
    void dshHostService.workbench.commands(viewId).catch(() => null).then(names => {
      if (current) setCommands(names);
    });
    return () => { current = false; };
  }, [viewId]);
  const copy = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setFeedback(t('copied') + ' ' + command);
    } catch {
      setFeedback(t('copyFailed'));
    }
  };
  const status = commands === undefined ? 'loading' : commands === null ? 'dshCommandsFailed'
    : commands.length ? 'dshCommandsHelp' : 'dshCommandsEmpty';
  return (
    <div className="non-draggable max-h-44 overflow-y-auto px-4 pb-2 text-xs text-secondary">
      <PluginToolOptions viewId={viewId} />
      <p role="status">{t(status)} {feedback}</p>
      <div className="flex flex-wrap gap-1">
        {commands?.map(command => (
          <button type="button" className={`${control} font-mono`} title={t('copyToClipboard')}
            key={command} onClick={() => void copy(command)}>{command}</button>
        ))}
      </div>
    </div>
  );
}

function DesignHelp() {
  const [feedback, setFeedback] = useState('');
  return (
    <span className="ml-1">
      {t('dshDesignRecovery')}
      <button type="button" className="non-draggable mx-1 text-action underline" title={t('dshDesignPrompt')}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(t('dshDesignPrompt'));
            setFeedback(t('copied'));
          } catch {
            setFeedback(t('copyFailed'));
          }
        }}>{t('dshDesignCopy')}</button>
      {feedback}
    </span>
  );
}

export function DshWorkbenchOverlay({ sessionId, history, panel, initialTabId, close }: Props & { close: () => void }) {
  const [viewId] = useState(() => crypto.randomUUID());
  const [result, setResult] = useState<WorkbenchResult>();
  const [busy, setBusy] = useState(true);
  const [showCommands, setShowCommands] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const header = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const api = dshHostService.workbench;
  const native = dshHostService.nativeChat;
  const setAccess = useContext(SetCommandAccessContext);
  const [activeTab, setActiveTab] = useState<string>();
  // Keep the original selection stable when a streaming turn adds another result.
  const [target] = useState<PluginPanel>(() => panel ?? {
    source: initialTabId ? PluginPanelSource.Toolbar : PluginPanelSource.Recovery,
  });
  const requestedTab = initialTabId ?? (history === WorkbenchResultKind.Game ? GameShelfTab : undefined);
  useLayoutEffect(() => {
    if (!native) return;
    setAccess({ sessionId, draftViewId: viewId });
    return () => setAccess(current => current?.draftViewId === viewId ? null : current);
  }, [native, sessionId, setAccess, viewId]);
  const back = async () => {
    if (!native || !result?.ok || await api.closePlugin(viewId).catch(() => false)) close();
    else setBlocked(true);
  };
  const navigate = useCallback(async (tabId?: string, initial = false) => {
    if (!header.current) return;
    const attempt = ++generation.current;
    setBusy(true);
    setShowCommands(false);
    const top = header.current.getBoundingClientRect().bottom;
    // Opening a plugin never hands over the composer. The preview partition
    // admits this one bound session and routes answers back through Cowork.
    let next: WorkbenchResult;
    try {
      if (!native) {
        next = await api.open({ viewId, coworkSessionId: sessionId, top, tabId });
      } else if (tabId && !initial) {
        const opened = await api.openPreviewTab(viewId, tabId);
        if (attempt === generation.current) {
          if (opened) setActiveTab(tabId);
          setResult(current => current && { ...current, tabMissing: !opened });
          setBusy(false);
        }
        return;
      } else {
        next = await api.preview({
          viewId, currentSessionId: sessionId, nativeInput: false, panel: target, top, left: 0, bottom: 0,
          language: i18nService.getLanguage(), dark: document.documentElement.classList.contains('dark'),
        });
        if (next.useOriginal) next = { ok: false };
      }
    } catch {
      next = { ok: false };
    }
    if (attempt === generation.current) {
      if (!next.ok) api.hide(viewId);
      setResult(next);
      setBusy(false);
    }
  }, [api, native, sessionId, target, viewId]);

  // Runtime slot registration can finish after the session selection.
  useEffect(() => {
    if (!native || !requestedTab || !result?.ok || activeTab || busy || result.tabMissing) return;
    if (result.tabs?.some(tab => tab.id === requestedTab)) {
      void navigate(requestedTab);
      return;
    }
    const timer = window.setTimeout(() => {
      setResult(current => current && { ...current, tabMissing: true });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [native, busy, requestedTab, activeTab, result, navigate]);

  useLayoutEffect(() => {
    const bar = header.current;
    if (!bar) return;
    const attempts = generation;
    const unsubscribe = api.onClosed(id => { if (id === viewId) close(); });
    const stop = native ? api.onPreviewInteraction((id, event) => {
      if (id === viewId && 'tabs' in event) setResult(value => value && { ...value, tabs: event.tabs });
    }) : undefined;
    const resize = () => api.resize(viewId, bar.getBoundingClientRect().bottom);
    const observer = new ResizeObserver(resize);
    observer.observe(bar);
    window.addEventListener('resize', resize);
    // React can retire this mount before the first paint (including StrictMode).
    // Don't start or tear down a Chromium renderer for that transient mount.
    const pending = attempts.current;
    queueMicrotask(() => {
      if (attempts.current === pending) void navigate(initialTabId, true);
    });
    return () => {
      attempts.current++;
      observer.disconnect();
      window.removeEventListener('resize', resize);
      unsubscribe();
      stop?.();
      api.hide(viewId);
    };
  }, [api, close, initialTabId, native, navigate, viewId]);

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t('dshWorkbench')}
      className="fixed inset-0 z-[1000] flex flex-col bg-background text-foreground">
      <div ref={header} className="border-b border-border">
        <div className={`draggable flex h-12 items-center gap-2 px-3 ${window.electron.platform === 'darwin' ? MAC_TRAFFIC_LIGHT_INSET_CLASS : ''}`}>
          <button type="button" onClick={() => void back()} className={control}>
            <ArrowLeftIcon className="h-4 w-4" />{t('dshWorkbenchBack')}
          </button>
          <div className="non-draggable flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {native && <span className="truncate px-2 text-sm font-medium">
              {result?.tabs?.find(tab => tab.id === activeTab)?.title || t(history ? 'dshResult_' + history : 'dshWorkbench')}
            </span>}
            {!native && result?.ok && <button type="button" disabled={busy} className={control} onClick={() => void navigate()}>
              {t('dshWorkbenchReturn')}
            </button>}
            {!native && result?.tabs?.map(tab => (
              <button type="button" disabled={busy} key={tab.id} className={control} title={tab.title}
                onClick={() => void navigate(tab.id)}>
                <span className="max-w-40 truncate">{tab.title}</span>
              </button>
            ))}
          </div>
          {result?.ok && <button type="button" disabled={busy} className={control} aria-expanded={showCommands}
            onClick={() => setShowCommands(show => !show)}>{t('dshCommandsLabel')}</button>}
          {!native && result?.ok && <button type="button" disabled={busy} className={control} title={t('dshWorkbenchWindow')}
            aria-label={t('dshWorkbenchWindow')}
            onClick={async () => { if (await api.detach(viewId).catch(() => false)) close(); }}>
            <ArrowTopRightOnSquareIcon className="h-4 w-4" />
            <span className="hidden md:inline">{t('dshWorkbenchWindow')}</span>
          </button>}
        </div>
        {blocked && <p role="alert" className="px-4 pb-2 text-xs text-secondary">{t('dshPluginCloseBlocked')}</p>}
        {showCommands && result?.ok && <CommandList viewId={viewId} />}
        {!native && (history || result?.tabMissing) && (
          <p role="status" className="px-4 pb-2 text-xs text-secondary">
            {t(result?.tabMissing ? 'dshWorkbenchTabMissing' : 'dshWorkbenchGuide')}
            {history === WorkbenchResultKind.Design && result?.ok && !result.tabMissing && <DesignHelp />}
          </p>
        )}
      </div>
      {native && result?.ok && !busy && !activeTab && (!history || history === WorkbenchResultKind.Game) && (
        <section className="mx-auto w-full max-w-2xl overflow-y-auto p-6">
          <p role="status" className="mb-4 text-sm text-secondary">
            {t(result.tabMissing ? 'dshPanelMissing' : requestedTab ? 'dshWorkbenchLoading' : 'dshSelectPanel')}
          </p>
          {(!requestedTab || result.tabMissing) && <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {result.tabs?.map(tab => (
              <button key={tab.id} type="button" className="flex min-w-0 items-center gap-3 rounded-xl border border-border p-4 text-left text-sm hover:bg-surface"
                onClick={() => void navigate(tab.id)}>
                <PuzzlePieceIcon className="h-5 w-5 shrink-0 text-action" />
                <span className="truncate">{tab.title}</span>
              </button>
            ))}
            {!result.tabs?.length && <button type="button" className={control} onClick={() => setShowCommands(true)}>
              {t('dshCommandsLabel')}
            </button>}
          </div>}
        </section>
      )}
      {(busy || !result?.ok) && <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-secondary">
        {busy && <span className="size-5 animate-spin rounded-full border-2 border-muted border-t-action" aria-hidden="true" />}
        <span>{t(busy ? 'dshWorkbenchLoading' : 'dshWorkbenchFailed')}</span>
        {!busy && <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className={control} onClick={() => void navigate()}>
            {t('dshPluginsEmbeddedRetry')}
          </button>
          {!native && <button type="button" className={control} onClick={async () => {
            const opened = await dshHostService.openEcosystemView(WebUiSource.RecoveryWindow).catch(() => null);
            if (opened?.ok) close();
          }}>
            {t('dshWorkbenchManual')}
          </button>}
        </div>}
      </div>}
    </div>,
    document.body,
  );
}

export function DshWorkbenchHistoryButton({ sessionId, items }: { sessionId: string; items: readonly AssistantTurnItem[] }) {
  if (dshHostService.nativeChat) {
    const results = pluginCards(items);
    if (!results.length) return null;
    return <div className={COWORK_DETAIL_GUTTER_CLASS}>
      <div className={COWORK_DETAIL_CONTENT_CLASS}>
        {results.map(({ kind, title, panel }) => (
          <DshWorkbenchButton key={panel.callId ?? kind} sessionId={sessionId} history={kind} title={title} panel={panel} />
        ))}
      </div>
    </div>;
  }
  const kind = workbenchResultKind(items);
  return kind ? <DshWorkbenchButton sessionId={sessionId} history={kind} /> : null;
}

function DshWorkbenchButton({ sessionId, history, title, panel }: {
  panel?: PluginPanel;
  sessionId: string;
  history: WorkbenchResultKind;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const label = t('dshWorkbenchHistory');
  return (
    <>
      {dshHostService.nativeChat ? (
        <button type="button" data-plugin-result={history} onClick={() => setOpen(true)}
          className="my-2 flex w-full max-w-lg items-center gap-3 rounded-xl border border-border bg-surface p-3 text-left text-sm shadow-sm hover:bg-surface-raised">
          <PuzzlePieceIcon className="h-5 w-5 shrink-0 text-action" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-foreground">{title || t('dshResult_' + history)}</span>
            {!!title && <span className="block truncate text-xs text-secondary">{t('dshResult_' + history)}</span>}
          </span>
          <span className="shrink-0 text-xs text-action">{t('dshOpenResult')}</span>
        </button>
      ) : (
        <button type="button" className={control} title={label} aria-label={label} onClick={() => setOpen(true)}>
          <PuzzlePieceIcon className="h-4 w-4" />
          {label}
        </button>
      )}
      {open && <DshWorkbenchOverlay sessionId={sessionId} history={history} panel={panel} close={close} />}
    </>
  );
}
