import { describe, expect, test } from 'vitest';

import {
  buildThinkingConfigFromLevelMap,
  buildThinkingLevelMapFromLevels,
  DEFAULT_MANUAL_THINKING_LEVELS,
  getCustomThinkingWireValueCount,
  getModelThinkingLevels,
  getSupportedThinkingLevelsFromMap,
  ModelThinkingLevel,
  OpenClawThinkingLevel,
  parseModelThinkingConfig,
  resolveOpenClawThinkingLevel,
  resolveProductThinkingLevel,
  sanitizeModelThinkingLevelMap,
  setThinkingLevelWireValue,
} from './modelThinking';

describe('parseModelThinkingConfig', () => {
  test('accepts canonical levels in server order', () => {
    expect(parseModelThinkingConfig({
      options: [
        { level: 'off', openclawLevel: 'off' },
        { level: 'high', openclawLevel: 'high' },
        { level: 'max', openclawLevel: 'xhigh' },
      ],
      defaultLevel: 'high',
    })).toEqual({
      options: [
        { level: ModelThinkingLevel.Off, openclawLevel: OpenClawThinkingLevel.Off },
        { level: ModelThinkingLevel.High, openclawLevel: OpenClawThinkingLevel.High },
        { level: ModelThinkingLevel.Max, openclawLevel: OpenClawThinkingLevel.XHigh },
      ],
      defaultLevel: ModelThinkingLevel.High,
    });
  });

  test.each([
    null,
    { options: [], defaultLevel: 'high' },
    { options: [{ level: 'off', openclawLevel: 'off' }], defaultLevel: 'off' },
    {
      options: [
        { level: 'high', openclawLevel: 'high' },
        { level: 'high', openclawLevel: 'xhigh' },
      ],
      defaultLevel: 'high',
    },
    {
      options: [
        { level: 'high', openclawLevel: 'high' },
        { level: 'max', openclawLevel: 'high' },
      ],
      defaultLevel: 'high',
    },
    { options: [{ level: 'high', openclawLevel: 'max' }], defaultLevel: 'high' },
    { options: [{ level: 'off', openclawLevel: 'high' }], defaultLevel: 'off' },
    { options: [{ level: 'high', openclawLevel: 'high' }], defaultLevel: 'max' },
    { options: [{ level: 'future', openclawLevel: 'high' }], defaultLevel: 'future' },
  ])('rejects malformed config %#', (value) => {
    expect(parseModelThinkingConfig(value)).toBeUndefined();
  });

  test('maps product and OpenClaw levels in both directions', () => {
    const config = parseModelThinkingConfig({
      options: [
        { level: 'off', openclawLevel: 'off' },
        { level: 'high', openclawLevel: 'high' },
        { level: 'max', openclawLevel: 'xhigh' },
      ],
      defaultLevel: 'high',
    });
    expect(config).toBeDefined();
    if (!config) return;

    expect(getModelThinkingLevels(config)).toEqual(['off', 'high', 'max']);
    expect(resolveOpenClawThinkingLevel(config, ModelThinkingLevel.Max)).toBe('xhigh');
    expect(resolveProductThinkingLevel(config, OpenClawThinkingLevel.XHigh)).toBe('max');
  });
});

describe('sanitizeModelThinkingLevelMap & buildThinkingConfigFromLevelMap', () => {
  test('sanitizes known level keys and preserves explicit null disables', () => {
    expect(sanitizeModelThinkingLevelMap({
      off: null,
      low: ' low ',
      high: 'high',
      max: 'max',
      bogus: 'ignored',
      medium: '',
    })).toEqual({
      off: null,
      low: 'low',
      high: 'high',
      max: 'max',
    });
    expect(sanitizeModelThinkingLevelMap({})).toBeUndefined();
    expect(sanitizeModelThinkingLevelMap(null)).toBeUndefined();
  });

  test('derives selectable thinking config following pi-ai escalation rules', () => {
    // DeepSeek Flash: off omitted (= supported natively), minimal & medium disabled.
    const deepseekConfig = buildThinkingConfigFromLevelMap({
      minimal: null,
      low: 'low',
      medium: null,
      high: 'high',
      max: 'max',
    });
    expect(deepseekConfig?.options.map(o => o.level)).toEqual([
      ModelThinkingLevel.Off,
      ModelThinkingLevel.Low,
      ModelThinkingLevel.High,
      ModelThinkingLevel.Max,
    ]);
    expect(deepseekConfig?.defaultLevel).toBe(ModelThinkingLevel.High);

    // Claude with xhigh & max and off disabled.
    const claudeConfig = buildThinkingConfigFromLevelMap({
      off: null,
      xhigh: 'xhigh',
      max: 'max',
    });
    expect(claudeConfig?.options.map(o => o.level)).toEqual([
      ModelThinkingLevel.Minimal,
      ModelThinkingLevel.Low,
      ModelThinkingLevel.Medium,
      ModelThinkingLevel.High,
      ModelThinkingLevel.XHigh,
      ModelThinkingLevel.Max,
    ]);
    expect(claudeConfig?.defaultLevel).toBe(ModelThinkingLevel.High);

    // Always-thinking map whose enabled levels collapse to a single wire value returns undefined.
    expect(buildThinkingConfigFromLevelMap({
      off: null,
      minimal: 'max',
      low: 'max',
      medium: 'max',
      high: 'max',
      xhigh: 'max',
      max: 'max',
    })).toBeUndefined();
  });

  test('round-trips manual thinking level selection into pi-ai thinkingLevelMap while preserving custom wire spellings', () => {
    const standardMap = buildThinkingLevelMapFromLevels(DEFAULT_MANUAL_THINKING_LEVELS);
    expect(standardMap).toEqual({
      off: null,
      minimal: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: null,
      max: null,
    });
    expect(getSupportedThinkingLevelsFromMap(standardMap)).toEqual([
      ModelThinkingLevel.Low,
      ModelThinkingLevel.Medium,
      ModelThinkingLevel.High,
    ]);
    expect(buildThinkingConfigFromLevelMap(standardMap)?.options.map(o => o.level)).toEqual([
      ModelThinkingLevel.Low,
      ModelThinkingLevel.Medium,
      ModelThinkingLevel.High,
    ]);

    // Enabling `off` omits the key so pi-ai uses protocol-native off, unless a prior custom wire spelling exists.
    const withNativeOff = buildThinkingLevelMapFromLevels([
      ModelThinkingLevel.Off,
      ModelThinkingLevel.High,
      ModelThinkingLevel.Max,
    ]);
    expect(withNativeOff).toEqual({
      minimal: null,
      low: null,
      medium: null,
      high: 'high',
      xhigh: null,
      max: 'max',
    });
    expect(getSupportedThinkingLevelsFromMap(withNativeOff)).toEqual([
      ModelThinkingLevel.Off,
      ModelThinkingLevel.High,
      ModelThinkingLevel.Max,
    ]);

    const withCustomOffWire = buildThinkingLevelMapFromLevels(
      [ModelThinkingLevel.Off, ModelThinkingLevel.Low, ModelThinkingLevel.High],
      { off: 'none', low: 'low', high: 'high' },
    );
    expect(withCustomOffWire?.off).toBe('none');
    expect(buildThinkingLevelMapFromLevels([])).toBeUndefined();
  });

  test('edits and counts custom wire parameter values cleanly', () => {
    const base = buildThinkingLevelMapFromLevels([
      ModelThinkingLevel.Off,
      ModelThinkingLevel.Low,
      ModelThinkingLevel.High,
      ModelThinkingLevel.Max,
    ]);
    expect(getCustomThinkingWireValueCount(base)).toBe(0);

    // Setting `off` wire value writes an explicit string (e.g. "none"); clearing removes the key while keeping `off` enabled.
    const withOffNone = setThinkingLevelWireValue(base, ModelThinkingLevel.Off, ' none ');
    expect(withOffNone?.off).toBe('none');
    expect(getSupportedThinkingLevelsFromMap(withOffNone)).toEqual([
      ModelThinkingLevel.Off,
      ModelThinkingLevel.Low,
      ModelThinkingLevel.High,
      ModelThinkingLevel.Max,
    ]);
    expect(getCustomThinkingWireValueCount(withOffNone)).toBe(1);

    const withOffCleared = setThinkingLevelWireValue(withOffNone, ModelThinkingLevel.Off, '   ');
    expect(withOffCleared?.off).toBeUndefined();
    expect(getSupportedThinkingLevelsFromMap(withOffCleared)).toEqual([
      ModelThinkingLevel.Off,
      ModelThinkingLevel.Low,
      ModelThinkingLevel.High,
      ModelThinkingLevel.Max,
    ]);
    expect(getCustomThinkingWireValueCount(withOffCleared)).toBe(0);

    // Setting a non-off custom wire value (e.g. `max -> "ultra"`) and clearing restores default identity.
    const withCustomMax = setThinkingLevelWireValue(withOffNone, ModelThinkingLevel.Max, 'ultra');
    expect(withCustomMax?.max).toBe('ultra');
    expect(getCustomThinkingWireValueCount(withCustomMax)).toBe(2);

    const withMaxReset = setThinkingLevelWireValue(withCustomMax, ModelThinkingLevel.Max, '');
    expect(withMaxReset?.max).toBe('max');
    expect(getCustomThinkingWireValueCount(withMaxReset)).toBe(1);
  });
});
