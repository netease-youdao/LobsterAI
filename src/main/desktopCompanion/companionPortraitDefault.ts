import { net } from 'electron';

import { type PortraitImageModel } from '../../shared/desktopCompanion/portraitModel';
import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import { MediaPreferenceMode, type MediaSelection } from '../../shared/media/defaultPolicy';
import { getKitStoreUrl, getServerApiBaseUrl } from '../libs/endpoints';
import { preferredCompanionImageModel } from './companionPortraitKit';

export async function resolveCompanionEntryModel(
  kitIds: string[] | undefined, selection: MediaSelection | undefined,
  authenticatedFetch: (url: string, init: RequestInit) => Promise<Response>,
): Promise<PortraitImageModel | undefined> {
  if (!kitIds?.includes(CompanionPortrait.KitId) || selection?.imagePreference !== MediaPreferenceMode.Inherit) return undefined;
  const url = getKitStoreUrl();
  const base = getServerApiBaseUrl();
  try {
    const signal = AbortSignal.timeout(4000);
    const catalog = await net.fetch(url, { signal });
    if (!catalog.ok) return undefined;
    const envelope = await catalog.json();
    const raw = envelope?.data?.value;
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const id = preferredCompanionImageModel(data?.companionPortraitGeneration);
    if (!id) return undefined;
    const models = await authenticatedFetch(base + '/api/media/images/models', { signal });
    if (!models.ok) return undefined;
    const response = await models.json();
    if (response?.code !== 0 || !Array.isArray(response.data) || getKitStoreUrl() !== url || getServerApiBaseUrl() !== base) return undefined;
    const found = response.data.find((model: PortraitImageModel) => model?.modelId === id);
    return found && typeof found.displayName === 'string' ? { modelId: id, displayName: found.displayName } : undefined;
  } catch {
    return undefined;
  }
}
