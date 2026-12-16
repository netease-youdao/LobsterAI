import { ArrowLeftIcon, ArrowTopRightOnSquareIcon, PuzzlePieceIcon } from '@heroicons/react/24/outline';
import { type PluginToolChoice, PluginToolMode, WorkbenchModelSource, type WorkbenchResult } from '@shared/dshEngine/workbench';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';

import type { AssistantTurnItem } from '../cowork/messageDisplayUtils';
import { MAC_TRAFFIC_LIGHT_INSET_CLASS } from '../window/windowZoom';
import { WorkbenchResultKind, workbenchResultKind } from './workbenchResults';

interface Props {
  sessionId: string;
  history?: WorkbenchResultKind;
  initialTabId?: string;
}

const t = (key: string) => i18nService.t(key);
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

export function DshWorkbenchOverlay({ sessionId, history, initialTabId, close }: Props & { close: () => void }) {
  const [viewId] = useState(() => crypto.randomUUID());
  const [result, setResult] = useState<WorkbenchResult>();
  const [busy, setBusy] = useState(true);
  const [showCommands, setShowCommands] = useState(false);
  const header = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const api = dshHostService.workbench;
  const navigate = useCallback(async (tabId?: string) => {
    if (!header.current) return;
    const attempt = ++generation.current;
    setBusy(true);
    setShowCommands(false);
    const top = header.current.getBoundingClientRect().bottom;
    const next = await api.open({ viewId, coworkSessionId: sessionId, top, tabId })
      .catch(() => ({ ok: false }));
    if (attempt === generation.current) {
      if (!next.ok) api.hide(viewId);
      setResult(next);
      setBusy(false);
    }
  }, [api, sessionId, viewId]);

  useLayoutEffect(() => {
    const bar = header.current;
    if (!bar) return;
    const attempts = generation;
    const unsubscribe = api.onClosed(id => { if (id === viewId) close(); });
    const resize = () => api.resize(viewId, bar.getBoundingClientRect().bottom);
    const observer = new ResizeObserver(resize);
    observer.observe(bar);
    window.addEventListener('resize', resize);
    void navigate(initialTabId);
    return () => {
      attempts.current++;
      observer.disconnect();
      window.removeEventListener('resize', resize);
      unsubscribe();
      api.hide(viewId);
    };
  }, [api, close, initialTabId, navigate, viewId]);

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t('dshWorkbench')}
      className="fixed inset-0 z-[1000] flex flex-col bg-background text-foreground">
      <div ref={header} className="border-b border-border">
        <div className={`draggable flex h-12 items-center gap-2 px-3 ${window.electron.platform === 'darwin' ? MAC_TRAFFIC_LIGHT_INSET_CLASS : ''}`}>
          <button type="button" onClick={close} className={control}>
            <ArrowLeftIcon className="h-4 w-4" />{t('dshWorkbenchBack')}
          </button>
          <div className="non-draggable flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {result?.ok && <button type="button" disabled={busy} className={control} onClick={() => void navigate()}>
              {t('dshWorkbenchReturn')}
            </button>}
            {result?.tabs?.map(tab => (
              <button type="button" disabled={busy} key={tab.id} className={control} title={tab.title}
                onClick={() => void navigate(tab.id)}>
                <span className="max-w-40 truncate">{tab.title}</span>
              </button>
            ))}
          </div>
          {result?.ok && <button type="button" disabled={busy} className={control} aria-expanded={showCommands}
            onClick={() => setShowCommands(show => !show)}>{t('dshCommandsLabel')}</button>}
          {result?.ok && <button type="button" disabled={busy} className={control} title={t('dshWorkbenchWindow')}
            aria-label={t('dshWorkbenchWindow')}
            onClick={async () => { if (await api.detach(viewId).catch(() => false)) close(); }}>
            <ArrowTopRightOnSquareIcon className="h-4 w-4" />
            <span className="hidden md:inline">{t('dshWorkbenchWindow')}</span>
          </button>}
        </div>
        {showCommands && result?.ok && <CommandList viewId={viewId} />}
        {(history || result?.tabMissing) && (
          <p role="status" className="px-4 pb-2 text-xs text-secondary">
            {t(result?.tabMissing ? 'dshWorkbenchTabMissing' : 'dshWorkbenchGuide')}
            {history === WorkbenchResultKind.Design && result?.ok && !result.tabMissing && <DesignHelp />}
          </p>
        )}
      </div>
      {(busy || !result?.ok) && <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-secondary">
        {t(busy ? 'dshWorkbenchLoading' : 'dshWorkbenchFailed')}
        {!busy && <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className={control} onClick={() => void navigate()}>
            {t('dshPluginsEmbeddedRetry')}
          </button>
          <button type="button" className={control} onClick={async () => {
            const opened = await dshHostService.openEcosystemView().catch(() => null);
            if (opened?.ok) close();
          }}>
            {t('dshWorkbenchManual')}
          </button>
        </div>}
      </div>}
    </div>,
    document.body,
  );
}

export function DshWorkbenchHistoryButton({ sessionId, items }: { sessionId: string; items: readonly AssistantTurnItem[] }) {
  const kind = workbenchResultKind(items);
  return kind ? <DshWorkbenchButton sessionId={sessionId} history={kind} /> : null;
}

export function DshWorkbenchButton({ sessionId, history, initialTabId }: Props) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const label = t(history ? 'dshWorkbenchHistory' : 'dshWorkbench');
  return (
    <>
      <button type="button" className={control} title={label} aria-label={label} onClick={() => setOpen(true)}>
        <PuzzlePieceIcon className="h-4 w-4" />
        {history && label}
      </button>
      {open && <DshWorkbenchOverlay sessionId={sessionId} history={history} initialTabId={initialTabId} close={close} />}
    </>
  );
}
