import {
  type TerminalBridge, TerminalError, TerminalFrameType as Frame, TerminalInputType as Input, TerminalState,
} from '@shared/terminal/constants';
import { afterEach, expect, test, vi } from 'vitest';

import { preferredShell, terminalService } from './terminal';

vi.mock('./i18n', () => ({ i18nService: { t: (key: string) => key } }));

afterEach(() => vi.unstubAllGlobals());

test('each attachment isolates frames, drops disconnected input and never replays a command', () => {
  const subscribers = new Set<Parameters<TerminalBridge['onFrame']>[0]>();
  const bridge: TerminalBridge = {
    list: vi.fn(), shells: vi.fn(), create: vi.fn(), rename: vi.fn(), close: vi.fn(),
    attach: vi.fn(), detach: vi.fn(), input: vi.fn(), rendered: vi.fn(),
    onFrame: callback => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
  };
  const receive = vi.fn();
  const first = terminalService.attach('session', 'one', receive, bridge);
  const view = vi.mocked(bridge.attach).mock.calls[0][2];
  const write = { type: Input.Write, data: 'text' };
  first.input(write);
  first.rendered(4);
  expect(bridge.input).toHaveBeenCalledWith(view, write);
  expect(bridge.rendered).toHaveBeenCalledWith(view, 4);
  for (const callback of subscribers) callback(view, { type: Frame.Disconnected, error: TerminalError.Failed });
  first.input(write);
  first.rendered(5);
  first.detach();
  const second = terminalService.attach('session', 'one', receive, bridge);
  const nextView = vi.mocked(bridge.attach).mock.calls[1][2];
  expect(nextView).not.toBe(view);
  for (const callback of subscribers) callback(view, { type: Frame.Output, sequence: 5, data: 'stale' });
  expect(receive).toHaveBeenCalledOnce();
  expect(bridge.input).toHaveBeenCalledOnce();
  expect(bridge.rendered).toHaveBeenCalledOnce();
  expect(bridge.create).not.toHaveBeenCalled();
  second.detach();
  expect(subscribers.size).toBe(0);
});

test('remembers successful explicit shell choices only and allows fallback on the next default launch', async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key),
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  const create = vi.fn().mockResolvedValue({
    ok: true, value: { id: 't', title: 'zsh', state: TerminalState.Running, exitCode: null },
  });
  vi.stubGlobal('window', { electron: { terminal: { create } } });
  await terminalService.create('a', '/bin/zsh');
  expect(create).toHaveBeenCalledWith('a', '/bin/zsh', false);
  create.mockResolvedValueOnce({ ok: false, error: TerminalError.Failed });
  await terminalService.create('a', '/bin/missing');
  expect(preferredShell()).toBe('/bin/zsh');
  await terminalService.create('b');
  expect(create).toHaveBeenLastCalledWith('b', '/bin/zsh', true);
  expect([...saved.values()]).toEqual(['/bin/zsh']);
});
