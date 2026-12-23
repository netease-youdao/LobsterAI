import { isCustomProvider } from '../../config';
import type { Model } from '../../store/slices/modelSlice';

export interface ModelProviderSection {
  providerKey: string;
  providerLabel: string;
  providerHost?: string;
  isUnnamedCustomProvider: boolean;
  isCustomProviderSlot: boolean;
  items: Model[];
}

const CUSTOM_PROVIDER_ACCENT_CLASSES = [
  'text-emerald-600 dark:text-emerald-400',
  'text-sky-600 dark:text-sky-400',
  'text-amber-600 dark:text-amber-400',
  'text-violet-600 dark:text-violet-400',
  'text-rose-600 dark:text-rose-400',
  'text-teal-600 dark:text-teal-400',
] as const;

type ProviderLabelFields = Pick<
  Model,
  'provider' | 'providerHost' | 'isUnnamedCustomProvider'
>;

/**
 * Formats a provider label for display. Unnamed custom providers retain their
 * default `CustomN` label and append the sanitized endpoint host when present
 * (e.g. `Custom0 · api.example.com`).
 */
export function formatModelProviderLabel(
  model: ProviderLabelFields | null | undefined,
): string {
  const provider = (model?.provider ?? '').trim();
  const host = (model?.providerHost ?? '').trim();
  if (provider && model?.isUnnamedCustomProvider && host) {
    return `${provider} · ${host}`;
  }
  return provider;
}

/**
 * Resolves the full provider display label for a selected custom/plugin model,
 * preferring live catalog metadata over the persisted selection so provider
 * renames and endpoint changes take effect immediately.
 */
export function resolveCustomModelProviderLabel(
  selectedModel: ProviderLabelFields | null | undefined,
  currentModelMetadata: ProviderLabelFields | undefined,
): string {
  const source = currentModelMetadata ?? selectedModel;
  const provider = (currentModelMetadata?.provider ?? selectedModel?.provider ?? '').trim();
  const providerHost = (currentModelMetadata?.providerHost ?? selectedModel?.providerHost ?? '').trim() || undefined;
  const isUnnamed = currentModelMetadata !== undefined
    ? currentModelMetadata.isUnnamedCustomProvider === true
    : selectedModel?.isUnnamedCustomProvider === true;
  return formatModelProviderLabel({
    provider: provider || source?.provider,
    providerHost,
    isUnnamedCustomProvider: isUnnamed,
  });
}

/**
 * Groups models by provider while preserving the first-seen provider order
 * and each provider's internal model order.
 */
export function groupModelsByProvider(models: readonly Model[]): ModelProviderSection[] {
  const sectionMap = new Map<string, ModelProviderSection>();
  const sections: ModelProviderSection[] = [];

  for (const model of models) {
    const providerKey = (model.providerKey ?? '').trim() || (model.provider ?? '').trim();
    const providerLabel = (model.provider ?? '').trim() || providerKey;
    const providerHost = (model.providerHost ?? '').trim() || undefined;
    const existing = sectionMap.get(providerKey);
    if (existing) {
      existing.items.push(model);
      if (!existing.providerHost && providerHost) {
        existing.providerHost = providerHost;
      }
      continue;
    }
    const section: ModelProviderSection = {
      providerKey,
      providerLabel,
      ...(providerHost ? { providerHost } : {}),
      isUnnamedCustomProvider: model.isUnnamedCustomProvider === true,
      isCustomProviderSlot: isCustomProvider(providerKey),
      items: [model],
    };
    sectionMap.set(providerKey, section);
    sections.push(section);
  }

  return sections;
}

/**
 * Returns a deterministic Tailwind text color class for a custom provider slot
 * (`custom_0`, `custom_1`, ...) so multiple custom channels are visually
 * distinguishable at a glance in both light and dark themes.
 */
export function getCustomProviderAccentClassName(providerKey: string): string {
  const trimmed = providerKey.trim();
  const suffixMatch = /^custom_(\d+)$/.exec(trimmed);
  if (suffixMatch) {
    const slotIndex = Number.parseInt(suffixMatch[1], 10);
    return CUSTOM_PROVIDER_ACCENT_CLASSES[slotIndex % CUSTOM_PROVIDER_ACCENT_CLASSES.length];
  }
  let hash = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    hash = ((hash << 5) - hash + trimmed.charCodeAt(i)) | 0;
  }
  return CUSTOM_PROVIDER_ACCENT_CLASSES[Math.abs(hash) % CUSTOM_PROVIDER_ACCENT_CLASSES.length];
}

/**
 * Estimates the pixel height of a provider-grouped model list for stable
 * tab-switching height calculations.
 */
export function estimateGroupedModelListHeight(options: {
  models: readonly Model[];
  rowHeight: number;
  headerHeight: number;
  verticalPadding: number;
  maxHeight: number;
  extraRows?: number;
}): number {
  const { models, rowHeight, headerHeight, verticalPadding, maxHeight, extraRows = 0 } = options;
  const sections = groupModelsByProvider(models);
  const headerCount = sections.filter(section => Boolean(section.providerLabel)).length;
  const rawHeight = (models.length + extraRows) * rowHeight + headerCount * headerHeight + verticalPadding;
  return Math.min(rawHeight, maxHeight);
}
