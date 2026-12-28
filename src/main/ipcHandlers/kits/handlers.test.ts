import { net } from 'electron';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { LEGACY_COMPUTER_USE_ID } from '../../../shared/computerUse/constants';
import { KitIpcChannel, type KitStoreResponse } from '../../../shared/kit/constants';
import { SkinPackKitId } from '../../../shared/skin/kit';
import { registerKitHandlers } from './handlers';

const { registeredHandlers } = vi.hoisted(() => ({
  registeredHandlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd(), getPath: () => process.cwd() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => registeredHandlers.set(channel, handler) },
  net: { fetch: vi.fn() },
}));

const catalog = { [LEGACY_COMPUTER_USE_ID]: {}, other: {} };
const sync = vi.fn();
beforeEach(() => {
  vi.mocked(net.fetch).mockReset();
  registeredHandlers.clear();
  registerKitHandlers({
    getStore: () => ({ get: () => catalog }) as never,
    getSkillManager: vi.fn(),
    getKitStoreUrl: () => 'https://example.invalid/kits.json',
    syncOpenClawConfig: sync,
  });
});

test('blocks stale install commands and conceals the retired kit even during recovery', async () => {
  const list = registeredHandlers.get(KitIpcChannel.ListInstalled)!();
  expect(list).toEqual({ success: true, installed: { other: {} } });
  expect(catalog[LEGACY_COMPUTER_USE_ID]).toBeDefined();
  expect(await registeredHandlers.get(KitIpcChannel.Install)!(null, { kitId: LEGACY_COMPUTER_USE_ID }))
    .toMatchObject({ success: false });
  expect(await registeredHandlers.get(KitIpcChannel.Uninstall)!(null, LEGACY_COMPUTER_USE_ID))
    .toMatchObject({ success: false });
  expect(sync).not.toHaveBeenCalled();
});

describe('kit catalog availability', () => {
  const fetchStore = (): Promise<KitStoreResponse> => {
    return registeredHandlers.get(KitIpcChannel.FetchStore)!() as Promise<KitStoreResponse>;
  };

  test('fetches the public catalog through Electron with a deadline and appends built-in kits', async () => {
    vi.mocked(net.fetch).mockResolvedValue(new Response(JSON.stringify({
      data: { value: { kits: [{ id: 'online-kit' }, { id: LEGACY_COMPUTER_USE_ID }] } },
    })));

    const result = await fetchStore();
    expect(result.success).toBe(true);
    expect(JSON.parse(result.data!).data.value.kits.map((kit: { id: string }) => kit.id))
      .toEqual(['online-kit', SkinPackKitId.BuiltIn]);
    expect(net.fetch).toHaveBeenCalledWith('https://example.invalid/kits.json', {
      signal: expect.any(AbortSignal),
    });
  });

  test('returns built-in kits with an explicit failure when the request times out', async () => {
    vi.mocked(net.fetch).mockRejectedValue(new Error('Request timeout'));

    const result = await fetchStore();
    expect(result).toMatchObject({ success: false, error: 'Request timeout' });
    expect(JSON.parse(result.data!).data.value.kits.map((kit: { id: string }) => kit.id))
      .toEqual([SkinPackKitId.BuiltIn]);
  });

  test('reports HTTP failures while keeping offline kits available', async () => {
    vi.mocked(net.fetch).mockResolvedValue(new Response('Unavailable', { status: 503 }));
    expect(await fetchStore()).toMatchObject({ success: false, error: 'HTTP 503' });
  });

  test('falls back to built-in kits if the server returns malformed JSON', async () => {
    vi.mocked(net.fetch).mockResolvedValue(new Response('not JSON'));
    const result = await fetchStore();
    expect(result.success).toBe(false);
    expect(JSON.parse(result.data!).data.value.kits).toHaveLength(1);
  });
});
