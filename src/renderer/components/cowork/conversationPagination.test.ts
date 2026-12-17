// @vitest-environment happy-dom
import { act, createElement, StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { coworkService } from '../../services/cowork';
import { SessionViewportMode, type SessionViewportSnapshot } from './conversationSessionScrollState';
import {
  CONVERSATION_SESSION_RESTORE_PAGINATION_LOCK_MS,
  useConversationSessionRestore,
} from './useConversationSessionRestore';
import { useNewerMessagePage } from './useNewerMessagePage';

vi.mock('../../services/cowork', () => ({ coworkService: { loadNewerMessages: vi.fn() } }));

let unmount: () => void;

function mountHook<T>(useHook: () => T) {
  const root = createRoot(document.createElement('div'));
  let value: T;
  function Probe() {
    value = useHook();
    return null;
  }
  unmount = () => act(() => root.unmount());
  return () => {
    act(() => root.render(createElement(StrictMode, null, createElement(Probe))));
    return value;
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('newer conversation pages', () => {
  test('replaying the mount effects does not request the same page twice', async () => {
    const request = Promise.resolve(true);
    const load = vi.mocked(coworkService.loadNewerMessages).mockReturnValue(request);
    const render = mountHook(() => {
      const { loadNewerMessages, pendingNewerPageRef } = useNewerMessagePage('restored', 60);
      useEffect(() => { void loadNewerMessages(); }, [loadNewerMessages]);
      return pendingNewerPageRef;
    });
    const pending = render();
    expect(load).toHaveBeenCalledOnce();
    await request;
    expect(pending.current).toBeNull();
  });

  test('allows the next page as soon as Redux commits, before the previous promise settles', async () => {
    let end = 60;
    const render = mountHook(() => useNewerMessagePage('long-turn', end));
    const load = vi.mocked(coworkService.loadNewerMessages).mockResolvedValue(true);

    // A restored page and three more pages of collapsed tools still fit in
    // one viewport. The final reply only appears at the end of the fourth.
    for (const nextEnd of [110, 160, 210, 258]) {
      const page = render();
      expect(page.pendingNewerPageRef.current).toBeNull();
      const pending = page.loadNewerMessages();
      void page.loadNewerMessages();
      end = nextEnd;
      const committed = render();
      expect(committed.pendingNewerPageRef.current).toBeNull();
      await pending;
    }
    expect(load).toHaveBeenCalledTimes(4);
  });

  test('a failed load frees the same offset for a later retry', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const load = vi.mocked(coworkService.loadNewerMessages)
      .mockRejectedValueOnce(new Error('Disconnected'))
      .mockResolvedValueOnce(true);
    const render = mountHook(() => useNewerMessagePage('retry', 60));
    await render().loadNewerMessages();
    expect(warn).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
    await render().loadNewerMessages();
    expect(load).toHaveBeenCalledTimes(2);
  });

  test.each([
    { name: 'another session', session: 'second', end: 60 },
    { name: 'the next page', session: 'first', end: 110 },
  ])('a late completion cannot unlock $name', async ({ session, end }) => {
    let current = { session: 'first', end: 60 };
    const render = mountHook(() => useNewerMessagePage(current.session, current.end));
    let finish!: (loaded: boolean) => void;
    const load = vi.mocked(coworkService.loadNewerMessages)
      .mockResolvedValueOnce(true)
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const previous = render().loadNewerMessages();
    current = { session, end };
    const next = render().loadNewerMessages();
    await previous;
    await render().loadNewerMessages();
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith(session);
    finish(false);
    await next;
    expect(render().pendingNewerPageRef.current).toBeNull();
  });
});

describe('saved reading position', () => {
  test.each([false, true])('rechecks the latest viewport only if still restoring (cancelled: %s)', cancelled => {
    vi.useFakeTimers();
    const snapshot: SessionViewportSnapshot = {
      sessionId: 'reading', mode: SessionViewportMode.Reading, anchor: null, anchorAbsoluteIndex: 0,
      messagesOffset: 0, loadedMessageCount: 60, totalMessagesAtSave: 258, scrollTop: 0, railIndex: 0, savedAt: 1,
    };
    const scrollContainerRef = { current: document.createElement('div') };
    const initial = vi.fn();
    const latest = vi.fn();
    let onPaginationUnlocked = initial;
    const render = mountHook(() => useConversationSessionRestore({
      sessionId: snapshot.sessionId, snapshot, scrollContainerRef, canRestore: () => true, onPaginationUnlocked,
    }));
    const { isRestoringRef, cancelRestore } = render();
    expect(isRestoringRef.current).toBe(true);
    onPaginationUnlocked = latest;
    render();
    if (cancelled) act(() => cancelRestore());
    act(() => { vi.advanceTimersByTime(CONVERSATION_SESSION_RESTORE_PAGINATION_LOCK_MS); });
    expect(isRestoringRef.current).toBe(false);
    expect(initial).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(cancelled ? 0 : 1);
  });
});
