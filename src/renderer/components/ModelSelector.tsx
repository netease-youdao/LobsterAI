import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  Cog6ToothIcon,
  GiftIcon,
  LockClosedIcon,
  PuzzlePieceIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import {
  getModelThinkingLevels,
  ModelRuntimeProfile,
  type ModelThinkingConfig,
  type ModelThinkingLevel as ModelThinkingLevelType,
  ProviderName,
  supportsLobsterAIRequestOptionsV1,
} from '@shared/providers';
import React from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { ModelPresetId } from '../../shared/modelPresets/constants';
import { getProviderIcon, hasProviderIcon, ProviderIconId } from '../providers/uiRegistry';
import { AppDeepLinkEvent, type AppDeepLinkTarget } from '../services/appDeepLink';
import { authService } from '../services/auth';
import { dshHostService, mapDshPluginModelsToStoreModels } from '../services/dshHost';
import { getPortalPricingUrl } from '../services/endpoints';
import { i18nService, type LanguageType } from '../services/i18n';
import { modelPresetName } from '../services/modelPresets';
import {
  readRememberedModelThinkingLevel,
  rememberModelThinkingLevel,
} from '../services/modelThinkingLevelMemory';
import { RootState } from '../store';
import type { Model, ModelCustomTag } from '../store/slices/modelSlice';
import { getModelIdentityKey, isSameModelIdentity, ServerModelLoadStatus, setDshPluginModels, setSelectedModel } from '../store/slices/modelSlice';
import { AccountConnectionNotice } from './AccountConnectionNotice';
import { getAccountConnectionState, getModelConnectionState } from './accountConnectionState';
import Modal from './common/Modal';
import { POPOVER_BOUNDARY_SELECTOR, resolvePopoverPlacement } from './cowork/popoverPlacement';
import BalancedModelIcon from './icons/BalancedModelIcon';
import BusyModelIcon from './icons/BusyModelIcon';
import { CustomProviderIcon } from './icons/providers';
import UltimateModelIcon from './icons/UltimateModelIcon';
import VipDiamondLineIcon from './icons/VipDiamondLineIcon';
import ModelAccessPromptPopover from './modelSelector/ModelAccessPromptPopover';
import ModelContextWindowControl from './modelSelector/ModelContextWindowControl';
import {
  estimateGroupedModelListHeight,
  formatModelProviderLabel,
  getCustomProviderAccentClassName,
  groupModelsByProvider,
  type ModelProviderSection,
  resolveCustomModelProviderLabel,
} from './modelSelector/modelProviderGrouping';
import ModelThinkingMenu, {
  getModelThinkingLevelLabel,
} from './modelSelector/ModelThinkingMenu';
import { useModelPurchaseOffer } from './modelSelector/useModelPurchaseOffer';
import PurchaseOfferCountdown from './PurchaseOfferCountdown';
import { formatCompactTokenCount } from './settings/modelProviderUtils';
import { SettingsTabId } from './settings/settingsTabs';
import Tooltip, { TooltipPosition } from './ui/Tooltip';

interface ModelSelectorProps {
  openMenuRef?: React.Ref<() => boolean>;
  contextWindowSessionId?: string;
  allowContextWindowSelection?: boolean;
  contextWindowDisabled?: boolean;
  allowPresets?: boolean;
  dropdownDirection?: 'up' | 'down' | 'auto';
  /**
   * Controlled mode: the currently selected Model (or `null` for "default").
   * When provided, the component does NOT read/write Redux global state.
   */
  value?: Model | null;
  /** Controlled mode callback. `null` means the user picked "default". */
  onChange?: (model: Model | null, meta: ModelSelectorChangeMeta) => void;
  /** Reuse the host composer's login flow when a plan model requires sign-in. */
  onLoginRequired?: () => void;
  /** Show a "default" option at the top of the dropdown (controlled mode only). */
  defaultLabel?: string;
  /** Disable interaction while the selected model is being persisted. */
  disabled?: boolean;
  /** Use a denser trigger for compact toolbars. */
  compact?: boolean;
  /** Show just the provider avatar, with the full model name in its tooltip. */
  iconOnly?: boolean;
  /** Keep access prompts beside the selector in transparent companion windows. */
  anchorAccessPrompt?: boolean;
  /** Render the dropdown outside the local stacking context. */
  portal?: boolean;
  /** Align the dropdown's trailing edge with the trigger's trailing edge. */
  alignDropdownToTriggerEnd?: boolean;
  /** Override the trigger's max width while keeping the default selector behavior. */
  triggerMaxWidthClassName?: string;
  /** Keep the custom-model badge to its short label when the trigger is tightly capped. */
  hideCustomProviderName?: boolean;
  /** Persisted thinking level for the selected model. Omit to hide the thinking control. */
  thinkingLevel?: ModelThinkingLevelType | null;
}

const DROPDOWN_MAX_HEIGHT = 380; // list max-h-72 plus the tab area and current-model footer
// Compact rows reserve separate columns for names, tags, multipliers and status.
// Long names truncate consistently instead of pushing the other columns around.
const DROPDOWN_WIDTH = 360;
const MODEL_ITEM_HEIGHT = 36; // py-2 row with a 20px line
const GROUPED_MODEL_ITEM_HEIGHT = 34; // py-1.5 row (32px) + 2px sibling gap
const PROVIDER_HEADER_HEIGHT = 42; // tinted sticky provider header bar + vertical rhythm
const LIST_VERTICAL_PADDING = 8; // scroll container py-1
const LIST_MAX_HEIGHT = 288; // default cap for the scrollable model list (18rem)
const LIST_MIN_HEIGHT = MODEL_ITEM_HEIGHT * 3 + LIST_VERTICAL_PADDING; // never collapse below three rows
const DROPDOWN_VIEWPORT_MARGIN = 8;
const DROPDOWN_TRIGGER_GAP = 4; // matches mt-1/mb-1 and the +4 offset in portal mode
const DROPDOWN_TABS_BLOCK_HEIGHT = 49; // group tabs block: p-2 + p-0.5 + py-1.5 + leading-4 + border-b
const DROPDOWN_FOOTER_HEIGHT = 33; // current-model footer: py-2 + leading-4 + border-t
const DROPDOWN_BORDER_HEIGHT = 2;
const HOVER_CARD_WIDTH = 236;
const HOVER_CARD_VIEWPORT_MARGIN = 8;
const HOVER_CLOSE_DELAY = 180;
const THINKING_MENU_WIDTH = 210;
const CONTEXT_WINDOW_MENU_WIDTH = HOVER_CARD_WIDTH;
// Cascaded popovers sit flush against their anchor: no gap that makes the stack
// look disconnected, and no overlap that makes the panels look stacked.
const CASCADE_OVERLAP = 0;
const MODEL_ICON_CLASS_NAME = 'h-[18px] w-[18px]';
const PROVIDER_HEADER_ICON_CLASS_NAME = 'h-4 w-4';
const HOVER_CARD_PROVIDER_ICON_CLASS_NAME = 'h-3.5 w-3.5';
export const CascadeSide = {
  Left: 'left',
  Right: 'right',
} as const;
export type CascadeSide = typeof CascadeSide[keyof typeof CascadeSide];
export const ModelSelectorGroup = {
  Server: 'server',
  User: 'user',
  DshPlugin: 'dsh-plugin',
} as const;
type ModelSelectorGroup = typeof ModelSelectorGroup[keyof typeof ModelSelectorGroup];

const DSH_PLUGIN_MODELS_LAZY_REFRESH_TTL_MS = 10_000;
let lastDshPluginModelsLazyRefreshAt = 0;

export interface ModelSelectorSections {
  primaryModels: Model[];
  moreModels: Model[];
}

export const partitionModelSelectorModels = (models: Model[]): ModelSelectorSections => ({
  primaryModels: models.filter(model => model.moreModel !== true),
  moreModels: models.filter(model => model.moreModel === true),
});

export const countVisibleModelSelectorRows = (
  models: Model[],
  moreModelsExpanded: boolean,
): number => {
  const sections = partitionModelSelectorModels(models);
  return sections.primaryModels.length
    + (sections.moreModels.length > 0 ? 1 : 0)
    + (moreModelsExpanded ? sections.moreModels.length : 0);
};

export const shouldRenderSelectedModelUnavailableFallback = (
  availableModelCount: number,
  selectedModel: Model | null | undefined,
  isLoggedIn: boolean,
): selectedModel is Model & { isServerModel: true } => (
  isLoggedIn
  && availableModelCount === 0
  && selectedModel?.isServerModel === true
);

/**
 * Logged out with nothing to list (public catalog still loading or failed):
 * point at login, which unlocks the plan models, not at custom model setup.
 */
export const shouldRenderPlanModelLoginPrompt = (
  availableModelCount: number,
  isLoggedIn: boolean,
): boolean => !isLoggedIn && availableModelCount === 0;

export interface ModelSelectorChangeMeta {
  group: ModelSelectorGroup;
  thinkingLevel?: ModelThinkingLevelType;
  /** Editing the selected model's thinking level must preserve its session window. */
  thinkingOnly?: boolean;
}

export const ModelAccessPromptKind = {
  AgenticNotReady: 'agentic_not_ready',
  Busy: 'busy',
  Login: 'login',
  Subscribe: 'subscribe',
  SubscriptionPriority: 'subscription_priority',
} as const;
export type ModelAccessPromptKind = typeof ModelAccessPromptKind[keyof typeof ModelAccessPromptKind];

interface ModelAccessPromptModalProps {
  promptKind: ModelAccessPromptKind;
  onClose: () => void;
  titleKey?: string;
  descriptionKey?: string;
  primaryButtonKey?: string;
  showLearnMore?: boolean;
  anchorRef?: React.RefObject<HTMLElement>;
  onChooseModel?: () => void;
}

export const ModelAccessPromptModal: React.FC<ModelAccessPromptModalProps> = ({
  promptKind,
  onClose,
  titleKey,
  descriptionKey,
  primaryButtonKey,
  showLearnMore = true,
  anchorRef,
  onChooseModel,
}) => {
  const busyPrompt = promptKind === ModelAccessPromptKind.Busy;
  const agenticNotReadyPrompt = promptKind === ModelAccessPromptKind.AgenticNotReady;
  const loginPrompt = promptKind === ModelAccessPromptKind.Login;
  const purchaseOffer = useModelPurchaseOffer(promptKind === ModelAccessPromptKind.Subscribe, onClose);
  const resolvedTitleKey = titleKey ?? (
    busyPrompt ? 'modelBusyBadge' : agenticNotReadyPrompt
      ? 'modelSelectorAgenticNotReadyTitle'
      : loginPrompt ? 'modelSelectorLoginTitle' : 'modelSelectorSubscribeTitle'
  );
  const resolvedDescriptionKey = descriptionKey ?? (
    busyPrompt ? 'modelBusyHint' : agenticNotReadyPrompt
      ? 'serverModelAgenticNotReady'
      : loginPrompt ? 'modelSelectorLoginDesc'
        : promptKind === ModelAccessPromptKind.SubscriptionPriority ? 'modelSubscriptionPriorityHint' : 'modelSelectorSubscribeDesc'
  );
  const resolvedPrimaryButtonKey = primaryButtonKey ?? (
    busyPrompt ? 'close' : agenticNotReadyPrompt
      ? 'modelSelectorAgenticNotReadyBtn'
      : loginPrompt ? 'modelSelectorLoginBtn' : 'modelSelectorSubscribeBtn'
  );

  const openSubscriptionPage = async () => {
    const pricingUrl = promptKind === ModelAccessPromptKind.SubscriptionPriority
      ? getPortalPricingUrl(undefined, { tab: 'subscription' }) : purchaseOffer.getPricingUrl();
    if (!pricingUrl) return;
    onClose();
    await window.electron.shell.openExternal(pricingUrl);
  };

  const handlePrimary = async () => {
    if (promptKind === ModelAccessPromptKind.Login) {
      onClose();
      await authService.login();
      return;
    }
    if (busyPrompt || promptKind === ModelAccessPromptKind.AgenticNotReady) {
      onClose();
      return;
    }
    await openSubscriptionPage();
  };

  if (anchorRef) {
    const subscriptionPriority = promptKind === ModelAccessPromptKind.SubscriptionPriority;
    const purchase = subscriptionPriority || promptKind === ModelAccessPromptKind.Subscribe;
    return (
      <ModelAccessPromptPopover
        anchorRef={anchorRef}
        title={i18nService.t(subscriptionPriority ? 'modelSelectorSubscriptionRequiredTitle' : resolvedTitleKey)}
        description={purchaseOffer.description ?? i18nService.t(subscriptionPriority ? 'modelSelectorSubscriptionRequiredDesc' : resolvedDescriptionKey)}
        primaryLabel={i18nService.t(subscriptionPriority ? 'modelSelectorViewSubscription' : resolvedPrimaryButtonKey)}
        purchase={purchase}
        pending={purchaseOffer.isRefreshing}
        onPrimary={() => { void handlePrimary(); }}
        onClose={onClose}
        onChooseModel={onChooseModel}
      >
        {purchaseOffer.offer?.expiresAtEpochMs != null && (
          <div className="mt-3"><PurchaseOfferCountdown offer={purchaseOffer.offer} /></div>
        )}
      </ModelAccessPromptPopover>
    );
  }

  return (
    <Modal
      onClose={onClose}
      overlayClassName="fixed inset-0 z-[10050] flex items-center justify-center modal-backdrop px-4"
      className="modal-content w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-base font-semibold leading-6 text-foreground">
            {i18nService.t(resolvedTitleKey)}
          </div>
          <div className="mt-1.5 text-sm leading-5 text-secondary">
            {purchaseOffer.description ?? i18nService.t(resolvedDescriptionKey)}
          </div>
          {purchaseOffer.offer?.expiresAtEpochMs != null && (
            <div className="mt-3">
              <PurchaseOfferCountdown offer={purchaseOffer.offer} />
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-mr-1 -mt-1 rounded-lg p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
          aria-label={i18nService.t('close')}
        >
          <XMarkIcon className="h-5 w-5" />
        </button>
      </div>
      <button
        type="button"
        onClick={() => { void handlePrimary(); }}
        disabled={purchaseOffer.isRefreshing}
        className="mt-5 w-full rounded-lg bg-action px-3 py-2.5 text-sm font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:cursor-wait disabled:opacity-50"
      >
        {i18nService.t(resolvedPrimaryButtonKey)}
      </button>
      {loginPrompt && showLearnMore && (
        <button
          type="button"
          onClick={() => { void openSubscriptionPage(); }}
          className="mt-3 w-full text-center text-sm text-secondary transition-colors hover:text-foreground"
        >
          {i18nService.t('modelSelectorLearnMore')}
        </button>
      )}
    </Modal>
  );
};

export function resolveDropdownListMaxHeight(
  availableSpace: number,
  hasGroupTabs: boolean,
  hasCurrentModelFooter: boolean,
): number {
  const chromeHeight = DROPDOWN_BORDER_HEIGHT
    + (hasGroupTabs ? DROPDOWN_TABS_BLOCK_HEIGHT : 0)
    + (hasCurrentModelFooter ? DROPDOWN_FOOTER_HEIGHT : 0);
  return Math.min(Math.max(availableSpace - chromeHeight, LIST_MIN_HEIGHT), LIST_MAX_HEIGHT);
}

export function resolvePortalDropdownPlacement(options: {
  anchorLeft: number;
  anchorRight: number;
  alignToTriggerEnd: boolean;
  viewportWidth: number;
  preferredWidth?: number;
  boundaryLeft?: number;
  boundaryRight?: number;
  margin?: number;
}): { left: number; width: number } {
  const {
    anchorLeft,
    anchorRight,
    alignToTriggerEnd,
    viewportWidth,
    preferredWidth = DROPDOWN_WIDTH,
    boundaryLeft = 0,
    boundaryRight = viewportWidth,
    margin = DROPDOWN_VIEWPORT_MARGIN,
  } = options;
  // Never cross `boundaryRight` (which separates the chat pane from native
  // WebContentsView sidebars such as Agent Browser / Word), while allowing the
  // portal to extend leftward past `boundaryLeft` over HTML chrome if needed.
  const effectiveRight = Math.min(viewportWidth, boundaryRight);
  const maxAvailableWidth = Math.max(0, effectiveRight - margin * 2);
  const width = maxAvailableWidth > 0 ? Math.min(preferredWidth, maxAvailableWidth) : preferredWidth;
  const maxLeft = Math.max(margin, effectiveRight - width - margin);
  const preferredMinLeft = boundaryLeft + margin;
  const minLeft = preferredMinLeft <= maxLeft ? preferredMinLeft : margin;

  const primaryLeft = alignToTriggerEnd ? anchorRight - width : anchorLeft;
  const fallbackLeft = alignToTriggerEnd ? anchorLeft : anchorRight - width;
  const fitsBounds = (candidate: number): boolean => (
    candidate >= minLeft && candidate <= maxLeft
  );
  const chosenLeft = fitsBounds(primaryLeft)
    ? primaryLeft
    : fitsBounds(fallbackLeft)
      ? fallbackLeft
      : primaryLeft;
  return {
    left: Math.min(Math.max(chosenLeft, minLeft), maxLeft),
    width,
  };
}

export function resolveHoverCardTop(
  desiredTop: number,
  cardHeight: number,
  viewportHeight: number,
  viewportMargin = HOVER_CARD_VIEWPORT_MARGIN,
): number {
  const maxTop = Math.max(viewportMargin, viewportHeight - cardHeight - viewportMargin);
  return Math.min(Math.max(desiredTop, viewportMargin), maxTop);
}

/**
 * Places a cascaded popover (hover card, thinking menu) next to its anchor.
 * The popover keeps flowing towards `preferredSide` so the stack never
 * zig-zags back across the panel it came from, and only flips when the
 * preferred side cannot fit inside the viewport.
 */
export function resolveCascadePlacement(options: {
  anchorLeft: number;
  anchorRight: number;
  width: number;
  viewportWidth: number;
  preferredSide: CascadeSide;
  overlap?: number;
  viewportMargin?: number;
}): { left: number; side: CascadeSide } {
  const {
    anchorLeft,
    anchorRight,
    width,
    viewportWidth,
    preferredSide,
    overlap = CASCADE_OVERLAP,
    viewportMargin = HOVER_CARD_VIEWPORT_MARGIN,
  } = options;
  const rightSideLeft = anchorRight - overlap;
  const leftSideLeft = anchorLeft + overlap - width;
  const fitsRight = rightSideLeft + width + viewportMargin <= viewportWidth;
  const fitsLeft = leftSideLeft >= viewportMargin;
  const side = preferredSide === CascadeSide.Right
    ? (fitsRight || !fitsLeft ? CascadeSide.Right : CascadeSide.Left)
    : (fitsLeft || !fitsRight ? CascadeSide.Left : CascadeSide.Right);
  const desiredLeft = side === CascadeSide.Right ? rightSideLeft : leftSideLeft;
  const maxLeft = Math.max(viewportMargin, viewportWidth - width - viewportMargin);
  return { left: Math.min(Math.max(desiredLeft, viewportMargin), maxLeft), side };
}

/**
 * Keep nested panels beside their parent, flipping sides when needed so the
 * other setting rows stay reachable.
 */
export function resolveNestedCascadePlacement(options: Parameters<typeof resolveCascadePlacement>[0]): {
  left: number;
  side: CascadeSide;
} {
  return resolveCascadePlacement(options);
}

/**
 * Thinking level the picker should show for one model, in precedence order:
 *
 * 1. the level being requested right now (the user just clicked it);
 * 2. the level persisted for the agent/session, but only for the model that is
 *    actually selected — that record holds a single level, so it says nothing
 *    about the other models in the list;
 * 3. the level the user last picked for this specific model;
 * 4. the model's built-in default.
 *
 * Step 3 is what keeps two models from sharing one level: without it, every
 * model except the selected one falls back to its default, so switching models
 * silently discards the level chosen for the previous one.
 */
export function resolvePickerThinkingLevel(options: {
  config: ModelThinkingConfig;
  requestedLevel?: ModelThinkingLevelType;
  selectedModelLevel?: ModelThinkingLevelType | null;
  rememberedLevel?: ModelThinkingLevelType;
}): ModelThinkingLevelType {
  const { config, requestedLevel, selectedModelLevel, rememberedLevel } = options;
  const levels = getModelThinkingLevels(config);
  const candidates = [requestedLevel, selectedModelLevel, rememberedLevel];
  return candidates.find(
    (level): level is ModelThinkingLevelType => !!level && levels.includes(level),
  ) ?? config.defaultLevel;
}

export function isModelAgenticBlocked(
  model: Pick<Model, 'agenticReady' | 'isServerModel' | 'runtimeProfile'> | null | undefined,
): boolean {
  return model?.isServerModel === true
    && model.runtimeProfile === ModelRuntimeProfile.MoonshotKimiK3
    && model.agenticReady !== true;
}

export function canConfigureModelThinking(
  model: Pick<
    Model,
    | 'accessible'
    | 'busy'
    | 'agenticReady'
    | 'isDshPluginModel'
    | 'isServerModel'
    | 'presetId'
    | 'requestCapabilities'
    | 'runtimeProfile'
    | 'thinkingConfig'
    | 'thinkingLevelMap'
  > | null | undefined,
): boolean {
  return supportsConfigurableModelThinkingProtocol(model)
    && model?.accessible !== false
    && model?.busy !== true
    && !isModelAgenticBlocked(model);
}

export function supportsConfigurableModelThinkingProtocol(
  model: Pick<
    Model,
    'isDshPluginModel' | 'isServerModel' | 'presetId' | 'requestCapabilities' | 'thinkingConfig' | 'thinkingLevelMap'
  > | null | undefined,
): boolean {
  return !!model?.thinkingConfig
    && !model.presetId
    && (
      model.isDshPluginModel === true
      || supportsLobsterAIRequestOptionsV1(model.requestCapabilities)
      || (
        model.isServerModel !== true
        && Boolean(model.thinkingLevelMap && Object.keys(model.thinkingLevelMap).length > 0)
      )
    );
}

/**
 * Text shown on the custom tag chip. English uses textEn; without it an icon
 * tag shows the icon alone (full text in the tooltip and hover card), and a
 * text-only tag falls back to the Chinese text so the tag never disappears.
 */
export function resolveModelCustomTagLabel(
  tag: ModelCustomTag,
  language: LanguageType,
): string | undefined {
  if (language !== 'en') return tag.text;
  if (tag.textEn) return tag.textEn;
  return tag.iconUrl ? undefined : tag.text;
}

/** Hover card and tooltip text: always readable, preferring the UI language. */
export function resolveModelCustomTagHint(tag: ModelCustomTag, language: LanguageType): string {
  return language === 'en' && tag.textEn ? tag.textEn : tag.text;
}

// Same default as Admin and Portal when the server tag has no color.
const MODEL_CUSTOM_TAG_DEFAULT_COLOR = '#F97316';

const modelCustomTagStyle = (color?: string): React.CSSProperties => {
  const tagColor = color ?? MODEL_CUSTOM_TAG_DEFAULT_COLOR;
  return { color: tagColor, backgroundColor: `${tagColor}1A` };
};

/** Whether hovering a row opens the detail card (which also shows the full name). */
export function hasModelHoverDetails(
  model: Pick<
    Model,
    | 'agenticReady'
    | 'costMultiplier'
    | 'contextWindow'
    | 'contextWindowOptions'
    | 'description'
    | 'isServerModel'
    | 'provider'
    | 'providerHost'
    | 'runtimeProfile'
    | 'supportsImage'
    | 'supportsThinking'
    | 'thinkingConfig'
    | 'subscriptionPriority'
    | 'customTag'
    | 'busy'
  >,
): boolean {
  return !!model.busy
    || !!model.contextWindowOptions?.length
    || !!model.subscriptionPriority
    || !!model.customTag
    || !!model.description
    || !!model.costMultiplier
    || !!model.supportsImage
    || !!model.supportsThinking
    || !!model.thinkingConfig
    || isModelAgenticBlocked(model)
    || (!model.isServerModel && Boolean(model.provider?.trim() || model.providerHost?.trim()));
}

/**
 * Channel name for the custom-model badge. The live model list wins over the
 * persisted selection so a renamed provider shows its current name.
 */
export function resolveCustomModelProviderName(
  selectedModel: Pick<Model, 'provider'> | null | undefined,
  currentModelMetadata: Pick<Model, 'provider'> | undefined,
): string {
  return (currentModelMetadata?.provider ?? selectedModel?.provider ?? '').trim();
}

const MODEL_ICON_PROVIDER_HINTS: Array<{ pattern: RegExp; providerName: ProviderName | ProviderIconId }> = [
  { pattern: /doubao|豆包/i, providerName: ProviderIconId.Doubao },
  { pattern: /deepseek/i, providerName: ProviderName.DeepSeek },
  { pattern: /minimax/i, providerName: ProviderName.Minimax },
  { pattern: /kimi|moonshot/i, providerName: ProviderName.Moonshot },
  { pattern: /glm|zhipu/i, providerName: ProviderName.Zhipu },
  { pattern: /qwen|qwq|qvq/i, providerName: ProviderName.Qwen },
  { pattern: /claude|anthropic/i, providerName: ProviderName.Anthropic },
  { pattern: /gemini/i, providerName: ProviderName.Gemini },
  { pattern: /gpt|openai/i, providerName: ProviderName.OpenAI },
  { pattern: /grok/i, providerName: ProviderName.Xai },
  { pattern: /mimo|xiaomi/i, providerName: ProviderName.Xiaomi },
  { pattern: /stepfun|step-/i, providerName: ProviderName.StepFun },
  { pattern: /ernie|qianfan/i, providerName: ProviderName.Qianfan },
  { pattern: /hy3|youdao/i, providerName: ProviderName.Youdaozhiyun },
];

const ModelSelector: React.FC<ModelSelectorProps> = ({
  openMenuRef,
  contextWindowSessionId,
  allowContextWindowSelection = false,
  contextWindowDisabled = false,
  dropdownDirection = 'auto',
  value,
  onChange,
  onLoginRequired,
  defaultLabel,
  disabled = false,
  compact = false,
  iconOnly = false,
  anchorAccessPrompt = false,
  portal = false,
  alignDropdownToTriggerEnd = false,
  triggerMaxWidthClassName,
  hideCustomProviderName = false,
  thinkingLevel,
  allowPresets = true,
}) => {
  const dispatch = useDispatch();
  const [isOpen, setIsOpen] = React.useState(false);
  const [resolvedDirection, setResolvedDirection] = React.useState<'up' | 'down'>('down');
  const [portalStyle, setPortalStyle] = React.useState<React.CSSProperties>({});
  const [inPlacePlacement, setInPlacePlacement] = React.useState(() => ({
    alignEnd: alignDropdownToTriggerEnd,
    width: DROPDOWN_WIDTH,
  }));
  const [listMaxHeight, setListMaxHeight] = React.useState<number>(LIST_MAX_HEIGHT);
  const [activeGroup, setActiveGroup] = React.useState<ModelSelectorGroup>(ModelSelectorGroup.Server);
  const [moreModelsExpanded, setMoreModelsExpanded] = React.useState(false);
  const [collapsedProviders, setCollapsedProviders] = React.useState<ReadonlySet<string>>(() => new Set());
  const [scrollToSelectedTick, setScrollToSelectedTick] = React.useState(0);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);
  const selectedItemRef = React.useRef<HTMLButtonElement>(null);
  const moreModelsSectionRef = React.useRef<HTMLDivElement>(null);
  const revealMoreModelsOnExpandRef = React.useRef(false);
  const [hoveredModel, setHoveredModel] = React.useState<Model | null>(null);
  const [hoverCardStyle, setHoverCardStyle] = React.useState<React.CSSProperties>({});
  const [hoverCardSide, setHoverCardSide] = React.useState<CascadeSide>(CascadeSide.Right);
  const [isThinkingMenuOpen, setIsThinkingMenuOpen] = React.useState(false);
  const [thinkingMenuStyle, setThinkingMenuStyle] = React.useState<React.CSSProperties>({});
  const [isContextWindowMenuOpen, setIsContextWindowMenuOpen] = React.useState(false);
  const [contextWindowMenuStyle, setContextWindowMenuStyle] = React.useState<React.CSSProperties>({});
  const [restrictedPrompt, setRestrictedPrompt] = React.useState<ModelAccessPromptKind | null>(null);
  const hoverCardRef = React.useRef<HTMLDivElement>(null);
  const thinkingMenuRef = React.useRef<HTMLDivElement>(null);
  const thinkingMenuTriggerRef = React.useRef<HTMLButtonElement>(null);
  const contextWindowMenuRef = React.useRef<HTMLDivElement>(null);
  const hoverTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverCloseTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const controlled = onChange !== undefined;
  const thinkingSelectionEnabled = controlled && thinkingLevel !== undefined;
  const globalSelectedModel = useSelector((state: RootState) => state.model.defaultSelectedModel);
  const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
  const auth = useSelector((state: RootState) => state.auth);
  const { isLoggedIn } = auth;
  const accountConnectionState = getAccountConnectionState(auth);
  const serverModelLoadStatus = useSelector((state: RootState) => state.model.serverModelLoadStatus);
  const availableModels = useSelector((state: RootState) => state.model.availableModels);
  const connectionState = getModelConnectionState(
    auth,
    serverModelLoadStatus,
    availableModels.some(model => model.isServerModel),
  );
  const selectedValue = controlled ? value ?? null : globalSelectedModel;
  const currentModelMetadata = selectedValue
    ? availableModels.find(model => isSameModelIdentity(model, selectedValue)) : undefined;
  const selectedModel = React.useMemo(() => selectedValue && currentModelMetadata
    ? {
      ...selectedValue,
      provider: currentModelMetadata.provider ?? selectedValue.provider,
      providerHost: currentModelMetadata.providerHost ?? selectedValue.providerHost,
      isUnnamedCustomProvider: currentModelMetadata.isUnnamedCustomProvider ?? selectedValue.isUnnamedCustomProvider,
      busy: currentModelMetadata.busy,
      accessible: currentModelMetadata.accessible,
      contextWindow: currentModelMetadata.contextWindow ?? selectedValue.contextWindow,
      contextWindowOptions: currentModelMetadata.contextWindowOptions,
      maxTokens: currentModelMetadata.maxTokens ?? selectedValue.maxTokens,
      supportsImage: currentModelMetadata.supportsImage ?? selectedValue.supportsImage,
      supportsThinking: currentModelMetadata.supportsThinking ?? selectedValue.supportsThinking,
    }
    : selectedValue, [selectedValue, currentModelMetadata]);
  const isPluginModelSelected = selectedModel?.isDshPluginModel === true;
  const isCustomModelSelected = Boolean(selectedModel?.providerKey
    && !selectedModel.isServerModel
    && !selectedModel.isDshPluginModel
    && selectedModel.providerKey !== ProviderName.LobsteraiServer);
  const customProviderName = isCustomModelSelected || isPluginModelSelected
    ? resolveCustomModelProviderLabel(selectedModel, currentModelMetadata)
    : '';
  const showCustomProviderName = Boolean(customProviderName) && !hideCustomProviderName;
  const selectedModelKey = selectedModel ? getModelIdentityKey(selectedModel) : '';
  const serverModels = availableModels.filter(m => m.isServerModel && (allowPresets || !m.presetId))
    .map(model => model.presetId && model.presetId === selectedModel?.presetId
      ? { ...selectedModel, costMultiplier: model.costMultiplier } : model);
  const userModels = availableModels.filter(m => !m.isServerModel && !m.isDshPluginModel);
  const dshPluginModels = availableModels.filter(m => m.isDshPluginModel === true);
  const modelGroups = [
    ...(serverModels.length > 0
      ? [{ key: ModelSelectorGroup.Server, label: i18nService.t('modelGroupServer') }]
      : []),
    ...(userModels.length > 0
      ? [{ key: ModelSelectorGroup.User, label: i18nService.t('modelGroupUser') }]
      : []),
    ...(dshPluginModels.length > 0
      ? [{ key: ModelSelectorGroup.DshPlugin, label: i18nService.t('modelGroupDshPlugin') }]
      : []),
  ];
  const shouldShowGroupTabs = serverModels.length > 0 || modelGroups.length > 1;
  const isGroupAvailable = (group: ModelSelectorGroup): boolean => {
    if (group === ModelSelectorGroup.Server) return serverModels.length > 0;
    if (group === ModelSelectorGroup.DshPlugin) return dshPluginModels.length > 0;
    return userModels.length > 0;
  };
  const getModelGroup = (model: Model | null): ModelSelectorGroup | null => {
    if (!model) return null;
    if (model.isServerModel) return ModelSelectorGroup.Server;
    if (model.isDshPluginModel) return ModelSelectorGroup.DshPlugin;
    return ModelSelectorGroup.User;
  };
  const selectedModelGroup = getModelGroup(selectedModel);
  const getPreferredGroup = (): ModelSelectorGroup => {
    const selectedGroup = getModelGroup(selectedModel);
    if (selectedGroup && isGroupAvailable(selectedGroup)) return selectedGroup;
    if (serverModels.length > 0) return ModelSelectorGroup.Server;
    if (userModels.length > 0) return ModelSelectorGroup.User;
    return ModelSelectorGroup.DshPlugin;
  };
  const visibleGroup = isGroupAvailable(activeGroup) ? activeGroup : getPreferredGroup();
  const shouldGroupVisibleModelsByProvider = visibleGroup === ModelSelectorGroup.User
    || visibleGroup === ModelSelectorGroup.DshPlugin;
  const showManageModelsAction = !anchorAccessPrompt
    && visibleGroup === ModelSelectorGroup.User
    && userModels.length > 0;
  const showCurrentModelFooter = (shouldShowGroupTabs && selectedModel !== null && selectedModelGroup !== null)
    || showManageModelsAction;
  const visibleModels = shouldShowGroupTabs
    ? (visibleGroup === ModelSelectorGroup.Server
      ? serverModels
      : visibleGroup === ModelSelectorGroup.DshPlugin
        ? dshPluginModels
        : userModels)
    : availableModels;
  const visibleSections = partitionModelSelectorModels(visibleModels);
  // Keep the list height identical across tabs so switching never resizes the dropdown.
  const extraFooterRows = defaultLabel ? 1 : 0;
  const serverGroupHeight = Math.min(
    (countVisibleModelSelectorRows(serverModels, moreModelsExpanded) + extraFooterRows) * MODEL_ITEM_HEIGHT + LIST_VERTICAL_PADDING,
    LIST_MAX_HEIGHT,
  );
  const userGroupHeight = estimateGroupedModelListHeight({
    models: userModels,
    rowHeight: GROUPED_MODEL_ITEM_HEIGHT,
    headerHeight: PROVIDER_HEADER_HEIGHT,
    verticalPadding: LIST_VERTICAL_PADDING,
    maxHeight: LIST_MAX_HEIGHT,
    extraRows: extraFooterRows,
  });
  const pluginGroupHeight = estimateGroupedModelListHeight({
    models: dshPluginModels,
    rowHeight: GROUPED_MODEL_ITEM_HEIGHT,
    headerHeight: PROVIDER_HEADER_HEIGHT,
    verticalPadding: LIST_VERTICAL_PADDING,
    maxHeight: LIST_MAX_HEIGHT,
    extraRows: extraFooterRows,
  });
  const stableListMinHeight = shouldShowGroupTabs
    ? Math.max(serverGroupHeight, userGroupHeight, pluginGroupHeight)
    : undefined;
  const showSelectedModelUnavailableFallback = serverModelLoadStatus !== ServerModelLoadStatus.Ready
    && shouldRenderSelectedModelUnavailableFallback(
      availableModels.length,
      selectedModel,
      isLoggedIn,
    );
  const selectedModelUnavailableFallbackLogKey = showSelectedModelUnavailableFallback
    ? `${selectedModel.providerKey ?? ''}:${selectedModel.id}`
    : '';
  const selectedModelUnavailableFallbackLogKeyRef = React.useRef('');
  const triggerMaxWidthClass = triggerMaxWidthClassName
    ?? (compact
      ? (showCustomProviderName ? 'max-w-[320px]' : (isCustomModelSelected || isPluginModelSelected) ? 'max-w-[260px]' : 'max-w-[220px]')
      : (showCustomProviderName ? 'max-w-[340px]' : 'max-w-[280px]'));
  const triggerClassName = iconOnly
    ? 'relative h-8 w-8 shrink-0 justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30'
    : compact
      ? 'max-w-full space-x-1.5 px-2 py-1 rounded-lg'
      : 'max-w-full space-x-2 px-3 py-1.5 rounded-xl';
  const triggerLabel = selectedModel?.presetId
    ? modelPresetName(selectedModel.presetId)
    : selectedModel?.name ?? defaultLabel ?? i18nService.t('selectModel');
  const triggerTooltipContent = (isCustomModelSelected || isPluginModelSelected) && customProviderName
    ? `${triggerLabel} · ${customProviderName}`
    : triggerLabel;
  const triggerTextClassName = compact
    ? 'font-normal text-[13px] leading-5'
    : 'font-medium text-sm';
  const triggerIconClassName = compact ? 'h-3.5 w-3.5' : 'h-4 w-4';
  const resolveModelIconProviderKey = (model: Model): string => {
    const providerKey = model.providerKey?.trim();
    if (providerKey && providerKey !== ProviderName.LobsteraiServer && !model.isDshPluginModel) {
      return providerKey;
    }

    const searchableText = `${model.presetId ? modelPresetName(model.presetId) : model.name} ${model.id}`;
    return MODEL_ICON_PROVIDER_HINTS.find(({ pattern }) => pattern.test(searchableText))?.providerName
      ?? providerKey
      ?? '';
  };
  const renderProviderIcon = (model: Model): React.ReactNode => {
    if (model.presetId === ModelPresetId.Balanced) return (
      <BalancedModelIcon className={MODEL_ICON_CLASS_NAME} />
    );
    if (model.presetId === ModelPresetId.Ultimate) return (
      <UltimateModelIcon className={MODEL_ICON_CLASS_NAME} />
    );
    const icon = getProviderIcon(resolveModelIconProviderKey(model));
    if (!React.isValidElement<{ className?: string }>(icon)) return icon;

    const existingClassName = icon.props.className ? `${icon.props.className} ` : '';
    return React.cloneElement(icon, {
      className: `${existingClassName}${MODEL_ICON_CLASS_NAME}`,
    });
  };
  const renderProviderBadgeIcon = (
    providerKey: string,
    options: { isCustomSlot?: boolean; isPlugin?: boolean; className?: string } = {},
  ): React.ReactNode => {
    const { isCustomSlot = false, isPlugin = false, className = PROVIDER_HEADER_ICON_CLASS_NAME } = options;
    if (isCustomSlot) {
      return <CustomProviderIcon className={`${className} ${getCustomProviderAccentClassName(providerKey)}`} />;
    }
    if (isPlugin && !hasProviderIcon(providerKey)) {
      return <PuzzlePieceIcon className={`${className} text-indigo-600 dark:text-indigo-300`} />;
    }
    const icon = getProviderIcon(providerKey);
    if (!React.isValidElement<{ className?: string }>(icon)) return icon;
    const existingClassName = icon.props.className ? `${icon.props.className} ` : '';
    return React.cloneElement(icon, {
      className: `${existingClassName}${className}`,
    });
  };

  // Refresh access and campaign metadata whenever the picker opens.
  React.useEffect(() => {
    if (isOpen && isLoggedIn) void authService.refreshServerModels();
  }, [isOpen, isLoggedIn]);

  // Lazy-refresh third-party DSH plugin models (10s TTL) when the picker opens so
  // accounts/channels newly enabled inside a plugin panel appear without restart.
  React.useEffect(() => {
    if (!isOpen) return;
    const now = Date.now();
    if (now - lastDshPluginModelsLazyRefreshAt < DSH_PLUGIN_MODELS_LAZY_REFRESH_TTL_MS) return;
    lastDshPluginModelsLazyRefreshAt = now;
    let active = true;
    void dshHostService
      .listPluginModels()
      .then((res) => {
        if (!active || !res?.ok) return;
        dispatch(setDshPluginModels(mapDshPluginModelsToStoreModels(res.models)));
      })
      .catch(() => {
        // Best-effort refresh; keep existing plugin models on transient errors.
      });
    return () => {
      active = false;
    };
  }, [dispatch, isOpen]);

  // Refresh at campaign boundaries while the picker remains open.
  React.useEffect(() => {
    if (!isOpen || !isLoggedIn) return;
    const now = Date.now();
    const nextBoundary = availableModels.flatMap(model => model.limitedFree
      ? [model.limitedFreeStartAt, model.limitedFreeEndAt] : [])
      .map(value => value ? Date.parse(value) : NaN)
      .filter(value => Number.isFinite(value) && value > now)
      .sort((a, b) => a - b)[0];
    if (nextBoundary == null) return;
    const timer = window.setTimeout(() => { void authService.refreshServerModels(); },
      Math.min(nextBoundary - now + 100, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [availableModels, isOpen, isLoggedIn]);

  // 点击外部区域关闭下拉框
  React.useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const isInsideTrigger = containerRef.current?.contains(target);
      const isInsideDropdown = dropdownRef.current?.contains(target);
      const isInsideHoverCard = hoverCardRef.current?.contains(target);
      const isInsideThinkingMenu = thinkingMenuRef.current?.contains(target);

      if (!isInsideTrigger && !isInsideDropdown && !isInsideHoverCard && !isInsideThinkingMenu) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside, true);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
    };
  }, [isOpen]);

  const resolveDirection = React.useCallback(() => {
    if (dropdownDirection !== 'auto') return dropdownDirection;
    if (!containerRef.current) return 'down';
    const rect = containerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    return spaceBelow < DROPDOWN_MAX_HEIGHT && rect.top > spaceBelow ? 'up' : 'down';
  }, [dropdownDirection]);

  const resolveListMaxHeight = React.useCallback((direction: 'up' | 'down'): number => {
    const container = containerRef.current;
    if (!container) return LIST_MAX_HEIGHT;
    const rect = container.getBoundingClientRect();
    let topBoundary = 0;
    let bottomBoundary = window.innerHeight;
    if (!portal) {
      // The in-place dropdown is clipped by overflow ancestors (e.g. the app
      // shell below the window title bar), so clamp against them as well.
      for (let el = container.parentElement; el && el !== document.body; el = el.parentElement) {
        if (window.getComputedStyle(el).overflowY === 'visible') continue;
        const ancestorRect = el.getBoundingClientRect();
        topBoundary = Math.max(topBoundary, ancestorRect.top);
        bottomBoundary = Math.min(bottomBoundary, ancestorRect.bottom);
      }
    }
    const availableSpace = (direction === 'up'
      ? rect.top - topBoundary
      : bottomBoundary - rect.bottom) - DROPDOWN_TRIGGER_GAP - DROPDOWN_VIEWPORT_MARGIN;
    return resolveDropdownListMaxHeight(availableSpace, shouldShowGroupTabs, showCurrentModelFooter);
  }, [portal, shouldShowGroupTabs, showCurrentModelFooter]);

  const resolvePortalHorizontalBounds = React.useCallback(() => {
    const boundaryEl = containerRef.current?.closest<HTMLElement>(POPOVER_BOUNDARY_SELECTOR);
    if (!boundaryEl) {
      return { boundaryLeft: 0, boundaryRight: window.innerWidth, boundaryEl: null };
    }
    const boundaryRect = boundaryEl.getBoundingClientRect();
    return {
      boundaryLeft: Math.max(0, boundaryRect.left),
      boundaryRight: Math.min(window.innerWidth, boundaryRect.right),
      boundaryEl,
    };
  }, []);

  const updatePortalPosition = React.useCallback((direction: 'up' | 'down') => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const { boundaryLeft, boundaryRight } = resolvePortalHorizontalBounds();
    const { left, width } = resolvePortalDropdownPlacement({
      anchorLeft: rect.left,
      anchorRight: rect.right,
      alignToTriggerEnd: alignDropdownToTriggerEnd,
      viewportWidth: window.innerWidth,
      preferredWidth: DROPDOWN_WIDTH,
      boundaryLeft,
      boundaryRight,
      margin: DROPDOWN_VIEWPORT_MARGIN,
    });
    const nextStyle: React.CSSProperties = {
      left,
      position: 'fixed',
      width,
      zIndex: 10000,
    };

    if (direction === 'up') {
      nextStyle.bottom = window.innerHeight - rect.top + 4;
    } else {
      nextStyle.top = rect.bottom + 4;
    }

    setPortalStyle(nextStyle);
  }, [alignDropdownToTriggerEnd, resolvePortalHorizontalBounds]);

  const updateInPlacePlacement = React.useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    // The in-place dropdown is wider than most triggers and is clipped by
    // overflow ancestors, so flip the anchored edge (or cap the width) rather
    // than letting its columns get cut off near a container edge.
    const placement = resolvePopoverPlacement(container, {
      preferredAlign: alignDropdownToTriggerEnd ? 'right' : 'left',
      estimatedHeight: DROPDOWN_MAX_HEIGHT,
      desiredWidth: DROPDOWN_WIDTH,
    });
    const next = {
      alignEnd: placement.alignSide === 'right',
      width: placement.maxWidth ?? DROPDOWN_WIDTH,
    };
    setInPlacePlacement(current => (
      current.alignEnd === next.alignEnd && current.width === next.width ? current : next
    ));
  }, [alignDropdownToTriggerEnd]);

  React.useEffect(() => {
    if (!isOpen) return;

    setListMaxHeight(resolveListMaxHeight(resolvedDirection));
    const handlePositionUpdate = (event?: Event) => {
      // Scrolls inside the dropdown itself (e.g. the model list) do not move the trigger.
      if (event && event.target instanceof Node && dropdownRef.current?.contains(event.target)) return;
      if (portal) {
        updatePortalPosition(resolvedDirection);
      } else {
        updateInPlacePlacement();
      }
      setListMaxHeight(resolveListMaxHeight(resolvedDirection));
    };
    window.addEventListener('resize', handlePositionUpdate);
    window.addEventListener('scroll', handlePositionUpdate, true);
    const { boundaryEl } = resolvePortalHorizontalBounds();
    const resizeObserver = boundaryEl && typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => handlePositionUpdate())
      : null;
    if (boundaryEl && resizeObserver) {
      resizeObserver.observe(boundaryEl);
    }

    return () => {
      window.removeEventListener('resize', handlePositionUpdate);
      window.removeEventListener('scroll', handlePositionUpdate, true);
      resizeObserver?.disconnect();
    };
  }, [isOpen, portal, resolvedDirection, updatePortalPosition, updateInPlacePlacement, resolveListMaxHeight, resolvePortalHorizontalBounds]);

  const syncStickyProviderHeaders = React.useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const containerTop = container.getBoundingClientRect().top;
    container.querySelectorAll<HTMLElement>('[data-provider-section]').forEach((section) => {
      const header = section.querySelector<HTMLElement>('[data-provider-section-header]');
      if (!header) return;
      const sectionRect = section.getBoundingClientRect();
      const stuck = sectionRect.top < containerTop - 1
        && sectionRect.bottom > containerTop + header.offsetHeight;
      header.toggleAttribute('data-stuck', stuck);
    });
  }, []);

  React.useLayoutEffect(() => {
    if (!isOpen || !selectedModelKey) return;

    const scrollContainer = scrollContainerRef.current;
    const selectedItem = selectedItemRef.current;
    if (!scrollContainer || !selectedItem || !scrollContainer.contains(selectedItem)) return;

    const containerRect = scrollContainer.getBoundingClientRect();
    const selectedRect = selectedItem.getBoundingClientRect();
    const selectedOffsetTop = selectedRect.top - containerRect.top + scrollContainer.scrollTop;
    const targetScrollTop = selectedOffsetTop - ((scrollContainer.clientHeight - selectedItem.offsetHeight) / 2);
    const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
    scrollContainer.scrollTop = Math.min(Math.max(0, targetScrollTop), maxScrollTop);
    syncStickyProviderHeaders();
  }, [isOpen, selectedModelKey, visibleGroup, visibleModels.length, listMaxHeight, scrollToSelectedTick, syncStickyProviderHeaders]);

  React.useLayoutEffect(() => {
    if (!isOpen || !shouldGroupVisibleModelsByProvider) return;
    syncStickyProviderHeaders();
  }, [isOpen, shouldGroupVisibleModelsByProvider, visibleGroup, visibleModels.length, collapsedProviders, syncStickyProviderHeaders]);

  React.useLayoutEffect(() => {
    if (!isOpen || !moreModelsExpanded || !revealMoreModelsOnExpandRef.current) return;

    const scrollContainer = scrollContainerRef.current;
    const moreModelsSection = moreModelsSectionRef.current;
    if (!scrollContainer || !moreModelsSection) return;
    revealMoreModelsOnExpandRef.current = false;

    const containerRect = scrollContainer.getBoundingClientRect();
    const sectionRect = moreModelsSection.getBoundingClientRect();
    const sectionTop = sectionRect.top - containerRect.top + scrollContainer.scrollTop;
    const sectionBottom = sectionTop + sectionRect.height;
    const viewportTop = scrollContainer.scrollTop;
    const viewportBottom = viewportTop + scrollContainer.clientHeight;
    if (sectionTop >= viewportTop && sectionBottom <= viewportBottom) return;

    const targetScrollTop = sectionRect.height <= scrollContainer.clientHeight
      ? sectionBottom - scrollContainer.clientHeight
      : sectionTop;
    const maxScrollTop = Math.max(0, scrollContainer.scrollHeight - scrollContainer.clientHeight);
    scrollContainer.scrollTop = Math.min(Math.max(0, targetScrollTop), maxScrollTop);
  }, [isOpen, moreModelsExpanded]);

  const toggleOpen = () => {
    if (disabled) return;
    if (!isOpen) {
      const nextDirection = resolveDirection();
      setResolvedDirection(nextDirection);
      setListMaxHeight(resolveListMaxHeight(nextDirection));
      if (portal) {
        updatePortalPosition(nextDirection);
      } else {
        updateInPlacePlacement();
      }
      const preferredGroup = getPreferredGroup();
      setActiveGroup(preferredGroup);
      setMoreModelsExpanded(
        selectedModel?.moreModel === true && getModelGroup(selectedModel) === preferredGroup,
      );
      const selectedProviderKey = selectedModel?.providerKey?.trim();
      if (selectedProviderKey) {
        setCollapsedProviders((prev) => {
          if (!prev.has(selectedProviderKey)) return prev;
          const next = new Set(prev);
          next.delete(selectedProviderKey);
          return next;
        });
      }
      setIsOpen(true);
    } else {
      setIsOpen(false);
    }
  };

  React.useImperativeHandle(openMenuRef, () => () => {
    if (disabled || !availableModels.length) return false;
    if (!isOpen) toggleOpen();
    return true;
  });

  const resolveThinkingLevel = (
    model: Model,
    requestedLevel?: ModelThinkingLevelType,
  ): ModelThinkingLevelType | undefined => {
    if (!canConfigureModelThinking(model)) return undefined;
    const config = model.thinkingConfig;
    if (!config) return undefined;
    return resolvePickerThinkingLevel({
      config,
      requestedLevel,
      selectedModelLevel: isSelected(model) ? thinkingLevel : model.presetThinkingLevel,
      rememberedLevel: model.presetId ? undefined : readRememberedModelThinkingLevel(getModelIdentityKey(model)),
    });
  };

  const presetUsesDefaultThinking = (model: Model): boolean => !!model.presetId && !model.thinkingConfig
    && !(isSelected(model) ? selectedModel?.presetThinkingLevel : model.presetThinkingLevel);
  const thinkingLabelForModel = (model: Model): string | null => {
    if (presetUsesDefaultThinking(model)) return i18nService.t('modelPresetThinkingDefault');
    const level = resolveThinkingLevel(model) ?? model.thinkingConfig?.defaultLevel;
    return level ? getModelThinkingLevelLabel(level) : null;
  };

  const handleLoginRequired = () => {
    if (onLoginRequired) {
      onLoginRequired();
      return;
    }
    setRestrictedPrompt(ModelAccessPromptKind.Login);
  };

  const handleModelSelect = (model: Model | null) => {
    if (disabled) return;
    // Cached plan entries cannot determine login or purchase requirements while
    // the account is being verified. The notice above the list offers recovery.
    if (model?.isServerModel && accountConnectionState) return;
    if (model?.busy) {
      setRestrictedPrompt(ModelAccessPromptKind.Busy);
      setHoveredModel(null);
      setIsOpen(false);
      return;
    }
    if (isModelAgenticBlocked(model)) {
      setRestrictedPrompt(ModelAccessPromptKind.AgenticNotReady);
      setHoveredModel(null);
      setIsOpen(false);
      return;
    }
    if (model?.presetId && model.accessible === false) {
      window.dispatchEvent(new CustomEvent('app:showToast', { detail: model.restrictionHint || i18nService.t('agentModelInvalidHint') }));
      return;
    }
    if (model && model.accessible === false) {
      if (isLoggedIn) {
        setRestrictedPrompt(model.subscriptionPriority
          ? ModelAccessPromptKind.SubscriptionPriority : ModelAccessPromptKind.Subscribe);
      } else {
        handleLoginRequired();
      }
      setHoveredModel(null);
      setIsOpen(false);
      return;
    }
    const resolvedThinkingLevel = model && !presetUsesDefaultThinking(model) ? resolveThinkingLevel(model) : undefined;
    if (controlled) {
      onChange(model, {
        group: getModelGroup(model) ?? visibleGroup,
        ...(resolvedThinkingLevel ? { thinkingLevel: resolvedThinkingLevel } : {}),
      });
    } else if (model) {
      dispatch(setSelectedModel({ agentId: currentAgentId, model }));
    }
    setRestrictedPrompt(null);
    setIsThinkingMenuOpen(false);
    setHoveredModel(null);
    setIsOpen(false);
  };

  const handleThinkingLevelSelect = (
    model: Model,
    requestedThinkingLevel: ModelThinkingLevelType,
  ) => {
    if (disabled || !thinkingSelectionEnabled || !canConfigureModelThinking(model)) return;
    const resolvedThinkingLevel = resolveThinkingLevel(model, requestedThinkingLevel);
    if (!resolvedThinkingLevel) return;

    // Each model keeps its own level, so picking one here must not be lost when
    // the user switches to another model and back.
    if (!model.presetId) rememberModelThinkingLevel(getModelIdentityKey(model), resolvedThinkingLevel);
    onChange(model, {
      group: getModelGroup(model) ?? visibleGroup,
      thinkingLevel: resolvedThinkingLevel,
      thinkingOnly: isSelected(model),
    });
    setRestrictedPrompt(null);
  };

  React.useEffect(() => {
    if (!isOpen) {
      setHoveredModel(null);
      setIsThinkingMenuOpen(false);
      setIsContextWindowMenuOpen(false);
    }
  }, [isOpen]);

  React.useEffect(() => {
    if (
      isOpen
      && selectedModel?.moreModel === true
      && selectedModelGroup === visibleGroup
    ) {
      setMoreModelsExpanded(true);
    }
  }, [isOpen, selectedModel?.moreModel, selectedModelGroup, visibleGroup]);

  React.useLayoutEffect(() => {
    if (!hoveredModel || !hoverCardRef.current) return;
    const card = hoverCardRef.current;
    const reposition = () => {
      const cardRect = card.getBoundingClientRect();
      const currentTop = typeof hoverCardStyle.top === 'number' ? hoverCardStyle.top : cardRect.top;
      const nextTop = resolveHoverCardTop(currentTop, cardRect.height, window.innerHeight);
      if (Math.abs(nextTop - currentTop) >= 0.5) setHoverCardStyle(style => ({ ...style, top: nextTop }));
    };
    reposition();
    const observer = new ResizeObserver(reposition);
    observer.observe(card);
    return () => observer.disconnect();
  }, [hoveredModel, hoverCardStyle.top]);

  React.useLayoutEffect(() => {
    if (!isThinkingMenuOpen || !thinkingMenuRef.current) return;
    const menuRect = thinkingMenuRef.current.getBoundingClientRect();
    const nextTop = resolveHoverCardTop(
      menuRect.top,
      menuRect.height,
      window.innerHeight,
    );
    if (Math.abs(nextTop - menuRect.top) < 0.5) return;
    setThinkingMenuStyle(style => ({ ...style, top: nextTop }));
  }, [isThinkingMenuOpen, thinkingMenuStyle.left]);

  React.useLayoutEffect(() => {
    if (!isContextWindowMenuOpen || !contextWindowMenuRef.current) return;
    const menuRect = contextWindowMenuRef.current.getBoundingClientRect();
    const nextTop = resolveHoverCardTop(menuRect.top, menuRect.height, window.innerHeight);
    if (Math.abs(nextTop - menuRect.top) < 0.5) return;
    setContextWindowMenuStyle(style => ({ ...style, top: nextTop }));
  }, [isContextWindowMenuOpen, contextWindowMenuStyle.left]);

  React.useEffect(() => {
    if (!isOpen) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (isThinkingMenuOpen) {
        setIsThinkingMenuOpen(false);
      } else if (isContextWindowMenuOpen) {
        setIsContextWindowMenuOpen(false);
      } else {
        setIsOpen(false);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, isThinkingMenuOpen, isContextWindowMenuOpen]);

  React.useEffect(() => () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
  }, []);

  React.useEffect(() => {
    if (!showSelectedModelUnavailableFallback) {
      selectedModelUnavailableFallbackLogKeyRef.current = '';
      return;
    }
    if (selectedModelUnavailableFallbackLogKeyRef.current === selectedModelUnavailableFallbackLogKey) {
      return;
    }
    selectedModelUnavailableFallbackLogKeyRef.current = selectedModelUnavailableFallbackLogKey;
    const message = `preserving stale server model display while authenticated model list is empty: ${selectedModelUnavailableFallbackLogKey}`;
    console.debug(`[ModelSelector] ${message}`);
    try {
      window.electron?.log?.fromRenderer?.('debug', 'ModelSelector', message);
    } catch {
      // Diagnostics only.
    }
  }, [
    selectedModelUnavailableFallbackLogKey,
    showSelectedModelUnavailableFallback,
  ]);

  // 如果没有可用模型，显示提示
  if (availableModels.length === 0) {
    if (connectionState) {
      return (
        <AccountConnectionNotice
          state={connectionState}
          className={`${triggerClassName} ${triggerTextClassName}`}
          iconOnly={iconOnly}
          disabled={disabled}
        />
      );
    }
    if (showSelectedModelUnavailableFallback) {
      return (
        <div ref={containerRef} className="relative cursor-wait">
          <Tooltip content={triggerLabel} position={TooltipPosition.Top} delay={300} multiline disabled={!iconOnly}>
            <button
              type="button"
              disabled
              aria-disabled="true"
              aria-label={iconOnly ? triggerLabel : undefined}
              className={`flex min-w-0 items-center overflow-hidden text-foreground transition-colors disabled:cursor-wait disabled:opacity-70 ${triggerClassName}`}
            >
              <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center text-secondary">
                {renderProviderIcon(selectedModel)}
              </span>
              <span className={iconOnly ? 'sr-only' : `${triggerTextClassName} min-w-0 truncate`}>{triggerLabel}</span>
              {!iconOnly && <ChevronDownIcon className={`${triggerIconClassName} shrink-0 dark:text-claude-darkTextSecondary text-claude-textSecondary`} />}
            </button>
          </Tooltip>
        </div>
      );
    }

    if (shouldRenderPlanModelLoginPrompt(availableModels.length, isLoggedIn)) {
      return (
        <div ref={containerRef} className="relative">
          <Tooltip
            content={i18nService.t('modelSelectorLoginForPlanModels')}
            position={TooltipPosition.Top}
            delay={300}
            multiline
            disabled={!iconOnly || Boolean(restrictedPrompt)}
          >
            <button
              type="button"
              disabled={disabled}
              onClick={handleLoginRequired}
              className={`flex min-w-0 items-center overflow-hidden text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-wait disabled:opacity-70 ${triggerClassName}`}
            >
              <LockClosedIcon className={`${triggerIconClassName} shrink-0`} />
              <span className={iconOnly ? 'sr-only' : `${triggerTextClassName} min-w-0 truncate`}>
                {i18nService.t('modelSelectorLoginForPlanModels')}
              </span>
            </button>
          </Tooltip>
          {restrictedPrompt && (
            <ModelAccessPromptModal
              promptKind={restrictedPrompt}
              onClose={() => setRestrictedPrompt(null)}
            />
          )}
        </div>
      );
    }

    return (
      <Tooltip content={i18nService.t('modelSelectorNoModels')} position={TooltipPosition.Top} delay={300} multiline disabled={!iconOnly}>
        <div
          className={iconOnly ? 'flex h-8 w-8 items-center justify-center rounded-lg text-secondary' : 'px-3 py-1.5 rounded-xl bg-surface text-secondary text-sm'}
        >
          {iconOnly && <CustomProviderIcon className={MODEL_ICON_CLASS_NAME} />}
          <span className={iconOnly ? 'sr-only' : undefined}>{i18nService.t('modelSelectorNoModels')}</span>
        </div>
      </Tooltip>
    );
  }

  const dropdownPositionClass = resolvedDirection === 'up'
    ? 'bottom-full mb-1'
    : 'top-full mt-1';
  const dropdownAlignmentClass = inPlacePlacement.alignEnd ? 'right-0' : 'left-0';

  const isSelected = (model: Model): boolean => {
    if (!selectedModel) return false;
    return isSameModelIdentity(model, selectedModel);
  };

  const cancelHoverClose = () => {
    if (hoverCloseTimerRef.current) {
      clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  };

  const handleModelHover = (
    model: Model,
    target: HTMLButtonElement,
    delay = 200,
  ) => {
    cancelHoverClose();
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    const itemRect = target.getBoundingClientRect();
    hoverTimerRef.current = setTimeout(() => {
      if (!hasModelHoverDetails(model)) {
        setHoveredModel(null);
        return;
      }
      const dropdownEl = dropdownRef.current;
      if (!dropdownEl) return;
      const dropdownRect = dropdownEl.getBoundingClientRect();
      const nestedMenuWidth = Math.max(
        thinkingSelectionEnabled && canConfigureModelThinking(model) ? THINKING_MENU_WIDTH : 0,
        allowContextWindowSelection && model.isServerModel && model.contextWindowOptions?.length
          ? CONTEXT_WINDOW_MENU_WIDTH : 0,
      );
      // Prefer the side that fits both panels before the pointer enters the
      // detail card, avoiding a jump when a setting is hovered later.
      const { boundaryRight } = resolvePortalHorizontalBounds();
      const cascadeWidth = HOVER_CARD_WIDTH + nestedMenuWidth + HOVER_CARD_VIEWPORT_MARGIN;
      const preferredSide = boundaryRight - dropdownRect.right < cascadeWidth
        && dropdownRect.left >= cascadeWidth ? CascadeSide.Left : CascadeSide.Right;
      const placement = resolveCascadePlacement({
        anchorLeft: dropdownRect.left,
        anchorRight: dropdownRect.right,
        width: HOVER_CARD_WIDTH,
        viewportWidth: boundaryRight,
        preferredSide,
      });
      setHoverCardSide(placement.side);
      setHoverCardStyle({
        position: 'fixed',
        left: placement.left,
        top: itemRect.top,
        zIndex: 10001,
      });
      setIsThinkingMenuOpen(false);
      setIsContextWindowMenuOpen(false);
      setHoveredModel(model);
    }, delay);
  };

  const handleModelHoverEnd = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    cancelHoverClose();
    hoverCloseTimerRef.current = setTimeout(() => {
      setHoveredModel(null);
      setIsThinkingMenuOpen(false);
      setIsContextWindowMenuOpen(false);
      hoverCloseTimerRef.current = null;
    }, HOVER_CLOSE_DELAY);
  };

  const openThinkingMenu = (trigger: HTMLElement) => {
    cancelHoverClose();
    setIsContextWindowMenuOpen(false);
    if (!thinkingSelectionEnabled || !canConfigureModelThinking(hoveredModel)) {
      setIsThinkingMenuOpen(false);
      return;
    }
    // Already open for this model: keep the current placement so re-entering
    // the trigger row does not make the menu jump.
    if (isThinkingMenuOpen) return;
    const card = hoverCardRef.current;
    if (!card) return;
    const cardRect = card.getBoundingClientRect();
    const { boundaryRight } = resolvePortalHorizontalBounds();
    const { left } = resolveNestedCascadePlacement({
      anchorLeft: cardRect.left,
      anchorRight: cardRect.right,
      width: THINKING_MENU_WIDTH,
      viewportWidth: boundaryRight,
      preferredSide: hoverCardSide,
    });
    setThinkingMenuStyle({
      position: 'fixed',
      left,
      // Cascade from the row that opened the menu, not from the card top, so the
      // two panels stay visually attached.
      top: trigger.getBoundingClientRect().top,
      width: THINKING_MENU_WIDTH,
      zIndex: 10002,
    });
    setIsThinkingMenuOpen(true);
  };

  const openContextWindowMenu = (trigger: HTMLElement) => {
    cancelHoverClose();
    setIsThinkingMenuOpen(false);
    if (isContextWindowMenuOpen || !hoverCardRef.current) return;
    const cardRect = hoverCardRef.current.getBoundingClientRect();
    const { boundaryRight } = resolvePortalHorizontalBounds();
    const { left } = resolveNestedCascadePlacement({
      anchorLeft: cardRect.left,
      anchorRight: cardRect.right,
      width: CONTEXT_WINDOW_MENU_WIDTH,
      viewportWidth: boundaryRight,
      preferredSide: hoverCardSide,
    });
    setContextWindowMenuStyle({
      position: 'fixed',
      left,
      top: trigger.getBoundingClientRect().top,
      width: CONTEXT_WINDOW_MENU_WIDTH,
      zIndex: 10002,
    });
    setIsContextWindowMenuOpen(true);
  };

  const renderModelItem = (model: Model, groupedChild = false) => {
    const selected = isSelected(model);
    const agenticBlocked = isModelAgenticBlocked(model);
    const restricted = model.accessible === false;
    const busy = model.busy === true;
    const accountUnavailable = model.isServerModel === true && accountConnectionState !== null;
    const blocked = restricted || agenticBlocked || busy || accountUnavailable;
    const hasThinkingProtocol = supportsConfigurableModelThinkingProtocol(model);
    const showCostMultiplierColumn = !groupedChild && (
      visibleGroup === ModelSelectorGroup.Server
      || (!shouldShowGroupTabs && model.isServerModel === true)
    );

    // English badge labels are about twice as wide; keep their icons (with
    // tooltips) so the custom tag and the model name keep their room.
    const language = i18nService.getLanguage();
    const iconOnlyBadges = language === 'en';
    const customTagLabel = model.customTag ? resolveModelCustomTagLabel(model.customTag, language) : undefined;

    const showCostMultiplier = showCostMultiplierColumn
      && model.costMultiplier != null
      && (model.costMultiplier > 0 || !!model.presetId || model.limitedFreeActive === true);
    const costMultiplierLabel = showCostMultiplier
      ? `x${model.costMultiplier?.toFixed(2)}`
      : undefined;

    // Server rows show per-model brand icons and a cost-multiplier column.
    // Provider-grouped rows omit the repeated brand icon (owned by the section
    // header above) and reclaim full width for model names.
    const rowGridClass = groupedChild
      ? 'grid-cols-[minmax(0,1fr)_auto_16px] gap-x-1.5 px-2 py-1.5'
      : showCostMultiplierColumn
        ? 'grid-cols-[20px_minmax(0,1fr)_auto_40px_16px] gap-x-1 px-2.5 py-2'
        : 'grid-cols-[20px_minmax(0,1fr)_auto_16px] gap-x-1 px-2.5 py-2';
    const rowStateClass = accountUnavailable
      ? 'cursor-not-allowed opacity-60'
      : busy
        ? 'cursor-not-allowed'
        : blocked
          ? 'cursor-pointer opacity-60 hover:bg-surface-raised'
          : selected
            ? (groupedChild ? 'bg-primary/10 text-foreground' : 'bg-surface-raised')
            : (groupedChild ? 'hover:bg-surface-raised/70 hover:text-foreground' : 'hover:bg-surface-raised');

    return (
      <button
        ref={selected ? selectedItemRef : undefined}
        type="button"
        key={getModelIdentityKey(model)}
        disabled={accountUnavailable}
        onClick={() => handleModelSelect(model)}
        onMouseEnter={(event) => handleModelHover(model, event.currentTarget)}
        onMouseLeave={handleModelHoverEnd}
        onFocus={(event) => handleModelHover(model, event.currentTarget, 0)}
        onBlur={handleModelHoverEnd}
        aria-disabled={blocked}
        aria-haspopup={thinkingSelectionEnabled && hasThinkingProtocol ? 'menu' : undefined}
        className={`grid w-full ${rowGridClass} items-center rounded-lg text-left text-foreground transition-colors ${rowStateClass}`}
      >
        {!groupedChild && (
          <span className={`flex h-5 w-5 shrink-0 items-center justify-center text-secondary ${busy ? 'opacity-50 grayscale' : ''}`}>
            {renderProviderIcon(model)}
          </span>
        )}
        <span
          className={`min-w-0 truncate text-[13px] leading-5 ${
            selected
              ? 'font-medium text-foreground'
              : groupedChild
                ? 'font-normal text-foreground/85'
                : 'font-normal'
          } ${busy ? 'text-secondary opacity-50' : ''}`}
          title={hasModelHoverDetails(model) ? undefined : model.name}
        >
          {model.presetId ? modelPresetName(model.presetId) : model.name}
        </span>
        <span className="flex min-w-0 max-w-[168px] items-center gap-1 overflow-hidden">
          {model.presetId && restricted && model.restrictionHint && (
            <span className="max-w-full truncate text-[10px] text-secondary" title={model.restrictionHint}>{model.restrictionHint}</span>
          )}
          {!model.presetId && model.limitedFreeActive && (
            <span className="inline-flex min-w-0 max-w-full items-center gap-[3px] whitespace-nowrap rounded-full bg-red-500/10 px-1.5 py-0.5 text-[10px] leading-none text-red-600 dark:text-red-400" title={i18nService.t('modelLimitedFreeBadge')}>
              <GiftIcon className="h-3 w-3 shrink-0" strokeWidth={1.8} aria-hidden="true" />
              {!iconOnlyBadges && <span className="truncate">{i18nService.t('modelLimitedFreeBadge')}</span>}
            </span>
          )}
          {model.subscriptionPriority && (
            <span className="inline-flex min-w-0 max-w-full items-center gap-[3px] whitespace-nowrap rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10px] leading-none text-amber-700 dark:text-amber-300" title={i18nService.t('modelSubscriptionPriorityHint')}>
              <VipDiamondLineIcon className="h-3.5 w-3.5 shrink-0" />
              {!iconOnlyBadges && <span className="truncate">{i18nService.t('modelSubscriptionPriorityBadge')}</span>}
            </span>
          )}
          {!busy && agenticBlocked && (
            <span className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-700 dark:text-amber-300" title={i18nService.t('modelSelectorAgenticVerifyingBadge')}>
              <ClockIcon className="h-3 w-3 shrink-0" />
              {!iconOnlyBadges && <span className="truncate">{i18nService.t('modelSelectorAgenticVerifyingBadge')}</span>}
            </span>
          )}
          {!model.presetId && model.isDshPluginModel && model.dshPluginBadge && (
            <span
              className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-indigo-500/10 px-1.5 py-0.5 text-[10px] leading-none text-indigo-600 dark:text-indigo-300"
              title={model.dshPluginBadge}
            >
              {model.dshPluginBadge}
            </span>
          )}
          {!model.presetId && model.customTag && (
            <span
              className="inline-flex shrink-0 items-center gap-[3px] whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] leading-none"
              style={modelCustomTagStyle(model.customTag.color)}
              title={resolveModelCustomTagHint(model.customTag, language)}
            >
              {model.customTag.iconUrl && (
                <img src={model.customTag.iconUrl} alt="" className="h-3 w-3 shrink-0 object-contain" aria-hidden="true" />
              )}
              {customTagLabel && <span>{customTagLabel}</span>}
            </span>
          )}
        </span>
        {showCostMultiplierColumn && (
          <span className={`min-w-0 truncate text-left text-[11px] leading-4 tabular-nums text-secondary ${busy ? 'opacity-50' : ''}`} title={costMultiplierLabel}>
            {costMultiplierLabel}
          </span>
        )}
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">
          {restricted && !agenticBlocked && !busy && (
            <LockClosedIcon className="h-3.5 w-3.5 text-secondary" />
          )}
          {selected && !blocked && (
            <CheckIcon className="h-4 w-4 text-primary" strokeWidth={2.5} />
          )}
        </span>
      </button>
    );
  };

  const toggleProviderSection = (providerKey: string) => {
    setCollapsedProviders((prev) => {
      const next = new Set(prev);
      if (next.has(providerKey)) {
        next.delete(providerKey);
      } else {
        next.add(providerKey);
      }
      return next;
    });
  };

  const renderProviderSectionHeader = (
    section: ModelProviderSection,
    options: { collapsible: boolean; collapsed: boolean; isPlugin: boolean },
  ) => {
    const { collapsible, collapsed, isPlugin } = options;
    const fullLabel = formatModelProviderLabel({
      provider: section.providerLabel,
      providerHost: section.providerHost,
      isUnnamedCustomProvider: section.isUnnamedCustomProvider,
    });
    const showUnnamedHost = section.isUnnamedCustomProvider && Boolean(section.providerHost);
    const headerContent = (
      <>
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-foreground">
            {renderProviderBadgeIcon(section.providerKey, {
              isCustomSlot: section.isCustomProviderSlot,
              isPlugin,
            })}
          </span>
          <span className="min-w-0 truncate text-[13px] font-semibold leading-5 text-foreground">
            {section.providerLabel}
          </span>
          {showUnnamedHost && (
            <>
              <span className="shrink-0 text-[11px] leading-4 text-secondary/70" aria-hidden="true">·</span>
              <span className="min-w-0 truncate font-mono text-[11px] font-normal leading-4 text-secondary">
                {section.providerHost}
              </span>
            </>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="rounded-full bg-surface px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-secondary">
            {section.items.length}
          </span>
          {collapsible && (
            <ChevronDownIcon
              className={`h-3.5 w-3.5 shrink-0 text-secondary transition-transform ${collapsed ? '-rotate-90' : ''}`}
              aria-hidden="true"
            />
          )}
        </span>
      </>
    );

    const barClassName = 'flex w-full items-center justify-between gap-2 rounded-lg bg-surface-raised/80 px-2.5 py-1.5 text-left transition-colors';
    return (
      <div
        data-provider-section-header=""
        className="sticky top-0 z-10 bg-surface pb-1 pt-1.5 data-[stuck]:border-b data-[stuck]:border-border-subtle/80"
      >
        {collapsible ? (
          <button
            type="button"
            aria-expanded={!collapsed}
            title={fullLabel}
            onClick={() => toggleProviderSection(section.providerKey)}
            className={`${barClassName} hover:bg-surface-raised`}
          >
            {headerContent}
          </button>
        ) : (
          <div title={fullLabel} className={barClassName}>
            {headerContent}
          </div>
        )}
      </div>
    );
  };

  // The server orders models by entitlement before applying busy availability.
  // Preserve that order so a service outage cannot move a model to the bottom.
  const renderModelRows = (models: Model[]) => {
    if (!shouldGroupVisibleModelsByProvider) {
      return models.map(model => renderModelItem(model, false));
    }
    const grouped = groupModelsByProvider(models);
    const collapsible = grouped.length >= 2;
    const isPlugin = visibleGroup === ModelSelectorGroup.DshPlugin;
    return grouped.map((section, index) => {
      const collapsed = collapsible && collapsedProviders.has(section.providerKey);
      return (
        <div
          key={section.providerKey || `provider-group-${index}`}
          data-provider-section=""
          className={index > 0 ? 'mt-2' : undefined}
        >
          {section.providerLabel && renderProviderSectionHeader(section, {
            collapsible,
            collapsed,
            isPlugin,
          })}
          {!collapsed && (
            <div className="ml-[18px] mt-0.5 space-y-0.5 border-l border-border-subtle pl-2">
              {section.items.map(model => renderModelItem(model, true))}
            </div>
          )}
        </div>
      );
    });
  };

  const renderMoreModelsSection = () => {
    if (visibleSections.moreModels.length === 0) return null;
    const handleToggle = () => {
      const nextExpanded = !moreModelsExpanded;
      revealMoreModelsOnExpandRef.current = nextExpanded;
      setMoreModelsExpanded(nextExpanded);
    };
    return (
      <div ref={moreModelsSectionRef}>
        <button
          type="button"
          aria-expanded={moreModelsExpanded}
          onClick={handleToggle}
          // A quiet expander rather than a filled bar, so it never reads as the
          // (gray) selected row sitting right above it.
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12px] font-medium leading-5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
        >
          <span>{i18nService.t('modelSelectorMoreModels')}</span>
          <ChevronDownIcon
            className={`h-4 w-4 shrink-0 text-secondary transition-transform ${moreModelsExpanded ? 'rotate-180' : ''}`}
          />
        </button>
        {moreModelsExpanded && renderModelRows(visibleSections.moreModels)}
      </div>
    );
  };

  const renderHoverCard = () => {
    if (!hoveredModel) return null;
    const hasThinkingProtocol = supportsConfigurableModelThinkingProtocol(hoveredModel);
    const thinkingConfigurable = thinkingSelectionEnabled && canConfigureModelThinking(hoveredModel);
    const showThinkingBadge = !!hoveredModel.presetId || hoveredModel.supportsThinking;
    const showProviderDetails = !hoveredModel.isServerModel
      && !hoveredModel.presetId
      && Boolean(hoveredModel.provider?.trim() || hoveredModel.providerHost?.trim());
    const hoveredProviderKey = hoveredModel.providerKey?.trim() ?? '';
    const isHoveredCustomSlot = hoveredProviderKey.startsWith('custom_');
    const hoveredContextWindowLabel = !hoveredModel.isServerModel && hoveredModel.contextWindow
      ? formatCompactTokenCount(hoveredModel.contextWindow)
      : undefined;
    const card = (
      <div
        ref={hoverCardRef}
        style={hoverCardStyle}
        onMouseEnter={cancelHoverClose}
        onMouseLeave={handleModelHoverEnd}
        onFocus={cancelHoverClose}
        onBlur={handleModelHoverEnd}
        className="w-[236px] rounded-xl border border-border bg-surface p-3 shadow-popover pointer-events-auto"
      >
        <div className="break-words text-[13px] font-semibold leading-5 text-foreground">
          {hoveredModel.presetId ? modelPresetName(hoveredModel.presetId) : hoveredModel.name}
        </div>
        {showProviderDetails && (
          <div className="mt-2 space-y-1.5 rounded-lg border border-border/60 bg-surface-raised/60 px-2.5 py-2">
            {hoveredModel.provider?.trim() && (
              <div className="flex items-center justify-between gap-2 text-[11px] leading-4">
                <span className="shrink-0 text-secondary">{i18nService.t('modelHoverProviderLabel')}</span>
                <span className="flex min-w-0 items-center gap-1 font-medium text-foreground">
                  <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-secondary">
                    {renderProviderBadgeIcon(hoveredProviderKey, {
                      isCustomSlot: isHoveredCustomSlot,
                      isPlugin: hoveredModel.isDshPluginModel === true,
                      className: HOVER_CARD_PROVIDER_ICON_CLASS_NAME,
                    })}
                  </span>
                  <span className="truncate">{hoveredModel.provider.trim()}</span>
                </span>
              </div>
            )}
            {hoveredModel.providerHost?.trim() && (
              <div className="flex items-center justify-between gap-2 text-[11px] leading-4">
                <span className="shrink-0 text-secondary">{i18nService.t('modelHoverEndpointHostLabel')}</span>
                <span className="min-w-0 truncate font-mono text-secondary" title={hoveredModel.providerHost.trim()}>
                  {hoveredModel.providerHost.trim()}
                </span>
              </div>
            )}
            {hoveredModel.id && (
              <div className="border-t border-border/60 pt-1.5">
                <div className="text-[10px] leading-3 text-secondary">{i18nService.t('modelHoverModelIdLabel')}</div>
                <div className="mt-0.5 break-all font-mono text-[11px] leading-4 text-foreground">
                  {hoveredModel.id}
                </div>
              </div>
            )}
            {hoveredContextWindowLabel && (
              <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-1.5 text-[11px] leading-4">
                <span className="shrink-0 text-secondary">{i18nService.t('modelHoverContextWindowLabel')}</span>
                <span className="font-mono text-foreground">{hoveredContextWindowLabel}</span>
              </div>
            )}
          </div>
        )}
        {hoveredModel.busy && (
          <div className="mt-2 border-t border-border pt-2">
            <p className="flex items-start gap-1.5 text-[11px] leading-4 text-red-600 dark:text-red-400">
              <BusyModelIcon className="h-4 w-4 shrink-0" />
              <span>{i18nService.t('modelBusyHint')}</span>
            </p>
          </div>
        )}
        {!hoveredModel.busy && hoveredModel.subscriptionPriority && (
          <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-300 leading-4">{i18nService.t('modelSubscriptionPriorityHint')}</div>
        )}
        {!hoveredModel.presetId && hoveredModel.customTag && (
          <div className="mt-1 text-[11px] leading-4" style={{ color: modelCustomTagStyle(hoveredModel.customTag.color).color }}>
            {resolveModelCustomTagHint(hoveredModel.customTag, i18nService.getLanguage())}
          </div>
        )}
        {hoveredModel.presetId && hoveredModel.accessible === false && hoveredModel.restrictionHint && (
          <div className="mt-1 text-[11px] text-secondary leading-4">{hoveredModel.restrictionHint}</div>
        )}
        {hoveredModel.description && (
          <div className="mt-1 text-[11px] text-secondary leading-4">{hoveredModel.description}</div>
        )}
        {isModelAgenticBlocked(hoveredModel) && (
          <div className="mt-2 rounded-lg bg-amber-500/10 px-2 py-1.5 text-[11px] leading-4 text-amber-700 dark:text-amber-300">
            {i18nService.t('serverModelAgenticNotReady')}
          </div>
        )}
        {hoveredModel.costMultiplier != null && hoveredModel.costMultiplier > 0 && (
          <div className="mt-2 text-[11px] text-secondary">
            ({i18nService.t('modelCostMultiplierLabel')} x{hoveredModel.costMultiplier.toFixed(2)})
          </div>
        )}
        {(hoveredModel.supportsImage || showThinkingBadge) && (
          <div className="mt-1.5 flex items-center gap-3 text-[11px] text-emerald-600 dark:text-emerald-400">
            {hoveredModel.supportsImage && (
              <span className="flex items-center gap-1">
                <span>✓</span>
                <span>{i18nService.t('modelSupportsImageInputBadge')}</span>
              </span>
            )}
            {showThinkingBadge && (
              <span className="flex items-center gap-1">
                <span>✓</span>
                <span>{i18nService.t('modelSupportsThinkingBadge')}</span>
              </span>
            )}
          </div>
        )}
        {thinkingSelectionEnabled && hasThinkingProtocol && hoveredModel.thinkingConfig && (
          <button
            ref={thinkingMenuTriggerRef}
            type="button"
            disabled={!thinkingConfigurable}
            aria-disabled={!thinkingConfigurable}
            onClick={(event) => openThinkingMenu(event.currentTarget)}
            onMouseEnter={(event) => openThinkingMenu(event.currentTarget)}
            onFocus={(event) => openThinkingMenu(event.currentTarget)}
            aria-haspopup="menu"
            aria-expanded={isThinkingMenuOpen}
            // Bleeds into the card padding so the label still lines up with the
            // text above it while the hover highlight keeps some breathing room.
            className={`-mx-1.5 mt-1.5 flex w-[calc(100%+12px)] items-center justify-between rounded-lg px-1.5 py-2 text-left text-[12px] transition-colors ${
              thinkingConfigurable
                ? `text-foreground ${isThinkingMenuOpen ? 'bg-surface-raised' : 'hover:bg-surface-raised'}`
                : 'cursor-not-allowed text-secondary opacity-60'
            }`}
          >
            <span>{i18nService.t('modelThinkingStrength')}</span>
            <span className="flex items-center gap-1 font-medium">
              {thinkingLabelForModel(hoveredModel)}
              {thinkingConfigurable
                ? <ChevronRightIcon className="h-3.5 w-3.5 text-secondary" />
                : <LockClosedIcon className="h-3.5 w-3.5 text-secondary" />}
            </span>
          </button>
        )}
        {allowContextWindowSelection && hoveredModel.isServerModel && !!hoveredModel.contextWindowOptions?.length && (
          <ModelContextWindowControl key={`${getModelIdentityKey(hoveredModel)}:${auth.user?.id}:${auth.user?.accountMode}:${auth.quota?.enterpriseId}`} model={hoveredModel}
            sessionId={contextWindowSessionId} isSelected={isSelected(hoveredModel)}
            disabled={disabled || contextWindowDisabled || hoveredModel.accessible === false || hoveredModel.busy === true}
            isOpen={isContextWindowMenuOpen} menuStyle={contextWindowMenuStyle} menuRef={contextWindowMenuRef}
            onOpen={openContextWindowMenu} onInteract={cancelHoverClose} onSelectModel={() => handleModelSelect(hoveredModel)} />
        )}
        {!thinkingSelectionEnabled && hasThinkingProtocol && hoveredModel.thinkingConfig && (
          <div className="mt-1.5 flex items-center justify-between py-2 text-[12px] text-foreground">
            <span>{i18nService.t('modelThinkingStrength')}</span>
            <span className="font-medium">{thinkingLabelForModel(hoveredModel)}</span>
          </div>
        )}
      </div>
    );
    return createPortal(card, document.body);
  };

  const renderThinkingMenu = () => {
    const config = hoveredModel?.thinkingConfig;
    if (!thinkingSelectionEnabled || !hoveredModel || !config || !isThinkingMenuOpen
      || !canConfigureModelThinking(hoveredModel)) return null;
    const selectedLevel = presetUsesDefaultThinking(hoveredModel)
      ? undefined : resolveThinkingLevel(hoveredModel) ?? config.defaultLevel;
    return createPortal(
      <div
        ref={thinkingMenuRef}
        style={thinkingMenuStyle}
        onMouseEnter={cancelHoverClose}
        onMouseLeave={handleModelHoverEnd}
        onFocus={cancelHoverClose}
        onBlur={handleModelHoverEnd}
      >
        <ModelThinkingMenu
          config={config}
          selectedLevel={selectedLevel}
          onSelect={(level) => handleThinkingLevelSelect(hoveredModel, level)}
          onEscape={() => setIsThinkingMenuOpen(false)}
        />
      </div>,
      document.body,
    );
  };

  const renderGroupTabs = () => (
    <div className="border-b border-border/60 p-2">
      <div className="flex rounded-lg bg-surface-raised p-0.5" role="tablist" aria-label={i18nService.t('model')}>
        {modelGroups.map(group => {
          const active = visibleGroup === group.key;
          return (
            <button
              type="button"
              key={group.key}
              role="tab"
              aria-selected={active}
              onClick={() => {
                setActiveGroup(group.key);
                setMoreModelsExpanded(
                  selectedModel?.moreModel === true && getModelGroup(selectedModel) === group.key,
                );
              }}
              className={`flex min-w-0 flex-1 items-center justify-center rounded-md px-2 py-1.5 text-[12px] leading-4 transition-colors ${
                active
                  ? 'bg-surface font-semibold text-foreground shadow-sm'
                  : 'font-medium text-secondary hover:text-foreground'
              }`}
            >
              <span className="truncate">{group.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  const handleOpenModelSettings = () => {
    setIsOpen(false);
    window.dispatchEvent(new CustomEvent<AppDeepLinkTarget>(AppDeepLinkEvent.Navigate, {
      detail: { kind: 'settings', tab: SettingsTabId.Model },
    }));
  };

  const handleFooterJumpToSelected = () => {
    if (!selectedModel || !selectedModelGroup) return;
    setActiveGroup(selectedModelGroup);
    const selectedProviderKey = selectedModel.providerKey?.trim();
    if (selectedProviderKey) {
      setCollapsedProviders((prev) => {
        if (!prev.has(selectedProviderKey)) return prev;
        const next = new Set(prev);
        next.delete(selectedProviderKey);
        return next;
      });
    }
    setScrollToSelectedTick(tick => tick + 1);
  };

  const renderCurrentModelFooter = () => {
    if (!showCurrentModelFooter) return null;
    const selectedName = selectedModel
      ? (selectedModel.presetId ? modelPresetName(selectedModel.presetId) : selectedModel.name)
      : '';
    const inOtherGroup = selectedModelGroup !== null && selectedModelGroup !== visibleGroup;
    const footerTitle = selectedName
      ? (customProviderName ? `${selectedName} · ${customProviderName}` : selectedName)
      : undefined;
    return (
      <div className="flex items-center border-t border-border/60">
        {selectedModel && selectedModelGroup ? (
          <button
            type="button"
            title={footerTitle}
            onClick={handleFooterJumpToSelected}
            className="flex min-w-0 flex-1 items-center gap-1.5 px-3 py-2 text-left transition-colors hover:bg-surface-raised"
          >
            <span className="shrink-0 text-[11px] leading-4 text-secondary">
              {i18nService.t('modelSelectorCurrentModel')}
            </span>
            <span className="min-w-0 truncate text-[12px] font-medium leading-4 text-foreground">
              {selectedName}
            </span>
            {customProviderName && (
              <>
                <span className="shrink-0 text-[11px] leading-4 text-secondary/70" aria-hidden="true">·</span>
                <span className="min-w-0 max-w-[120px] truncate text-[11px] leading-4 text-secondary">
                  {customProviderName}
                </span>
              </>
            )}
            {inOtherGroup && <ChevronRightIcon className="ml-auto h-3 w-3 shrink-0 text-secondary" />}
          </button>
        ) : (
          <div className="flex-1 px-3 py-2 text-[11px] leading-4 text-secondary">
            {defaultLabel ?? i18nService.t('modelGroupUser')}
          </div>
        )}
        {showManageModelsAction && (
          <button
            type="button"
            onClick={handleOpenModelSettings}
            title={i18nService.t('modelSelectorManageModels')}
            aria-label={i18nService.t('modelSelectorManageModels')}
            className="mr-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
          >
            <Cog6ToothIcon className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  };

  const renderRestrictedPrompt = () => {
    if (!restrictedPrompt) return null;
    return (
      <ModelAccessPromptModal
        promptKind={restrictedPrompt}
        onClose={() => setRestrictedPrompt(null)}
        anchorRef={anchorAccessPrompt ? containerRef : undefined}
        onChooseModel={anchorAccessPrompt ? () => {
          setRestrictedPrompt(null);
          toggleOpen();
        } : undefined}
      />
    );
  };

  const dropdown = isOpen ? (
    <div
      ref={dropdownRef}
      style={portal ? portalStyle : { width: inPlacePlacement.width }}
      className={`${portal ? '' : `absolute ${dropdownPositionClass} ${dropdownAlignmentClass}`} bg-surface rounded-xl popover-enter shadow-popover z-50 border-border border overflow-hidden`}
    >
      {shouldShowGroupTabs && renderGroupTabs()}
      {connectionState && (
        <AccountConnectionNotice state={connectionState} className="w-full px-3 py-2 text-xs" disabled={disabled} />
      )}
      <div
        ref={scrollContainerRef}
        onScroll={shouldGroupVisibleModelsByProvider ? syncStickyProviderHeaders : undefined}
        style={{
          maxHeight: listMaxHeight,
          minHeight: stableListMinHeight !== undefined ? Math.min(stableListMinHeight, listMaxHeight) : undefined,
        }}
        className={`model-selector-scroll overflow-y-auto px-1.5 ${shouldGroupVisibleModelsByProvider ? 'pb-1.5 pt-0' : 'py-1'}`}
      >
        {defaultLabel && (
          <button
            type="button"
            onClick={() => handleModelSelect(null)}
            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors ${
              !selectedModel ? 'bg-surface-raised' : 'hover:bg-surface-raised'
            }`}
          >
            <span className={`truncate text-[13px] leading-5 ${!selectedModel ? 'font-medium' : 'font-normal'}`}>{defaultLabel}</span>
            {!selectedModel && <CheckIcon className="h-4 w-4 shrink-0 text-primary" strokeWidth={2.5} />}
          </button>
        )}
        {renderModelRows(visibleSections.primaryModels)}
        {renderMoreModelsSection()}
      </div>
      {renderCurrentModelFooter()}
    </div>
  ) : null;

  return (
    <div
      ref={containerRef}
      className={`relative ${iconOnly ? 'shrink-0' : 'w-fit min-w-0 max-w-full'} ${disabled ? 'cursor-wait' : 'cursor-pointer'}`}
    >
      <Tooltip
        className={iconOnly ? undefined : triggerMaxWidthClass}
        content={triggerTooltipContent}
        position={TooltipPosition.Top}
        delay={300}
        multiline
        disabled={(!iconOnly && !(hideCustomProviderName && Boolean(customProviderName))) || isOpen || Boolean(restrictedPrompt)}
      >
        <button
          type="button"
          disabled={disabled}
          onClick={toggleOpen}
          aria-label={iconOnly ? `${i18nService.t('model')}: ${triggerTooltipContent}` : undefined}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          className={`flex min-w-0 items-center overflow-hidden hover:bg-surface-raised text-foreground transition-colors disabled:opacity-70 disabled:cursor-wait ${triggerClassName} ${selectedModel?.busy ? 'text-secondary opacity-60 grayscale' : ''} ${isOpen ? 'bg-surface-raised' : ''}`}
        >
          {(iconOnly || selectedModel?.isServerModel) && (
            <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center text-secondary">
              {selectedModel ? renderProviderIcon(selectedModel) : <CustomProviderIcon className={MODEL_ICON_CLASS_NAME} />}
            </span>
          )}
          {!iconOnly && isPluginModelSelected && (
            <span
              className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-indigo-500/[0.09] px-1.5 text-[11px] font-medium leading-none text-indigo-700 ring-1 ring-inset ring-indigo-600/[0.12] dark:bg-indigo-400/[0.12] dark:text-indigo-200 dark:ring-indigo-300/[0.18]"
              title={customProviderName
                ? `${i18nService.t('modelGroupDshPlugin')} · ${customProviderName}`
                : i18nService.t('modelGroupDshPlugin')}
            >
              <span className="flex shrink-0 items-center" aria-hidden="true">
                <PuzzlePieceIcon className="h-3 w-3" />
              </span>
              <span className="shrink-0">{i18nService.t('modelSourceDshPlugin')}</span>
              {showCustomProviderName && (
                <>
                  <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
                  <span className="min-w-0 max-w-[120px] truncate">{customProviderName}</span>
                </>
              )}
            </span>
          )}
          {!iconOnly && isCustomModelSelected && (
            <span
              className="inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-emerald-600/[0.07] px-1.5 text-[11px] font-medium leading-none text-emerald-800 ring-1 ring-inset ring-emerald-700/[0.08] dark:bg-emerald-400/[0.08] dark:text-emerald-200 dark:ring-emerald-300/[0.12]"
              title={customProviderName
                ? `${i18nService.t('modelGroupUser')} · ${customProviderName}`
                : i18nService.t('modelGroupUser')}
            >
              <span className="flex shrink-0 items-center" aria-hidden="true">
                <CustomProviderIcon className="h-3 w-3" />
              </span>
              <span className="shrink-0">{i18nService.t('modelSourceCustom')}</span>
              {showCustomProviderName && (
                <>
                  <span className="shrink-0 opacity-50" aria-hidden="true">·</span>
                  <span className="min-w-0 max-w-[120px] truncate">{customProviderName}</span>
                </>
              )}
            </span>
          )}
          <span className={iconOnly ? 'sr-only' : `${triggerTextClassName} min-w-0 truncate`}>{selectedModel?.name ?? defaultLabel ?? ''}</span>
          {isModelAgenticBlocked(selectedModel) && (
            <ClockIcon
              className={`${iconOnly ? 'absolute right-0 top-0 h-2.5 w-2.5 rounded-full bg-surface' : 'h-3.5 w-3.5 shrink-0'} text-amber-600 dark:text-amber-300`}
              aria-label={i18nService.t('serverModelAgenticNotReady')}
            />
          )}
          {!iconOnly && <ChevronDownIcon className={`${triggerIconClassName} shrink-0 dark:text-claude-darkTextSecondary text-claude-textSecondary`} />}
        </button>
      </Tooltip>

      {portal && dropdown ? createPortal(dropdown, document.body) : dropdown}
      {renderHoverCard()}
      {renderThinkingMenu()}
      {renderRestrictedPrompt()}
    </div>
  );
};

export default ModelSelector;
