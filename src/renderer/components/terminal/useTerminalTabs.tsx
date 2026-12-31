import { CommandLineIcon } from '@heroicons/react/24/outline';
import { TerminalError, type TerminalTab } from '@shared/terminal/constants';
import { lazy, Suspense, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { i18nService } from '@/services/i18n';
import { terminalMessage, terminalService } from '@/services/terminal';
import type { RootState } from '@/store';
import { activateArtifactTerminalTab, ArtifactSpecialTab } from '@/store/slices/artifactSlice';

import ArtifactPreviewTabItem from '../cowork/ArtifactPreviewTabItem';
import { type ArtifactTabActionTarget, artifactTabMenuActions } from '../cowork/artifactTabActions';
import { useTerminalShortcut } from './useTerminalShortcut';

type TerminalScreenModule = typeof import('./TerminalScreen');
type TerminalScreenComponent = TerminalScreenModule['default'];

let loadedTerminalScreen: TerminalScreenComponent | null = null;
let terminalScreenPromise: Promise<TerminalScreenModule> | null = null;

export function preloadTerminalScreen(): Promise<TerminalScreenModule> {
  if (!terminalScreenPromise) {
    terminalScreenPromise = import('./TerminalScreen')
      .then(module => {
        loadedTerminalScreen = module.default;
        return module;
      })
      .catch(error => {
        terminalScreenPromise = null;
        throw error;
      });
  }
  return terminalScreenPromise;
}

const LazyTerminalScreen = lazy(preloadTerminalScreen);
const notify = (error: TerminalError) => window.dispatchEvent(
  new CustomEvent('app:showToast', { detail: terminalMessage(error) }),
);

interface TabOptions {
  sessionId?: string;
  selected: boolean;
  select: (tab: ArtifactSpecialTab) => void;
  showNewTab: (open: boolean) => void;
}

export function useTerminalTabs({ sessionId, selected, select, showNewTab }: TabOptions) {
  const dispatch = useDispatch();
  const generation = useSelector((state: RootState) => state.auth.accountGeneration);
  const [state, setState] = useState<{ session?: string; generation: number; tabs: TerminalTab[] }>({ tabs: [], generation });
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const active = useRef(new Map<string, string>());
  const scroll = useRef(new Map<string, number>());
  const request = useRef(0);
  const creating = useRef(false);
  const closing = useRef(new Set<string>());
  const ready = state.session === sessionId && state.generation === generation;
  const tabs = ready ? state.tabs.filter(tab => !closing.current.has(tab.id)) : [];
  const current = tabs.find(tab => tab.id === active.current.get(sessionId ?? '')) ?? tabs[tabs.length - 1];

  useLayoutEffect(() => {
    const key = ++request.current;
    creating.current = false;
    setBusy(false);
    setRenaming(undefined);
    if (sessionId) {
      void terminalService.list(sessionId).then(result => {
        if (key === request.current) setState({ session: sessionId, generation, tabs: result.ok ? result.value : [] });
      });
    }
    return () => { request.current = key + 1; };
  }, [sessionId, generation]);

  const activate = useCallback((id: string) => {
    if (!sessionId) return;
    active.current.set(sessionId, id);
    setState(previous => ({ ...previous }));
    select(ArtifactSpecialTab.Terminal);
    dispatch(activateArtifactTerminalTab({ sessionId }));
  }, [dispatch, select, sessionId]);
  const activateCurrent = useCallback(() => {
    if (current) activate(current.id);
  }, [activate, current]);

  const create = useCallback(async (shell?: string) => {
    if (!sessionId || creating.current) return;
    // While the new shell is starting, key presses must not reach the previous PTY.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.closest('[data-user-terminal]')) focused.blur();
    const key = request.current;
    creating.current = true;
    setBusy(true);
    // Overlap xterm chunk loading with main-process PTY creation so the terminal
    // renders synchronously on activation without flashing a loading fallback.
    void preloadTerminalScreen().catch(() => undefined);
    const result = await terminalService.create(sessionId, shell);
    if (key !== request.current) return;
    creating.current = false;
    setBusy(false);
    if (!result.ok) {
      notify(result.error);
      return;
    }
    setState(previous => ({
      session: sessionId, generation,
      tabs: [...(previous.session === sessionId && previous.generation === generation ? previous.tabs : []), result.value],
    }));
    showNewTab(false);
    activate(result.value.id);
  }, [sessionId, generation, showNewTab, activate]);

  useTerminalShortcut(sessionId ? create : undefined);

  const update = useCallback((info: TerminalTab) => {
    setState(previous => {
      if (previous.session !== sessionId || previous.generation !== generation) return previous;
      const old = previous.tabs.find(item => item.id === info.id);
      if (!old || (info.title === old.title && info.state === old.state && info.exitCode === old.exitCode)) return previous;
      return { ...previous, tabs: previous.tabs.map(tab => tab.id === info.id ? info : tab) };
    });
  }, [generation, sessionId]);

  const close = async (id: string) => {
    if (!sessionId || closing.current.has(id)) return false;
    const key = request.current;
    // DSH removes the tab immediately. Don't project it back into the dock
    // while its shell is shutting down, even when it was the last tab.
    closing.current.add(id);
    setState(previous => ({ ...previous }));
    const result = await terminalService.close(sessionId, id);
    closing.current.delete(id);
    const closed = result.ok && result.value;
    setState(previous => {
      if (previous.session !== sessionId || previous.generation !== generation) return previous;
      return { ...previous, tabs: closed ? previous.tabs.filter(tab => tab.id !== id) : previous.tabs };
    });
    if (key !== request.current) return false;
    if (!result.ok) notify(result.error);
    if (!closed) return false;
    scroll.current.delete(id);
    if (active.current.get(sessionId) === id) active.current.delete(sessionId);
    return true;
  };

  const targets: ArtifactTabActionTarget[] = tabs.map(tab => ({
    id: tab.id, active: selected && current?.id === tab.id,
    activate: () => activate(tab.id), close: () => close(tab.id),
  }));
  const renderTabs = (all: ArtifactTabActionTarget[], options: { onClosePanel: () => void }) =>
    tabs.map((tab, index) => (
      <ArtifactPreviewTabItem
        key={tab.id}
        label={tab.title}
        icon={<CommandLineIcon className="h-4 w-4 shrink-0" />}
        active={targets[index].active}
        onActivate={targets[index].activate}
        onClose={targets[index].close}
        closeLabel={i18nService.t('artifactCloseTab')}
        canRename
        preserveExtensionOnRename={false}
        renameLabel={i18nService.t('terminalRename')}
        isRenaming={renaming === tab.id}
        onStartRename={() => { activate(tab.id); setRenaming(tab.id); }}
        onCancelRename={() => setRenaming(undefined)}
        onCommitRename={async title => {
          if (!sessionId) return false;
          const result = await terminalService.rename(sessionId, tab.id, title);
          if (!result.ok || !result.value) {
            notify(TerminalError.Failed);
            return false;
          }
          update({ ...tab, title });
          return true;
        }}
        {...artifactTabMenuActions(all, tab.id, options)}
      />
    ));

  return {
    targets, renderTabs, currentId: current?.id,
    activateCurrent: current ? activateCurrent : undefined,
    // Redux may reopen the panel one render before React commits the new tab.
    empty: !sessionId || (ready && !busy && !current),
    launcher: sessionId ? { sessionId, create, busy } : undefined,
    surface: sessionId && current ? { sessionId, id: current.id, title: current.title, onUpdate: update, onCreate: create } : undefined,
    panel: sessionId && current && selected ? (() => {
      const screenProps = {
        id: current.id,
        sessionId,
        onUpdate: update,
        scroll: scroll.current,
        onCreate: create,
      };
      if (loadedTerminalScreen) {
        const ResolvedTerminalScreen = loadedTerminalScreen;
        return <ResolvedTerminalScreen key={current.id} {...screenProps} />;
      }
      return (
        <Suspense fallback={(
          <div className="m-auto flex items-center gap-2 text-sm text-secondary" role="status">
            <span className="size-4 animate-spin rounded-full border-2 border-muted border-t-action" aria-hidden="true" />
            <span>{i18nService.t('loading')}</span>
          </div>
        )}>
          <LazyTerminalScreen key={current.id} {...screenProps} />
        </Suspense>
      );
    })() : null,
  };
}
