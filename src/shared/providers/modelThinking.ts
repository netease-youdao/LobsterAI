export const ModelThinkingLevel = {
  Off: 'off',
  Minimal: 'minimal',
  Low: 'low',
  Medium: 'medium',
  High: 'high',
  XHigh: 'xhigh',
  Max: 'max',
} as const;

export type ModelThinkingLevel =
  typeof ModelThinkingLevel[keyof typeof ModelThinkingLevel];

export const OpenClawThinkingLevel = {
  Off: 'off',
  Minimal: 'minimal',
  Low: 'low',
  Medium: 'medium',
  High: 'high',
  XHigh: 'xhigh',
} as const;

export type OpenClawThinkingLevel =
  typeof OpenClawThinkingLevel[keyof typeof OpenClawThinkingLevel];

export interface ModelThinkingOption {
  level: ModelThinkingLevel;
  openclawLevel: OpenClawThinkingLevel;
}

export interface ModelThinkingConfig {
  options: ModelThinkingOption[];
  defaultLevel: ModelThinkingLevel;
}

export type ModelThinkingLevelMap = Record<string, string | null>;

export const ORDERED_MODEL_THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  ModelThinkingLevel.Off,
  ModelThinkingLevel.Minimal,
  ModelThinkingLevel.Low,
  ModelThinkingLevel.Medium,
  ModelThinkingLevel.High,
  ModelThinkingLevel.XHigh,
  ModelThinkingLevel.Max,
];

/** Levels accepted by pi-ai's native Gemini protocol (no `off` or `max`). */
export const GEMINI_MODEL_THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  ModelThinkingLevel.Minimal,
  ModelThinkingLevel.Low,
  ModelThinkingLevel.Medium,
  ModelThinkingLevel.High,
  ModelThinkingLevel.XHigh,
];

/** Default preset trio offered when enabling selectable thinking levels manually. */
export const DEFAULT_MANUAL_THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  ModelThinkingLevel.Low,
  ModelThinkingLevel.Medium,
  ModelThinkingLevel.High,
];

const MODEL_THINKING_LEVEL_VALUES = new Set<string>(
  Object.values(ModelThinkingLevel),
);
const OPENCLAW_THINKING_LEVEL_VALUES = new Set<string>(
  Object.values(OpenClawThinkingLevel),
);

export const parseModelThinkingLevel = (
  value: unknown,
): ModelThinkingLevel | undefined => (
  typeof value === 'string' && MODEL_THINKING_LEVEL_VALUES.has(value)
    ? value as ModelThinkingLevel
    : undefined
);

export const parseOpenClawThinkingLevel = (
  value: unknown,
): OpenClawThinkingLevel | undefined => (
  typeof value === 'string' && OPENCLAW_THINKING_LEVEL_VALUES.has(value)
    ? value as OpenClawThinkingLevel
    : undefined
);

export const parseModelThinkingConfig = (
  value: unknown,
): ModelThinkingConfig | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.options) || candidate.options.length === 0) {
    return undefined;
  }

  const options: ModelThinkingOption[] = [];
  const seenLevels = new Set<ModelThinkingLevel>();
  const seenOpenClawLevels = new Set<OpenClawThinkingLevel>();
  for (const rawOption of candidate.options) {
    if (!rawOption || typeof rawOption !== 'object' || Array.isArray(rawOption)) {
      return undefined;
    }
    const option = rawOption as Record<string, unknown>;
    const level = parseModelThinkingLevel(option.level);
    const openclawLevel = parseOpenClawThinkingLevel(option.openclawLevel);
    if (
      !level
      || !openclawLevel
      || seenLevels.has(level)
      || seenOpenClawLevels.has(openclawLevel)
      || (level === ModelThinkingLevel.Off) !== (openclawLevel === OpenClawThinkingLevel.Off)
    ) {
      return undefined;
    }
    seenLevels.add(level);
    seenOpenClawLevels.add(openclawLevel);
    options.push({ level, openclawLevel });
  }
  if (options.length === 1 && options[0]?.level === ModelThinkingLevel.Off) {
    return undefined;
  }

  const defaultLevel = parseModelThinkingLevel(candidate.defaultLevel);
  if (!defaultLevel || !seenLevels.has(defaultLevel)) {
    return undefined;
  }

  return { options, defaultLevel };
};

export const getModelThinkingLevels = (
  config: ModelThinkingConfig,
): ModelThinkingLevel[] => config.options.map(option => option.level);

export const resolveOpenClawThinkingLevel = (
  config: ModelThinkingConfig,
  level: ModelThinkingLevel,
): OpenClawThinkingLevel | undefined => (
  config.options.find(option => option.level === level)?.openclawLevel
);

export const resolveProductThinkingLevel = (
  config: ModelThinkingConfig,
  openclawLevel: OpenClawThinkingLevel,
): ModelThinkingLevel | undefined => (
  config.options.find(option => option.openclawLevel === openclawLevel)?.level
);

/**
 * Sanitize a raw pi-ai `thinkingLevelMap`, keeping only recognized thinking
 * level keys whose values are either `null` (unsupported) or non-empty wire
 * strings. Returns `undefined` when no valid entries remain.
 */
export const sanitizeModelThinkingLevelMap = (
  value: unknown,
): ModelThinkingLevelMap | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const sanitized: ModelThinkingLevelMap = {};
  for (const [key, wire] of Object.entries(value as Record<string, unknown>)) {
    if (!MODEL_THINKING_LEVEL_VALUES.has(key)) continue;
    if (wire === null) {
      sanitized[key] = null;
    } else if (typeof wire === 'string' && wire.trim().length > 0) {
      sanitized[key] = wire.trim();
    }
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
};

/**
 * Extract the ordered list of supported `ModelThinkingLevel` values from a
 * pi-ai `thinkingLevelMap`, matching `dsh-llm-pi-ai`'s
 * `getSupportedThinkingLevels` semantics.
 */
export const getSupportedThinkingLevelsFromMap = (
  rawMap: unknown,
): ModelThinkingLevel[] => {
  const map = sanitizeModelThinkingLevelMap(rawMap);
  if (!map) return [];
  return ORDERED_MODEL_THINKING_LEVELS.filter((level) => {
    const mapped = map[level];
    if (mapped === null) return false;
    if (level === ModelThinkingLevel.XHigh || level === ModelThinkingLevel.Max) {
      return mapped !== undefined;
    }
    return true;
  });
};

/**
 * Build a pi-ai `thinkingLevelMap` from a user-selected set of thinking levels,
 * preserving any custom wire values from `previousMap` (such as `off: "none"`).
 *
 * Returns `undefined` when `selectedLevels` contains no levels (leaving the
 * model on its provider-native default without a depth selector).
 */
export const buildThinkingLevelMapFromLevels = (
  selectedLevels: readonly ModelThinkingLevel[],
  previousMap?: ModelThinkingLevelMap,
): ModelThinkingLevelMap | undefined => {
  const selected = new Set(
    selectedLevels.filter((level) => MODEL_THINKING_LEVEL_VALUES.has(level)),
  );
  if (selected.size === 0) return undefined;

  const previous = sanitizeModelThinkingLevelMap(previousMap);
  const next: ModelThinkingLevelMap = {};
  for (const level of ORDERED_MODEL_THINKING_LEVELS) {
    if (selected.has(level)) {
      if (level === ModelThinkingLevel.Off) {
        // Omitting `off` instructs pi-ai to dispatch the protocol's native off
        // behavior; preserve an explicit custom wire value (e.g. "none") if set.
        if (typeof previous?.[level] === 'string' && previous[level]!.length > 0) {
          next[level] = previous[level]!;
        }
      } else {
        const priorWire = previous?.[level];
        next[level] = typeof priorWire === 'string' && priorWire.length > 0 ? priorWire : level;
      }
    } else {
      next[level] = null;
    }
  }
  return next;
};

/**
 * Update the wire string sent for a single enabled thinking level.
 *
 * - For `off`, a non-empty trimmed value writes `off: <wire>` (e.g. `"none"`),
 *   while an empty string removes the `off` key so pi-ai falls back to the
 *   protocol's native off behavior.
 * - For non-`off` levels, an empty string restores the default identity
 *   mapping (`level -> level`).
 */
export const setThinkingLevelWireValue = (
  rawMap: ModelThinkingLevelMap | undefined,
  level: ModelThinkingLevel,
  rawWireValue: string,
): ModelThinkingLevelMap | undefined => {
  if (!MODEL_THINKING_LEVEL_VALUES.has(level)) {
    return sanitizeModelThinkingLevelMap(rawMap);
  }
  const next: ModelThinkingLevelMap = { ...(sanitizeModelThinkingLevelMap(rawMap) ?? {}) };
  const trimmed = rawWireValue.trim();
  if (level === ModelThinkingLevel.Off) {
    if (trimmed.length > 0) {
      next[level] = trimmed;
    } else {
      delete next[level];
    }
  } else {
    next[level] = trimmed.length > 0 ? trimmed : level;
  }
  return Object.keys(next).length > 0 ? next : undefined;
};

/**
 * Count how many enabled thinking levels carry a non-default wire value
 * (any explicit string for `off`, or a string differing from the level name
 * for `minimal`..`max`).
 */
export const getCustomThinkingWireValueCount = (
  rawMap: ModelThinkingLevelMap | undefined,
  selectedLevels?: readonly ModelThinkingLevel[],
): number => {
  const map = sanitizeModelThinkingLevelMap(rawMap);
  if (!map) return 0;
  const levels = selectedLevels ?? getSupportedThinkingLevelsFromMap(map);
  let count = 0;
  for (const level of levels) {
    const wire = map[level];
    if (typeof wire !== 'string' || wire.length === 0) continue;
    if (level === ModelThinkingLevel.Off || wire !== level) {
      count += 1;
    }
  }
  return count;
};

/**
 * Derive a selectable `ModelThinkingConfig` from a verified pi-ai
 * `thinkingLevelMap` (matching `dsh-llm-pi-ai`'s `getSupportedThinkingLevels`
 * rules: `null` disables a level, `xhigh`/`max` require an explicit non-null
 * entry, and base levels `off`..`high` are supported unless pinned to `null`).
 *
 * Returns `undefined` if fewer than 2 effective choices exist (e.g. an
 * always-thinking model whose every enabled level collapses to the same wire
 * effort without `off`).
 */
export const buildThinkingConfigFromLevelMap = (
  rawMap: unknown,
): ModelThinkingConfig | undefined => {
  const map = sanitizeModelThinkingLevelMap(rawMap);
  if (!map) return undefined;

  const supportedLevels = getSupportedThinkingLevelsFromMap(map);

  const nonOffLevels = supportedLevels.filter(level => level !== ModelThinkingLevel.Off);
  if (nonOffLevels.length === 0) return undefined;

  const hasOff = supportedLevels.includes(ModelThinkingLevel.Off);
  const distinctNonOffWires = new Set(nonOffLevels.map(level => map[level] ?? level));
  if (!hasOff && distinctNonOffWires.size < 2) {
    return undefined;
  }

  const options: ModelThinkingOption[] = [];
  for (const level of supportedLevels) {
    const openclawLevel = level === ModelThinkingLevel.Max
      ? OpenClawThinkingLevel.XHigh
      : parseOpenClawThinkingLevel(level);
    if (!openclawLevel) continue;
    options.push({ level, openclawLevel });
  }
  if (options.length < 2) return undefined;

  const preferredDefaults: readonly ModelThinkingLevel[] = [
    ModelThinkingLevel.High,
    ModelThinkingLevel.Medium,
    ModelThinkingLevel.Low,
  ];
  const defaultLevel = preferredDefaults.find(level => supportedLevels.includes(level))
    ?? nonOffLevels[0]!;

  return { options, defaultLevel };
};
