import { CoworkSessionSource } from '@shared/cowork/constants';
import type { HomeToolTarget } from '@shared/dshEngine/workbench';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { coworkService } from '@/services/cowork';
import { dshHostService } from '@/services/dshHost';
import { i18nService } from '@/services/i18n';
import { store } from '@/store';
import { selectHomeDirectory } from '@/store/selectors/homeDirectory';
import { adoptHomeDraft } from '@/store/slices/coworkSlice';
import type { CoworkSession } from '@/types/cowork';

import { buildSessionTitleFromInput } from '../../../common/sessionTitle';
import type { TerminalLauncherProps } from '../terminal/TerminalLauncher';
import { useTerminalShortcut } from '../terminal/useTerminalShortcut';
import { CoworkArtifactScope } from './artifactPanelChrome';

export interface HomeToolLaunch {
  sessionId: string;
  shellPath?: string;
  take: () => boolean;
}

function failed() {
  window.dispatchEvent(new CustomEvent('app:showToast', {
    detail: i18nService.t('terminalUnavailable'),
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
  active: boolean, target: HomeToolTarget, adopt: (sessionId: string) => void,
) {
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

  const loadShells = useCallback(() => dshHostService.workbench.homeShells({ cwd, agentId, agentPreset }),
    [cwd, agentId, agentPreset]);

  const launch = async (shellPath?: string) => {
    if (!active || opening.current) return;
    const key = epoch.current;
    const isCurrent = () => {
      const state = store.getState();
      return key === epoch.current && state.auth.accountGeneration === generation && !state.cowork.currentSession
        && !state.cowork.sessionNavigationTargetId && state.agent.currentAgentId === agentId && selectHomeDirectory(state) === cwd;
    };
    if (!isCurrent()) return;
    opening.current = true;
    setBusy(true);
    let applied = false;
    try {
      const sessionId = await dshHostService.workbench.prepareHomeTool(target);
      if (!sessionId || !isCurrent()) return;
      await coworkService.loadSession(sessionId, {
        preferLocalHistory: true, isCurrent,
        beforeApply() {
          adopt(sessionId);
          store.dispatch(adoptHomeDraft(sessionId));
          const request: HomeToolLaunch = {
            sessionId, shellPath,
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
    } catch (error) {
      console.warn('[HomeArtifactTools] Could not open task', error);
    } finally {
      if (key === epoch.current) {
        opening.current = false;
        setBusy(false);
        if (!applied && isCurrent()) failed();
      }
    }
  };
  const create = (path?: string) => { void launch(path); };
  useTerminalShortcut(active ? create : undefined);

  return {
    terminal: { sessionId: CoworkArtifactScope.Home, busy, create, loadShells },
    pending: pending.current,
  };
}

// Only a terminal launched explicitly from Home needs a new task.
export function usePendingHomeTool(
  request: HomeToolLaunch | undefined, sessionId: string | undefined, launcher: TerminalLauncherProps | undefined,
  ready: boolean,
) {
  useEffect(() => {
    if (!request) return;
    if (request.sessionId !== sessionId) {
      request.take();
      return;
    }
    // A failed mount must not start a shell on a later visit.
    const timer = window.setTimeout(() => {
      if (request.take()) failed();
    }, 20_000);
    return () => window.clearTimeout(timer);
  }, [request, sessionId]);

  useEffect(() => {
    if (!ready || !launcher || !request || request.sessionId !== sessionId) return;
    // Let tab restoration and StrictMode replay finish before creating the PTY.
    let active = true;
    queueMicrotask(() => {
      if (active && request.take()) launcher.create(request.shellPath);
    });
    return () => { active = false; };
  }, [request, sessionId, launcher, ready]);
}
