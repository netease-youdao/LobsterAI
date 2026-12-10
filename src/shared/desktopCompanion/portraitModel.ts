import { MediaPreferenceMode, type MediaSelection, MediaSelectionMode, MediaSelectionSource } from '../media/defaultPolicy';
import { SkinPackKitId } from '../skin/kit';
import { CompanionPortrait } from './portraits';

export const usesCompanionEntryModel = (kitIds: string[]): boolean =>
  kitIds.includes(CompanionPortrait.KitId) && !kitIds.includes(SkinPackKitId.BuiltIn);

export type PortraitImageModel = { modelId: string; displayName: string };

export function withPortraitImageDefault(base: MediaSelection | undefined, model?: PortraitImageModel): MediaSelection | undefined {
  if (!base || !model || base.imagePreference !== MediaPreferenceMode.Inherit || base.imageSource === MediaSelectionSource.User) return base;
  return {
    ...base,
    mode: base.videoModelId ? MediaSelectionMode.Auto : MediaSelectionMode.Image,
    modelId: model.modelId, modelName: model.displayName, imageModelId: model.modelId,
    imageSource: MediaSelectionSource.Default,
    imageDefault: { enabled: true, modelId: model.modelId, modelName: model.displayName, params: {}, maxOutputsPerTurn: 1 },
  };
}

export function supportsPortraitAlpha(model: { parameterSpec?: Record<string, unknown>; pricing?: Record<string, unknown> }): boolean {
  const spec = model.parameterSpec ?? model.pricing?.parameterSpec;
  if (!spec || typeof spec !== 'object') return false;
  const has = (field: string, value: string) => {
    const entry: unknown = (spec as Record<string, unknown>)[field];
    return !!entry && typeof entry === 'object' && 'values' in entry && Array.isArray(entry.values) && entry.values.includes(value);
  };
  return has('background', 'transparent') && has('output_format', 'png');
}
