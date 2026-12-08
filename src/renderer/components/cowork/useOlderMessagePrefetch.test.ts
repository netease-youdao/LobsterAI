// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';

import { coworkService } from '../../services/cowork';
import { useOlderMessagePrefetch } from './useOlderMessagePrefetch';

vi.mock('../../services/cowork', () => ({ coworkService: { prepareOlderMessages: vi.fn(), loadMoreMessages: vi.fn() } }));

let unmount: (() => void) | undefined;
afterEach(() => {
  unmount?.();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = createRoot(document.createElement('div'));
  let view: ReturnType<typeof useOlderMessagePrefetch>;
  function View({ id }: { id: string }) {
    view = useOlderMessagePrefetch(id, 70);
    return null;
  }
  const render = (id: string) => {
    act(() => root.render(createElement(View, { id })));
    return view;
  };
  unmount = () => act(() => root.unmount());
  return render;
}

test('scrolling toward the edge stages one IPC read and a fast scroll consumes the same pending page', async () => {
  const page = { messages: [], isCurrent: () => true, prepend: vi.fn(() => true) };
  let finish!: (value: typeof page) => void;
  vi.mocked(coworkService.prepareOlderMessages).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const view = mount()('one');
  view.prefetch();
  view.prefetch();
  const anchor = vi.fn();
  const pending = view.load(anchor);
  expect(page.prepend).not.toHaveBeenCalled();
  finish(page);
  await expect(pending).resolves.toBe(true);
  expect(page.prepend).toHaveBeenCalledExactlyOnceWith(anchor);
  expect(coworkService.prepareOlderMessages).toHaveBeenCalledTimes(1);
  expect(coworkService.loadMoreMessages).not.toHaveBeenCalled();
});

test('switching sessions while consuming a failed prefetch discards the old request', async () => {
  let fail!: () => void;
  vi.mocked(coworkService.prepareOlderMessages).mockReturnValue(new Promise(resolve => { fail = () => resolve(null); }));
  const render = mount();
  const view = render('one');
  view.prefetch();
  const pending = view.load(vi.fn());
  render('two');
  fail();
  await expect(pending).resolves.toBe(false);
  expect(coworkService.loadMoreMessages).not.toHaveBeenCalled();
});

test('a failed speculative read retries on demand in the same window', async () => {
  vi.mocked(coworkService.prepareOlderMessages).mockRejectedValue(new Error('read failed'));
  vi.mocked(coworkService.loadMoreMessages).mockResolvedValue(true);
  const view = mount()('one');
  view.prefetch();
  const anchor = vi.fn();
  await expect(view.load(anchor)).resolves.toBe(true);
  expect(coworkService.loadMoreMessages).toHaveBeenCalledExactlyOnceWith('one', anchor);
});
