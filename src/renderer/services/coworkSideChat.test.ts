import { afterEach, expect, test, vi } from 'vitest';

import type { CoworkSideChatListResponse } from '../../shared/cowork/sideChat';
import { coworkSideChatService } from './coworkSideChat';

const harness = vi.hoisted(() => ({ epoch: 1, dispatch: vi.fn() }));
vi.mock('../store', () => ({
  store: {
    dispatch: harness.dispatch,
    getState: () => ({ auth: { ownerAccountKey: 'owner', accountGeneration: harness.epoch } }),
  },
}));

afterEach(() => {
  coworkSideChatService.destroyListeners();
  vi.unstubAllGlobals();
});

test('ignores a pending list response when the account changes before IPC returns', async () => {
  let resolveList!: (response: CoworkSideChatListResponse) => void;
  const list = new Promise<CoworkSideChatListResponse>(resolve => { resolveList = resolve; });
  const subscribe = () => () => {};
  vi.stubGlobal('window', { electron: { cowork: { sideChat: {
    list: () => list,
    onStreamMessage: subscribe,
    onStreamMessageUpdate: subscribe,
    onStreamStatus: subscribe,
    onStreamMetaChanged: subscribe,
    onStreamPermission: subscribe,
    onStreamPermissionResolved: subscribe,
  } } } });

  const loading = coworkSideChatService.loadList('previous-parent');
  harness.epoch++;
  resolveList({ success: true, sideChats: [] });
  expect(await loading).toEqual([]);
  expect(harness.dispatch).not.toHaveBeenCalled();
});
