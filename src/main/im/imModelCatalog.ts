import {
  type AvailableModelPreset,
  ModelPresetId,
  modelPresetModelId,
  parseModelPresetModelId,
} from '../../shared/modelPresets/constants';
import { OpenClawProviderId, ProviderRegistry } from '../../shared/providers/constants';
import { t } from '../i18n';
import { isModelResetArg } from './imCommandParser';

export const ImModelEntryKind = {
  Preset: 'preset',
  Server: 'server',
  Custom: 'custom',
} as const;
export type ImModelEntryKind = typeof ImModelEntryKind[keyof typeof ImModelEntryKind];

export const ImModelSourceKind = {
  Session: 'session',
  Agent: 'agent',
  Default: 'default',
} as const;
export type ImModelSourceKind = typeof ImModelSourceKind[keyof typeof ImModelSourceKind];

export interface ImModelCatalogEntry {
  kind: ImModelEntryKind;
  /** Canonical model reference, e.g. 'lobsterai-server/yd-fast' or 'deepseek/deepseek-chat'. */
  ref: string;
  /** Human-readable display label. */
  label: string;
  /** Provider display label used when disambiguating. */
  providerLabel: string;
  presetId?: ModelPresetId;
  aliases?: string[];
}

export interface ImEffectiveModelInfo {
  ref: string;
  label: string;
  source: ImModelSourceKind;
  thinkingLevel?: string;
}

export type ImModelQueryResult =
  | { kind: 'reset' }
  | { kind: 'matched'; entry: ImModelCatalogEntry }
  | { kind: 'ambiguous'; matches: ImModelCatalogEntry[] }
  | { kind: 'out-of-range'; index: number; max: number }
  | { kind: 'not-found'; query: string };

export interface ImServerModelInput {
  modelId: string;
  modelName?: string;
  provider?: string;
  accessible?: boolean;
}

export interface ImCustomProviderInput {
  providerKey: string;
  enabled?: boolean;
  apiKey?: string;
  baseUrl?: string;
  authType?: string;
  models?: Array<{ id: string; name?: string }>;
}

export const IM_MODEL_LIST_MAX_DISPLAY = 30;
export const IM_MODEL_AMBIGUOUS_MAX_DISPLAY = 8;
export const IM_MODEL_CACHE_TTL_MS = 10 * 60_000;

const LOOPBACK_URL_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i;

function presetLabel(presetId: ModelPresetId): string {
  return presetId === ModelPresetId.Balanced
    ? t('imCommandModelPresetBalanced')
    : t('imCommandModelPresetUltimate');
}

function presetAliases(presetId: ModelPresetId): string[] {
  const virtualId = modelPresetModelId(presetId);
  return presetId === ModelPresetId.Balanced
    ? [presetId, virtualId, 'fast', '快速', '快速模式', '均衡', '均衡模式', '极速']
    : [presetId, virtualId, 'flagship', 'pro', '旗舰', '旗舰模式', 'ultra'];
}

export function buildImModelCatalogEntries(input: {
  presets?: readonly AvailableModelPreset[];
  serverModels?: readonly ImServerModelInput[];
  customProviders?: readonly ImCustomProviderInput[];
}): ImModelCatalogEntry[] {
  const entries: ImModelCatalogEntry[] = [];
  const seenRefs = new Set<string>();

  for (const preset of input.presets ?? []) {
    if (preset.accessible === false) continue;
    const virtualId = modelPresetModelId(preset.presetId);
    const ref = `${OpenClawProviderId.LobsteraiServer}/${virtualId}`;
    if (seenRefs.has(ref.toLowerCase())) continue;
    seenRefs.add(ref.toLowerCase());
    entries.push({
      kind: ImModelEntryKind.Preset,
      ref,
      label: `${presetLabel(preset.presetId)} (${virtualId})`,
      providerLabel: 'LobsterAI',
      presetId: preset.presetId,
      aliases: presetAliases(preset.presetId),
    });
  }

  for (const model of input.serverModels ?? []) {
    if (!model?.modelId?.trim() || model.accessible === false) continue;
    const modelId = model.modelId.trim();
    if (parseModelPresetModelId(modelId)) continue;
    const ref = `${OpenClawProviderId.LobsteraiServer}/${modelId}`;
    if (seenRefs.has(ref.toLowerCase())) continue;
    seenRefs.add(ref.toLowerCase());
    const name = model.modelName?.trim();
    entries.push({
      kind: ImModelEntryKind.Server,
      ref,
      label: name && name !== modelId ? `${name} (${modelId})` : modelId,
      providerLabel: model.provider?.trim() || OpenClawProviderId.LobsteraiServer,
      aliases: [modelId, ...(name ? [name] : [])],
    });
  }

  for (const provider of input.customProviders ?? []) {
    if (!provider || provider.enabled === false) continue;
    const rawKey = provider.providerKey.trim();
    if (!rawKey) continue;
    const providerId = ProviderRegistry.getOpenClawProviderId(rawKey) || rawKey;
    if (providerId === OpenClawProviderId.LobsteraiServer) continue;
    const hasKey = Boolean(provider.apiKey?.trim());
    const isLoopback = Boolean(provider.baseUrl?.trim() && LOOPBACK_URL_RE.test(provider.baseUrl.trim()));
    const isOAuth = provider.authType === 'oauth' || provider.authType === 'codex_oauth';
    if (!hasKey && !isLoopback && !isOAuth) continue;

    for (const model of provider.models ?? []) {
      const modelId = model?.id?.trim();
      if (!modelId) continue;
      const ref = `${providerId}/${modelId}`;
      if (seenRefs.has(ref.toLowerCase())) continue;
      seenRefs.add(ref.toLowerCase());
      const name = model.name?.trim();
      entries.push({
        kind: ImModelEntryKind.Custom,
        ref,
        label: name && name !== modelId ? `${name} (${ref})` : ref,
        providerLabel: rawKey,
        aliases: [modelId, ...(name ? [name] : [])],
      });
    }
  }

  return entries;
}

export function matchImModelQuery(
  rawQuery: string,
  catalog: readonly ImModelCatalogEntry[],
  cachedList?: readonly ImModelCatalogEntry[],
): ImModelQueryResult {
  const query = rawQuery.trim();
  if (!query) {
    return { kind: 'not-found', query: '' };
  }
  if (isModelResetArg(query)) {
    return { kind: 'reset' };
  }

  // 1. Numeric selection against the recent numbered list (falls back to current catalog).
  if (/^[1-9]\d*$/.test(query)) {
    const index = Number.parseInt(query, 10);
    const list = cachedList && cachedList.length > 0 ? cachedList : catalog;
    if (list.length === 0) {
      return { kind: 'not-found', query };
    }
    if (index > list.length) {
      return { kind: 'out-of-range', index, max: list.length };
    }
    const picked = list[index - 1];
    // Re-verify the picked entry is still present in the live catalog when available.
    const liveMatch = catalog.find(entry => entry.ref.toLowerCase() === picked.ref.toLowerCase());
    return liveMatch
      ? { kind: 'matched', entry: liveMatch }
      : { kind: 'not-found', query: picked.ref };
  }

  const lower = query.toLowerCase();

  // 2. Exact ref match (`provider/model`).
  const exactRef = catalog.find(entry => entry.ref.toLowerCase() === lower);
  if (exactRef) {
    return { kind: 'matched', entry: exactRef };
  }

  // 3. Exact presetId / bare modelId / alias match.
  const exactAliasMatches = catalog.filter(entry => {
    if (entry.presetId && entry.presetId.toLowerCase() === lower) return true;
    const bareId = entry.ref.includes('/') ? entry.ref.slice(entry.ref.indexOf('/') + 1).toLowerCase() : entry.ref.toLowerCase();
    if (bareId === lower) return true;
    return (entry.aliases ?? []).some(alias => alias.toLowerCase() === lower);
  });
  if (exactAliasMatches.length === 1) {
    return { kind: 'matched', entry: exactAliasMatches[0] };
  }
  if (exactAliasMatches.length > 1) {
    return { kind: 'ambiguous', matches: exactAliasMatches };
  }

  // 4. Case-insensitive substring match against ref, label, aliases.
  const fuzzyMatches = catalog.filter(entry => {
    if (entry.ref.toLowerCase().includes(lower)) return true;
    if (entry.label.toLowerCase().includes(lower)) return true;
    return (entry.aliases ?? []).some(alias => alias.toLowerCase().includes(lower));
  });
  if (fuzzyMatches.length === 1) {
    return { kind: 'matched', entry: fuzzyMatches[0] };
  }
  if (fuzzyMatches.length > 1) {
    return { kind: 'ambiguous', matches: fuzzyMatches };
  }

  return { kind: 'not-found', query };
}

export class ImModelSelectionCache {
  private readonly ttlMs: number;
  private readonly entries = new Map<string, { list: ImModelCatalogEntry[]; expiresAt: number }>();

  constructor(ttlMs: number = IM_MODEL_CACHE_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  set(queueKey: string, list: readonly ImModelCatalogEntry[], now: number = Date.now()): void {
    this.entries.set(queueKey, {
      list: [...list],
      expiresAt: now + this.ttlMs,
    });
  }

  get(queueKey: string, now: number = Date.now()): ImModelCatalogEntry[] | undefined {
    const cached = this.entries.get(queueKey);
    if (!cached) return undefined;
    if (now >= cached.expiresAt) {
      this.entries.delete(queueKey);
      return undefined;
    }
    return cached.list;
  }

  delete(queueKey: string): void {
    this.entries.delete(queueKey);
  }
}

export function formatModelSourceLabel(source: ImModelSourceKind): string {
  switch (source) {
    case ImModelSourceKind.Session:
      return t('imCommandModelSourceSession');
    case ImModelSourceKind.Agent:
      return t('imCommandModelSourceAgent');
    case ImModelSourceKind.Default:
      return t('imCommandModelSourceDefault');
  }
}

export function formatImModelListReply(
  current: ImEffectiveModelInfo | null,
  catalog: readonly ImModelCatalogEntry[],
  maxDisplay: number = IM_MODEL_LIST_MAX_DISPLAY,
): { text: string; displayed: ImModelCatalogEntry[] } {
  const lines: string[] = [];

  if (current?.ref) {
    const sourceLabel = formatModelSourceLabel(current.source);
    const display = current.label || current.ref;
    lines.push(
      current.thinkingLevel
        ? t('imCommandModelCurrentWithThinking', { model: display, source: sourceLabel, thinking: current.thinkingLevel })
        : t('imCommandModelCurrent', { model: display, source: sourceLabel }),
    );
  } else {
    lines.push(t('imCommandModelCurrentUnset'));
  }

  if (catalog.length === 0) {
    lines.push('', t('imCommandModelListEmpty'));
    return { text: lines.join('\n'), displayed: [] };
  }

  const displayed = catalog.slice(0, maxDisplay);
  lines.push('', t('imCommandModelListHeader'));

  let currentKind: ImModelEntryKind | null = null;
  displayed.forEach((entry, idx) => {
    if (entry.kind !== currentKind) {
      currentKind = entry.kind;
      const groupTitle = entry.kind === ImModelEntryKind.Preset
        ? t('imCommandModelGroupPreset')
        : entry.kind === ImModelEntryKind.Server
          ? t('imCommandModelGroupServer')
          : t('imCommandModelGroupCustom');
      lines.push(groupTitle);
    }
    const activeMark = current?.ref && current.ref.toLowerCase() === entry.ref.toLowerCase() ? ' ✓' : '';
    lines.push(`${idx + 1}. ${entry.label}${activeMark}`);
  });

  if (catalog.length > displayed.length) {
    lines.push(t('imCommandModelListTruncated', { total: catalog.length, shown: displayed.length }));
  }

  lines.push('', t('imCommandModelListHint'));
  return { text: lines.join('\n'), displayed };
}

export function formatImModelAmbiguousReply(
  matches: readonly ImModelCatalogEntry[],
  maxDisplay: number = IM_MODEL_AMBIGUOUS_MAX_DISPLAY,
): { text: string; displayed: ImModelCatalogEntry[] } {
  const displayed = matches.slice(0, maxDisplay);
  const candidateLines = displayed.map((entry, idx) => `${idx + 1}. ${entry.label}`);
  return {
    text: t('imCommandModelAmbiguous', { candidates: candidateLines.join('\n') }),
    displayed,
  };
}
