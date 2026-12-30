import { CoworkSessionSource } from '@shared/cowork/constants';
import { EMPTY_SESSION_EXTENSION_CATALOG } from '@shared/dshEngine/sessionExtensions';
import type { HomeToolTarget } from '@shared/dshEngine/workbench';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { coworkService } from '@/services/cowork';
import { dshHostService } from '@/services/dshHost';
import { fetchSessionExtensionCatalog, subscribeSessionExtensionCatalog } from '@/services/dshSessionExtensions';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';
import { selectHomeDirectory } from '@/store/selectors/homeDirectory';
import { adoptHomeDraft } from '@/store/slices/coworkSlice';
import type { CoworkSession } from '@/types/cowork';

import { buildSessionTitleFromInput } from '../../../common/sessionTitle';
import type { CommandAccess } from '../dsh/WorkbenchCommandContext';
import type { TerminalLauncherProps } from '../terminal/TerminalLauncher';
import { useTerminalShortcut } from '../terminal/useTerminalShortcut';
import { CoworkArtifactScope } from './artifactPanelChrome';
import { homeSidebarTabs } from './sessionExtensionViewModel';

export interface HomeToolLaunch {
  sessionId: string;
  tabId?: string;
  shellPath?: string;
  take: () => boolean;
}

function failed(tabId?: string) {
  window.dispatchEvent(new CustomEvent('app:showToast', {
    detail: i18nService.t(tabId ? 'dshPluginsEmbeddedLoadFailed' : 'terminalUnavailable'),
  }));
}

// A tool-only task has no prompt for its title until the first accepted
// message. Keep a manual rename, and use the regular new-chat title flow.
export function nameHomeToolTask(session: CoworkSession, input: string) {
  if (session.source !== CoworkSessionSource.Desktop || !session.claudeSessionId || session.title !== i18nService.t('newChat') || !input) return;
  const title = buildSessionTitleFromInput(input, session.title);
  void coworkService.renameSession(session.id, title).then(renamed => {
    if (renamed) return coworkService.generateSessionTitle(session.id, input, title);
  }).catch(error => console.warn('[HomeArtifactTools] Could not name task', error));
}

export function useHomeArtifactTools(
  active: boolean, visible: boolean, target: HomeToolTarget, adopt: (sessionId: string) => void,
) {
  const [catalog, setCatalog] = useState(EMPTY_SESSION_EXTENSION_CATALOG);
  const [busy, setBusy] = useState(false);
  const pending = useRef<HomeToolLaunch>();
  const opening = useRef(false);
  const generation = store.getState().auth.accountGeneration;
  const { cwd, agentId, agentPreset } = target;
  const epoch = useRef(0);
  useLayoutEffect(() => {
    if (active) pending.current = undefined;
    opening.current = false;
    setBusy(false);
    const key = epoch.current;
    return () => { epoch.current = key + 1; };
  }, [active, generation, cwd, agentId, agentPreset]);

  useEffect(() => {
    if (!visible) return;
    let current = true;
    let updated = false;
    const off = subscribeSessionExtensionCatalog(snapshot => {
      updated = true;
      setCatalog(snapshot);
    });
    void fetchSessionExtensionCatalog().then(snapshot => {
      if (current && !updated) setCatalog(snapshot);
    });
    return () => { current = false; off(); setCatalog(EMPTY_SESSION_EXTENSION_CATALOG); };
  }, [visible, generation]);

  const loadShells = useCallback(() => dshHostService.workbench.homeShells({ cwd, agentId, agentPreset }),
    [cwd, agentId, agentPreset]);

  const launch = async (tabId?: string, shellPath?: string) => {
    if (!active || opening.current) return false;
    const key = epoch.current;
    const isCurrent = () => {
      const state = store.getState();
      return key === epoch.current && state.auth.accountGeneration === generation && !state.cowork.currentSession
        && !state.cowork.sessionNavigationTargetId && state.agent.currentAgentId === agentId && selectHomeDirectory(state) === cwd;
    };
    if (!isCurrent()) return false;
    opening.current = true;
    setBusy(true);
    let applied = false;
    try {
      const sessionId = await dshHostService.workbench.prepareHomeTool(target, tabId);
      if (!sessionId || !isCurrent()) return false;
      await coworkService.loadSession(sessionId, {
        preferLocalHistory: true, isCurrent,
        beforeApply() {
          adopt(sessionId);
          store.dispatch(adoptHomeDraft(sessionId));
          const request: HomeToolLaunch = {
            sessionId, tabId, shellPath,
            take() {
              if (pending.current !== request || store.getState().auth.accountGeneration !== generation) return false;
              pending.current = undefined;
              return true;
            },
          };
          pending.current = request;
          applied = true;
        },
      });
      return applied;
    } catch (error) {
      console.warn('[HomeArtifactTools] Could not open task', error);
      return false;
    } finally {
      if (key === epoch.current) {
        opening.current = false;
        setBusy(false);
        if (!applied && !tabId && isCurrent()) failed();
      }
    }
  };
  const create = (path?: string) => { void launch(undefined, path); };
  useTerminalShortcut(active ? create : undefined);

  return {
    terminal: { sessionId: CoworkArtifactScope.Home, busy, create, loadShells },
    plugins: {
      tabs: homeSidebarTabs(catalog, i18nService.getLanguage() === 'en' ? 'en' : 'zh', key => i18nService.t(key)),
      open: (id: string) => launch(id),
    },
    pending: pending.current,
  };
}

// Consume once, only on the actual task. A DSH page must advertise the tab
// again after mounting before we send it the same open action as the guide.
export function usePendingHomeTool(
  request: HomeToolLaunch | undefined, sessionId: string | undefined, launcher: TerminalLauncherProps | undefined,
  workbench: CommandAccess | null, fallback?: (tabId: string) => void,
) {
  useEffect(() => {
    if (!request) return;
    if (request.sessionId !== sessionId) {
      request.take();
      return;
    }
    // A removed plugin or failed mount must not leave an action that
    // unexpectedly runs on a later visit to this task.
    const timer = window.setTimeout(() => {
      if (request.take()) failed(request.tabId);
    }, 20_000);
    return () => window.clearTimeout(timer);
  }, [request, sessionId]);

  useEffect(() => {
    if (!request || request.sessionId !== sessionId) return;
    const { tabId } = request;
    if (!tabId) {
      if (!launcher || (!workbench && !fallback)) return;
      // Let the session finish mounting before creating the PTY. The initial
      // tab restore (and StrictMode replay) must not undo the user action.
      let active = true;
      queueMicrotask(() => {
        if (active && request.take()) launcher.create(request.shellPath);
      });
      return () => { active = false; };
    }
    if (fallback) {
      if (request.take()) fallback(tabId);
      return;
    }
    const viewId = workbench?.viewId;
    if (!viewId || !workbench.tabs?.some(item => item.id === tabId) || !request.take()) return;
    void dshHostService.workbench.openPreviewTab(viewId, tabId).catch(() => false).then(opened => {
      if (!opened && store.getState().cowork.currentSession?.id === sessionId) failed(tabId);
    });
  }, [request, sessionId, launcher, workbench, fallback]);
}
