import { CheckIcon, ChevronRightIcon, NoSymbolIcon, SparklesIcon } from '@heroicons/react/24/outline';
import { catalogAnalyticsId, UsageAnalytics, UsageStage } from '@shared/analytics/usage';
import {
  createAccountOwnerKey,
  isEnterpriseAccountOwnerKey,
} from '@shared/auth/accountOwner';
import { AuthSubscriptionStatus } from '@shared/auth/constants';
import { EnterpriseAccountMode } from '@shared/enterpriseAccount/constants';
import { canonicalizeMediaModelId, GPT_IMAGE_2_MODEL_ID, mediaModelDisplayName } from '@shared/mediaModelAliases';
import { ProviderName } from '@shared/providers';
import Lottie from 'lottie-react';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { usesCompanionEntryModel } from '../../../shared/desktopCompanion/portraitModel';
import { CompanionPortrait } from '../../../shared/desktopCompanion/portraits';
import { type MediaPreference, MediaPreferenceMode } from '../../../shared/media/defaultPolicy';
import { EnterpriseQuotaPrompt } from '../../features/enterpriseAccount/components/EnterpriseQuotaPrompt';
import {
  enterpriseMediaAccountSnapshotsMatch,
  MediaGenerationAccessReason,
  resolveMediaGenerationAccess,
} from '../../features/enterpriseAccount/mediaAccess';
import { getProviderIcon, ProviderIconId } from '../../providers/uiRegistry';
import { authService } from '../../services/auth';
import { selectCompanionDraftMedia } from '../../services/companionPortraitModel';
import { i18nService } from '../../services/i18n';
import { LogReporterAction, reportYdAnalyzer } from '../../services/logReporter';
import {
  isMediaAccountScopeCurrent,
  setMediaPreference,
} from '../../services/mediaPreferences';
import { getDraftAnalytics, getSessionUsageContext } from '../../services/usageAnalytics';
import { type AppDispatch, RootState, store } from '../../store';
import { setMediaModels } from '../../store/slices/coworkSlice';
import type { MediaModel } from '../../types/mediaGeneration';
import { PROMPT_MENU_ROW_CLASS, PROMPT_SUBMENU_POSITION_CLASS, type PromptMenuItemControl } from '../common/promptSubmenu';
import MagicIcon from '../icons/MagicIcon';
import mediaGenAnimation from '../icons/MediaGenIcon.json';
import {
  resolveMediaModelListFloorHeight,
  resolveMediaModelListMinHeight,
  resolveMediaPanelMaxHeight,
} from './mediaModelListLayout';
import { hasNonDefaultMediaPreference } from './mediaOverrideBadge';
import { resolveMediaTypeChoice } from './mediaTypeChoice';
import { resolvePopoverClipBounds, resolvePopoverPlacement } from './popoverPlacement';

export { type MediaSelectionScope, toggleMediaModelSelection } from '../../services/mediaPreferences';

// The model list needs room for the longest name next to a price such as
// "x30-60 积分/张输出图"; the login/subscribe prompt cards keep a compact width.
const MEDIA_MODEL_LIST_PANEL_WIDTH = 400;
const MEDIA_PROMPT_PANEL_WIDTH = 240;
const MEDIA_PANEL_ESTIMATED_HEIGHT = 380;
const EMPTY_MEDIA_MODELS: { image: MediaModel[]; video: MediaModel[] } = {
  image: [],
  video: [],
};

const logMediaModelPickerDiagnostic = (
  level: 'debug' | 'warn',
  message: string,
  error?: unknown,
): void => {
  const errorMessage = error === undefined
    ? ''
    : `: ${error instanceof Error ? error.message : String(error)}`;
  const resolvedMessage = `${message}${errorMessage}`.replace(/\s+/g, ' ').trim().slice(0, 500);
  if (level === 'warn') {
    console.warn(`[MediaModelPicker] ${resolvedMessage}`);
  } else {
    console.debug(`[MediaModelPicker] ${resolvedMessage}`);
  }
  try {
    window.electron?.log?.fromRenderer?.(level, 'MediaModelPicker', resolvedMessage);
  } catch {
    // Diagnostics must not interrupt model selection or local persistence.
  }
};

type MediaIconKey = ProviderName | ProviderIconId;

const normalizeMediaModel = (model: MediaModel): MediaModel => {
  const modelId = canonicalizeMediaModelId(model.modelId);
  const displayName = mediaModelDisplayName(modelId, model.displayName);
  if (modelId === model.modelId && displayName === model.displayName) {
    return model;
  }
  return { ...model, modelId, displayName };
};

const MEDIA_ICON_HINTS: Array<{ pattern: RegExp; iconKey: MediaIconKey }> = [
  { pattern: /gpt[\s-]*image[\s-]*2|canvas[\s-]*20/i, iconKey: ProviderName.OpenAI },
  { pattern: /nano[\s-]*banana[\s-]*(?:2|pro)|nano[\s-]*banan[\s-]*(?:2|pro)|banana[\s-]*(?:2|pro)/i, iconKey: ProviderIconId.Banana },
  { pattern: /doubao|seedream|豆包/i, iconKey: ProviderIconId.Doubao },
  { pattern: /minimax/i, iconKey: ProviderName.Minimax },
  { pattern: /qwen|qwq|wan2\.7|z-image/i, iconKey: ProviderName.Qwen },
  { pattern: /kling/i, iconKey: ProviderIconId.Kling },
  { pattern: /happyhorse|happy.horse/i, iconKey: ProviderIconId.HappyHorse },
];

interface MediaPricingTierConfig {
  label?: string;
  resolution?: string;
  duration?: number;
  audio?: boolean;
  hasVideoInput?: boolean;
  outputPixelsMin?: number | string;
  outputPixelsMax?: number | string;
  costYuan?: number | string;
  outputCostYuan?: number | string;
  credits?: number | string;
  outputCredits?: number | string;
  pricePerMillionTokens?: number | string;
}

interface MediaPricingConfig {
  billingUnit?: string;
  adapterType?: string;
  currency?: string;
  pricingModel?: string;
  usdToCny?: number | string;
  unitLabel?: string;
  upstreamModelId?: string;
  inputCostYuan?: number | string;
  inputCredits?: number | string;
  freeInputImageCount?: number | string;
  inputFreeCount?: number | string;
  freeInputImages?: number | string;
  outputCostYuan?: number | string;
  outputCredits?: number | string;
  usagePricing?: TokenUsagePricing;
  estimatedUsage?: EstimatedTokenUsage;
  defaultParams?: Record<string, unknown>;
  tiers?: MediaPricingTierConfig[];
}

interface TokenUsagePricing {
  textInputUsdPerMillion?: number;
  imageInputUsdPerMillion?: number;
  cachedInputUsdPerMillion?: number;
  cachedImageInputUsdPerMillion?: number;
  textOutputUsdPerMillion?: number;
  imageOutputUsdPerMillion?: number;
  thinkingOutputUsdPerMillion?: number;
}

interface EstimatedTokenUsage {
  textInputTokens?: number;
  imageInputTokensPerImage?: number;
  cachedInputTokens?: number;
  cachedImageInputTokens?: number;
  textOutputTokens?: number;
  imageOutputTokensPerImage?: number;
  thinkingOutputTokens?: number;
}

const CREDITS_PER_CNY = 100;
const DEFAULT_USD_TO_CNY = 7;
const BANANA_2_MODEL_ID = 'banana-2';
const BANANA_PRO_MODEL_ID = 'banana-pro';
const BANANA_2_ESTIMATE_KEYS = new Set([
  BANANA_2_MODEL_ID,
  'banana2',
  'banana 2',
  'nano banana 2',
  'g3.1-flash-image-preview',
  'gemini-3.1-flash-image',
  'gemini-3.1-flash-image-preview',
]);
const BANANA_PRO_ESTIMATE_KEYS = new Set([
  BANANA_PRO_MODEL_ID,
  'banana pro',
  'nanobanana pro',
  'nano banana pro',
  'gemini3proimage',
  'g3-pro-image-preview',
  'gemini-3-pro-image',
  'gemini-3-pro-image-preview',
]);

interface ClientEstimateUsagePart {
  tokens: number;
  creditsPerMillion: number;
  zhLabel: string;
  enLabel: string;
}

interface ClientEstimateConfig {
  credits: number;
  discountLabel?: string;
  inputImageCount: number;
  outputImageCount: number;
  usageParts: ClientEstimateUsagePart[];
}

const CLIENT_ESTIMATE_CONFIGS: Record<string, ClientEstimateConfig> = {
  [GPT_IMAGE_2_MODEL_ID]: {
    credits: 30,
    discountLabel: '6折',
    inputImageCount: 1,
    outputImageCount: 1,
    usageParts: [
      { tokens: 83, creditsPerMillion: 2100, zhLabel: '文本 token', enLabel: 'text tokens' },
      { tokens: 1050, creditsPerMillion: 5600, zhLabel: '图片输入 token', enLabel: 'image-input tokens' },
      { tokens: 1900, creditsPerMillion: 12600, zhLabel: '图片输出 token', enLabel: 'image-output tokens' },
    ],
  },
  [BANANA_2_MODEL_ID]: {
    credits: 49,
    inputImageCount: 0,
    outputImageCount: 1,
    usageParts: [
      { tokens: 60, creditsPerMillion: 350, zhLabel: '文本 token', enLabel: 'text tokens' },
      { tokens: 1120, creditsPerMillion: 42000, zhLabel: '图片输出 token', enLabel: 'image-output tokens' },
      { tokens: 922, creditsPerMillion: 2100, zhLabel: '思考输出 token', enLabel: 'thinking-output tokens' },
    ],
  },
  [BANANA_PRO_MODEL_ID]: {
    credits: 94,
    inputImageCount: 0,
    outputImageCount: 1,
    usageParts: [
      { tokens: 60, creditsPerMillion: 1400, zhLabel: '文本 token', enLabel: 'text tokens' },
      { tokens: 1120, creditsPerMillion: 84000, zhLabel: '图片输出 token', enLabel: 'image-output tokens' },
    ],
  },
};

const TOKEN_PRICING_FIELDS: Array<{ key: keyof TokenUsagePricing; labelKey: string }> = [
  { key: 'textInputUsdPerMillion', labelKey: 'mediaTokenPricingTextInput' },
  { key: 'imageInputUsdPerMillion', labelKey: 'mediaTokenPricingImageInput' },
  { key: 'cachedInputUsdPerMillion', labelKey: 'mediaTokenPricingCachedInput' },
  { key: 'cachedImageInputUsdPerMillion', labelKey: 'mediaTokenPricingCachedImageInput' },
  { key: 'textOutputUsdPerMillion', labelKey: 'mediaTokenPricingTextOutput' },
  { key: 'imageOutputUsdPerMillion', labelKey: 'mediaTokenPricingImageOutput' },
  { key: 'thinkingOutputUsdPerMillion', labelKey: 'mediaTokenPricingThinkingOutput' },
];

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

const countArrayParam = (value: unknown): number => Array.isArray(value) ? value.length : 0;

const getPricingConfig = (model: MediaModel): MediaPricingConfig | undefined => {
  if (!model.pricing || typeof model.pricing !== 'object') return undefined;
  return model.pricing as MediaPricingConfig;
};

const isTokenBillingModel = (model: MediaModel): boolean => {
  return getPricingConfig(model)?.billingUnit === 'per_token';
};

const isImageIoBillingModel = (model: MediaModel): boolean => {
  return getPricingConfig(model)?.billingUnit === 'per_image_io';
};

const getNormalizedClientEstimateKeys = (model: MediaModel): string[] => {
  const pricing = getPricingConfig(model);
  return [
    model.modelId,
    canonicalizeMediaModelId(model.modelId),
    model.displayName,
    pricing?.adapterType,
    pricing?.pricingModel,
    pricing?.upstreamModelId,
  ]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .map(value => value.trim().toLowerCase());
};

const getClientEstimateConfig = (model: MediaModel): ClientEstimateConfig | undefined => {
  const estimateKeys = getNormalizedClientEstimateKeys(model);
  if (estimateKeys.includes(GPT_IMAGE_2_MODEL_ID)) return CLIENT_ESTIMATE_CONFIGS[GPT_IMAGE_2_MODEL_ID];
  if (estimateKeys.some(key => BANANA_2_ESTIMATE_KEYS.has(key))) return CLIENT_ESTIMATE_CONFIGS[BANANA_2_MODEL_ID];
  if (estimateKeys.some(key => BANANA_PRO_ESTIMATE_KEYS.has(key))) return CLIENT_ESTIMATE_CONFIGS[BANANA_PRO_MODEL_ID];
  return undefined;
};

const getCreditsPerUsd = (pricing?: MediaPricingConfig): number => {
  const usdToCny = toFiniteNumber(pricing?.usdToCny) ?? DEFAULT_USD_TO_CNY;
  return usdToCny * CREDITS_PER_CNY;
};

const usageCostCredits = (tokens: number | undefined, usdPerMillion: number | undefined, creditsPerUsd: number): number => {
  if (!tokens || !usdPerMillion) return 0;
  return tokens * usdPerMillion / 1_000_000 * creditsPerUsd;
};

const getDefaultOutputImageCount = (defaultParams?: Record<string, unknown>): number => {
  const count = toFiniteNumber(defaultParams?.n) ?? toFiniteNumber(defaultParams?.count) ?? 1;
  return Math.max(1, Math.floor(count));
};

const getDefaultInputImageCount = (defaultParams?: Record<string, unknown>): number => {
  if (!defaultParams) return 0;
  return countArrayParam(defaultParams.images)
    + countArrayParam(defaultParams.referenceImages)
    + countArrayParam(defaultParams.imageUrls);
};

const calculateEstimatedTokenCredits = (model: MediaModel): number | undefined => {
  const pricing = getPricingConfig(model);
  const usagePricing = pricing?.usagePricing;
  const estimatedUsage = pricing?.estimatedUsage;
  if (!usagePricing || !estimatedUsage) return undefined;

  const defaultParams = pricing?.defaultParams;
  const creditsPerUsd = getCreditsPerUsd(pricing);
  const outputImages = getDefaultOutputImageCount(defaultParams);
  const inputImages = getDefaultInputImageCount(defaultParams);

  const credits =
    usageCostCredits(estimatedUsage.textInputTokens, usagePricing.textInputUsdPerMillion, creditsPerUsd)
    + usageCostCredits(
      inputImages * (estimatedUsage.imageInputTokensPerImage ?? 0),
      usagePricing.imageInputUsdPerMillion,
      creditsPerUsd,
    )
    + usageCostCredits(estimatedUsage.cachedInputTokens, usagePricing.cachedInputUsdPerMillion, creditsPerUsd)
    + usageCostCredits(
      estimatedUsage.cachedImageInputTokens,
      usagePricing.cachedImageInputUsdPerMillion,
      creditsPerUsd,
    )
    + usageCostCredits(estimatedUsage.textOutputTokens, usagePricing.textOutputUsdPerMillion, creditsPerUsd)
    + usageCostCredits(
      outputImages * (estimatedUsage.imageOutputTokensPerImage ?? 0),
      usagePricing.imageOutputUsdPerMillion,
      creditsPerUsd,
    )
    + usageCostCredits(estimatedUsage.thinkingOutputTokens, usagePricing.thinkingOutputUsdPerMillion, creditsPerUsd);

  return credits > 0 ? credits : undefined;
};

const getEstimatedRequestCredits = (model: MediaModel): number | undefined => {
  const clientEstimate = getClientEstimateConfig(model);
  if (clientEstimate) return clientEstimate.credits;
  if (!isTokenBillingModel(model)) return undefined;
  const unitCredits = toFiniteNumber(model.unitCredits);
  if (unitCredits && unitCredits > 0) return unitCredits;
  return calculateEstimatedTokenCredits(model);
};

const formatCreditAmount = (credits: number): string => {
  if (Number.isInteger(credits)) return credits.toString();
  return credits.toFixed(2).replace(/\.?0+$/, '');
};

const formatEstimatedCredits = (credits: number): string => {
  return Math.max(1, Math.round(credits)).toString();
};

const pricingCredits = (creditsValue: unknown, costYuanValue: unknown): number | undefined => {
  const directCredits = toFiniteNumber(creditsValue);
  if (directCredits != null) return directCredits;
  const costYuan = toFiniteNumber(costYuanValue);
  if (costYuan != null) return costYuan * CREDITS_PER_CNY;
  return undefined;
};

const tierCredits = (tier: MediaPricingTierConfig): number => {
  const credits = pricingCredits(tier.outputCredits ?? tier.credits, tier.outputCostYuan ?? tier.costYuan);
  if (credits != null) return credits;
  const pricePerMillionTokens = toFiniteNumber(tier.pricePerMillionTokens);
  if (pricePerMillionTokens != null) return pricePerMillionTokens * CREDITS_PER_CNY;
  return 0;
};

const formatPixelCount = (pixels: number): string => {
  if (i18nService.getLanguage() === 'zh') {
    if (pixels >= 10_000) return `${formatCreditAmount(pixels / 10_000)}万`;
    return formatCreditAmount(pixels);
  }
  if (pixels >= 1_000_000) return `${formatCreditAmount(pixels / 1_000_000)}M`;
  if (pixels >= 1_000) return `${formatCreditAmount(pixels / 1_000)}K`;
  return formatCreditAmount(pixels);
};

const formatOutputPixelTierLabel = (tier: MediaPricingTierConfig): string => {
  if (tier.label) return tier.label;
  const min = toFiniteNumber(tier.outputPixelsMin);
  const max = toFiniteNumber(tier.outputPixelsMax);
  const isZh = i18nService.getLanguage() === 'zh';
  if (min != null && max != null) {
    return isZh
      ? `输出图${formatPixelCount(min)}-${formatPixelCount(max)}像素`
      : `Output ${formatPixelCount(min)}-${formatPixelCount(max)} pixels`;
  }
  if (max != null) {
    return isZh
      ? `输出图≤${formatPixelCount(max)}像素`
      : `Output ≤ ${formatPixelCount(max)} pixels`;
  }
  if (min != null) {
    return isZh
      ? `输出图>${formatPixelCount(min - 1)}像素`
      : `Output > ${formatPixelCount(min - 1)} pixels`;
  }
  return isZh ? '输出图' : 'Output image';
};

const getImageIoOutputTierCredits = (pricing?: MediaPricingConfig): number[] => {
  const tierCreditsList = pricing?.tiers
    ?.map(tier => tierCredits(tier))
    .filter(credits => credits > 0) ?? [];
  if (tierCreditsList.length > 0) return tierCreditsList;
  const outputCredits = pricingCredits(pricing?.outputCredits, pricing?.outputCostYuan);
  return outputCredits != null && outputCredits > 0 ? [outputCredits] : [];
};

const getFreeInputImageCount = (pricing?: MediaPricingConfig): number => {
  const freeCount = toFiniteNumber(
    pricing?.freeInputImageCount ?? pricing?.inputFreeCount ?? pricing?.freeInputImages,
  );
  if (freeCount == null || freeCount <= 0) return 0;
  return Math.floor(freeCount);
};

const getModelPriceLabel = (model: MediaModel): string | null => {
  if (model.mediaType !== 'image') return null;
  if (isTokenBillingModel(model)) {
    const estimatedCredits = getEstimatedRequestCredits(model);
    if (!estimatedCredits) return null;
    return `≈${formatEstimatedCredits(estimatedCredits)} ${i18nService.t('authCreditsUnit')}/${model.unitLabel || '次'}`;
  }
  if (isImageIoBillingModel(model)) {
    const outputTierCredits = getImageIoOutputTierCredits(getPricingConfig(model));
    if (outputTierCredits.length === 0) return null;
    const minCredits = Math.min(...outputTierCredits);
    const maxCredits = Math.max(...outputTierCredits);
    const creditRange = minCredits === maxCredits
      ? formatCreditAmount(minCredits)
      : `${formatCreditAmount(minCredits)}-${formatCreditAmount(maxCredits)}`;
    return `x${creditRange} ${i18nService.t('authCreditsUnit')}/${model.unitLabel || '张输出图'}`;
  }
  const unitCredits = toFiniteNumber(model.unitCredits);
  if (!unitCredits || unitCredits <= 0) return null;
  return `x${formatCreditAmount(unitCredits)} ${i18nService.t('authCreditsUnit')}/${model.unitLabel || '张'}`;
};

const getModelDiscountLabel = (model: MediaModel): string | null => {
  return getClientEstimateConfig(model)?.discountLabel ?? null;
};

const normalizeModelDescription = (description?: string): string | undefined => {
  if (!description) return undefined;
  const normalized = description.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').trim();
  return normalized || undefined;
};

const getTokenPricingRows = (model: MediaModel): Array<{ label: string; creditsPerMillion: number }> => {
  const pricing = getPricingConfig(model);
  if (pricing?.billingUnit !== 'per_token' || !pricing.usagePricing) return [];
  const creditsPerUsd = getCreditsPerUsd(pricing);
  return TOKEN_PRICING_FIELDS
    .map(({ key, labelKey }) => {
      const usdPerMillion = toFiniteNumber(pricing.usagePricing?.[key]);
      if (!usdPerMillion || usdPerMillion <= 0) return null;
      return {
        label: i18nService.t(labelKey),
        creditsPerMillion: usdPerMillion * creditsPerUsd,
      };
    })
    .filter((row): row is { label: string; creditsPerMillion: number } => row !== null);
};

const getImageIoPricingRows = (model: MediaModel): Array<{ label: string; credits: number; unitLabel: string }> => {
  const pricing = getPricingConfig(model);
  if (pricing?.billingUnit !== 'per_image_io') return [];
  const rows: Array<{ label: string; credits: number; unitLabel: string }> = [];
  const inputCredits = pricingCredits(pricing.inputCredits, pricing.inputCostYuan);
  if (inputCredits != null && inputCredits > 0) {
    const freeInputImageCount = getFreeInputImageCount(pricing);
    rows.push({
      label: (() => {
        const isZh = i18nService.getLanguage() === 'zh';
        if (freeInputImageCount === 1) return isZh ? '输入图（首张免费）' : 'Input image (first free)';
        if (freeInputImageCount > 1) return isZh
          ? `输入图（前${freeInputImageCount}张免费）`
          : `Input image (first ${freeInputImageCount} free)`;
        return isZh ? '输入图' : 'Input image';
      })(),
      credits: inputCredits,
      unitLabel: i18nService.getLanguage() === 'zh' ? '张输入图' : 'input image',
    });
  }

  const outputUnitLabel = model.unitLabel || pricing.unitLabel || (i18nService.getLanguage() === 'zh' ? '张输出图' : 'output image');
  pricing.tiers?.forEach((tier) => {
    const credits = tierCredits(tier);
    if (credits <= 0) return;
    rows.push({
      label: formatOutputPixelTierLabel(tier),
      credits,
      unitLabel: outputUnitLabel,
    });
  });

  if (!pricing.tiers || pricing.tiers.length === 0) {
    const outputCredits = pricingCredits(pricing.outputCredits, pricing.outputCostYuan);
    if (outputCredits != null && outputCredits > 0) {
      rows.push({
        label: i18nService.getLanguage() === 'zh' ? '输出图' : 'Output image',
        credits: outputCredits,
        unitLabel: outputUnitLabel,
      });
    }
  }
  return rows;
};

const formatChineseEstimateScope = (config: ClientEstimateConfig): string => {
  const parts: string[] = [];
  if (config.inputImageCount > 0) parts.push(`${config.inputImageCount} 张输入图`);
  if (config.outputImageCount > 0) parts.push(`${config.outputImageCount} 张输出图`);
  return parts.length > 0 ? `按 ${parts.join('和 ')}估算` : '按默认参数估算';
};

const formatEnglishImageCount = (count: number, label: string): string => {
  return `${count} ${label} image${count === 1 ? '' : 's'}`;
};

const formatEnglishEstimateScope = (config: ClientEstimateConfig): string => {
  const parts: string[] = [];
  if (config.inputImageCount > 0) parts.push(formatEnglishImageCount(config.inputImageCount, 'input'));
  if (config.outputImageCount > 0) parts.push(formatEnglishImageCount(config.outputImageCount, 'output'));
  return parts.length > 0 ? `assumes ${parts.join(' and ')}` : 'assumes default parameters';
};

const getTokenBillingEstimateNotes = (model: MediaModel): string[] => {
  const clientEstimate = getClientEstimateConfig(model);
  if (!clientEstimate) {
    return [i18nService.t('mediaTokenBillingEstimateNote')];
  }

  const creditsUnit = i18nService.t('authCreditsUnit');
  const formula = clientEstimate.usageParts
    .map(part => `${formatCreditAmount(part.tokens)}×${formatCreditAmount(part.creditsPerMillion)}/1M`)
    .join(' + ');

  if (i18nService.getLanguage() === 'zh') {
    const usage = clientEstimate.usageParts
      .map(part => `${formatCreditAmount(part.tokens)} ${part.zhLabel}`)
      .join('、');
    return [
      `预估计算：${formatChineseEstimateScope(clientEstimate)}，约 ${usage}：${formula} ≈ ${formatEstimatedCredits(clientEstimate.credits)} ${creditsUnit}。`,
      '实际扣费按本次输入和输出 token 计算，输入图片数量、尺寸、输出复杂度不同，会与预估存在差异。',
    ];
  }

  const usage = clientEstimate.usageParts
    .map(part => `${formatCreditAmount(part.tokens)} ${part.enLabel}`)
    .join(', ');
  return [
    `Estimate: ${formatEnglishEstimateScope(clientEstimate)}, about ${usage}: ${formula} ≈ ${formatEstimatedCredits(clientEstimate.credits)} ${creditsUnit}.`,
    'Actual billing is calculated from the request input and output tokens. Image count, size, and output complexity can make actual cost differ from the estimate.',
  ];
};

const resolveMediaModelIcon = (model: MediaModel): React.ReactNode => {
  const text = `${model.displayName} ${model.modelId}`;
  const hint = MEDIA_ICON_HINTS.find(({ pattern }) => pattern.test(text));
  return getProviderIcon(hint?.iconKey ?? ProviderName.Custom);
};

interface MediaModelPickerProps {
  draftKey: string;
  disabled?: boolean;
  /** Shows the picker as a row of the prompt's add menu, with the model list as its submenu. */
  menuItem?: PromptMenuItemControl;
}

const MediaModelPicker: React.FC<MediaModelPickerProps> = ({ draftKey, disabled, menuItem }) => {
  const dispatch = useDispatch<AppDispatch>();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = menuItem ? menuItem.open : uncontrolledOpen;
  const onMenuOpenChange = menuItem?.onOpenChange;
  const setIsOpen = useCallback((open: boolean) => {
    if (onMenuOpenChange) onMenuOpenChange(open);
    else setUncontrolledOpen(open);
  }, [onMenuOpenChange]);
  const [activeTab, setActiveTab] = useState<'image' | 'video'>('image');
  const [isLoading, setIsLoading] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [hoveredModel, setHoveredModel] = useState<MediaModel | null>(null);
  const [hoverCardStyle, setHoverCardStyle] = useState<React.CSSProperties>({});
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchRequestIdRef = useRef(0);

  const isLoggedIn = useSelector((state: RootState) => state.auth.isLoggedIn);
  const authUser = useSelector((state: RootState) => state.auth.user);
  const authQuota = useSelector((state: RootState) => state.auth.quota);
  const ownerAccountKey = useSelector((state: RootState) => state.auth.ownerAccountKey);
  const accountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
  const enterpriseContext = useSelector((state: RootState) => state.enterpriseAccount.context);
  const ownerMarksEnterpriseAccount = isEnterpriseAccountOwnerKey(ownerAccountKey);
  const isEnterpriseAccount = ownerMarksEnterpriseAccount
    || enterpriseContext !== null
    || authQuota?.subscriptionStatus === AuthSubscriptionStatus.Enterprise
    || authQuota?.accountMode === EnterpriseAccountMode.Enterprise;
  const enterpriseContextOwnerAccountKey = createAccountOwnerKey({
    user: authUser,
    enterpriseId: enterpriseContext?.enterpriseId,
  });
  const enterpriseQuotaOwnerAccountKey = createAccountOwnerKey({
    user: authUser,
    enterpriseId: authQuota?.enterpriseId,
  });
  const enterpriseAccountSnapshotsMatch = enterpriseMediaAccountSnapshotsMatch({
    isEnterpriseAccount,
    ownerAccountKey,
    contextOwnerAccountKey: enterpriseContextOwnerAccountKey,
    quotaOwnerAccountKey: enterpriseQuotaOwnerAccountKey,
    quotaAccountMode: authQuota?.accountMode,
    quotaEnterpriseId: authQuota?.enterpriseId,
    contextEnterpriseId: enterpriseContext?.enterpriseId,
  });
  const mediaAccess = resolveMediaGenerationAccess({
    isLoggedIn,
    quota: authQuota,
    isEnterpriseAccount,
    enterpriseAccountSnapshotsMatch,
    enterpriseQuotaAvailable: enterpriseContext?.quotaStatus.available,
  });
  const canUseMediaGeneration = mediaAccess.allowed;
  const mediaExposureRef = useRef<string>();
  const reportMedia = useCallback((stage: string, params: Record<string, string | number | boolean | undefined> = {}) => {
    const state = store.getState();
    void reportYdAnalyzer({ action: LogReporterAction.MediaLifecycle, schemaVersion: UsageAnalytics.SchemaVersion,
      ...getDraftAnalytics(state.agent.currentAgentId),
      ...(draftKey !== '__home__' ? getSessionUsageContext(draftKey) : {}),
      stage, entry: 'model_picker', mediaType: activeTab, accessAllowed: mediaAccess.allowed,
      blockedReason: mediaAccess.reason, ...params });
  }, [draftKey, activeTab, mediaAccess.allowed, mediaAccess.reason]);
  useEffect(() => {
    if (!isOpen) { mediaExposureRef.current = undefined; return; }
    const key = activeTab + ':' + mediaAccess.reason + ':' + mediaAccess.allowed;
    if (mediaExposureRef.current === key) return;
    mediaExposureRef.current = key;
    reportMedia(UsageStage.View);
  }, [isOpen, activeTab, mediaAccess.reason, mediaAccess.allowed, reportMedia]);
  const showsModelList = isLoggedIn && canUseMediaGeneration;
  const desiredPanelWidth = showsModelList ? MEDIA_MODEL_LIST_PANEL_WIDTH : MEDIA_PROMPT_PANEL_WIDTH;
  const containerRef = useRef<HTMLDivElement>(null);
  const [panelPlacement, setPanelPlacement] = useState(() => ({
    alignEnd: false,
    width: desiredPanelWidth,
  }));
  const [panelMaxHeight, setPanelMaxHeight] = useState<number>();

  const cachedMediaModels = useSelector((state: RootState) => state.cowork.mediaModels);
  const mediaModelsOwnerAccountKey = useSelector(
    (state: RootState) => state.cowork.mediaModelsOwnerAccountKey,
  );
  const mediaModels = ownerAccountKey === mediaModelsOwnerAccountKey
    ? cachedMediaModels
    : EMPTY_MEDIA_MODELS;
  const mediaModelsRef = useRef(mediaModels);
  mediaModelsRef.current = mediaModels;
  const selection = useSelector((state: RootState) => selectCompanionDraftMedia(state, draftKey));
  const hasPortraitRecommendation = useSelector((state: RootState) =>
    usesCompanionEntryModel(state.cowork.draftKitIds[draftKey] ?? state.kit.activeKitIds)
    && state.kit.marketplaceKits.some(kit => kit.id === CompanionPortrait.KitId && !!kit.preferredImageModelId));

  const fetchModels = useCallback(async () => {
    if (!ownerAccountKey) return;
    const requestOwnerAccountKey = ownerAccountKey;
    const requestGeneration = accountGeneration;
    const requestId = ++fetchRequestIdRef.current;
    const currentMediaModels = mediaModelsRef.current;
    const hasCachedModels = currentMediaModels.image.length > 0
      || currentMediaModels.video.length > 0;
    if (!hasCachedModels) {
      setIsLoading(true);
    }
    try {
      const [imageResult, videoResult] = await Promise.all([
        window.electron.media.getModels('image'),
        window.electron.media.getModels('video'),
      ]);
      if (
        fetchRequestIdRef.current !== requestId
        || !isMediaAccountScopeCurrent(requestOwnerAccountKey, requestGeneration)
      ) return;
      if (!imageResult.success) {
        logMediaModelPickerDiagnostic('warn', 'image models fetch failed', imageResult.error);
      }
      if (!videoResult.success) {
        logMediaModelPickerDiagnostic('warn', 'video models fetch failed', videoResult.error);
      }
      const imageModels = ((imageResult.models || []) as MediaModel[]).map(normalizeMediaModel);
      const videoModels = ((videoResult.models || []) as MediaModel[]).map(normalizeMediaModel);
      dispatch(setMediaModels({
        image: imageModels,
        video: videoModels,
        ownerAccountKey: requestOwnerAccountKey,
      }));
    } catch (err) {
      logMediaModelPickerDiagnostic('warn', 'failed to fetch models', err);
    } finally {
      if (
        fetchRequestIdRef.current === requestId
        && isMediaAccountScopeCurrent(requestOwnerAccountKey, requestGeneration)
      ) {
        setIsLoading(false);
      }
    }
  }, [
    accountGeneration,
    dispatch,
    ownerAccountKey,
  ]);

  useEffect(() => {
    fetchRequestIdRef.current += 1;
    setIsLoading(false);
  }, [accountGeneration, ownerAccountKey]);

  useEffect(() => {
    if (isOpen && canUseMediaGeneration) {
      fetchModels();
    }
  }, [isOpen, canUseMediaGeneration, fetchModels]);

  // In the add menu, the prompt's badges name the chosen models; a remembered
  // image and video pair needs the model list for the second name.
  const inMenu = !!menuItem;
  const needsModelNames = inMenu
    && selection?.mode === 'auto'
    && mediaModels.image.length === 0
    && mediaModels.video.length === 0;
  useEffect(() => {
    if ((needsModelNames || (hasPortraitRecommendation && !mediaModels.image.length)) && canUseMediaGeneration) void fetchModels();
  }, [canUseMediaGeneration, fetchModels, hasPortraitRecommendation, mediaModels.image.length, needsModelNames]);

  useLayoutEffect(() => {
    // A submenu's side is set by the add menu.
    if (!isOpen || inMenu) return;
    // The panel grows rightward from the trigger; flip it (or cap its width)
    // when a clipping ancestor such as a narrow chat pane cannot fit it.
    const updatePlacement = () => {
      const container = containerRef.current;
      if (!container) return;
      const placement = resolvePopoverPlacement(container, {
        preferredAlign: 'left',
        estimatedHeight: MEDIA_PANEL_ESTIMATED_HEIGHT,
        desiredWidth: desiredPanelWidth,
      });
      const next = {
        alignEnd: placement.alignSide === 'right',
        width: placement.maxWidth ?? desiredPanelWidth,
      };
      setPanelPlacement(current => (
        current.alignEnd === next.alignEnd && current.width === next.width ? current : next
      ));
    };
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    return () => window.removeEventListener('resize', updatePlacement);
  }, [inMenu, isOpen, desiredPanelWidth]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    // Both the toolbar panel and the add-menu submenu grow upward from a fixed
    // bottom edge; keep their tab bar inside the clipping ancestor above.
    const updateMaxHeight = (event?: Event) => {
      const dropdown = dropdownRef.current;
      if (!dropdown) return;
      // Scrolling the model list itself does not move the panel.
      if (event?.target instanceof Node && dropdown.contains(event.target)) return;
      const { vertical } = resolvePopoverClipBounds(dropdown);
      const next = resolveMediaPanelMaxHeight(dropdown.getBoundingClientRect().bottom, vertical.top);
      setPanelMaxHeight(current => (current === next ? current : next));
    };
    updateMaxHeight();
    window.addEventListener('resize', updateMaxHeight);
    window.addEventListener('scroll', updateMaxHeight, true);
    return () => {
      window.removeEventListener('resize', updateMaxHeight);
      window.removeEventListener('scroll', updateMaxHeight, true);
    };
  }, [isOpen]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node) &&
          buttonRef.current && !buttonRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen, setIsOpen]);

  const [preferenceError, setPreferenceError] = useState(false);

  const applyPreference = async (mode: 'image' | 'video', preference: MediaPreference) => {
    if (!ownerAccountKey) return;
    const saved = await setMediaPreference(dispatch, { draftKey, ownerAccountKey, accountGeneration }, mode, preference);
    if (isMediaAccountScopeCurrent(ownerAccountKey, accountGeneration)) setPreferenceError(!saved);
  };

  // The rows act as one radio group, so picking the checked row again is a no-op.
  const handlePreferenceMode = (mode: typeof MediaPreferenceMode.Off | typeof MediaPreferenceMode.Inherit) => {
    if (resolveMediaTypeChoice(selection, activeTab).preference === mode) return;
    void applyPreference(activeTab, { mode });
  };

  const handleSelect = (mode: 'image' | 'video', model: MediaModel) => {
    const choice = resolveMediaTypeChoice(selection, mode);
    if (choice.preference === MediaPreferenceMode.Selected && choice.modelId === model.modelId) return;
    reportMedia(UsageStage.Select, { mediaType: mode, modelId: catalogAnalyticsId(model.modelId) });
    void applyPreference(mode, { mode: MediaPreferenceMode.Selected, modelId: model.modelId, modelName: model.displayName });
  };

  const handleLogin = async () => {
    reportMedia(UsageStage.Login);
    setIsOpen(false);
    await authService.login();
  };

  const handleSubscribe = async () => {
    reportMedia(UsageStage.Subscribe);
    setIsOpen(false);
    const { getPortalPricingUrl } = await import('../../services/endpoints');
    await window.electron.shell.openExternal(getPortalPricingUrl());
  };

  const handleEnterpriseRefresh = async () => {
    await authService.refreshQuota();
  };

  const handleModelHover = (model: MediaModel, event: React.MouseEvent<HTMLButtonElement>) => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    const itemRect = event.currentTarget.getBoundingClientRect();
    hoverTimerRef.current = setTimeout(() => {
      const desc = normalizeModelDescription(model.description || model.capabilities || model.pricingDescription);
      const hasPricingDetails = Boolean(getModelPriceLabel(model)) || getTokenPricingRows(model).length > 0;
      if (!desc && !hasPricingDetails) {
        setHoveredModel(null);
        return;
      }
      const dropdownEl = dropdownRef.current;
      if (!dropdownEl) return;
      const dropdownRect = dropdownEl.getBoundingClientRect();
      const spaceRight = window.innerWidth - dropdownRect.right;
      const cardWidth = 280;
      const style: React.CSSProperties = {
        position: 'fixed',
        zIndex: 10001,
      };
      const cardHeight = 300;
      if (itemRect.top + cardHeight > window.innerHeight) {
        style.bottom = 8;
      } else {
        style.top = itemRect.top;
      }
      if (spaceRight >= cardWidth + 8) {
        style.left = dropdownRect.right + 8;
      } else {
        style.right = window.innerWidth - dropdownRect.left + 8;
      }
      setHoverCardStyle(style);
      setHoveredModel(model);
    }, 200);
  };

  const handleModelHoverEnd = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoveredModel(null);
  };

  useEffect(() => {
    if (!isOpen) setHoveredModel(null);
  }, [isOpen]);

  useEffect(() => {
    return () => {
      fetchRequestIdRef.current += 1;
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const renderHoverCard = () => {
    if (!hoveredModel) return null;
    const desc = normalizeModelDescription(hoveredModel.description || hoveredModel.capabilities || hoveredModel.pricingDescription);
    const unitLabel = hoveredModel.unitLabel || (hoveredModel.mediaType === 'image' ? '张' : '个');
    const pricing = getPricingConfig(hoveredModel);
    const discountLabel = getModelDiscountLabel(hoveredModel);
    const tiers = pricing?.tiers;
    const billingUnit = pricing?.billingUnit;
    const tokenPricingRows = getTokenPricingRows(hoveredModel);
    const imageIoPricingRows = getImageIoPricingRows(hoveredModel);
    const tokenBillingEstimateNotes = getTokenBillingEstimateNotes(hoveredModel);

    const formatTierLabel = (tier: MediaPricingTierConfig) => {
      if (tier.label) return tier.label;
      if (tier.outputPixelsMin != null || tier.outputPixelsMax != null) return formatOutputPixelTierLabel(tier);
      const parts: string[] = [];
      if (tier.resolution) parts.push(tier.resolution);
      if (tier.duration) parts.push(`${tier.duration}秒`);
      if (tier.audio) parts.push('有声音');
      if (tier.hasVideoInput === true) parts.push('含视频输入');
      if (tier.hasVideoInput === false) parts.push('不含视频输入');
      return parts.join(' ') || '-';
    };

    const tierUnitSuffix = billingUnit === 'per_second' ? '秒'
      : billingUnit === 'per_video' ? '个'
      : billingUnit === 'per_token' ? '百万tokens'
      : unitLabel;

    const hasVideoInputTiers = tiers && tiers.some(t => t.hasVideoInput !== undefined);
    const tierRows = (() => {
      if (!tiers || tiers.length <= 1) return null;
      if (!hasVideoInputTiers) return null;
      const resolutions = [...new Set(tiers.map(t => t.resolution).filter(Boolean))] as string[];
      return resolutions.map(res => {
        const withVideo = tiers.find(t => t.resolution === res && t.hasVideoInput === true);
        const withoutVideo = tiers.find(t => t.resolution === res && t.hasVideoInput === false);
        return { resolution: res, withVideo, withoutVideo };
      });
    })();

    const card = (
      <div style={hoverCardStyle} className="w-[280px] rounded-xl border border-border bg-surface shadow-popover p-3 pointer-events-none">
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-foreground leading-5">
          <span className="min-w-0 truncate">{hoveredModel.displayName}</span>
          {discountLabel && (
            <span className="shrink-0 rounded bg-red-500/10 px-1 py-0.5 text-[9px] font-medium leading-3 text-red-500">
              {discountLabel}
            </span>
          )}
        </div>
        {desc && (
          <div className="mt-1 whitespace-pre-line text-[11px] text-secondary leading-4">
            {desc}
          </div>
        )}
        {imageIoPricingRows.length > 0 ? (
          <>
            <table className="mt-2 w-full text-[10px] text-secondary border-collapse">
              <thead>
                <tr className="border-b border-border/50">
                  <th className="text-left font-medium py-0.5 pr-2">{i18nService.t('mediaTierSpecLabel')}</th>
                  <th className="text-right font-medium py-0.5">{i18nService.t('authCreditsUnit')}</th>
                </tr>
              </thead>
              <tbody>
                {imageIoPricingRows.map((row) => (
                  <tr key={`${row.label}-${row.unitLabel}`}>
                    <td className="py-0.5 pr-2">{row.label}</td>
                    <td className="text-right py-0.5">
                      {formatCreditAmount(row.credits)}/{row.unitLabel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-1.5 text-[9px] leading-3 text-tertiary">
              {i18nService.getLanguage() === 'zh'
                ? '输出图按实际返回的图片尺寸分层计费。'
                : 'Output image billing is tiered by the actual returned image size.'}
            </div>
          </>
        ) : tokenPricingRows.length > 0 ? (
          <>
            <table className="mt-2 w-full text-[10px] text-secondary border-collapse">
              <thead>
                <tr className="border-b border-border/50">
                  <th className="text-left font-medium py-0.5 pr-2">{i18nService.t('mediaTierSpecLabel')}</th>
                  <th className="text-right font-medium py-0.5">
                    {i18nService.t('authCreditsUnit')}/{i18nService.t('mediaMillionTokensUnit')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {tokenPricingRows.map((row) => (
                  <tr key={row.label}>
                    <td className="py-0.5 pr-2">{row.label}</td>
                    <td className="text-right py-0.5">{formatCreditAmount(row.creditsPerMillion)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-1.5 space-y-1 text-[9px] leading-3 text-tertiary">
              {tokenBillingEstimateNotes.map((note, index) => (
                <div key={index}>{note}</div>
              ))}
            </div>
          </>
        ) : tiers && tiers.length > 1 ? (
          tierRows ? (
            <table className="mt-2 w-full text-[10px] text-secondary border-collapse">
              <thead>
                <tr className="border-b border-border/50">
                  <th className="text-left font-medium py-0.5 pr-1"></th>
                  <th className="text-right font-medium py-0.5 px-1">含视频输入</th>
                  <th className="text-right font-medium py-0.5">不含视频输入</th>
                </tr>
              </thead>
              <tbody>
                {tierRows.map((row) => (
                  <tr key={row.resolution}>
                    <td className="py-0.5 pr-1">{row.resolution}</td>
                    <td className="text-right py-0.5 px-1">{row.withVideo ? tierCredits(row.withVideo) : '-'}</td>
                    <td className="text-right py-0.5">{row.withoutVideo ? tierCredits(row.withoutVideo) : '-'}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-border/50">
                  <td colSpan={3} className="text-right pt-0.5 text-[9px] text-tertiary">
                    {i18nService.t('authCreditsUnit')}/{tierUnitSuffix}
                  </td>
                </tr>
              </tfoot>
            </table>
          ) : (
            <table className="mt-2 w-full text-[10px] text-secondary border-collapse">
              <thead>
                <tr className="border-b border-border/50">
                  <th className="text-left font-medium py-0.5 pr-2">{i18nService.t('mediaTierSpecLabel')}</th>
                  <th className="text-right font-medium py-0.5">{i18nService.t('authCreditsUnit')}/{tierUnitSuffix}</th>
                </tr>
              </thead>
              <tbody>
                {tiers.map((tier, i) => (
                  <tr key={i}>
                    <td className="py-0.5 pr-2">{formatTierLabel(tier)}</td>
                    <td className="text-right py-0.5">{tierCredits(tier)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : hoveredModel.unitCredits != null && hoveredModel.unitCredits > 0 ? (
          <div className="mt-2 text-[11px] text-secondary">
            ({i18nService.t('modelCostMultiplierLabel')} {hoveredModel.unitCredits} {i18nService.t('authCreditsUnit')}/{unitLabel})
          </div>
        ) : null}
      </div>
    );
    return createPortal(card, document.body);
  };

  const currentModels = activeTab === 'image' ? mediaModels.image : mediaModels.video;
  const modelListMinHeight = resolveMediaModelListMinHeight(
    { image: mediaModels.image.length, video: mediaModels.video.length },
    isLoading,
  );
  const activeChoice = resolveMediaTypeChoice(selection, activeTab);
  const activeDefaultModelName = activeChoice.defaultModelName
    ? currentModels.find(model => model.modelId === activeChoice.modelId)?.displayName ?? activeChoice.defaultModelName
    : undefined;

  // Same footprint as a model row, so the check column lines up across every choice.
  const renderChoiceRow = ({ icon, label, trailing, isSelected, onClick }: {
    icon: React.ReactNode;
    label: string;
    trailing?: string;
    isSelected: boolean;
    onClick: () => void;
  }) => (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors ${
        isSelected ? 'bg-surface-raised' : 'hover:bg-surface-raised'
      }`}
    >
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center [&_svg]:h-[18px] [&_svg]:w-[18px] ${
        isSelected ? 'text-foreground' : 'text-secondary'
      }`}>
        {icon}
      </span>
      <span className={`shrink-0 text-[13px] leading-5 ${isSelected ? 'font-medium' : 'font-normal'}`}>
        {label}
      </span>
      <span className="min-w-0 flex-1 truncate text-right text-[11px] leading-4 text-secondary">
        {trailing}
      </span>
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
        {isSelected && <CheckIcon className="h-4 w-4 text-primary" strokeWidth={2.5} />}
      </span>
    </button>
  );

  const triggerIcon = (
    <MagicIcon className="h-5 w-5" />
  );

  const renderPromptPanel = (title: string, desc: string, btnLabel: string, onBtn: () => void, secondaryLabel?: string, onSecondary?: () => void) => (
    <div className="px-4 py-5">
      <div className="flex justify-center mb-3">
        <Lottie
          animationData={mediaGenAnimation}
          loop={false}
          autoplay={true}
          style={{ width: 80, height: 80 }}
          // Replays when the panel switches prompts, not on every re-render.
          key={title}
        />
      </div>
      <div className="text-[13px] font-medium text-foreground text-center">{title}</div>
      <div className="text-[12px] text-secondary mt-1 text-center">{desc}</div>
      <button
        type="button"
        onClick={onBtn}
        className="mt-3 w-full rounded-lg bg-action px-3 py-1.5 text-[12px] font-medium text-action-foreground hover:bg-action-hover transition-colors"
      >
        {btnLabel}
      </button>
      {secondaryLabel && onSecondary && (
        <div
          onClick={onSecondary}
          className="mt-2 text-center text-[12px] text-secondary hover:text-foreground cursor-pointer transition-colors"
        >
          {secondaryLabel}
        </div>
      )}
    </div>
  );

  const renderDropdownContent = () => {
    if (!isLoggedIn) {
      return renderPromptPanel(
        i18nService.t('mediaLoginTitle'),
        i18nService.t('mediaLoginDesc'),
        i18nService.t('mediaLoginBtn'),
        handleLogin,
        i18nService.t('mediaLearnMore'),
        handleSubscribe,
      );
    }

    if (
      mediaAccess.reason === MediaGenerationAccessReason.EnterpriseQuotaUnavailable
      && enterpriseContext?.quotaStatus.reason
    ) {
      return (
        <div className="px-2 pb-2">
          <EnterpriseQuotaPrompt
            reason={enterpriseContext.quotaStatus.reason}
            surface="home"
          />
        </div>
      );
    }

    if (isEnterpriseAccount && !canUseMediaGeneration) {
      return renderPromptPanel(
        i18nService.t('enterpriseMediaUnavailableTitle'),
        i18nService.t('enterpriseMediaUnavailableDesc'),
        i18nService.t('enterpriseMediaRetry'),
        () => { void handleEnterpriseRefresh(); },
      );
    }

    if (!canUseMediaGeneration) {
      return renderPromptPanel(
        i18nService.t('mediaSubscribeTitle'),
        i18nService.t('mediaSubscribeDesc'),
        i18nService.t('mediaSubscribeBtn'),
        handleSubscribe,
      );
    }

  const handleTabSwitch = (tab: 'image' | 'video') => {
    setActiveTab(tab);
  };

    return (
      <>
        {/* Tabs */}
        <div className="shrink-0 border-b border-border/60 p-2">
          <div className="flex rounded-lg bg-surface-raised p-0.5" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'image'}
              onClick={() => handleTabSwitch('image')}
              className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-center text-[12px] font-medium leading-4 transition-colors ${
                activeTab === 'image'
                  ? 'bg-surface text-foreground shadow-sm'
                  : 'text-secondary hover:text-foreground'
              }`}
            >
              <span className="truncate">{i18nService.t('mediaImage')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'video'}
              onClick={() => handleTabSwitch('video')}
              className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-center text-[12px] font-medium leading-4 transition-colors ${
                activeTab === 'video'
                  ? 'bg-surface text-foreground shadow-sm'
                  : 'text-secondary hover:text-foreground'
              }`}
            >
              <span className="truncate">{i18nService.t('mediaVideo')}</span>
            </button>
          </div>
        </div>

        {preferenceError && <div role="alert" className="shrink-0 px-3 pt-2 text-xs text-red-500">
          {i18nService.t('mediaPreferencesUnavailable')}
        </div>}
        {/* System default leads the choices; "no generation" closes them, outside the scrolling list. */}
        <div className="shrink-0 px-1.5 pb-1 pt-1.5">
          {renderChoiceRow({
            icon: <SparklesIcon />,
            label: i18nService.t('mediaSystemDefault'),
            isSelected: activeChoice.preference === MediaPreferenceMode.Inherit,
            onClick: () => handlePreferenceMode(MediaPreferenceMode.Inherit),
            trailing: activeDefaultModelName,
          })}
        </div>
        <div className="mx-3 shrink-0 border-t border-border/60" />
        {/* Model List: max-h-80 fits eight rows, so a typical list needs no scrollbar.
            When the room above the panel is shorter, only this list shrinks and scrolls. */}
        <div
          className="flex max-h-80 flex-col overflow-y-auto px-1.5 py-1"
          style={{ height: modelListMinHeight, minHeight: resolveMediaModelListFloorHeight(modelListMinHeight) }}
        >
          {isLoading ? (
            <div className="my-auto px-2 py-3 text-center text-xs text-secondary">
              {i18nService.t('mediaLoadingModels')}
            </div>
          ) : currentModels.length === 0 ? (
            <div className="my-auto px-2 py-3 text-center text-xs text-secondary">
              {i18nService.t('mediaNoModels')}
            </div>
          ) : (
            currentModels.map((model) => {
              // The system default is checked on its own row, not on the model it resolves to.
              const isSelected = activeChoice.preference === MediaPreferenceMode.Selected
                && activeChoice.modelId === model.modelId;
              const priceLabel = activeTab === 'image' ? getModelPriceLabel(model) : null;
              const discountLabel = activeTab === 'image' ? getModelDiscountLabel(model) : null;
              // Name and discount tag take the remaining width; the price sits in
              // a right-aligned column next to a fixed check slot.
              return (
                <button
                  key={model.modelId}
                  type="button"
                  onClick={() => handleSelect(activeTab, model)}
                  onMouseEnter={(e) => handleModelHover(model, e)}
                  onMouseLeave={handleModelHoverEnd}
                  className={`flex w-full shrink-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors ${
                    isSelected ? 'bg-surface-raised' : 'hover:bg-surface-raised'
                  }`}
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center [&_svg]:h-[18px] [&_svg]:w-[18px]">
                    {resolveMediaModelIcon(model)}
                  </span>
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className={`min-w-0 truncate text-[13px] leading-5 ${isSelected ? 'font-medium' : 'font-normal'}`}>
                      {model.displayName}
                    </span>
                    {discountLabel && (
                      <span className="shrink-0 rounded bg-red-500/10 px-1 py-0.5 text-[10px] font-medium leading-3 text-red-500">
                        {discountLabel}
                      </span>
                    )}
                  </span>
                  {priceLabel && (
                    <span className="shrink-0 whitespace-nowrap text-[11px] leading-4 text-secondary tabular-nums">
                      {priceLabel}
                    </span>
                  )}
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                    {isSelected && <CheckIcon className="h-4 w-4 text-primary" strokeWidth={2.5} />}
                  </span>
                </button>
              );
            })
          )}
        </div>
        <div className="mx-3 shrink-0 border-t border-border/60" />
        <div className="shrink-0 px-1.5 pb-1.5 pt-1">
          {renderChoiceRow({
            icon: <NoSymbolIcon />,
            label: i18nService.t(activeTab === 'image' ? 'mediaDisableImage' : 'mediaDisableVideo'),
            isSelected: activeChoice.preference === MediaPreferenceMode.Off,
            onClick: () => handlePreferenceMode(MediaPreferenceMode.Off),
          })}
        </div>
      </>
    );
  };

  if (menuItem) {
    const openSubmenu = () => { if (!disabled) setIsOpen(true); };
    const isCustomized = hasNonDefaultMediaPreference(selection);
    // No positioned wrapper: the model list hangs off the add menu itself.
    return (
      <>
        <button
          ref={buttonRef}
          type="button"
          disabled={disabled}
          onClick={openSubmenu}
          onMouseEnter={openSubmenu}
          onFocus={openSubmenu}
          className={`${PROMPT_MENU_ROW_CLASS} ${isOpen ? 'bg-surface-raised' : 'hover:bg-surface-raised'}`}
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={isOpen}
        >
          <MagicIcon className="h-5 w-5 shrink-0 text-secondary" />
          <span className="min-w-0 flex-1 truncate">{i18nService.t('mediaGenerationMenuItem')}</span>
          {isCustomized && (
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
              aria-hidden="true"
            />
          )}
          <ChevronRightIcon className="h-4 w-4 shrink-0 text-secondary" />
        </button>
        {isOpen && (
          <div
            ref={dropdownRef}
            style={{ width: desiredPanelWidth, maxHeight: panelMaxHeight }}
            className={`${PROMPT_SUBMENU_POSITION_CLASS[menuItem.side]} z-[60] flex max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-popover`}
            role="menu"
          >
            {renderDropdownContent()}
          </div>
        )}
        {renderHoverCard()}
      </>
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen(!isOpen)}
        className={`flex h-[34px] w-[34px] items-center justify-center rounded-lg transition-colors ${
          isOpen
            ? 'bg-surface-raised text-foreground'
            : selection && selection.mode !== 'none'
              ? 'text-foreground hover:bg-surface-raised'
              : 'text-secondary hover:bg-surface-raised hover:text-foreground/80'
        } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        title={i18nService.t('mediaGenerationMenuItem')}
        aria-label={i18nService.t('mediaGenerationMenuItem')}
        aria-haspopup="menu"
        aria-expanded={isOpen}
      >
        {triggerIcon}
      </button>

      {isOpen && (
        <div
          ref={dropdownRef}
          style={{ width: panelPlacement.width, maxHeight: panelMaxHeight }}
          className={`absolute bottom-full ${panelPlacement.alignEnd ? 'right-0 origin-bottom-right' : 'left-0 origin-bottom-left'} z-50 mb-2 flex animate-scale-in flex-col rounded-xl border border-border bg-surface shadow-popover overflow-hidden`}
        >
          {renderDropdownContent()}
        </div>
      )}
      {renderHoverCard()}
    </div>
  );
};

export default MediaModelPicker;
