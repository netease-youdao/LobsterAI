import {
  type TerminalBridge, TerminalError, type TerminalFrame, TerminalFrameType,
  type TerminalInput, type TerminalResult, type TerminalShell, type TerminalTab,
} from '@shared/terminal/constants';

import { i18nService } from './i18n';

const SHELL_KEY = 'lobsterai.terminal.shell';

export function preferredShell(): string | undefined {
  try { return localStorage.getItem(SHELL_KEY) || undefined; } catch { return undefined; }
}

export function terminalMessage(error: TerminalError): string {
  return i18nService.t(error === TerminalError.Limit ? 'terminalLimit'
    : error === TerminalError.Unavailable ? 'terminalUnavailable' : 'terminalFailed');
}

async function call<T>(request: () => Promise<TerminalResult<T>>): Promise<TerminalResult<T>> {
  try { return await request(); } catch { return { ok: false, error: TerminalError.Failed }; }
}

export const terminalService = {
  list: (session: string) => call<TerminalTab[]>(() => window.electron.terminal.list(session)),
  shells: (session: string) => call<TerminalShell[]>(() => window.electron.terminal.shells(session)),
  rename: (session: string, id: string, title: string) => call(() => window.electron.terminal.rename(session, id, title)),
  close: (session: string, id: string) => call(() => window.electron.terminal.close(session, id)),
  async create(session: string, path?: string) {
    const result = await call(() => window.electron.terminal.create(session, path ?? preferredShell(), !path));
    if (result.ok && path) {
      try { localStorage.setItem(SHELL_KEY, path); } catch { /* Storage is optional. */ }
    }
    return result;
  },
  attach(session: string, id: string, receive: (frame: TerminalFrame) => void, bridge: TerminalBridge = window.electron.terminal) {
    const view = crypto.randomUUID();
    let connected = true;
    const unsubscribe = bridge.onFrame((key, frame) => {
      if (key !== view || !connected) return;
      if (frame.type === TerminalFrameType.Disconnected) connected = false;
      receive(frame);
    });
    bridge.attach(session, id, view);
    return {
      input: (input: TerminalInput) => { if (connected) bridge.input(view, input); },
      rendered: (sequence: number) => { if (connected) bridge.rendered(view, sequence); },
      detach() {
        connected = false;
        unsubscribe();
        bridge.detach(view);
      },
    };
  },
};
