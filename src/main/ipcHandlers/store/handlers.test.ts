import { describe, expect, test, vi } from 'vitest';

import { StoreIpc } from '../../../shared/store/constants';
import { AccountStoreKey } from '../../accountIdentity';
import { registerStoreHandlers } from './handlers';

function setup() {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const store = { get: vi.fn(), set: vi.fn(), remove: vi.fn() };
  registerStoreHandlers({
    ipcMain: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as (...args: unknown[]) => unknown);
      },
    },
    ...store,
  });
  return { store, invoke: async (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) };
}

describe('renderer preferences bridge', () => {
  test.each(Object.values(StoreIpc))('rejects credential and non-string keys before %s', async channel => {
    const { store, invoke } = setup();
    for (const key of [AccountStoreKey.Tokens, [AccountStoreKey.Tokens], null]) {
      await expect(invoke(channel, key, {})).rejects.toThrow('Store key unavailable');
    }
    expect(store.get).not.toHaveBeenCalled();
    expect(store.set).not.toHaveBeenCalled();
    expect(store.remove).not.toHaveBeenCalled();
  });

  test('forwards ordinary preference changes', async () => {
    const { store, invoke } = setup();
    const key = 'preference';
    store.get.mockReturnValue(123);
    await expect(invoke(StoreIpc.Get, key)).resolves.toBe(123);
    await invoke(StoreIpc.Set, key, 456);
    await invoke(StoreIpc.Remove, key);
    expect(store.get).toHaveBeenCalledWith(key);
    expect(store.set).toHaveBeenCalledWith(key, 456);
    expect(store.remove).toHaveBeenCalledWith(key);
  });
});
