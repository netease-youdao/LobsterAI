import { beforeEach, describe, expect, test, vi } from 'vitest';

import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import { MediaPreferenceMode, MediaSelectionMode } from '../../shared/media/defaultPolicy';
import { resolveCompanionEntryModel } from './companionPortraitDefault';

const { catalog, storeUrl } = vi.hoisted(() => ({ catalog: vi.fn(), storeUrl: vi.fn() }));
vi.mock('electron', () => ({ net: { fetch: catalog } }));
vi.mock('../libs/endpoints', () => ({ getKitStoreUrl: storeUrl, getServerApiBaseUrl: () => 'https://example.test' }));

const kit = [CompanionPortrait.KitId];
const inherited = { mode: MediaSelectionMode.Image, imagePreference: MediaPreferenceMode.Inherit };
const candidate = { modelId: 'replacement-image', displayName: 'Replacement' };
const configured = { companionPortraitGeneration: { preferredImageModelId: candidate.modelId } };
const models = vi.fn();

describe('companion image model at entry', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    storeUrl.mockReturnValue('https://example.test/kit-store');
    catalog.mockResolvedValue(Response.json({ data: { value: configured } }));
    models.mockResolvedValue(Response.json({ code: 0, data: [candidate] }));
  });

  test('accepts a published candidate in the current account catalogue, including a string envelope', async () => {
    catalog.mockResolvedValue(Response.json({ data: { value: JSON.stringify(configured) } }));
    expect(await resolveCompanionEntryModel(kit, inherited, models)).toEqual(candidate);
  });

  test('keeps the normal choice for missing, malformed, offline, unavailable and cross-environment data', async () => {
    for (const bad of [undefined, { preferredImageModelId: 7 }]) {
      catalog.mockResolvedValueOnce(Response.json({ data: { value: { companionPortraitGeneration: bad } } }));
      expect(await resolveCompanionEntryModel(kit, inherited, models)).toBeUndefined();
    }
    catalog.mockRejectedValueOnce(new Error('offline'));
    expect(await resolveCompanionEntryModel(kit, inherited, models)).toBeUndefined();
    catalog.mockImplementation(() => Promise.resolve(Response.json({ data: { value: configured } })));
    models.mockResolvedValueOnce(Response.json({ code: 0, data: [] }));
    expect(await resolveCompanionEntryModel(kit, inherited, models)).toBeUndefined();
    storeUrl.mockReturnValueOnce('https://example.test/old-environment');
    expect(await resolveCompanionEntryModel(kit, inherited, models)).toBeUndefined();
  });

  test('never consults overrides for another kit, manual selections or disabled image generation', async () => {
    expect(await resolveCompanionEntryModel([], inherited, models)).toBeUndefined();
    for (const imagePreference of [MediaPreferenceMode.Selected, MediaPreferenceMode.Off]) {
      expect(await resolveCompanionEntryModel(kit, { ...inherited, imagePreference }, models)).toBeUndefined();
    }
    expect(catalog).not.toHaveBeenCalled();
  });
});
