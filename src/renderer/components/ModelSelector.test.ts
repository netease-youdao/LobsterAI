import { LobsterAIRequestCapability } from '@shared/providers/lobsterAIRequestOptions';
import { ModelThinkingLevel } from '@shared/providers/modelThinking';
import { expect, test } from 'vitest';

import {
  canConfigureModelThinking,
  CascadeSide,
  countVisibleModelSelectorRows,
  hasModelHoverDetails,
  isModelAgenticBlocked,
  partitionModelSelectorModels,
  resolveCascadePlacement,
  resolveCustomModelProviderName,
  resolveDropdownListMaxHeight,
  resolveHoverCardTop,
  resolveModelCustomTagHint,
  resolveModelCustomTagLabel,
  resolveNestedCascadePlacement,
  resolvePickerThinkingLevel,
  resolvePortalDropdownPlacement,
  shouldRenderPlanModelLoginPrompt,
  shouldRenderSelectedModelUnavailableFallback,
  supportsConfigurableModelThinkingProtocol,
} from './ModelSelector';

test('prompts login instead of custom model setup when logged out with nothing to list', () => {
  expect(shouldRenderPlanModelLoginPrompt(0, false)).toBe(true);
  expect(shouldRenderPlanModelLoginPrompt(3, false)).toBe(false);
  expect(shouldRenderPlanModelLoginPrompt(0, true)).toBe(false);
});

test('keeps a logged-in stale server model visible only while the model list is empty', () => {
  const selectedModel = {
    id: 'deepseek-v4-flash',
    name: 'DeepSeek V4 Flash',
    isServerModel: true,
  };

  expect(shouldRenderSelectedModelUnavailableFallback(0, selectedModel, true)).toBe(true);
  expect(shouldRenderSelectedModelUnavailableFallback(1, selectedModel, true)).toBe(false);
  expect(shouldRenderSelectedModelUnavailableFallback(0, selectedModel, false)).toBe(false);
  expect(shouldRenderSelectedModelUnavailableFallback(0, {
    id: 'deepseek-v4-flash',
    name: 'DeepSeek V4 Flash',
  }, true)).toBe(false);
  expect(shouldRenderSelectedModelUnavailableFallback(0, null, true)).toBe(false);
});

test('keeps primary and more-model order stable while moving the folded group last', () => {
  const primaryFirst = { id: 'primary-1', name: 'Primary 1' };
  const moreFirst = { id: 'more-1', name: 'More 1', moreModel: true };
  const primarySecond = { id: 'primary-2', name: 'Primary 2' };
  const moreSecond = { id: 'more-2', name: 'More 2', moreModel: true };

  expect(partitionModelSelectorModels([
    primaryFirst,
    moreFirst,
    primarySecond,
    moreSecond,
  ])).toEqual({
    primaryModels: [primaryFirst, primarySecond],
    moreModels: [moreFirst, moreSecond],
  });
});

test('counts a collapsed more-model section as one row until expanded', () => {
  const models = [
    { id: 'primary', name: 'Primary' },
    { id: 'more-1', name: 'More 1', moreModel: true },
    { id: 'more-2', name: 'More 2', moreModel: true },
  ];

  expect(countVisibleModelSelectorRows(models, false)).toBe(2);
  expect(countVisibleModelSelectorRows(models, true)).toBe(4);
});

test('opens the hover card only for models that have details to show', () => {
  // Rows without details fall back to a native tooltip for the full name.
  expect(hasModelHoverDetails({})).toBe(false);
  expect(hasModelHoverDetails({ costMultiplier: 0 })).toBe(false);
  expect(hasModelHoverDetails({ costMultiplier: 0.05 })).toBe(true);
  expect(hasModelHoverDetails({ supportsImage: true })).toBe(true);
  expect(hasModelHoverDetails({ description: 'Fast model' })).toBe(true);
  expect(hasModelHoverDetails({ provider: 'DeepSeek' })).toBe(true);
  expect(hasModelHoverDetails({ providerHost: 'api.siliconflow.cn' })).toBe(true);
  expect(hasModelHoverDetails({ isServerModel: true, provider: 'LobsterAI' })).toBe(false);
  expect(hasModelHoverDetails({
    isServerModel: true,
    runtimeProfile: 'moonshot-kimi-k3',
    agenticReady: false,
  })).toBe(true);
});

test('picks the custom tag label by UI language', () => {
  const full = { text: '限时5折', textEn: '50% off', iconUrl: 'https://cdn.example/tag.png' };
  const iconOnly = { text: '限时5折', iconUrl: 'https://cdn.example/tag.png' };
  const textOnly = { text: '限时5折' };

  expect(resolveModelCustomTagLabel(full, 'zh')).toBe('限时5折');
  expect(resolveModelCustomTagLabel(full, 'en')).toBe('50% off');
  // English without textEn: show the icon alone rather than Chinese text.
  expect(resolveModelCustomTagLabel(iconOnly, 'en')).toBeUndefined();
  // ...unless there is no icon, so the tag never renders empty.
  expect(resolveModelCustomTagLabel(textOnly, 'en')).toBe('限时5折');
  expect(resolveModelCustomTagHint(iconOnly, 'en')).toBe('限时5折');
  expect(resolveModelCustomTagHint(full, 'en')).toBe('50% off');
  expect(hasModelHoverDetails({ customTag: textOnly })).toBe(true);
});

test('keeps model hover card above the viewport bottom', () => {
  expect(resolveHoverCardTop(790, 260, 900)).toBe(632);
});

test('keeps model hover card below the viewport top margin', () => {
  expect(resolveHoverCardTop(-20, 120, 900)).toBe(8);
});

test('does not move a fully visible model hover card', () => {
  expect(resolveHoverCardTop(240, 180, 900)).toBe(240);
});

test('pins model hover card to the margin when it is taller than the viewport', () => {
  expect(resolveHoverCardTop(160, 1000, 900)).toBe(8);
});

test('places a cascaded popover flush against its anchor, without gap or overlap', () => {
  expect(resolveCascadePlacement({
    anchorLeft: 400,
    anchorRight: 700,
    width: 220,
    viewportWidth: 1200,
    preferredSide: CascadeSide.Right,
  })).toEqual({ left: 700, side: CascadeSide.Right });
});

test('flips a cascaded popover to the left when the right side does not fit', () => {
  expect(resolveCascadePlacement({
    anchorLeft: 700,
    anchorRight: 1000,
    width: 220,
    viewportWidth: 1100,
    preferredSide: CascadeSide.Right,
  })).toEqual({ left: 480, side: CascadeSide.Left });
});

test('keeps cascading towards the side the previous popover took', () => {
  expect(resolveCascadePlacement({
    anchorLeft: 300,
    anchorRight: 520,
    width: 210,
    viewportWidth: 1100,
    preferredSide: CascadeSide.Left,
  })).toEqual({ left: 90, side: CascadeSide.Left });
});

test('falls back to the opposite side when the preferred side has no room', () => {
  expect(resolveCascadePlacement({
    anchorLeft: 40,
    anchorRight: 260,
    width: 210,
    viewportWidth: 1100,
    preferredSide: CascadeSide.Left,
  })).toEqual({ left: 260, side: CascadeSide.Right });
});

test('clamps a cascaded popover inside the viewport when neither side fits', () => {
  expect(resolveCascadePlacement({
    anchorLeft: 20,
    anchorRight: 260,
    width: 210,
    viewportWidth: 280,
    preferredSide: CascadeSide.Right,
  })).toEqual({ left: 62, side: CascadeSide.Right });
});

test('opens a third panel beside the card when the outward side has no room', () => {
  expect(resolveNestedCascadePlacement({
    anchorLeft: 572,
    anchorRight: 792,
    width: 210,
    viewportWidth: 800,
    preferredSide: CascadeSide.Right,
  })).toEqual({
    left: 362,
    side: CascadeSide.Left,
  });
});

test('keeps a third panel cascading outward when the viewport has room', () => {
  expect(resolveNestedCascadePlacement({
    anchorLeft: 520,
    anchorRight: 740,
    width: 210,
    viewportWidth: 1200,
    preferredSide: CascadeSide.Right,
  })).toEqual({
    left: 740,
    side: CascadeSide.Right,
  });
});

test('keeps the portal model dropdown inside the chat pane boundary when a right sidebar is open', () => {
  // Split pane: chat occupies 0..475, Agent Browser WebContentsView occupies 475..1000.
  expect(resolvePortalDropdownPlacement({
    anchorLeft: 300,
    anchorRight: 375,
    alignToTriggerEnd: true,
    viewportWidth: 1000,
    boundaryLeft: 0,
    boundaryRight: 475,
  })).toEqual({ left: 15, width: 360 });

  // Even when left-aligned is requested, a trigger near the right sidebar flips inside the chat pane.
  expect(resolvePortalDropdownPlacement({
    anchorLeft: 300,
    anchorRight: 375,
    alignToTriggerEnd: false,
    viewportWidth: 1000,
    boundaryLeft: 0,
    boundaryRight: 475,
  })).toEqual({ left: 15, width: 360 });
});

test('extends portal dropdown leftward over HTML sidebar before capping width when chat pane is narrow', () => {
  // Left HTML sidebar 0..240, narrow chat 240..580 (340px), Agent Browser 580..1200.
  const placement = resolvePortalDropdownPlacement({
    anchorLeft: 460,
    anchorRight: 530,
    alignToTriggerEnd: true,
    viewportWidth: 1200,
    boundaryLeft: 240,
    boundaryRight: 580,
  });
  expect(placement).toEqual({ left: 170, width: 360 });
  expect(placement.left + placement.width).toBeLessThanOrEqual(580 - 8);
});

test('caps portal dropdown width when total space left of the right sidebar is narrower than 360px', () => {
  expect(resolvePortalDropdownPlacement({
    anchorLeft: 210,
    anchorRight: 290,
    alignToTriggerEnd: true,
    viewportWidth: 900,
    boundaryLeft: 0,
    boundaryRight: 320,
  })).toEqual({ left: 8, width: 304 });
});

test('caps the model list at its default height when space allows', () => {
  expect(resolveDropdownListMaxHeight(600, true, true)).toBe(288);
});

test('shrinks the model list so group tabs and footer stay visible in short windows', () => {
  // 341px available minus tabs (49) + footer (33) + borders (2)
  expect(resolveDropdownListMaxHeight(341, true, true)).toBe(257);
});

test('keeps at least three model rows visible when space is extremely tight', () => {
  expect(resolveDropdownListMaxHeight(50, true, true)).toBe(116);
});

test('uses the full available space when tabs and footer are hidden', () => {
  expect(resolveDropdownListMaxHeight(200, false, false)).toBe(198);
});

const THINKING_CONFIG = {
  options: [
    { level: ModelThinkingLevel.Off, openclawLevel: 'off' as const },
    { level: ModelThinkingLevel.High, openclawLevel: 'high' as const },
    { level: ModelThinkingLevel.Max, openclawLevel: 'xhigh' as const },
  ],
  defaultLevel: ModelThinkingLevel.High,
};

test('shows the level the user is picking right now', () => {
  expect(resolvePickerThinkingLevel({
    config: THINKING_CONFIG,
    requestedLevel: ModelThinkingLevel.Max,
    selectedModelLevel: ModelThinkingLevel.Off,
    rememberedLevel: ModelThinkingLevel.High,
  })).toBe(ModelThinkingLevel.Max);
});

test('shows the persisted level for the model that is actually selected', () => {
  expect(resolvePickerThinkingLevel({
    config: THINKING_CONFIG,
    selectedModelLevel: ModelThinkingLevel.Max,
    rememberedLevel: ModelThinkingLevel.High,
  })).toBe(ModelThinkingLevel.Max);
});

test('keeps each unselected model on its own remembered level', () => {
  expect(resolvePickerThinkingLevel({
    config: THINKING_CONFIG,
    rememberedLevel: ModelThinkingLevel.Max,
  })).toBe(ModelThinkingLevel.Max);
  expect(resolvePickerThinkingLevel({
    config: THINKING_CONFIG,
    selectedModelLevel: null,
    rememberedLevel: ModelThinkingLevel.Off,
  })).toBe(ModelThinkingLevel.Off);
});

test('falls back to the model default when nothing was picked before', () => {
  expect(resolvePickerThinkingLevel({ config: THINKING_CONFIG })).toBe(ModelThinkingLevel.High);
});

test('ignores levels the model does not offer', () => {
  expect(resolvePickerThinkingLevel({
    config: THINKING_CONFIG,
    requestedLevel: ModelThinkingLevel.Minimal,
    rememberedLevel: ModelThinkingLevel.Low,
  })).toBe(ModelThinkingLevel.High);
});

test('blocks only explicitly unready server models from agent selection', () => {
  expect(isModelAgenticBlocked({
    isServerModel: true,
    runtimeProfile: 'moonshot-kimi-k3',
    agenticReady: false,
  })).toBe(true);
  expect(isModelAgenticBlocked({
    isServerModel: true,
    runtimeProfile: 'moonshot-kimi-k3',
  })).toBe(true);
  expect(isModelAgenticBlocked({
    isServerModel: true,
    runtimeProfile: 'moonshot-kimi-k3',
    agenticReady: true,
  })).toBe(false);
  expect(isModelAgenticBlocked({
    isServerModel: true,
    agenticReady: false,
  })).toBe(false);
  expect(isModelAgenticBlocked({
    isServerModel: false,
    runtimeProfile: 'moonshot-kimi-k3',
    agenticReady: false,
  })).toBe(false);
});

test('allows thinking changes only for capable, accessible, and ready models', () => {
  const thinkingConfig = {
    options: [
      { level: 'off' as const, openclawLevel: 'off' as const },
      { level: 'high' as const, openclawLevel: 'high' as const },
      { level: 'max' as const, openclawLevel: 'xhigh' as const },
    ],
    defaultLevel: 'high' as const,
  };
  expect(canConfigureModelThinking({
    accessible: true,
    isServerModel: true,
    requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
    thinkingConfig: { options: thinkingConfig.options.map(option => ({ ...option })), defaultLevel: thinkingConfig.defaultLevel },
  })).toBe(true);
  expect(canConfigureModelThinking({
    accessible: true,
    isServerModel: true,
    thinkingConfig: { options: thinkingConfig.options.map(option => ({ ...option })), defaultLevel: thinkingConfig.defaultLevel },
  })).toBe(false);
  expect(canConfigureModelThinking({
    accessible: false,
    isServerModel: true,
    requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
    thinkingConfig: { options: thinkingConfig.options.map(option => ({ ...option })), defaultLevel: thinkingConfig.defaultLevel },
  })).toBe(false);
  expect(canConfigureModelThinking({
    accessible: true,
    isServerModel: true,
    runtimeProfile: 'moonshot-kimi-k3',
    agenticReady: false,
    requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
    thinkingConfig: { options: thinkingConfig.options.map(option => ({ ...option })), defaultLevel: thinkingConfig.defaultLevel },
  })).toBe(false);
  expect(canConfigureModelThinking({
    accessible: true,
    isServerModel: true,
    requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
  })).toBe(false);
});

test('hides the thinking protocol entry when request-options support is absent', () => {
  const thinkingConfig = {
    options: [
      { level: 'off' as const, openclawLevel: 'off' as const },
      { level: 'high' as const, openclawLevel: 'high' as const },
    ],
    defaultLevel: 'high' as const,
  };

  expect(supportsConfigurableModelThinkingProtocol({ thinkingConfig })).toBe(false);
  expect(supportsConfigurableModelThinkingProtocol({
    thinkingConfig,
    requestCapabilities: [LobsterAIRequestCapability.OptionsV1],
  })).toBe(true);
  // Non-server BYOK/custom models with verified thinkingLevelMap support thinking controls.
  expect(supportsConfigurableModelThinkingProtocol({
    isServerModel: false,
    thinkingConfig,
    thinkingLevelMap: { off: 'off', high: 'high' },
  })).toBe(true);
  expect(canConfigureModelThinking({
    accessible: true,
    isServerModel: false,
    thinkingConfig,
    thinkingLevelMap: { off: 'off', high: 'high' },
  })).toBe(true);
  // Server models cannot bypass OptionsV1 even if a thinkingLevelMap were attached.
  expect(supportsConfigurableModelThinkingProtocol({
    isServerModel: true,
    thinkingConfig,
    thinkingLevelMap: { off: 'off', high: 'high' },
  })).toBe(false);
});

test('prefers the live provider name for the custom-model badge', () => {
  expect(resolveCustomModelProviderName({ provider: 'Old Gateway' }, { provider: ' Renamed Gateway ' }))
    .toBe('Renamed Gateway');
  expect(resolveCustomModelProviderName({ provider: 'OpenRouter' }, undefined)).toBe('OpenRouter');
  expect(resolveCustomModelProviderName({}, undefined)).toBe('');
  expect(resolveCustomModelProviderName(null, undefined)).toBe('');
});
