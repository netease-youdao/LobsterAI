import {
  ArrowTurnDownRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  PauseCircleIcon,
  PlayCircleIcon,
} from '@heroicons/react/24/outline';
import { ArrowUpIcon } from '@heroicons/react/24/solid';
import { AuthSubscriptionStatus } from '@shared/auth/constants';
import {
  type CoworkBrowserAnnotationBatch,
  type CoworkBrowserAnnotationMessageBatch,
  normalizeBrowserAnnotationBatches,
} from '@shared/cowork/browserAnnotations';
import { ProviderName } from '@shared/providers';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';

import { buildSessionTitleInput } from '../../../common/sessionTitle';
import {
  AttachmentIntakeErrorCode,
  AttachmentIntakeSource,
  StagedAttachmentKind,
} from '../../../shared/attachments/constants';
import type { CoworkStagedAttachmentInput } from '../../../shared/attachments/types';
import {
  CoworkBtwCommandValidationError,
  createCoworkBtwRunId,
  parseCoworkBtwCommand,
} from '../../../shared/cowork/btw';
import { COWORK_TEMP_SESSION_ID_PREFIX } from '../../../shared/cowork/constants';
import {
  type CoworkGoal,
  CoworkGoalActionKind,
  CoworkGoalActivation,
  CoworkGoalStatus,
} from '../../../shared/cowork/goal';
import {
  GoalCommandKind,
  parseGoalControlCommand,
} from '../../../shared/cowork/goalCommand';
import {
  formatCoworkImageAttachmentLimit,
} from '../../../shared/cowork/imageAttachments';
import type { CoworkLocalInput } from '../../../shared/cowork/inputAttachments';
import {
  type CoworkPastedTextBlock,
  createPastedTextAttachment,
  isPastedTextAttachment,
  shouldPasteAsTextCard,
} from '../../../shared/cowork/pastedText';
import {
  effectivePlanModeActive,
  parsePlanSlashCommand,
  PlanSlashCommandKind,
} from '../../../shared/cowork/planMode';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import {
  type CoworkPendingSteer,
  CoworkSteerDelivery,
  CoworkSteerStatus,
} from '../../../shared/cowork/steer';
import { DEFAULT_DSH_AGENT_PRESET_ID } from '../../../shared/dshEngine/hostConstants';
import { hasImageEditModel } from '../../../shared/imageEditing/availability';
import { MediaPreferenceMode } from '../../../shared/media/defaultPolicy';
import { modelPresetModelId } from '../../../shared/modelPresets/constants';
import { buildPptOutlineSystemPrompt, shouldUsePptOutlinePrompt } from '../../../shared/pptCreation/outline';
import { isManualContextWindowSession } from '../../../shared/providers/modelContextWindow';
import { SkinPackKitId } from '../../../shared/skin/kit';
import { ShortcutAction } from '../../config';
import { getImConnectorChatChip } from '../../data/mcpRegistry';
import {
  type AttachmentIntakeError,
  discardStagedAttachment,
  formatAttachmentIntakeError,
  intakeIncomingFiles,
  intakeNativePaths,
  openAttachmentPermissionSettings,
  pickAccessibleAttachmentFiles,
} from '../../services/attachmentIntake';
import { authService } from '../../services/auth';
import { configService, ConfigServiceEvent } from '../../services/config';
import { coworkService } from '../../services/cowork';
import { prepareBrowserAnnotationPayload } from '../../services/coworkBrowserAnnotationPayload';
import { buildCoworkCapabilitySelection } from '../../services/coworkCapabilitySelection';
import {
  CoworkPromptPayloadFailureCode,
  prepareCoworkPromptPayload,
  type PreparedCoworkPromptPayload,
} from '../../services/coworkPromptPayload';
import {
  DEFAULT_DSH_AGENT_PRESET_SETTINGS,
  DSH_AGENT_PRESET_SETTINGS_CHANGED_EVENT,
  DSH_PLUGINS_CHANGED_EVENT,
  type DshAgentPresetInfo,
  type DshAgentPresetSettings,
  dshHostService,
  loadDshAgentPresetSettings,
} from '../../services/dshHost';
import { getPortalPricingUrl } from '../../services/endpoints';
import { switchExpertInDraft } from '../../services/expertOnboarding';
import { i18nService } from '../../services/i18n';
import { imageEditUserPrompt } from '../../services/imageEditingPrompt';
import { getInstalledKitSkillIds } from '../../services/kitCapability';
import {
  LogReporterAction,
  LogReporterEntry,
  reportYdAnalyzer,
} from '../../services/logReporter';
import { setMediaPreference } from '../../services/mediaPreferences';
import { modelPresetName } from '../../services/modelPresets';
import { getOnboardingErrorCode, reportOnboardingAction } from '../../services/onboardingAnalytics';
import { activeTurnMessage, getNextTurnReason, hasUnsettledMedia } from '../../services/queuedFollowUpSelection';
import { resolveLocalizedText, skillService } from '../../services/skill';
import { getDraftAnalytics } from '../../services/usageAnalytics';
import { useMediaPreferences } from '../../services/useMediaPreferences';
import { type AppDispatch, RootState, store } from '../../store';
import { selectDraftPrompts } from '../../store/selectors/coworkSelectors';
import {
  AsrQuotaStatus,
  ensureAsrQuotaFreshForDay,
  getLocalAsrQuotaDayKey,
  resetAsrQuota,
} from '../../store/slices/asrQuotaSlice';
import {
  addDraftAttachment,
  addPendingSteer,
  clearDraftAttachments,
  clearDraftBrowserAnnotationBatches,
  clearDraftSelectedTextSnippets,
  COWORK_STEER_QUEUE_LIMIT,
  type DraftAttachment,
  PlanConfirmationState,
  removeDraftSelectedTextSnippet,
  removePendingSteer,
  removeRejectedSteer,
  setDraftAttachments,
  setDraftBrowserAnnotationBatches,
  setDraftCollaborationMode,
  setDraftKitIds,
  setDraftPrompt,
  setDraftSelectedTextSnippets,
  setDraftSkillIds,
  setPlanConfirmationHandled,
  setSteerDraft,
  updateCurrentSessionModelOverride,
  updateSessionGoal,
} from '../../store/slices/coworkSlice';
import { beginFollowUp, type FollowUpDraft, FollowUpPhase, type FollowUpSubmission, isFollowUpSending, removeFollowUp, setFollowUpPhase } from '../../store/slices/followUpSlice';
import { setActiveKitIds, toggleActiveKit } from '../../store/slices/kitSlice';
import type { Model } from '../../store/slices/modelSlice';
import { isSameModelIdentity } from '../../store/slices/modelSlice';
import { setActiveSkillIds, setSkills, toggleActiveSkill } from '../../store/slices/skillSlice';
import { CoworkCollaborationMode, CoworkImageAttachment, CoworkSessionStatusValue } from '../../types/cowork';
import type { MediaAttachmentRef } from '../../types/mediaGeneration';
import { Skill } from '../../types/skill';
import { getAgentDisplayName, usesManagedPresetAvatar } from '../../utils/agentDisplay';
import { applyOptimisticGoalCommand } from '../../utils/goalCommand';
import { getGoalSummary } from '../../utils/goalSummary';
import { getModelRefBillingSide, ModelBillingSide, toOpenClawModelRef } from '../../utils/openclawModelRef';
import { getCompactFolderName } from '../../utils/path';
import { AccountConnectionNotice } from '../AccountConnectionNotice';
import { getModelConnectionState } from '../accountConnectionState';
import AgentAvatarIcon from '../agent/AgentAvatarIcon';
import { useShortcutHint } from '../agentSidebar/useShortcutHint';
import { ImageEditDraftCard } from '../artifacts/imageEditor/ImageEditDraftCard';
import { useImageEditSubmission } from '../artifacts/imageEditor/useImageEditSubmission';
import Modal from '../common/Modal';
import { PromptFoldedTool, PromptSubmenuSide, resolvePromptSubmenuSide } from '../common/promptSubmenu';
import AgentPickerPopover, { type AgentPickerOption } from '../experts/AgentPickerPopover';
import EditIcon from '../icons/EditIcon';
import ForkBranchIcon from '../icons/ForkBranchIcon';
import GoalIcon from '../icons/GoalIcon';
import MagicIcon from '../icons/MagicIcon';
import PaperClipIcon from '../icons/PaperClipIcon';
import PlanModeIcon from '../icons/PlanModeIcon';
import PromptAddIcon from '../icons/PromptAddIcon';
import SidebarKitsIcon from '../icons/SidebarKitsIcon';
import SkillIcon from '../icons/SkillIcon';
import TaskPauseIcon from '../icons/TaskPauseIcon';
import TrashIcon from '../icons/TrashIcon';
import WorkingDirectoryIcon from '../icons/WorkingDirectoryIcon';
import XMarkIcon from '../icons/XMarkIcon';
import { KitsButton } from '../kits';
import ModelSelector, {
  isModelAgenticBlocked,
  ModelAccessPromptKind,
  ModelAccessPromptModal,
  type ModelSelectorChangeMeta,
  ModelSelectorGroup,
} from '../ModelSelector';
import { SkillsPopover } from '../skills';
import Tooltip, { TooltipAlign, TooltipPosition } from '../ui/Tooltip';
import {
  buildMentionedAgentRoutingPrompt,
  buildPromptMentionSegments,
  extractMentionedCollaboratorAgents,
  resolveAvailableCollaboratorAgents,
} from './agentMentionUtils';
import {
  buildSessionModelSelectionPatch,
  resolveAgentModelSelection,
  resolveAgentStartModel,
  resolveEffectiveModel,
  resolveModelThinkingLevel,
  useAgentSelectedModel,
} from './agentModelSelection';
import AttachmentCard from './AttachmentCard';
import { isImagePath } from './attachmentPaths';
import AttachmentPermissionBanner from './AttachmentPermissionBanner';
import BrowserAnnotationAttachmentBadge from './BrowserAnnotationAttachmentBadge';
import ChatLoginExperienceModal from './ChatLoginExperienceModal';
import { getClipboardAttachmentFiles, getCopiedMessageImageFiles } from './clipboardAttachments';
import { CoworkUiEvent } from './constants';
import { ContextChipTone } from './ContextChip';
import CoworkPageFileDropOverlay from './CoworkPageFileDropOverlay';
import { type CoworkWorktreeControl } from './coworkWorktreeControl';
import CoworkWorktreeMenuItem from './CoworkWorktreeMenuItem';
import { DesktopStopStatus } from './DesktopStopStatus';
import { DshAgentPresetMenuItem, DshAgentPresetPill } from './DshAgentPresetControl';
import FolderSelectorPopover from './FolderSelectorPopover';
import { getCaretPixelPosition } from './getCaretPosition';
import {
  type InlineContextChipItem,
  InlineContextChipLayer,
  useInlineContextChips,
} from './InlineContextChips';
import MediaMentionPicker from './MediaMentionPicker';
import {
  computeMediaLabels,
  extractMediaReferencesFromPrompt,
  type MediaLabel,
  MediaMentionSegmentKind,
  resolveMediaMentionTrigger,
} from './mediaMentionUtils';
import MediaModelPicker from './MediaModelPicker';
import { resolveCustomMediaModelBadge } from './mediaOverrideBadge';
import {
  resolveModelSwitchConfirmation,
  setModelSwitchConfirmSkipped,
} from './modelSwitchConfirm';
import ModelSwitchConfirmDialog from './ModelSwitchConfirmDialog';
import { hasFileTransfer, usePageFileDrop } from './pageFileDrop';
import { PastedTextAttachmentCard } from './PastedTextCards';
import PermissionModeSelector from './PermissionModeSelector';
import {
  getAttachmentAnalyticsParams,
  getKitAnalyticsParams,
  getModelAnalyticsParams,
  getPromptAnalyticsConversationState,
  getPromptAnalyticsSurface,
  getPromptTextAnalyticsParams,
  getSkillAnalyticsParams,
  type PromptAnalyticsSurface,
  reportPromptControlAction,
  reportPromptSubmit,
} from './promptAnalytics';
import {
  collectPromptHistoryEntries,
  type PromptHistoryBrowse,
  PromptHistoryDirection,
  resolvePromptHistoryStep,
} from './promptHistory';
import { RecoveredSteers } from './RecoveredSteers';
import { buildSelectedKitContextPrompt } from './selectedKitContextPrompt';
import { buildSelectedSkillRoutingPrompt } from './selectedSkillRoutingPrompt';
import SelectedTextSnippetBadge from './SelectedTextSnippetBadge';
import { matchesSendShortcut } from './sendShortcut';
import { usePersistAgentModelSelection } from './usePersistAgentModelSelection';
import { useCoworkVoiceInput } from './voiceInput/useCoworkVoiceInput';
import { useVoiceInputShortcut } from './voiceInput/useVoiceInputShortcut';
import VoiceInputButton from './voiceInput/VoiceInputButton';
import VoiceInputRecordingStatus from './voiceInput/VoiceInputRecordingStatus';
import { getCoworkVoiceRecordingUiState } from './voiceInput/voiceInputUiState';

const logPromptModelSelection = (
  level: 'debug' | 'warn',
  message: string,
): void => {
  if (level === 'warn') {
    console.warn(`[CoworkPromptInput] ${message}`);
  } else {
    console.debug(`[CoworkPromptInput] ${message}`);
  }
  try {
    window.electron?.log?.fromRenderer?.(level, 'CoworkPromptInput', message.slice(0, 500));
  } catch {
    // Diagnostics must never interrupt model selection.
  }
};

const logCoworkSteer = (
  level: 'debug' | 'warn' | 'error',
  message: string,
  error?: unknown,
): void => {
  const taggedMessage = `[CoworkSteer] ${message}`;
  if (level === 'error') {
    console.error(taggedMessage, error);
  } else if (level === 'warn') {
    console.warn(taggedMessage);
  } else {
    console.debug(taggedMessage);
  }

  const persistedMessage = error === undefined
    ? message
    : `${message} error=${error instanceof Error ? error.message : String(error)}`;
  try {
    window.electron?.log?.fromRenderer?.(
      level,
      'CoworkSteer',
      persistedMessage.replace(/\s+/g, ' ').trim().slice(0, 500),
    );
  } catch {
    // Diagnostics must never interrupt queued follow-up handling.
  }
};

const summarizePromptShape = (prompt: string): string => {
  const lines = prompt.length > 0 ? prompt.split('\n') : [];
  const blankLines = lines.filter(line => line.trim().length === 0).length;
  const orderedListLines = lines.filter(line => /^\s*\d+\.\s+/.test(line)).length;
  return `chars=${prompt.length}, lines=${lines.length}, blankLines=${blankLines}, orderedListLines=${orderedListLines}`;
};

const SteerQueueStatusIcon: React.FC<React.SVGProps<SVGSVGElement>> = ({ className, ...props }) => (
  <svg
    className={className}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.45"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    {...props}
  >
    <path d="M3.75 3.5v6.7c0 .86.7 1.55 1.55 1.55h6.45" />
    <path d="m10.15 10.1 1.65 1.65-1.65 1.65" />
    <path d="M5.75 5.6h4" />
    <path d="M5.75 7.9h3" />
  </svg>
);

const SteerQueueIcon: React.FC<React.SVGProps<SVGSVGElement>> = ({ className, ...props }) => (
  <svg
    className={className}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    {...props}
  >
    <path d="M3.5 3.5v3.25c0 1.52 1.23 2.75 2.75 2.75h6" />
    <path d="m10.25 7.75 1.75 1.75-1.75 1.75" />
  </svg>
);

const getModelAnalyticsSource = (model: Model, selectorGroup: ModelSelectorChangeMeta['group']): string => {
  if (model.isServerModel || model.providerKey === ProviderName.LobsteraiServer || selectorGroup === ModelSelectorGroup.Server) {
    return 'package';
  }
  return 'custom';
};

const reportModelSelected = (
  model: Model,
  selectorGroup: ModelSelectorChangeMeta['group'],
  target: 'agent' | 'session',
  agentId: string,
  sessionId?: string,
): void => {
  void reportYdAnalyzer({
    action: LogReporterAction.ModelSelected,
    modelId: model.id,
    modelName: model.name,
    modelSource: getModelAnalyticsSource(model, selectorGroup),
    providerKey: model.providerKey,
    provider: model.provider,
    selectorGroup,
    target,
    agentId,
    sessionId,
    isServerModel: model.isServerModel === true,
  });
};

// CoworkAttachment is aliased from the Redux-persisted DraftAttachment type
// so that attachment state survives view switches (cowork ↔ skills, etc.)
type CoworkAttachment = DraftAttachment;

const showToast = (message: string): void => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
};

const DEFAULT_FREE_ASR_LIMIT_SECONDS = 20 * 60;
const DEFAULT_SUBSCRIBED_ASR_LIMIT_SECONDS = 200 * 60;

const formatVoiceInputQuotaLimit = (seconds: number): string => {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  if (safeSeconds >= 3600 && safeSeconds % 3600 === 0) {
    return i18nService.t('voiceInputQuotaHours').replace('{count}', `${safeSeconds / 3600}`);
  }
  const minutes = Math.max(1, Math.ceil(safeSeconds / 60));
  return i18nService.t('voiceInputQuotaMinutes').replace('{count}', `${minutes}`);
};

const SEND_SHORTCUT_OPTIONS = [
  { value: 'Enter', label: 'Enter', labelMac: 'Enter' },
  { value: 'Shift+Enter', label: 'Shift+Enter', labelMac: 'Shift+Enter' },
  { value: 'Ctrl+Enter', label: 'Ctrl+Enter', labelMac: 'Cmd+Enter' },
  { value: 'Alt+Enter', label: 'Alt+Enter', labelMac: 'Option+Enter' },
] as const;

const isMacPlatform = navigator.platform.includes('Mac');

const ContextLabelMaxLength = {
  Folder: 20,
  Agent: 16,
  DefaultFolder: 30,
} as const;

const LARGE_TOOLBAR_COMPACT_WIDTH = 520;
const LARGE_TOOLBAR_COMPACT_WITH_MEDIA_PILL_WIDTH = 600;
type GoalInputMode = 'start' | 'set';

const truncateDisplayText = (value: string, maxLength: number): string => {
  const trimmed = value.trim();
  const characters = Array.from(trimmed);
  if (characters.length <= maxLength) return trimmed;
  return `${characters.slice(0, maxLength).join('')}...`;
};

const getSendShortcutLabel = (value: string): string => {
  if (!value) return i18nService.t('shortcutNotSet');
  const option = SEND_SHORTCUT_OPTIONS.find(o => o.value === value);
  if (!option) return value;
  return isMacPlatform ? option.labelMac : option.label;
};

const isGoalArmedActive = (goal: CoworkGoal): boolean =>
  goal.status === CoworkGoalStatus.Active && goal.activation !== CoworkGoalActivation.Disarmed;

const isGoalRoundLimitReached = (goal: CoworkGoal): boolean =>
  typeof goal.maxGoalRounds === 'number'
  && typeof goal.continuationTurns === 'number'
  && goal.continuationTurns >= goal.maxGoalRounds;

const AgentContextAvatar: React.FC<{ agent: AgentPickerOption; className?: string }> = ({ agent, className = 'h-4 w-4' }) => {
  return (
    <AgentAvatarIcon
      value={agent.icon}
      expertFallback={usesManagedPresetAvatar(agent)}
      className={className}
      iconClassName={className}
      inheritColor
    />
  );
};

export interface CoworkPromptInputRef {
  openModelSelector: () => void;
  isModelChangePending: () => boolean;
  /** 设置输入框值 */
  setValue: (value: string, inputSource?: 'template', selectRange?: { start: number; end: number }) => void;
  /** 设置图片附件（用于重新编辑消息时还原图片） */
  setImageAttachments: (images: CoworkImageAttachment[]) => void;
  /** 设置选中的 assistant 文本片段（用于重新编辑消息时还原上下文） */
  setSelectedTextSnippets: (snippets: CoworkSelectedTextSnippet[]) => void;
  /** 追加粘贴文本卡片（用于重新编辑消息时还原大段粘贴） */
  addPastedTexts: (blocks: CoworkPastedTextBlock[]) => void;
  retryFollowUp: (submission: FollowUpSubmission) => void;
  editFollowUp: (submission: FollowUpSubmission) => void;
  /** 聚焦输入框 */
  focus: () => void;
  /** 以当前草稿（文本/附件/浏览器注释）触发一次提交，等价于点击发送按钮 */
  submit: () => void;
}

interface CoworkPromptInputProps {
  analyticsSurface?: PromptAnalyticsSurface;
  onSubmit: (
    prompt: string,
    skillPrompt?: string,
    imageAttachments?: CoworkImageAttachment[],
    mediaReferences?: MediaAttachmentRef[],
    selectedTextSnippets?: CoworkSelectedTextSnippet[],
    browserAnnotations?: CoworkBrowserAnnotationMessageBatch[],
    collaborationMode?: CoworkCollaborationMode,
    localInput?: CoworkLocalInput,
    titleInput?: string,
    stagedAttachments?: CoworkStagedAttachmentInput[],
    submissionId?: string,
  ) => boolean | void | Promise<boolean | void>;
  onFollowUpBegin?: () => void;
  onStop?: () => void | Promise<void>;
  isStreaming?: boolean;
  placeholder?: string;
  disabled?: boolean;
  permissionDisabled?: boolean;
  submitDisabled?: boolean;
  size?: 'normal' | 'large' | 'compact';
  workingDirectory?: string;
  onWorkingDirectoryChange?: (dir: string) => void;
  showFolderSelector?: boolean;
  /** Worktree state and callbacks for the home composer's add menu; omitted on other composers. */
  worktreeControl?: CoworkWorktreeControl;
  showModelSelector?: boolean;
  showAgentSelector?: boolean;
  dshAgentPreset?: string;
  onDshAgentPresetChange?: (presetId: string) => void;
  showReadOnlyContext?: boolean;
  readOnlyContextTrailingText?: string;
  /** Optional replacement for the centered footer row below the active-session composer. */
  readOnlyContextFooter?: React.ReactNode;
  onManageSkills?: () => void;
  onManageKits?: () => void;
  sessionId?: string;
  draftKeyOverride?: string;
  contextUsageControl?: React.ReactNode;
  goal?: CoworkGoal | null;
  onGoalCommand?: (command: string) => boolean | void | Promise<boolean | void>;
  onBtwCommand?: (question: string) => boolean | Promise<boolean>;
  goalStatusBarPortalTarget?: HTMLElement | null;
  goalStatusBarAttached?: boolean;
  steerPreviewPortalTarget?: HTMLElement | null;
  canSteer?: boolean;
  /** When true, hides attachment/skill buttons but keeps the input box visible (disabled) */
  remoteManaged?: boolean;
  showNewUserWelcomeLoginOverlay?: boolean;
  onLoginPromptVisibilityChange?: (visible: boolean) => void;
  /**
   * A narrow card such as the desktop companion's quick panel: the media
   * picker moves into the add menu, with folder, agent and model controls
   * sharing one toolbar. The prompt starts as a single line and grows with its content.
   */
  narrow?: boolean;
  /**
   * When true, dragging files anywhere onto the page attaches them to this
   * composer and shows a full-page drop overlay instead of restricting drops
   * to the input box.
   */
  enablePageFileDrop?: boolean;
  /** Optional compact header slot rendered above attachments inside the composer box. */
  topSlot?: React.ReactNode;
}

const EMPTY_ATTACHMENTS: CoworkAttachment[] = [];
const EMPTY_SELECTED_TEXT_SNIPPETS: CoworkSelectedTextSnippet[] = [];
const EMPTY_BROWSER_ANNOTATION_BATCHES: CoworkBrowserAnnotationBatch[] = [];
const EMPTY_STEERS: CoworkPendingSteer[] = [];

const CoworkPromptInput = React.forwardRef<CoworkPromptInputRef, CoworkPromptInputProps>(
  (props, ref) => {
    const {
      onSubmit,
      onFollowUpBegin,
      onStop,
      isStreaming = false,
      placeholder = 'Enter your task...',
      disabled = false,
      permissionDisabled,
      submitDisabled = false,
      size = 'normal',
      workingDirectory = '',
      onWorkingDirectoryChange,
      showFolderSelector = false,
      worktreeControl,
      showModelSelector = false,
      showAgentSelector = false,
      dshAgentPreset,
      onDshAgentPresetChange,
      showReadOnlyContext = false,
      readOnlyContextTrailingText,
      readOnlyContextFooter,
      onManageSkills,
      onManageKits,
      sessionId,
      draftKeyOverride,
      contextUsageControl,
      goal,
      onGoalCommand,
      onBtwCommand,
      goalStatusBarPortalTarget,
      goalStatusBarAttached = true,
      steerPreviewPortalTarget,
      canSteer = false,
      remoteManaged = false,
      showNewUserWelcomeLoginOverlay = false,
      onLoginPromptVisibilityChange,
      narrow = false,
      enablePageFileDrop = false,
      topSlot,
      analyticsSurface,
    } = props;
    const dispatch = useDispatch<AppDispatch>();
    const [dshAgentPresets, setDshAgentPresets] = useState<DshAgentPresetInfo[]>([]);
    const [dshAgentPresetSettings, setDshAgentPresetSettings] = useState<DshAgentPresetSettings>(
      DEFAULT_DSH_AGENT_PRESET_SETTINGS,
    );

    useEffect(() => {
      let active = true;
      void loadDshAgentPresetSettings().then((loaded) => {
        if (active) setDshAgentPresetSettings(loaded);
      });
      const onSettingsChanged = (event: Event) => {
        const detail = (event as CustomEvent<DshAgentPresetSettings>).detail;
        if (active && detail) setDshAgentPresetSettings(detail);
      };
      window.addEventListener(DSH_AGENT_PRESET_SETTINGS_CHANGED_EVENT, onSettingsChanged);
      return () => {
        active = false;
        window.removeEventListener(DSH_AGENT_PRESET_SETTINGS_CHANGED_EVENT, onSettingsChanged);
      };
    }, []);

    useEffect(() => {
      let active = true;
      const loadPresets = async () => {
        try {
          const res = await dshHostService.listAgentPresets();
          if (active && res?.ok) {
            setDshAgentPresets(res.usablePresets);
          }
        } catch {
          // Best-effort progressive preset discovery.
        }
      };
      void loadPresets();
      const offConn = dshHostService.onConnectionChanged(() => void loadPresets());
      const offPlugins = dshHostService.onPluginsChanged(() => void loadPresets());
      const onLocalChange = () => void loadPresets();
      window.addEventListener(DSH_PLUGINS_CHANGED_EVENT, onLocalChange);
      return () => {
        active = false;
        offConn();
        offPlugins();
        window.removeEventListener(DSH_PLUGINS_CHANGED_EVENT, onLocalChange);
      };
    }, []);

    const draftKey = draftKeyOverride || sessionId || '__home__';
    const draftPrompt = useSelector((state: RootState) => selectDraftPrompts(state)[draftKey] || '');
    const steerDraft = useSelector((state: RootState) => (
      sessionId ? state.cowork.steerDrafts[sessionId] || '' : ''
    ));
    const pendingSteers = useSelector((state: RootState) => (
      sessionId ? state.cowork.pendingSteers[sessionId] || EMPTY_STEERS : EMPTY_STEERS
    ));
    const stopPhase = useSelector((state: RootState) => (
      sessionId ? state.cowork.stopRequests[sessionId]?.phase : undefined
    ));
    const rejectedSteers = useSelector((state: RootState) => (
      sessionId ? state.cowork.rejectedSteers[sessionId] || EMPTY_STEERS : EMPTY_STEERS
    ));
    const attachments = useSelector((state: RootState) => state.cowork.draftAttachments[draftKey] || EMPTY_ATTACHMENTS) as CoworkAttachment[];
    const selectedTextSnippets = useSelector((state: RootState) => state.cowork.draftSelectedTextSnippets[draftKey] || EMPTY_SELECTED_TEXT_SNIPPETS);
    const browserAnnotationBatches = useSelector(
      (state: RootState) => (
        state.cowork.draftBrowserAnnotationBatches[draftKey]
        || EMPTY_BROWSER_ANNOTATION_BATCHES
      ),
    );
    useMediaPreferences(draftKey, !remoteManaged);
    const queuedMediaSelection = useSelector((state: RootState) => state.cowork.mediaSelection[draftKey]);
    const cachedMediaModels = useSelector((state: RootState) => state.cowork.mediaModels);
    const mediaModelsOwnerAccountKey = useSelector(
      (state: RootState) => state.cowork.mediaModelsOwnerAccountKey,
    );
    const currentAgentId = useSelector((state: RootState) => state.agent.currentAgentId);
    const agents = useSelector((state: RootState) => state.agent.agents);
    const coworkAgentEngine = useSelector((state: RootState) => state.cowork.config.agentEngine);
    const availableModels = useSelector((state: RootState) => state.model.availableModels);
    const serverModelLoadStatus = useSelector((state: RootState) => state.model.serverModelLoadStatus);
    const currentSession = useSelector((state: RootState) => state.cowork.currentSession);
    const auth = useSelector((state: RootState) => state.auth);
    const { isLoggedIn } = auth;
    const authQuota = useSelector((state: RootState) => state.auth.quota);
    const authOwnerAccountKey = useSelector((state: RootState) => state.auth.ownerAccountKey);
    const authAccountGeneration = useSelector((state: RootState) => state.auth.accountGeneration);
    const asrQuota = useSelector((state: RootState) => state.asrQuota);
    const [value, setValue] = useState(draftPrompt);
    const currentDraft = useMemo<FollowUpDraft>(() => ({ text: value, attachments, selectedTextSnippets, browserAnnotationBatches }),
      [value, attachments, selectedTextSnippets, browserAnnotationBatches]);
    const [steerValue, setSteerValue] = useState(steerDraft);
    const [steerInputActive, setSteerInputActive] = useState(false);
    const [showFolderMenu, setShowFolderMenu] = useState(false);
    const [showFolderRequiredWarning, setShowFolderRequiredWarning] = useState(false);
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const [isAddingFile, setIsAddingFile] = useState(false);
    const [attachmentPermissionError, setAttachmentPermissionError] = useState<AttachmentIntakeError | null>(null);
    const [isPatchingSessionModel, setIsPatchingSessionModel] = useState(false);
    const [pendingModelSwitch, setPendingModelSwitch] = useState<{
      sessionId: string;
      selectedModel: Model;
      meta: ModelSelectorChangeMeta;
      previousModelName: string;
      nextModelName: string;
    } | null>(null);
    const [showAgentMenu, setShowAgentMenu] = useState(false);
    const [mentionPickerOpen, setMentionPickerOpen] = useState(false);
    const [mentionFilter, setMentionFilter] = useState('');
    const [mentionCursorPos, setMentionCursorPos] = useState(0);
    const [mentionPickerPosition, setMentionPickerPosition] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
    const [textareaScrollTop, setTextareaScrollTop] = useState(0);
    const [showAddMenu, setShowAddMenu] = useState(false);
    const [showSkillsPopover, setShowSkillsPopover] = useState(false);
    // The expert, kit and media submenus; the skills submenu keeps its own flag.
    const [foldedTool, setFoldedTool] = useState<PromptFoldedTool | null>(null);
    const [submenuSide, setSubmenuSide] = useState<PromptSubmenuSide>(PromptSubmenuSide.Right);
    const [goalInputActive, setGoalInputActive] = useState(false);
    const [goalInputMode, setGoalInputMode] = useState<GoalInputMode>('start');
    const [goalEditModalOpen, setGoalEditModalOpen] = useState(false);
    const [goalEditDraft, setGoalEditDraft] = useState('');
    const [goalEditMaxRoundsDraft, setGoalEditMaxRoundsDraft] = useState('');
    const goalActionInFlightRef = useRef(false);
    const [goalEditSaving, setGoalEditSaving] = useState(false);
    const [modelAccessPrompt, setModelAccessPrompt] = useState<ModelAccessPromptKind | null>(null);
    const [showChatLoginExperiencePrompt, setShowChatLoginExperiencePrompt] = useState(false);
    const [chatLoginExperiencePending, setChatLoginExperiencePending] = useState(false);
    const [showVoiceLoginPrompt, setShowVoiceLoginPrompt] = useState(false);
    const [showVoiceQuotaPrompt, setShowVoiceQuotaPrompt] = useState(false);
    const [isLargeToolbarCompact, setIsLargeToolbarCompact] = useState(false);

    const promptRootRef = useRef<HTMLDivElement>(null);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const draftKeyRef = useRef(draftKey);
    draftKeyRef.current = draftKey;
    const addMenuButtonRef = useRef<HTMLButtonElement>(null);
    const addMenuRef = useRef<HTMLDivElement>(null);
    const goalEditTextareaRef = useRef<HTMLTextAreaElement>(null);
    const skillMenuItemRef = useRef<HTMLButtonElement>(null);
    const folderButtonRef = useRef<HTMLButtonElement>(null);
    const agentButtonRef = useRef<HTMLButtonElement>(null);
    const mediaOverridePillRef = useRef<HTMLDivElement>(null);
    const agentPresetPillRef = useRef<HTMLDivElement>(null);
    const worktreeChipRef = useRef<HTMLDivElement>(null);
    const largeToolbarRef = useRef<HTMLDivElement>(null);
    const dragDepthRef = useRef(0);
    const warningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const modelPatchRequestIdRef = useRef(0);
    const openModelMenuRef = useRef<() => boolean>(null);
    const skillSubmenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const goalInputBaselineRef = useRef<string | null>(null);
    const goalInputReturnDraftRef = useRef<string | null>(null);
    const draftStartedAnalyticsRef = useRef(false);
    const inputSourceOverrideRef = useRef<'template' | null>(null);
    const promptHistoryBrowseRef = useRef<PromptHistoryBrowse | null>(null);
    // handleSubmit is declared later in this component; the ref lets the
    // imperative handle trigger it without depending on declaration order.
    const handleSubmitRef = useRef<((submitMethod?: 'button' | 'keyboard' | 'voice', retry?: FollowUpSubmission) => Promise<void>) | null>(null);

  // 暴露方法给父组件
  React.useImperativeHandle(ref, () => ({
    isModelChangePending: () => modelChangePending || !!pendingModelSwitch,
    openModelSelector: () => {
      if (!openModelMenuRef.current?.()) {
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: i18nService.t(availableModels.length ? 'coworkGatewayModelBusy' : 'modelSelectorNoModels'),
        }));
      }
    },
    setValue: (newValue: string, inputSource?: 'template', selectRange?: { start: number; end: number }) => {
      setValue(newValue);
      if (inputSource) {
        inputSourceOverrideRef.current = inputSource;
      } else if (!newValue.trim()) {
        inputSourceOverrideRef.current = null;
      }
      // Height sync happens in the auto-resize effect after re-render.
      if (inputSource === 'template') {
        // Anchor the filled template at its start (or select a placeholder range).
        requestAnimationFrame(() => {
          const textarea = textareaRef.current;
          if (!textarea) return;
          if (selectRange) {
            textarea.setSelectionRange(selectRange.start, selectRange.end);
          } else {
            textarea.setSelectionRange(0, 0);
          }
          textarea.scrollTop = 0;
        });
      }
    },
    setImageAttachments: (images: CoworkImageAttachment[]) => {
      const newAttachments: CoworkAttachment[] = images.map((img, idx) => ({
        path: img.localPath ?? `inline:${img.name}:reedit-${Date.now()}-${idx}`,
        name: img.name,
        isImage: true,
        dataUrl: `data:${img.mimeType};base64,${img.base64Data}`,
      }));
      dispatch(setDraftAttachments({ draftKey, attachments: newAttachments }));
    },
    setSelectedTextSnippets: (snippets: CoworkSelectedTextSnippet[]) => {
      dispatch(setDraftSelectedTextSnippets({ draftKey, snippets }));
    },
    addPastedTexts: (blocks: CoworkPastedTextBlock[]) => {
      for (const block of blocks) {
        dispatch(addDraftAttachment({ draftKey, attachment: createPastedTextAttachment(block.text) }));
      }
    },
    retryFollowUp: submission => { void handleSubmitRef.current?.('button', submission); },
    editFollowUp: submission => {
      if (submission.sessionId !== sessionId || submission.phase !== FollowUpPhase.Failed) return;
      const draft = submission.draft;
      const text = [draft.text, value].filter(Boolean).join('\n\n');
      setValue(text);
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: text }));
      dispatch(setDraftAttachments({ draftKey, attachments: [...draft.attachments.filter(old =>
        !attachments.some(item => item.path === old.path)), ...attachments] }));
      dispatch(setDraftSelectedTextSnippets({ draftKey, snippets: [...draft.selectedTextSnippets.filter(old =>
        !selectedTextSnippets.some(item => item.id === old.id)), ...selectedTextSnippets] }));
      dispatch(setDraftBrowserAnnotationBatches({ draftKey, batches: [...draft.browserAnnotationBatches.filter(old =>
        !browserAnnotationBatches.some(item => item.id === old.id)), ...browserAnnotationBatches] }));
      dispatch(removeFollowUp(submission));
      textareaRef.current?.focus();
    },
    focus: () => {
      textareaRef.current?.focus();
    },
    submit: () => {
      void handleSubmitRef.current?.('button');
    },
  }));

  const activeSkillIds = useSelector((state: RootState) => state.skill.activeSkillIds);
  const skills = useSelector((state: RootState) => state.skill.skills);
  const activeKitIds = useSelector((state: RootState) => state.kit.activeKitIds);
  const installedKits = useSelector((state: RootState) => state.kit.installedKits);
  const marketplaceKits = useSelector((state: RootState) => state.kit.marketplaceKits);
  const draftKitIdsForKey = useSelector((state: RootState) => state.cowork.draftKitIds[draftKey]);
  const draftSkillIdsForKey = useSelector((state: RootState) => state.cowork.draftSkillIds[draftKey]);
  const exampleConnectorId = useSelector((state: RootState) => state.cowork.draftExampleConnectorIds[draftKey]);
  const draftCollaborationMode = useSelector(
    (state: RootState) => state.cowork.draftCollaborationModes[draftKey] || CoworkCollaborationMode.Default
  );
  const isRealSession = Boolean(sessionId && !sessionId.startsWith(COWORK_TEMP_SESSION_ID_PREFIX));
  const sessionPlanState = useSelector((state: RootState) =>
    isRealSession && sessionId ? state.cowork.sessionPlanStates[sessionId] : undefined
  );
  const planConfirmation = useSelector(
    (state: RootState) => state.cowork.planConfirmations[draftKey]
  );
  const hasNativePlanState = Boolean(
    sessionPlanState && (sessionPlanState.active || sessionPlanState.pending),
  );
  const isPlanMode = draftCollaborationMode === CoworkCollaborationMode.Plan
    || effectivePlanModeActive(sessionPlanState);
  const showPlanChip = isPlanMode || hasNativePlanState;
  const currentAgent = agents.find((agent) => agent.id === currentAgentId);
  const currentAgentSelectedModel = useAgentSelectedModel(
    currentAgentId, currentAgent?.model ?? '',
  );
  const {
    isPersistingAgentModel,
    persistAgentModelSelection,
  } = usePersistAgentModelSelection({
    agentId: currentAgentId,
    syncDefaultModel: currentAgentId === 'main' || currentAgent?.isDefault === true,
  });
  const modelChangePending = isPatchingSessionModel || isPersistingAgentModel;
  const sessionModelBusy = Boolean(sessionId && (isStreaming
    || (currentSession?.id === sessionId && currentSession.status === CoworkSessionStatusValue.Running)));
  const modelSelectorDisabled = modelChangePending || sessionModelBusy;
  const {
    selectedModel: agentSelectedModel,
    hasInvalidExplicitModel: sessionModelIsInvalid,
  } = resolveAgentModelSelection({
    sessionModel: currentSession && currentSession.id === sessionId ? currentSession.modelOverride : '',
    sessionPresetId: currentSession && currentSession.id === sessionId ? currentSession.modelPresetId : null,
    agentModel: currentAgent?.model ?? '',
    availableModels,
    fallbackModel: currentAgentSelectedModel,
    engine: coworkAgentEngine,
  });
  const homeStartModel = useMemo(() => resolveAgentStartModel({
    agentModel: currentAgent?.model ?? '',
    availableModels,
    selectedModel: currentAgentSelectedModel,
  }), [availableModels, currentAgent?.model, currentAgentSelectedModel]);
  // A new session must not silently start on the other billing side of the agent's model.
  const homeModelCrossesBillingSide = !sessionId && homeStartModel.crossesBillingSide;
  const selectedModelUnavailable = sessionModelIsInvalid || homeModelCrossesBillingSide;
  const unavailableModelRef = sessionModelIsInvalid
    ? currentSession?.modelOverride ?? ''
    : (homeModelCrossesBillingSide ? homeStartModel.unavailableModelRef ?? '' : '');
  const invalidSessionPresetId = sessionModelIsInvalid && currentSession?.id === sessionId
    ? currentSession?.modelPresetId : null;
  const unavailableModelIsServer = !!invalidSessionPresetId
    || getModelRefBillingSide(unavailableModelRef) === ModelBillingSide.Plan;
  const unavailableModelConnectionState = selectedModelUnavailable && unavailableModelIsServer
    ? getModelConnectionState(auth, serverModelLoadStatus, availableModels.some(model => model.isServerModel))
    : null;

  const isCompact = size === 'compact';
  const isLarge = size === 'large' || isCompact;
  const useHomeContextLayout = isLarge && showAgentSelector;
  const useCompactSendButton = isLarge && (useHomeContextLayout || showReadOnlyContext || isCompact);
  const hasAttachments = attachments.length > 0;
  // Keep the floating card short until its content needs more room. Context
  // chips flow inline with the text, so selecting one never changes the height.
  const minHeight = narrow
    ? 40
    : isCompact
      ? hasAttachments ? 30 : 28
      : isLarge
        ? useHomeContextLayout
          ? hasAttachments ? 34 : 52
          : 38
        : 24;
  const maxHeight = isCompact ? 96 : narrow ? 240 : 200;

  const effectiveSelectedModel = resolveEffectiveModel({
    sessionId,
    agentSelectedModel,
    globalSelectedModel: currentAgentSelectedModel,
  });
  const effectiveModelIsAvailable = useMemo(() => (
    !!effectiveSelectedModel
    && availableModels.some(model => isSameModelIdentity(model, effectiveSelectedModel))
  ), [availableModels, effectiveSelectedModel]);
  const modelSelectionRefreshPending = isLoggedIn
    && availableModels.length === 0
    && effectiveSelectedModel?.isServerModel === true;
  const effectiveThinkingLevel = resolveModelThinkingLevel(
    effectiveSelectedModel,
    sessionId && currentSession?.id === sessionId
      ? currentSession.thinkingLevel
      : effectiveSelectedModel?.presetId ? effectiveSelectedModel.presetThinkingLevel : currentAgent?.thinkingLevel,
  );
  const modelSupportsImage = !!effectiveSelectedModel?.supportsImage;
  const hasAccessibleUserModel = useMemo(
    () => availableModels.some(model => !model.isServerModel && model.accessible !== false),
    [availableModels],
  );

  const resolveSubmitModelAccessPrompt = useCallback((): ModelAccessPromptKind | null => {
    if (!isLoggedIn && !hasAccessibleUserModel) {
      return ModelAccessPromptKind.Login;
    }
    const currentModel = effectiveSelectedModel
      ? availableModels.find(model => isSameModelIdentity(model, effectiveSelectedModel)) : undefined;
    if ((currentModel ?? effectiveSelectedModel)?.busy) {
      return ModelAccessPromptKind.Busy;
    }
    if (isModelAgenticBlocked(effectiveSelectedModel)) {
      return ModelAccessPromptKind.AgenticNotReady;
    }
    if (
      effectiveSelectedModel?.providerKey === ProviderName.LobsteraiServer
      && effectiveSelectedModel.accessible === false
    ) {
      return isLoggedIn ? ModelAccessPromptKind.Subscribe : ModelAccessPromptKind.Login;
    }
    return null;
  }, [
    availableModels,
    effectiveSelectedModel,
    hasAccessibleUserModel,
    isLoggedIn,
  ]);

  const handleChatLoginExperienceStart = useCallback(async (
    source: 'chat_login_experience_prompt' | 'new_user_welcome_task' = 'chat_login_experience_prompt',
  ) => {
    if (chatLoginExperiencePending) return;
    const isNewUserWelcomeTaskSource = source === 'new_user_welcome_task';
    if (isNewUserWelcomeTaskSource) {
      reportOnboardingAction('welcome_task_start_experience_click', {
        source: 'new_user_welcome_task',
      });
    } else {
      reportOnboardingAction('chat_login_experience_start_click', {
        source: 'chat_login_experience_prompt',
      });
    }
    setChatLoginExperiencePending(true);
    logPromptModelSelection(
      'debug',
      `${source} primary action clicked; starting login handoff`,
    );
    // With a login link, the login modal offers it inline instead of a toast.
    let loginLinkOffered = false;
    try {
      const result = await authService.login();
      if (!result.success) {
        loginLinkOffered = Boolean(result.redirectUrl);
        throw new Error(result.error || i18nService.t('welcomeLoginFailed'));
      }
      logPromptModelSelection(
        'debug',
        `${source} login handoff succeeded`,
      );
      if (isNewUserWelcomeTaskSource) {
        reportOnboardingAction('welcome_task_login_redirect_result', {
          source: 'new_user_welcome_task',
          result: 'success',
        });
      }
      setShowChatLoginExperiencePrompt(false);
      setChatLoginExperiencePending(false);
    } catch (error) {
      logPromptModelSelection(
        'warn',
        `${source} login handoff failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (isNewUserWelcomeTaskSource) {
        reportOnboardingAction('welcome_task_login_redirect_result', {
          source: 'new_user_welcome_task',
          result: 'failed',
          errorCode: getOnboardingErrorCode(error),
        });
      }
      if (!loginLinkOffered) showToast(i18nService.t('welcomeLoginFailed'));
      setChatLoginExperiencePending(false);
    }
  }, [chatLoginExperiencePending]);

  useEffect(() => {
    if (!isLoggedIn) return;
    setShowChatLoginExperiencePrompt(false);
    setChatLoginExperiencePending(false);
  }, [isLoggedIn]);

  useEffect(() => {
    onLoginPromptVisibilityChange?.(showChatLoginExperiencePrompt);
    return () => onLoginPromptVisibilityChange?.(false);
  }, [onLoginPromptVisibilityChange, showChatLoginExperiencePrompt]);

  const {
    handleVoiceInput,
    stopVoiceRecordingAndRecognize,
    isVoiceRecording,
    isVoiceRecognizing,
    recordingElapsedSeconds,
  } = useCoworkVoiceInput({
    draftKey,
    value,
    setValue,
    textareaRef,
    isLoggedIn,
    disabled,
    onQuotaExhausted: () => setShowVoiceQuotaPrompt(true),
  });

  const isAsrSubscribed = authQuota?.subscriptionStatus === AuthSubscriptionStatus.Active;
  const isAsrQuotaExhaustedToday = asrQuota.status === AsrQuotaStatus.Exhausted
    && asrQuota.dayKey === getLocalAsrQuotaDayKey();
  const voiceInputLocksEditing = isVoiceRecording || isVoiceRecognizing;
  const promptAnalyticsSurface = getPromptAnalyticsSurface(sessionId, analyticsSurface);
  const promptAnalyticsConversationState = getPromptAnalyticsConversationState(sessionId);

  const getPromptContextAnalyticsParams = useCallback(() => {
    const matchedSession = currentSession?.id === sessionId ? currentSession : null;
    return {
      surface: promptAnalyticsSurface,
      conversationState: promptAnalyticsConversationState,
      agentId: currentAgentId,
      isMainAgent: currentAgentId === 'main',
      agentSource: currentAgent?.source,
      presetId: currentAgent?.presetId || undefined,
      ...getDraftAnalytics(currentAgentId),
      agentSkillCount: currentAgent?.skillIds.length ?? 0,
      hasWorkingDirectory: workingDirectory.trim().length > 0,
      isPlanMode,
      sessionMessageCount: matchedSession?.totalMessages,
      sessionCreatedAt: matchedSession?.createdAt,
    };
  }, [
    currentAgent?.skillIds.length,
    currentAgent?.source,
    currentAgent?.presetId,
    currentAgentId,
    currentSession,
    isPlanMode,
    promptAnalyticsConversationState,
    promptAnalyticsSurface,
    sessionId,
    workingDirectory,
  ]);

  const getPromptCapabilityAnalyticsParams = useCallback(() => ({
    ...getSkillAnalyticsParams(activeSkillIds, skills),
    ...getKitAnalyticsParams(activeKitIds, marketplaceKits, installedKits),
    ...getAttachmentAnalyticsParams(attachments),
    ...getModelAnalyticsParams(effectiveSelectedModel),
    selectedTextSnippetCount: selectedTextSnippets.length,
  }), [
    activeKitIds,
    activeSkillIds,
    attachments,
    effectiveSelectedModel,
    installedKits,
    marketplaceKits,
    selectedTextSnippets.length,
    skills,
  ]);

  const reportPromptControl = useCallback((
    controlType: string,
    params?: Record<string, string | number | boolean | null | undefined>,
  ) => {
    console.debug(`[CoworkPromptInput] reporting prompt control analytics: ${controlType}`);
    reportPromptControlAction({
      controlType,
      surface: promptAnalyticsSurface,
      conversationState: promptAnalyticsConversationState,
      params: {
        agentId: currentAgentId,
        presetId: currentAgent?.presetId || undefined,
        ...getDraftAnalytics(currentAgentId),
        isMainAgent: currentAgentId === 'main',
        hasWorkingDirectory: workingDirectory.trim().length > 0,
        isPlanMode,
        ...params,
      },
    });
  }, [
    currentAgentId,
    currentAgent?.presetId,
    isPlanMode,
    promptAnalyticsConversationState,
    promptAnalyticsSurface,
    workingDirectory,
  ]);

  const getPromptInputSource = useCallback((
    submitMethod: 'button' | 'keyboard' | 'voice',
    mediaReferenceCount = 0,
  ): string => {
    if (submitMethod === 'voice') return 'voice';
    if (inputSourceOverrideRef.current) return inputSourceOverrideRef.current;
    if (selectedTextSnippets.length > 0) return 'selected_text';
    if (mediaReferenceCount > 0) return 'media_reference';
    return sessionId ? 'history_continue' : 'typed';
  }, [selectedTextSnippets.length, sessionId]);

  const ensureFreshAsrQuota = useCallback(() => {
    dispatch(ensureAsrQuotaFreshForDay(getLocalAsrQuotaDayKey()));
  }, [dispatch]);

  useEffect(() => {
    if (!isLoggedIn) {
      dispatch(resetAsrQuota());
      return;
    }
    ensureFreshAsrQuota();
  }, [dispatch, ensureFreshAsrQuota, isLoggedIn]);

  const handleVoiceInputClick = useCallback(() => {
    if (isVoiceRecording) {
      reportPromptControl('voice_record_stop', {
        recordingElapsedSeconds,
      });
      void handleVoiceInput();
      return;
    }
    if (disabled) {
      reportPromptControl('voice_record_blocked', {
        blockedReason: 'disabled',
      });
      return;
    }
    if (!isLoggedIn) {
      reportPromptControl('voice_record_blocked', {
        blockedReason: 'login_required',
      });
      setShowVoiceLoginPrompt(true);
      return;
    }
    const todayKey = getLocalAsrQuotaDayKey();
    if (asrQuota.dayKey && asrQuota.dayKey !== todayKey) {
      dispatch(ensureAsrQuotaFreshForDay(todayKey));
    } else if (asrQuota.status === AsrQuotaStatus.Exhausted && asrQuota.dayKey === todayKey) {
      reportPromptControl('voice_record_blocked', {
        blockedReason: 'quota_exhausted',
        asrQuotaStatus: asrQuota.status,
      });
      setShowVoiceQuotaPrompt(true);
      return;
    }
    reportPromptControl('voice_record_start', {
      asrQuotaStatus: asrQuota.status,
      isAsrSubscribed,
    });
    void handleVoiceInput();
  }, [
    asrQuota.dayKey,
    asrQuota.status,
    disabled,
    dispatch,
    handleVoiceInput,
    isAsrSubscribed,
    isLoggedIn,
    isVoiceRecording,
    recordingElapsedSeconds,
    reportPromptControl,
  ]);

  useVoiceInputShortcut({
    textareaRef,
    disabled,
    isRecording: isVoiceRecording,
    isRecognizing: isVoiceRecognizing,
    onToggle: handleVoiceInputClick,
  });

  // Load skills on mount
  useEffect(() => {
    const loadSkills = async () => {
      const loadedSkills = await skillService.loadSkills();
      dispatch(setSkills(loadedSkills));
    };
    loadSkills();
  }, [dispatch]);

  useEffect(() => {
    const unsubscribe = skillService.onSkillsChanged(async () => {
      const loadedSkills = await skillService.loadSkills();
      dispatch(setSkills(loadedSkills));
    });
    return () => {
      unsubscribe();
    };
  }, [dispatch]);

  // Auto-resize textarea with an animated height transition to avoid layout jumps.
  const resizeTextarea = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const previousHeight = textarea.getBoundingClientRect().height;
    // Measure with transitions off: reading scrollHeight while height is
    // 'auto' forces a reflow, which would otherwise shift the animation start.
    textarea.style.transition = 'none';
    textarea.style.height = 'auto';
    const targetHeight = Math.min(Math.max(textarea.scrollHeight, minHeight), maxHeight);
    if (Math.abs(targetHeight - previousHeight) < 1) {
      textarea.style.height = `${targetHeight}px`;
      textarea.style.transition = '';
      return;
    }
    textarea.style.height = `${previousHeight}px`;
    void textarea.offsetHeight;
    textarea.style.transition = 'height 180ms ease-out';
    textarea.style.height = `${targetHeight}px`;
  }, [minHeight, maxHeight]);

  useEffect(() => {
    resizeTextarea();
  }, [value, resizeTextarea]);

  useEffect(() => {
    const handleFocusInput = (event: Event) => {
      const detail = (event as CustomEvent<{ clear?: boolean; resetCollaborationMode?: boolean; text?: string }>).detail;
      const shouldClear = detail?.clear ?? true;
      if (detail?.resetCollaborationMode) {
        dispatch(setDraftCollaborationMode({ draftKey, mode: CoworkCollaborationMode.Default }));
      }
      if (detail?.text !== undefined) {
        setValue(detail.text);
        dispatch(clearDraftAttachments(draftKey));
        dispatch(clearDraftSelectedTextSnippets(draftKey));
      } else if (shouldClear) {
        setValue('');
        dispatch(clearDraftAttachments(draftKey));
        dispatch(clearDraftSelectedTextSnippets(draftKey));
        dispatch(setDraftKitIds({ draftKey, kitIds: [] }));
        dispatch(setActiveKitIds([]));
      }
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    };
    window.addEventListener(CoworkUiEvent.FocusInput, handleFocusInput);
    return () => {
      window.removeEventListener(CoworkUiEvent.FocusInput, handleFocusInput);
      if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
      if (skillSubmenuCloseTimerRef.current) clearTimeout(skillSubmenuCloseTimerRef.current);
    };
  }, [dispatch, draftKey]);

  useEffect(() => {
    if (workingDirectory?.trim()) {
      setShowFolderRequiredWarning(false);
    }
  }, [workingDirectory]);

  const customMediaModelBadge = useMemo(() => (
    resolveCustomMediaModelBadge(
      queuedMediaSelection,
      authOwnerAccountKey === mediaModelsOwnerAccountKey ? cachedMediaModels : undefined,
    )
  ), [authOwnerAccountKey, cachedMediaModels, mediaModelsOwnerAccountKey, queuedMediaSelection]);
  const hasCustomMediaModelPill = !narrow && !remoteManaged && Boolean(customMediaModelBadge);
  const largeToolbarCompactThreshold = hasCustomMediaModelPill
    ? LARGE_TOOLBAR_COMPACT_WITH_MEDIA_PILL_WIDTH
    : LARGE_TOOLBAR_COMPACT_WIDTH;

  useEffect(() => {
    if (!isLarge || narrow) {
      setIsLargeToolbarCompact(false);
      return;
    }

    const element = largeToolbarRef.current;
    if (!element) return;

    const updateCompactState = () => {
      const nextCompact = element.getBoundingClientRect().width < largeToolbarCompactThreshold;
      setIsLargeToolbarCompact(current => (current === nextCompact ? current : nextCompact));
    };

    updateCompactState();
    if (typeof ResizeObserver === 'undefined') return;

    const resizeObserver = new ResizeObserver(updateCompactState);
    resizeObserver.observe(element);
    return () => resizeObserver.disconnect();
  }, [isLarge, largeToolbarCompactThreshold, narrow]);

  useEffect(() => {
    if (!showAddMenu) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        !addMenuButtonRef.current?.contains(target)
        && !addMenuRef.current?.contains(target)
        && !mediaOverridePillRef.current?.contains(target)
        && !agentPresetPillRef.current?.contains(target)
        && !worktreeChipRef.current?.contains(target)
      ) {
        setShowAddMenu(false);
        setShowSkillsPopover(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // Escape closes this menu only, not the view or window around it.
        event.preventDefault();
        setShowAddMenu(false);
        setShowSkillsPopover(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside, true);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [showAddMenu]);

  useEffect(() => {
    if (!showAddMenu) {
      setShowSkillsPopover(false);
      setFoldedTool(null);
      if (skillSubmenuCloseTimerRef.current) {
        clearTimeout(skillSubmenuCloseTimerRef.current);
        skillSubmenuCloseTimerRef.current = null;
      }
    }
  }, [showAddMenu]);

  // Submenus open on the side of the add menu with room for them: in a narrow
  // card beside the screen edge, that is toward the middle of the screen.
  useLayoutEffect(() => {
    if (!showAddMenu) return;
    const rect = addMenuRef.current?.getBoundingClientRect();
    if (rect) setSubmenuSide(resolvePromptSubmenuSide(rect, window.innerWidth));
  }, [showAddMenu]);

  useEffect(() => {
    modelPatchRequestIdRef.current += 1;
    setIsPatchingSessionModel(false);
    draftStartedAnalyticsRef.current = false;
  }, [sessionId]);

  // Sync value from draft when sessionId changes
  useEffect(() => {
    setValue(draftPrompt);
    setSteerValue(steerDraft);
    setSteerInputActive(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]); // intentionally omit other deps to only trigger on session switch

  useEffect(() => {
    if (value !== draftPrompt) {
      const timer = setTimeout(() => {
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: value }));
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [value, draftPrompt, dispatch, draftKey]);

  useEffect(() => {
    if (!sessionId || steerValue === steerDraft) return undefined;
    const timer = setTimeout(() => {
      dispatch(setSteerDraft({ sessionId, draft: steerValue }));
    }, 300);
    return () => clearTimeout(timer);
  }, [dispatch, sessionId, steerDraft, steerValue]);

  useEffect(() => {
    if (!(steerInputActive ? steerValue : value)) {
      setTextareaScrollTop(0);
    }
  }, [steerInputActive, steerValue, value]);

  // Restore active kit/skill IDs from draft when draftKey changes
  useEffect(() => {
    dispatch(setActiveKitIds(draftKitIdsForKey || []));
    dispatch(setActiveSkillIds(draftSkillIdsForKey || []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]); // intentionally only trigger on session/draft switch

  // Persist active kit IDs to draft store
  useEffect(() => {
    dispatch(setDraftKitIds({ draftKey, kitIds: activeKitIds }));
  }, [activeKitIds, draftKey, dispatch]);

  // Persist active skill IDs to draft store
  useEffect(() => {
    // Restoring a draft above can replace the selection from this render.
    const state = store.getState();
    if (state.skill.activeSkillIds !== activeSkillIds) return;
    dispatch(setDraftSkillIds({
      draftKey,
      skillIds: activeSkillIds,
      exampleConnectorId: state.cowork.draftExampleConnectorIds[draftKey],
    }));
  }, [activeSkillIds, draftKey, dispatch]);

  const activeTextareaValue = steerInputActive ? steerValue : value;
  const effectiveComposerAgentId = (currentSession?.id === sessionId ? currentSession?.agentId : undefined) || currentAgentId;
  const availableCollaborators = useMemo(
    () => resolveAvailableCollaboratorAgents(agents, effectiveComposerAgentId),
    [agents, effectiveComposerAgentId],
  );
  const mediaLabels = useMemo(() => computeMediaLabels(attachments), [attachments]);
  const mediaMentionSegments = useMemo(
    () => steerInputActive ? [] : buildPromptMentionSegments(value, mediaLabels, availableCollaborators),
    [availableCollaborators, mediaLabels, steerInputActive, value]
  );
  const hasMediaMentionHighlight = mediaMentionSegments.some(
    segment => segment.kind === MediaMentionSegmentKind.Mention
  );

  const insertMentionToken = useCallback((label: string) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const before = value.slice(0, mentionCursorPos);
    const after = value.slice(textarea.selectionStart);
    // Remove the partial @filter text that the user typed
    const atIdx = before.lastIndexOf('@');
    const token = `@${label} `;
    const newValue = before.slice(0, atIdx) + token + after;
    const nextCursorPos = before.slice(0, atIdx).length + token.length;
    setValue(newValue);
    setMentionPickerOpen(false);
    setMentionFilter('');
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(nextCursorPos, nextCursorPos);
      setMentionCursorPos(nextCursorPos);
    });
  }, [value, mentionCursorPos]);

  const handleMentionSelect = useCallback((item: MediaLabel) => {
    insertMentionToken(item.label);
  }, [insertMentionToken]);

  const handleCollaboratorMentionSelect = useCallback((agent: { name: string }) => {
    insertMentionToken(agent.name);
  }, [insertMentionToken]);

  const handleTextareaScroll = useCallback((e: React.UIEvent<HTMLTextAreaElement>) => {
    setTextareaScrollTop(e.currentTarget.scrollTop);
  }, []);

  const handleTextareaChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newValue = e.target.value;
    if (steerInputActive) {
      setSteerValue(newValue);
      setMentionPickerOpen(false);
      return;
    }
    setValue(newValue);
    if (!newValue.trim()) {
      inputSourceOverrideRef.current = null;
    }
    if (!draftStartedAnalyticsRef.current && newValue.trim().length > 0) {
      draftStartedAnalyticsRef.current = true;
      reportPromptControl('draft_started', {
        promptLength: newValue.trim().length,
        ...getPromptTextAnalyticsParams(newValue),
      });
    }

    // Detect @ mention trigger (media attachments + collaborator specialists)
    const cursorPos = e.target.selectionStart;
    const mentionTrigger = (mediaLabels.length > 0 || availableCollaborators.length > 0)
      ? resolveMediaMentionTrigger(newValue, cursorPos)
      : null;
    if (mentionTrigger) {
      setMentionPickerOpen(true);
      setMentionFilter(mentionTrigger.filter);
      setMentionCursorPos(mentionTrigger.cursorPos);
      const caretPos = getCaretPixelPosition(e.target, mentionTrigger.atIndex);
      setMentionPickerPosition({ top: caretPos.top, left: caretPos.left });
      return;
    }
    setMentionPickerOpen(false);
  }, [availableCollaborators.length, mediaLabels, reportPromptControl, steerInputActive]);

  const handleTextareaFocus = useCallback(() => {
    reportPromptControl('input_focus', {
      hasPrompt: activeTextareaValue.trim().length > 0,
      attachmentCount: attachments.length,
    });
  }, [activeTextareaValue, attachments.length, reportPromptControl]);

  const resetGoalInput = useCallback((restoreDraft: boolean) => {
    const restoredDraft = restoreDraft ? goalInputReturnDraftRef.current : null;
    goalInputBaselineRef.current = null;
    goalInputReturnDraftRef.current = null;
    setGoalInputActive(false);
    setGoalInputMode('start');
    if (restoreDraft) {
      const nextDraft = restoredDraft ?? '';
      setValue(nextDraft);
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: nextDraft }));
    }
  }, [dispatch, draftKey]);

  const preparePromptPayload = useCallback(async (options: {
    basePrompt: string;
    attachments: CoworkAttachment[];
    selectedTextSnippets: CoworkSelectedTextSnippet[];
    submitMethod: 'button' | 'keyboard' | 'voice';
  }): Promise<PreparedCoworkPromptPayload | null> => {
    const {
      basePrompt,
      attachments: sourceAttachments,
      selectedTextSnippets: sourceSelectedTextSnippets,
      submitMethod,
    } = options;

    console.debug('[CoworkPromptInput] preparePromptPayload: attachment diagnosis', {
      totalAttachments: sourceAttachments.length,
      modelSupportsImage,
      effectiveModelId: effectiveSelectedModel?.id ?? null,
      ...getAttachmentAnalyticsParams(sourceAttachments),
      imageAttachmentDataUrlCount: sourceAttachments.filter(item => item.isImage && item.dataUrl).length,
    });

    const result = await prepareCoworkPromptPayload({
      basePrompt,
      attachments: sourceAttachments,
      selectedTextSnippets: sourceSelectedTextSnippets,
      modelSupportsImage,
      useAttachedImagesAsReferences: activeKitIds.includes(SkinPackKitId.BuiltIn),
      readFileAsDataUrl: path => window.electron.dialog.readFileAsDataUrl(path),
      fileLabel: i18nService.t('inputFileLabel'),
      folderLabel: i18nService.t('inputFolderLabel'),
    });
    if (!result.success) {
      const { failure } = result;
      const blockedReason = failure.code === CoworkPromptPayloadFailureCode.ImageTooLarge
        ? 'image_attachment_too_large'
        : 'image_preview_failed';
      if (failure.code === CoworkPromptPayloadFailureCode.ImageTooLarge) {
        showToast(
          i18nService.t('coworkImageAttachmentTooLarge')
            .replace('{name}', failure.attachmentName)
            .replace('{limit}', formatCoworkImageAttachmentLimit(failure.maxBytes)),
        );
      } else {
        showToast(
          i18nService.t('coworkImageAttachmentPreviewFailed')
            .replace('{name}', failure.attachmentName),
        );
      }
      reportPromptControl('submit_blocked', {
        blockedReason,
        submitMethod,
        ...getPromptTextAnalyticsParams(basePrompt),
        attachmentCount: sourceAttachments.length,
        imageAttachmentCount: sourceAttachments.filter(item => item.isImage).length,
      });
      return null;
    }

    const payload = result.payload;

    logPromptModelSelection(
      'debug',
      `prepared prompt summary: ${summarizePromptShape(payload.finalPrompt)}, `
      + `attachments=${sourceAttachments.length}, imageAttachments=${payload.imageAttachments?.length ?? 0}, `
      + `mediaReferences=${payload.mediaReferences?.length ?? 0}`,
    );

    const stagedImageCount = payload.stagedAttachments?.filter(
      item => item.kind === StagedAttachmentKind.Image,
    ).length ?? 0;
    if (payload.imageAttachments?.length || stagedImageCount > 0) {
      console.debug('[CoworkPromptInput] preparePromptPayload: passing image attachments to submit', {
        inlineCount: payload.imageAttachments?.length ?? 0,
        stagedImageCount,
        base64Lengths: payload.imageAttachments?.map(attachment => attachment.base64Data.length) ?? [],
      });
    } else if (sourceAttachments.some(a => a.isImage || isImagePath(a.path))) {
      console.warn('[CoworkPromptInput] preparePromptPayload: has image-like attachments but imageAtts is EMPTY; images will not be sent as base64', {
        imageAttachmentCount: sourceAttachments.filter(a => a.isImage || isImagePath(a.path)).length,
        imageAttachmentDataUrlCount: sourceAttachments.filter(a => (a.isImage || isImagePath(a.path)) && a.dataUrl).length,
      });
    }

    return payload;
  }, [
    activeKitIds,
    effectiveSelectedModel?.id,
    modelSupportsImage,
    reportPromptControl,
  ]);

  const clearSubmittedDraft = useCallback(() => {
    setValue('');
    dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
    dispatch(clearDraftAttachments(draftKey));
    dispatch(clearDraftSelectedTextSnippets(draftKey));
    dispatch(clearDraftBrowserAnnotationBatches(draftKey));
    draftStartedAnalyticsRef.current = false;
    inputSourceOverrideRef.current = null;
  }, [dispatch, draftKey]);

  const handleSubmit = useCallback(async (submitMethod: 'button' | 'keyboard' | 'voice' = 'button', retry?: FollowUpSubmission) => {
    if (sessionId && store.getState().cowork.stopRequests[sessionId]) return;
    const draft = retry?.draft ?? currentDraft;
    const { text: value, attachments, selectedTextSnippets, browserAnnotationBatches } = draft;
    if (retry && (retry.sessionId !== sessionId || retry.phase !== FollowUpPhase.Failed || isStreaming
      || goalInputActive || steerInputActive || isVoiceRecording)) return;
    if (attachments.some(attachment => attachment.imageEdit) && !hasImageEditModel(queuedMediaSelection)) {
      showToast(i18nService.t('imageEditSelectModel'));
      return;
    }
    let effectiveSubmitMethod = submitMethod;
    if (submitDisabled) {
      reportPromptControl('submit_blocked', {
        blockedReason: 'quota_exhausted',
        submitMethod: effectiveSubmitMethod,
        ...getPromptTextAnalyticsParams(value),
        ...getPromptCapabilityAnalyticsParams(),
      });
      return;
    }
    const btwCommand = !goalInputActive && !steerInputActive && !isVoiceRecording
      ? parseCoworkBtwCommand(value)
      : { matched: false } as const;
    if (btwCommand.matched) {
      if (btwCommand.error === CoworkBtwCommandValidationError.EmptyQuestion) {
        showToast(i18nService.t('coworkBtwEmptyQuestion'));
        return;
      }
      if (btwCommand.error === CoworkBtwCommandValidationError.MultilineUnsupported) {
        showToast(i18nService.t('coworkBtwMultilineUnsupported'));
        return;
      }
      if (!sessionId) {
        showToast(i18nService.t('coworkBtwRequiresSession'));
        return;
      }
      if (disabled || modelChangePending) {
        reportPromptControl('submit_blocked', {
          blockedReason: disabled ? 'disabled' : 'model_patching',
          submitMethod: effectiveSubmitMethod,
          ...getPromptTextAnalyticsParams(btwCommand.question),
        });
        return;
      }

      const submittedDraft = value;
      const accepted = onBtwCommand
        ? await onBtwCommand(btwCommand.question)
        : await coworkService.submitBtw({
            sessionId,
            question: btwCommand.question,
            runId: createCoworkBtwRunId(),
          });
      if (!accepted) {
        return;
      }
      const currentTextareaValue = textareaRef.current?.value;
      if (draftKeyRef.current === draftKey && currentTextareaValue === submittedDraft) {
        setValue('');
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
        inputSourceOverrideRef.current = null;
      }
      reportPromptSubmit({
        ...getPromptContextAnalyticsParams(),
        submitMethod: effectiveSubmitMethod,
        promptLength: btwCommand.question.length,
        promptLineCount: 1,
        hasPrompt: true,
        params: {
          inputSource: 'btw',
          mediaReferenceCount: 0,
          selectedTextSnippetCount: 0,
          effectiveCollaborationMode: CoworkCollaborationMode.Default,
        },
      });
      return;
    }

    const shouldSubmitAsSteer = isStreaming
      && !goalInputActive
      && !!sessionId
      && steerInputActive
      && canSteer
      && !remoteManaged;
    if (shouldSubmitAsSteer) {
      if (sessionId && store.getState().cowork.stopRequests[sessionId]) return;
      if (!sessionId) {
        showToast(i18nService.t('coworkSteerNoActiveTurn'));
        return;
      }
      const steerText = (steerInputActive ? steerValue : value).trim();
      if (!steerText || disabled || modelChangePending) {
        reportPromptControl('submit_blocked', {
          blockedReason: !steerText ? 'empty_steer' : disabled ? 'disabled' : 'model_patching',
          submitMethod: effectiveSubmitMethod,
          ...getPromptTextAnalyticsParams(steerText),
        });
        return;
      }

      const clientSteerId = `steer-${crypto.randomUUID()}`;
      console.debug(
        `[CoworkSteer] submitting steer from prompt input for session ${sessionId}; `
        + `id=${clientSteerId}; chars=${steerText.length}; `
        + `mode=${steerInputActive ? 'explicit' : 'inline'}.`,
      );
      const accepted = await coworkService.submitSteer({
        sessionId,
        text: steerText,
        clientSteerId,
      });
      if (!accepted) {
        return;
      }
      if (steerInputActive) {
        setSteerValue('');
        dispatch(setSteerDraft({ sessionId, draft: '' }));
        setSteerInputActive(false);
      } else {
        setValue('');
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      }
      reportPromptSubmit({
        ...getPromptContextAnalyticsParams(),
        submitMethod: effectiveSubmitMethod,
        promptLength: steerText.length,
        promptLineCount: steerText.length > 0 ? steerText.split('\n').length : 0,
        hasPrompt: true,
        params: {
          inputSource: 'steer',
          mediaReferenceCount: 0,
          selectedTextSnippetCount: 0,
          effectiveCollaborationMode: CoworkCollaborationMode.Default,
        },
      });
      return;
    }

    let submitValue = value;
    if (isVoiceRecording) {
      effectiveSubmitMethod = 'voice';
      const recognizedValue = await stopVoiceRecordingAndRecognize();
      if (recognizedValue === null) {
        reportPromptControl('submit_blocked', {
          blockedReason: 'voice_recognition_failed',
          submitMethod: effectiveSubmitMethod,
          ...getPromptCapabilityAnalyticsParams(),
        });
        return;
      }
      submitValue = recognizedValue;
    }

    const trimmedValue = submitValue.trim();
    const parsedPlanSlash = !goalInputActive ? parsePlanSlashCommand(trimmedValue) : null;
    const isBarePlanSlash = Boolean(
      parsedPlanSlash && (parsedPlanSlash.kind === PlanSlashCommandKind.Exit || !parsedPlanSlash.message),
    );
    const goalControl = goalInputActive ? null : parseGoalControlCommand(trimmedValue);
    const planSlashPrompt = parsedPlanSlash?.kind === PlanSlashCommandKind.Enter && parsedPlanSlash.message
      ? parsedPlanSlash.message
      : null;
    const shouldQueueFollowUp = isStreaming
      && !isBarePlanSlash
      && !goalControl
      && !goalInputActive
      && !steerInputActive
      && !!sessionId
      && !remoteManaged;
    if (shouldQueueFollowUp) {
      const followUpText = planSlashPrompt ?? trimmedValue;
      if ((!followUpText && attachments.length === 0 && browserAnnotationBatches.length === 0) || disabled || modelChangePending) {
        reportPromptControl('submit_blocked', {
          blockedReason: !followUpText && attachments.length === 0 && browserAnnotationBatches.length === 0
            ? 'empty_follow_up'
            : disabled
              ? 'disabled'
              : 'model_patching',
          submitMethod: effectiveSubmitMethod,
          ...getPromptTextAnalyticsParams(followUpText),
        });
        return;
      }
      if (pendingSteers.length >= COWORK_STEER_QUEUE_LIMIT) {
        logCoworkSteer(
          'warn',
          `queued follow-up rejected because queue is full for session ${sessionId}; `
          + `limit=${COWORK_STEER_QUEUE_LIMIT}.`,
        );
        reportPromptControl('submit_blocked', {
          blockedReason: 'follow_up_queue_full',
          submitMethod: effectiveSubmitMethod,
          queuedFollowUpCount: pendingSteers.length,
          ...getPromptTextAnalyticsParams(followUpText),
        });
        showToast(i18nService.t('coworkSteerQueueFull'));
        return;
      }
      if (planSlashPrompt) {
        if (!isRealSession || !await coworkService.setPlanMode({ sessionId, active: true })) return;
        const { auth, cowork } = store.getState();
        if (auth.accountGeneration !== authAccountGeneration || auth.ownerAccountKey !== authOwnerAccountKey
          || cowork.currentSession?.id !== sessionId || cowork.stopRequests[sessionId]) return;
      }
      // The queue coordinator validates and prepares the frozen attachments before dispatch.
      const queuedReferenceCount = extractMediaReferencesFromPrompt(followUpText, computeMediaLabels(attachments)).length;
      const queuedAttachments = attachments.map((attachment) => ({
        path: attachment.path,
        name: attachment.name,
        isImage: attachment.isImage,
        isDirectory: attachment.isDirectory,
        ...(attachment.stageId ? { stageId: attachment.stageId } : {}),
        ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
        ...(typeof attachment.byteSize === 'number' ? { byteSize: attachment.byteSize } : {}),
        ...(attachment.sourceLocalPath ? { sourceLocalPath: attachment.sourceLocalPath } : {}),
        ...(attachment.imageEdit ? { imageEdit: attachment.imageEdit } : {}),
        ...((attachment.path.startsWith('inline:') || attachment.stageId) && attachment.dataUrl
          ? { dataUrl: attachment.dataUrl }
          : {}),
        ...(attachment.pastedText !== undefined ? { pastedText: attachment.pastedText } : {}),
      }));
      const queuedCapabilities = buildCoworkCapabilitySelection(
        activeSkillIds,
        activeKitIds,
        skills,
        installedKits,
        marketplaceKits,
      );
      const queuedKitSkillIds = activeKitIds.flatMap(kitId => getInstalledKitSkillIds(installedKits[kitId]));
      const queuedSkillIds = [...new Set([...activeSkillIds, ...queuedKitSkillIds])];
      const queuedSkills = queuedSkillIds
        .map(id => skills.find(skill => skill.id === id))
        .filter((skill): skill is Skill => skill !== undefined);
      const queuedKitPrompt = buildSelectedKitContextPrompt(activeKitIds, marketplaceKits, installedKits);
      const queuedMentionedAgents = extractMentionedCollaboratorAgents(followUpText, availableCollaborators);
      const queuedSkillPrompt = [
        queuedKitPrompt,
        buildSelectedSkillRoutingPrompt(queuedSkills),
        buildMentionedAgentRoutingPrompt(queuedMentionedAgents),
      ].filter(Boolean).join('\n\n') || undefined;

      const queuedSteerId = `steer-${crypto.randomUUID()}`;
      const now = Date.now();
      logCoworkSteer(
        'debug',
        `queued follow-up input for active session ${sessionId}; `
        + `id=${queuedSteerId}; chars=${followUpText.length}; `
        + `attachments=${attachments.length}; `
        + `queuedAttachmentDataUrls=${queuedAttachments.filter(attachment => Boolean(attachment.dataUrl)).length}; `
        + `mediaReferences=${queuedReferenceCount}.`,
      );
      dispatch(addPendingSteer({
        id: queuedSteerId,
        sessionId,
        ownerAccountKey: authOwnerAccountKey,
        accountGeneration: authAccountGeneration,
        text: followUpText,
        ...(planSlashPrompt ? { collaborationMode: CoworkCollaborationMode.Plan } : {}),
        attachments: queuedAttachments.length > 0 ? queuedAttachments : undefined,
        selectedTextSnippets: selectedTextSnippets.length ? selectedTextSnippets : undefined,
        browserAnnotations: normalizeBrowserAnnotationBatches(browserAnnotationBatches),
        modelSupportsImage,
        skillPrompt: queuedSkillPrompt,
        selectedSkillIds: activeSkillIds.length > 0 ? [...activeSkillIds] : undefined,
        activeSkillIds: queuedCapabilities.directSkillIds.length > 0
          ? queuedCapabilities.directSkillIds
          : undefined,
        runtimeSkillIds: queuedCapabilities.runtimeSkillIds.length > 0
          ? queuedCapabilities.runtimeSkillIds
          : undefined,
        kitIds: activeKitIds.length > 0 ? [...activeKitIds] : undefined,
        kitReferences: queuedCapabilities.kitReferences.length > 0
          ? queuedCapabilities.kitReferences
          : undefined,
        resolvedKitCapabilities: activeKitIds.length > 0
          ? queuedCapabilities.resolvedKitCapabilities
          : undefined,
        mediaSelection: queuedMediaSelection,
        hasMediaReferences: queuedReferenceCount > 0,
        status: CoworkSteerStatus.Pending,
        createdAt: now,
        updatedAt: now,
      }));
      clearSubmittedDraft();
      // The old turn may have completed while the native switch was in flight.
      if (planSlashPrompt && store.getState().cowork.currentSession?.status === CoworkSessionStatusValue.Completed
        && !pendingSteers.length) {
        void coworkService.submitQueuedFollowUp(sessionId, queuedSteerId);
      }
      reportPromptSubmit({
        ...getPromptContextAnalyticsParams(),
        submitMethod: effectiveSubmitMethod,
        promptLength: followUpText.length,
        promptLineCount: followUpText.length > 0 ? followUpText.split('\n').length : 0,
        hasPrompt: followUpText.length > 0,
        params: {
          inputSource: 'queued_follow_up',
          mediaReferenceCount: queuedReferenceCount,
          selectedTextSnippetCount: selectedTextSnippets.length,
          effectiveCollaborationMode: CoworkCollaborationMode.Default,
        },
      });
      return;
    }

    if (showFolderSelector && !workingDirectory?.trim()) {
      reportPromptControl('submit_blocked', {
        blockedReason: 'working_directory_required',
        submitMethod: effectiveSubmitMethod,
        ...getPromptTextAnalyticsParams(value),
        ...getPromptCapabilityAnalyticsParams(),
      });
      setShowFolderRequiredWarning(true);
      if (warningTimerRef.current) clearTimeout(warningTimerRef.current);
      warningTimerRef.current = setTimeout(() => {
        setShowFolderRequiredWarning(false);
        warningTimerRef.current = null;
      }, 3000);
      return;
    }

    if (goalInputActive && !trimmedValue) {
      reportPromptControl('submit_blocked', {
        blockedReason: 'empty_goal',
        submitMethod: effectiveSubmitMethod,
        ...getPromptCapabilityAnalyticsParams(),
      });
      return;
    }
    if (
      goalInputActive
      && goalInputMode === 'set'
      && goalInputBaselineRef.current !== null
      && trimmedValue === goalInputBaselineRef.current
    ) {
      console.debug('[CoworkGoal] goal edit submitted without changes; cancelling edit mode.');
      resetGoalInput(true);
      return;
    }
    const goalCommandCanRunWhileStreaming = (goalInputActive || goalControl) && !!sessionId && !!onGoalCommand;
    const followUpCanQueueWhileStreaming = !!sessionId && !remoteManaged;
    if (isStreaming && !goalCommandCanRunWhileStreaming && !isBarePlanSlash && !followUpCanQueueWhileStreaming) {
      reportPromptControl('submit_blocked', {
        blockedReason: 'streaming',
        submitMethod: effectiveSubmitMethod,
        ...getPromptTextAnalyticsParams(trimmedValue),
        ...getPromptCapabilityAnalyticsParams(),
      });
      showToast(i18nService.t('coworkSessionStillRunning'));
      return;
    }
    if ((!trimmedValue && attachments.length === 0 && browserAnnotationBatches.length === 0) || disabled || modelChangePending) {
      reportPromptControl('submit_blocked', {
        blockedReason: !trimmedValue && attachments.length === 0 && browserAnnotationBatches.length === 0
          ? 'empty'
          : disabled
            ? 'disabled'
            : 'model_patching',
        submitMethod: effectiveSubmitMethod,
        ...getPromptTextAnalyticsParams(trimmedValue),
        ...getPromptCapabilityAnalyticsParams(),
      });
      return;
    }
    setShowFolderRequiredWarning(false);

    if (isBarePlanSlash && parsedPlanSlash) {
      if (
        parsedPlanSlash.kind === PlanSlashCommandKind.Exit
        && (attachments.length > 0 || browserAnnotationBatches.length > 0)
      ) {
        showToast(i18nService.t('coworkPlanModeOffAttachmentsBlocked'));
        return;
      }
      const nextActive = parsedPlanSlash.kind === PlanSlashCommandKind.Enter;
      if (isRealSession && sessionId && !remoteManaged) {
        const ok = await coworkService.setPlanMode({ sessionId, active: nextActive });
        if (!ok) return;
        dispatch(setDraftCollaborationMode({ draftKey, mode: CoworkCollaborationMode.Default }));
      } else {
        dispatch(setDraftCollaborationMode({
          draftKey,
          mode: nextActive ? CoworkCollaborationMode.Plan : CoworkCollaborationMode.Default,
        }));
      }
      setValue('');
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      setShowAddMenu(false);
      return;
    }

    if (goalControl && !remoteManaged) {
      if (attachments.length || browserAnnotationBatches.length || selectedTextSnippets.length) {
        showToast(i18nService.t('coworkGoalControlAttachmentsBlocked'));
        return;
      }
      if (!isRealSession || !sessionId) {
        showToast(i18nService.t('coworkGoalNotSet'));
      } else if (isStreaming && goalControl.kind === GoalCommandKind.Resume) {
        showToast(i18nService.t('coworkSessionStillRunning'));
        return;
      } else if (!onGoalCommand || await Promise.resolve(onGoalCommand(trimmedValue)).catch(() => false) === false) {
        return;
      }
      setValue('');
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      setShowAddMenu(false);
      return;
    }

    const effectivePlanMode = (isPlanMode || Boolean(planSlashPrompt)) && !goalInputActive;

    const accessPrompt = resolveSubmitModelAccessPrompt();
    if (!effectiveModelIsAvailable && accessPrompt !== ModelAccessPromptKind.Login) {
      const message = `blocked submit because selected model is unavailable; refreshPending=${modelSelectionRefreshPending}; model=${effectiveSelectedModel?.id ?? 'none'}; provider=${effectiveSelectedModel?.providerKey ?? 'none'}`;
      console.debug(`[CoworkPromptInput] ${message}`);
      try {
        window.electron?.log?.fromRenderer?.('debug', 'CoworkPromptInput', message);
      } catch {
        // Diagnostics only.
      }
      reportPromptControl('submit_blocked', {
        blockedReason: 'model_unavailable',
        modelRefreshPending: modelSelectionRefreshPending,
        submitMethod: effectiveSubmitMethod,
        ...getPromptTextAnalyticsParams(trimmedValue),
        ...getPromptCapabilityAnalyticsParams(),
      });
      showToast(i18nService.t(
        modelSelectionRefreshPending
          ? 'coworkModelRefreshing'
          : 'coworkModelSettingsRequired',
      ));
      return;
    }

    if (accessPrompt) {
      reportPromptControl('submit_blocked', {
        blockedReason: 'model_access_required',
        accessPrompt,
        submitMethod: effectiveSubmitMethod,
        ...getPromptTextAnalyticsParams(trimmedValue),
        ...getPromptCapabilityAnalyticsParams(),
      });
      if (
        accessPrompt === ModelAccessPromptKind.Login
        && !isLoggedIn
        && (narrow || !hasAccessibleUserModel)
      ) {
        logPromptModelSelection(
          'debug',
          'showing chat login experience prompt because submit requires login',
        );
        setShowChatLoginExperiencePrompt(true);
        return;
      }
      setModelAccessPrompt(accessPrompt);
      return;
    }

    if (
      goalInputActive
      && isRealSession
      && sessionId
      && onGoalCommand
      && !remoteManaged
      && attachments.length === 0
      && browserAnnotationBatches.length === 0
    ) {
      const hasNonCompleteGoal = Boolean(goal && goal.status !== CoworkGoalStatus.Complete);
      let accepted: boolean;
      if (coworkService.hasGoalActionApi()) {
        const actionRes = await coworkService.runGoalAction({
          sessionId,
          action: hasNonCompleteGoal ? CoworkGoalActionKind.Edit : CoworkGoalActionKind.Create,
          ...(hasNonCompleteGoal && goal && typeof goal.revision === 'number'
            ? { ref: { id: goal.id, revision: goal.revision } }
            : {}),
          objective: trimmedValue,
        }).catch((error) => {
          console.warn(`[CoworkGoal] failed to submit goal action for session ${sessionId}.`, error);
          return { success: false };
        });
        accepted = actionRes.success;
      } else {
        const goalCommand = hasNonCompleteGoal ? `/goal edit ${trimmedValue}` : `/goal ${trimmedValue}`;
        accepted = await Promise.resolve(onGoalCommand(goalCommand)).then((result) => result !== false).catch((error) => {
          console.warn(`[CoworkGoal] failed to submit goal command for session ${sessionId}.`, error);
          return false;
        });
      }
      if (!accepted) {
        reportPromptControl('submit_blocked', {
          blockedReason: 'goal_command_rejected',
          submitMethod: effectiveSubmitMethod,
          ...getPromptTextAnalyticsParams(trimmedValue),
          ...getPromptCapabilityAnalyticsParams(),
        });
        return;
      }
      resetGoalInput(false);
      setValue('');
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      setShowAddMenu(false);
      reportPromptSubmit({
        ...getPromptContextAnalyticsParams(),
        submitMethod: effectiveSubmitMethod,
        promptLength: trimmedValue.length,
        promptLineCount: trimmedValue.length > 0 ? trimmedValue.split('\n').length : 0,
        hasPrompt: trimmedValue.length > 0,
        params: {
          ...getPromptCapabilityAnalyticsParams(),
          ...getPromptTextAnalyticsParams(trimmedValue),
          inputSource: getPromptInputSource(effectiveSubmitMethod, 0),
          mediaReferenceCount: 0,
          selectedTextSnippetCount: selectedTextSnippets.length,
          effectiveCollaborationMode: effectivePlanMode ? CoworkCollaborationMode.Plan : CoworkCollaborationMode.Default,
        },
      });
      return;
    }

    // Get selected skill routing metadata, including skills from active kits.
    // OpenClaw loads SKILL.md files natively; do not inline full skill bodies here.
    const kitSkillIds = activeKitIds.flatMap(kitId => getInstalledKitSkillIds(installedKits[kitId]));
    const allSkillIds = [...new Set([...activeSkillIds, ...kitSkillIds])];
    const activeSkills = allSkillIds
      .map(id => skills.find(s => s.id === id))
      .filter((s): s is Skill => s !== undefined);
    const kitPrompt = buildSelectedKitContextPrompt(activeKitIds, marketplaceKits, installedKits);
    const planningSession = currentSession?.id === sessionId ? currentSession : null;
    const planningAgent = agents.find(agent => agent.id === (planningSession?.agentId ?? currentAgentId));
    // Decouple PPT outline (`<proposed_plan>`) from native DSH Plan Mode in phase 1.
    const pptOutline = effectivePlanMode && !planSlashPrompt && !hasNativePlanState
      && shouldUsePptOutlinePrompt(allSkillIds, planningAgent?.skillIds ?? [], planningSession?.systemPrompt);
    const effectiveCollaborationMode = effectivePlanMode && !pptOutline
      ? CoworkCollaborationMode.Plan
      : CoworkCollaborationMode.Default;
    const mentionedAgents = extractMentionedCollaboratorAgents(trimmedValue, availableCollaborators);
    const skillPrompt = pptOutline
      ? buildPptOutlineSystemPrompt()
      : [
        kitPrompt,
        buildSelectedSkillRoutingPrompt(activeSkills),
        buildMentionedAgentRoutingPrompt(mentionedAgents),
      ].filter(Boolean).join('\n\n') || undefined;
    if (effectivePlanMode && pptOutline) {
      logPromptModelSelection(
        'debug',
        `submitting prompt in PPT outline mode for draft ${draftKey}; selected skill routing suppressed`,
      );
    }

    const goalCommandPrompt = goalInputActive
      ? `/goal ${goalInputMode} ${trimmedValue}`
      : (planSlashPrompt ?? trimmedValue);
    const optimistic = onFollowUpBegin && sessionId && !sessionId.startsWith(COWORK_TEMP_SESSION_ID_PREFIX)
      && !goalInputActive && !/^\s*\/goal(?:\s|$)/iu.test(goalCommandPrompt);
    const submissionId = optimistic ? retry?.submissionId ?? crypto.randomUUID() : undefined;
    const submission = submissionId && sessionId ? { sessionId, submissionId } : undefined;
    if (submission) {
      if (store.getState().followUps[submission.sessionId]?.some(isFollowUpSending)) return;
      dispatch(beginFollowUp({ ...submission, draft: { ...draft, text: submitValue },
        createdAt: retry?.createdAt ?? Date.now(), phase: FollowUpPhase.Preparing }));
      if (!retry) clearSubmittedDraft();
      onFollowUpBegin?.();
    }
    const submit = async () => {
      const promptPayload = await preparePromptPayload({
        basePrompt: goalCommandPrompt,
        attachments,
        selectedTextSnippets,
        submitMethod: effectiveSubmitMethod,
      });
      if (!promptPayload) return false;

      const { annotationImages, preparedBrowserAnnotations } = await prepareBrowserAnnotationPayload(
        draftKey, browserAnnotationBatches, promptPayload.imageAttachments?.length ?? 0,
      );
      if (submission) {
        const pending = store.getState().followUps[submission.sessionId]?.find(item => item.submissionId === submission.submissionId);
        if (pending?.phase !== FollowUpPhase.Preparing) return false;
        dispatch(setFollowUpPhase({ ...submission, phase: FollowUpPhase.Sending }));
      }
      // A fast submit can unmount the home composer before its debounced draft save.
      if (showFolderSelector && !sessionId && submitValue) {
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: submitValue }));
      }
      const result = await onSubmit(
        promptPayload.finalPrompt,
        skillPrompt,
        [...(promptPayload.imageAttachments ?? []), ...annotationImages],
        promptPayload.mediaReferences,
        promptPayload.selectedTextSnippets,
        preparedBrowserAnnotations,
        effectiveCollaborationMode,
        promptPayload.localInput,
        buildSessionTitleInput(goalCommandPrompt, attachments),
        promptPayload.stagedAttachments,
        submissionId,
      );
      if (result === false) return false;
      return promptPayload;
    };
    let promptPayload: PreparedCoworkPromptPayload | false;
    try {
      promptPayload = await submit();
    } catch (error) {
      if (!submission) throw error;
      console.warn('[CoworkPromptInput] follow-up submission failed', error);
      promptPayload = false;
    }
    if (!promptPayload) {
      if (submission) dispatch(setFollowUpPhase({ ...submission, phase: FollowUpPhase.Failed }));
      reportPromptControl('submit_blocked', {
        blockedReason: 'submit_rejected',
        submitMethod: effectiveSubmitMethod,
        ...getPromptTextAnalyticsParams(trimmedValue),
        ...getPromptCapabilityAnalyticsParams(),
      });
      return;
    }
    if (goalInputActive && sessionId) {
      const optimisticGoal = applyOptimisticGoalCommand(promptPayload.finalPrompt, goal, sessionId);
      if (optimisticGoal !== undefined) {
        console.debug(`[CoworkGoal] applying optimistic goal after submit for session ${sessionId}.`);
        dispatch(updateSessionGoal({ sessionId, goal: optimisticGoal }));
      }
    }
    const promptLineCount = trimmedValue.length > 0 ? trimmedValue.split('\n').length : 0;
    reportPromptSubmit({
      ...getPromptContextAnalyticsParams(),
      submitMethod: effectiveSubmitMethod,
      promptLength: trimmedValue.length,
      promptLineCount,
      hasPrompt: trimmedValue.length > 0,
      params: {
        ...getPromptCapabilityAnalyticsParams(),
        ...getPromptTextAnalyticsParams(trimmedValue),
        inputSource: getPromptInputSource(effectiveSubmitMethod, promptPayload.mediaReferences?.length ?? 0),
        mediaReferenceCount: promptPayload.mediaReferences?.length ?? 0,
        selectedTextSnippetCount: selectedTextSnippets.length,
        effectiveCollaborationMode,
      },
    });
    const awaitingPlanConfirmation = planConfirmation?.state === PlanConfirmationState.Awaiting
      ? planConfirmation
      : null;
    if (awaitingPlanConfirmation) {
      dispatch(setPlanConfirmationHandled({
        sessionId: draftKey,
        messageId: awaitingPlanConfirmation.messageId,
      }));
    }
    if (!submission) {
      clearSubmittedDraft();
      resetGoalInput(false);
    }
  }, [availableCollaborators, currentDraft, clearSubmittedDraft, onFollowUpBegin, steerInputActive, steerValue, isVoiceRecording, stopVoiceRecordingAndRecognize, goalInputActive, goalInputMode, resetGoalInput, isStreaming, canSteer, remoteManaged, disabled, submitDisabled, modelChangePending, onSubmit, onGoalCommand, onBtwCommand, currentSession, agents, currentAgentId, activeSkillIds, skills, activeKitIds, marketplaceKits, installedKits, showFolderSelector, workingDirectory, dispatch, draftKey, pendingSteers.length, resolveSubmitModelAccessPrompt, isLoggedIn, hasAccessibleUserModel, narrow, isPlanMode, isRealSession, hasNativePlanState, planConfirmation, reportPromptControl, getPromptCapabilityAnalyticsParams, getPromptContextAnalyticsParams, getPromptInputSource, goal, sessionId, preparePromptPayload, modelSupportsImage, queuedMediaSelection, authOwnerAccountKey, authAccountGeneration, effectiveModelIsAvailable, modelSelectionRefreshPending, effectiveSelectedModel?.id, effectiveSelectedModel?.providerKey]);
  handleSubmitRef.current = handleSubmit;
  useImageEditSubmission({ sessionId, onSubmit, isStreaming, modelSupportsImage,
    blocked: disabled || submitDisabled || modelChangePending || remoteManaged || isVoiceRecording
      || modelSelectionRefreshPending || !effectiveModelIsAvailable || !isLoggedIn,
    ownerAccountKey: authOwnerAccountKey, accountGeneration: authAccountGeneration,
    mediaSelection: queuedMediaSelection, queueLimit: COWORK_STEER_QUEUE_LIMIT });

  const handleSelectSkill = useCallback((skill: Skill) => {
    const willSelect = !activeSkillIds.includes(skill.id);
    reportPromptControl('skill_toggle', {
      skillId: skill.id,
      skillName: skill.name,
      skillSource: skill.isBuiltIn ? 'built_in' : skill.isOfficial ? 'official' : 'custom',
      targetEnabled: willSelect,
      activeSkillCount: activeSkillIds.length + (willSelect ? 1 : -1),
    });
    dispatch(toggleActiveSkill(skill.id));
  }, [activeSkillIds, dispatch, reportPromptControl]);

  const handleManageSkills = useCallback(() => {
    reportPromptControl('manage_skills_click', {
      activeSkillCount: activeSkillIds.length,
    });
    setShowAddMenu(false);
    setShowSkillsPopover(false);
    if (onManageSkills) {
      onManageSkills();
    }
  }, [activeSkillIds.length, onManageSkills, reportPromptControl]);

  const handleSelectKit = useCallback((kitId: string) => {
    const willSelect = !activeKitIds.includes(kitId);
    const marketplaceKit = marketplaceKits.find(kit => kit.id === kitId);
    const installedKit = installedKits[kitId];
    reportPromptControl('kit_toggle', {
      kitId,
      kitName: marketplaceKit ? resolveLocalizedText(marketplaceKit.name) : installedKit?.id ?? kitId,
      kitSource: marketplaceKit ? 'lobsterai-kits' : 'installed',
      targetEnabled: willSelect,
      isInstalled: !!installedKit,
      skillCount: installedKit?.skills?.skillIds.length ?? marketplaceKit?.skills?.list.length,
      mcpServerCount: installedKit?.mcpServers.length ?? marketplaceKit?.mcpServers?.length,
      connectorCount: installedKit?.connectors.length ?? marketplaceKit?.connectors?.length,
    });
    dispatch(toggleActiveKit(kitId));
    if (willSelect) {
      void reportYdAnalyzer({
        action: LogReporterAction.ExpertKitSelected,
        kitId,
        kitName: marketplaceKit ? resolveLocalizedText(marketplaceKit.name) : undefined,
        kitSource: marketplaceKit ? 'lobsterai-kits' : 'installed',
        isInstalled: !!installedKit,
        skillCount: installedKit?.skills?.skillIds.length ?? marketplaceKit?.skills?.list.length,
        mcpServerCount: installedKit?.mcpServers.length ?? marketplaceKit?.mcpServers?.length,
        connectorCount: installedKit?.connectors.length ?? marketplaceKit?.connectors?.length,
      });
    }
  }, [activeKitIds, dispatch, installedKits, marketplaceKits, reportPromptControl]);

  const handleManageKits = useCallback(() => {
    reportPromptControl('manage_kits_click', {
      activeKitCount: activeKitIds.length,
    });
    if (onManageKits) {
      onManageKits();
    }
  }, [activeKitIds.length, onManageKits, reportPromptControl]);

  const handleSelectAgent = useCallback((agentId: string) => {
    if (!agentId || agentId === currentAgentId) {
      setShowAgentMenu(false);
      return;
    }
    const nextAgent = agents.find(agent => agent.id === agentId);
    reportPromptControl('agent_selected', {
      targetAgentId: agentId,
      targetIsMainAgent: agentId === 'main',
      targetAgentSource: nextAgent?.source,
      targetAgentSkillCount: nextAgent?.skillIds.length ?? 0,
      hasAgentModel: Boolean(nextAgent?.model),
      agentModelId: nextAgent?.model,
    });
    void switchExpertInDraft(agentId, value, () => textareaRef.current?.value === value);
    setShowAgentMenu(false);
  }, [agents, currentAgentId, reportPromptControl, value]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;

    if (inlineContextChips.handleKeyDown(event, isComposing)) return;

    if (event.key === 'Backspace' && !isComposing) {
      const textarea = event.currentTarget;
      const cursorPos = textarea.selectionStart;
      if (cursorPos === textarea.selectionEnd && cursorPos > 0) {
        const textBefore = value.slice(0, cursorPos);
        const mentionMatch = textBefore.match(/@(图片|视频|音频)\d+ ?$/);
        if (mentionMatch) {
          event.preventDefault();
          const tokenStart = cursorPos - mentionMatch[0].length;
          const newValue = value.slice(0, tokenStart) + value.slice(cursorPos);
          setValue(newValue);
          requestAnimationFrame(() => {
            textarea.setSelectionRange(tokenStart, tokenStart);
          });
          return;
        }
      }
    }

    if (
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      && !isComposing
      && !event.defaultPrevented
      && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
      && !mentionPickerOpen && !steerInputActive && !goalInputActive
      && sessionId && currentSession?.id === sessionId
    ) {
      // Up in an empty composer recalls the prompts sent in this session; Down walks back to the draft.
      const textarea = event.currentTarget;
      const sessionMessages = currentSession.messages;
      const step = resolvePromptHistoryStep({
        direction: event.key === 'ArrowUp' ? PromptHistoryDirection.Older : PromptHistoryDirection.Newer,
        draftKey,
        value,
        selectionStart: textarea.selectionStart,
        selectionEnd: textarea.selectionEnd,
        browse: promptHistoryBrowseRef.current,
        loadEntries: () => collectPromptHistoryEntries(sessionMessages),
      });
      if (step) {
        event.preventDefault();
        promptHistoryBrowseRef.current = step.browse;
        setValue(step.value);
        requestAnimationFrame(() => {
          const end = step.value.length;
          textarea.setSelectionRange(end, end);
          textarea.scrollTop = textarea.scrollHeight;
        });
        return;
      }
    }

    if (event.key !== 'Enter' || isComposing) return;

    // Use synced state (kept up-to-date via config-updated event) so that
    // changes made in the Settings panel are reflected immediately without
    // requiring a configService read at event time.
    const isSendCombo = matchesSendShortcut(currentSendShortcut, event, isMacPlatform);

    const goalCommandCanRunWhileStreaming = goalInputActive && !!sessionId && !!onGoalCommand;
    const followUpCanQueueWhileStreaming = !!sessionId && !remoteManaged;
    if (isSendCombo && isStreaming && !goalCommandCanRunWhileStreaming && !followUpCanQueueWhileStreaming) {
      event.preventDefault();
      window.dispatchEvent(new CustomEvent('app:showToast', {
        detail: i18nService.t('coworkSessionStillRunning'),
      }));
    } else if (isSendCombo && !disabled) {
      event.preventDefault();
      if (!modelChangePending) void handleSubmit('keyboard');
    } else {
      // Any non-send Enter combo inserts a newline.
      // Shift+Enter inserts newline natively; for other combos use execCommand.
      if (!event.shiftKey) {
        event.preventDefault();
        document.execCommand('insertText', false, '\n');
      }
    }
  };

  const handleStopClick = () => {
    reportPromptControl('stop_streaming', {
      ...getPromptCapabilityAnalyticsParams(),
    });
    if (onStop) {
      void Promise.resolve(onStop()).catch((error) => {
        logCoworkSteer('error', 'failed to stop active turn from prompt stop button.', error);
      });
    }
  };

  const handleToggleSteerInput = useCallback(() => {
    if (!sessionId || disabled || voiceInputLocksEditing) return;
    const nextActive = !steerInputActive;
    if (nextActive) {
      if (goalInputActive) {
        resetGoalInput(true);
      }
      setShowAddMenu(false);
      setShowSkillsPopover(false);
      const nextSteerValue = steerDraft || value;
      setSteerValue(nextSteerValue);
      if (!steerDraft && value) {
        dispatch(setSteerDraft({ sessionId, draft: nextSteerValue }));
        setValue('');
        dispatch(setDraftPrompt({ sessionId: draftKey, draft: '' }));
      }
      dispatch(setDraftCollaborationMode({ draftKey, mode: CoworkCollaborationMode.Default }));
    }
    console.debug(
      `[CoworkSteer] ${nextActive ? 'opened' : 'closed'} steer input for session ${sessionId}.`,
    );
    setSteerInputActive(nextActive);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [
    disabled,
    dispatch,
    draftKey,
    goalInputActive,
    resetGoalInput,
    sessionId,
    steerDraft,
    steerInputActive,
    value,
    voiceInputLocksEditing,
  ]);

  const containerClass = isCompact
    ? 'relative rounded-2xl border border-border bg-surface shadow-subtle'
    : isLarge
    ? useHomeContextLayout
      ? narrow
        ? 'relative rounded-2xl'
        : 'relative rounded-[24px] border border-border/90 bg-surface-raised shadow-composer'
      : 'relative rounded-3xl border border-border bg-surface shadow-composer'
    : 'relative flex items-end gap-2 p-3 rounded-xl border border-border bg-surface';

  const textareaClass = isCompact
    ? `w-full resize-none bg-transparent px-4 pb-1.5 text-sm leading-[var(--lobster-leading-sm)] text-foreground placeholder:dark:text-foregroundSecondary/60 placeholder:text-secondary/80 focus:outline-none min-h-[${minHeight}px] max-h-[${maxHeight}px] pt-2`
    : isLarge
    ? `w-full resize-none bg-transparent px-4 ${useHomeContextLayout ? 'pb-2' : 'pb-1'} text-foreground placeholder:dark:text-foregroundSecondary/60 placeholder:text-secondary/80 focus:outline-none min-h-[${minHeight}px] max-h-[${maxHeight}px] ${
      useHomeContextLayout
        ? `${narrow ? 'pt-2' : 'pt-3'} text-sm leading-[var(--lobster-leading-prompt)]`
        : 'pt-2.5 text-[length:var(--lobster-text-promptLarge)] leading-[var(--lobster-leading-promptLarge)]'
    }`
    : 'flex-1 resize-none bg-transparent text-foreground placeholder:placeholder:text-secondary focus:outline-none text-sm leading-relaxed min-h-[24px] max-h-[200px]';

  const truncatePath = (path: string, maxLength: number = ContextLabelMaxLength.DefaultFolder): string => {
    if (!path) return i18nService.t('noFolderSelected');
    const folderName = getCompactFolderName(path) || i18nService.t('noFolderSelected');
    return truncateDisplayText(folderName, maxLength);
  };

  const handleFolderSelect = (path: string) => {
    reportPromptControl('working_directory_selected', {
      source: showReadOnlyContext ? 'conversation_context' : 'home_context',
      hasSelectedFolder: path.trim().length > 0,
    });
    if (onWorkingDirectoryChange) {
      onWorkingDirectoryChange(path);
    }
  };

  const surfaceAttachmentIntakeErrors = useCallback((errors: readonly AttachmentIntakeError[]) => {
    for (const err of errors) {
      if (err.code === AttachmentIntakeErrorCode.PermissionDenied) {
        setAttachmentPermissionError(err);
      } else {
        showToast(formatAttachmentIntakeError(err, key => i18nService.t(key)));
      }
    }
  }, []);

  const handleOpenAttachmentPermissionSettings = useCallback(() => {
    if (!attachmentPermissionError) return;
    void openAttachmentPermissionSettings(attachmentPermissionError).then((opened) => {
      if (!opened) {
        showToast(formatAttachmentIntakeError(attachmentPermissionError, key => i18nService.t(key)));
      }
    });
  }, [attachmentPermissionError]);

  const handlePickAccessibleAttachment = useCallback(async () => {
    if (!attachmentPermissionError || disabled || voiceInputLocksEditing) return;
    const picked = await pickAccessibleAttachmentFiles({
      defaultPath: attachmentPermissionError.path,
      fileName: attachmentPermissionError.fileName,
      sessionId: sessionId ?? undefined,
      workspaceDir: workingDirectory || undefined,
    });
    if (picked.canceled) return;
    if (picked.attachments.length > 0) {
      setAttachmentPermissionError(null);
      for (const attachment of picked.attachments) {
        dispatch(addDraftAttachment({ draftKey, attachment }));
      }
    }
    if (picked.errors.length > 0) {
      surfaceAttachmentIntakeErrors(picked.errors);
    }
  }, [
    attachmentPermissionError,
    disabled,
    dispatch,
    draftKey,
    sessionId,
    surfaceAttachmentIntakeErrors,
    voiceInputLocksEditing,
    workingDirectory,
  ]);

  const handleIncomingFiles = useCallback(async (fileList: FileList | File[], source: AttachmentIntakeSource = AttachmentIntakeSource.Unknown) => {
    if (disabled || voiceInputLocksEditing) {
      reportPromptControl('attachment_add_blocked', {
        source,
        blockedReason: disabled ? 'disabled' : 'voice_input_active',
      });
      return;
    }
    const files = Array.from(fileList ?? []);
    if (files.length === 0) return;

    const intake = await intakeIncomingFiles({
      files,
      source,
      sessionId: sessionId ?? undefined,
      workspaceDir: workingDirectory || undefined,
    });
    if (intake.attachments.length > 0) {
      setAttachmentPermissionError(null);
    }
    for (const attachment of intake.attachments) {
      dispatch(addDraftAttachment({ draftKey, attachment }));
    }
    surfaceAttachmentIntakeErrors(intake.errors);
    const hasImageWithoutVision = !modelSupportsImage
      && intake.attachments.some(attachment => attachment.isImage);
    if (intake.attachments.length > 0) {
      reportPromptControl('attachment_add_success', {
        source,
        modelSupportsImage,
        hasImageWithoutVision,
        ...getAttachmentAnalyticsParams(intake.attachments),
      });
    } else if (intake.errors.length > 0) {
      reportPromptControl('attachment_add_failed', {
        source,
        errorCode: intake.errors[0].code,
      });
    }
  }, [
    disabled,
    dispatch,
    draftKey,
    modelSupportsImage,
    reportPromptControl,
    sessionId,
    surfaceAttachmentIntakeErrors,
    voiceInputLocksEditing,
    workingDirectory,
  ]);

  const handleAddFile = useCallback(async () => {
    if (isAddingFile || disabled || voiceInputLocksEditing) {
      reportPromptControl('attachment_add_blocked', {
        source: AttachmentIntakeSource.Picker,
        blockedReason: isAddingFile ? 'adding_file' : disabled ? 'disabled' : 'voice_input_active',
      });
      return;
    }
    reportPromptControl('attach_file_click', {
      source: AttachmentIntakeSource.Picker,
    });
    setShowAddMenu(false);
    setIsAddingFile(true);
    try {
      const result = await window.electron.dialog.selectFiles({
        title: i18nService.t('coworkAddFile'),
      });
      if (!result.success || result.paths.length === 0) {
        reportPromptControl('attachment_add_cancelled', {
          source: AttachmentIntakeSource.Picker,
        });
        return;
      }
      const intake = await intakeNativePaths({
        paths: result.paths,
        sessionId: sessionId ?? undefined,
        workspaceDir: workingDirectory || undefined,
      });
      if (intake.attachments.length > 0) {
        setAttachmentPermissionError(null);
      }
      for (const attachment of intake.attachments) {
        dispatch(addDraftAttachment({ draftKey, attachment }));
      }
      surfaceAttachmentIntakeErrors(intake.errors);
      const hasImageWithoutVision = !modelSupportsImage
        && intake.attachments.some(attachment => attachment.isImage);
      if (intake.attachments.length > 0) {
        reportPromptControl('attachment_add_success', {
          source: AttachmentIntakeSource.Picker,
          selectedFileCount: intake.attachments.length,
          modelSupportsImage,
          hasImageWithoutVision,
          ...getAttachmentAnalyticsParams(intake.attachments),
        });
      } else if (intake.errors.length > 0) {
        reportPromptControl('attachment_add_failed', {
          source: AttachmentIntakeSource.Picker,
          errorCode: intake.errors[0].code,
        });
      }
    } catch (error) {
      console.error('Failed to select file:', error);
      reportPromptControl('attachment_add_failed', {
        source: AttachmentIntakeSource.Picker,
        errorCode: 'select_files_failed',
      });
    } finally {
      setIsAddingFile(false);
    }
  }, [
    disabled,
    dispatch,
    draftKey,
    isAddingFile,
    modelSupportsImage,
    reportPromptControl,
    sessionId,
    surfaceAttachmentIntakeErrors,
    voiceInputLocksEditing,
    workingDirectory,
  ]);

  const handleOpenAddMenu = useCallback(() => {
    reportPromptControl(showAddMenu ? 'add_menu_close' : 'add_menu_open', {
      activeSkillCount: activeSkillIds.length,
      activeKitCount: activeKitIds.length,
    });
    setShowSkillsPopover(false);
    setShowAddMenu(prev => !prev);
  }, [activeKitIds.length, activeSkillIds.length, reportPromptControl, showAddMenu]);

  const handleOpenSkillsPopover = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
      skillSubmenuCloseTimerRef.current = null;
    }
    if (!showSkillsPopover) {
      reportPromptControl('skill_menu_open', {
        activeSkillCount: activeSkillIds.length,
      });
    }
    setShowAddMenu(true);
    setShowSkillsPopover(true);
    setFoldedTool(null);
  }, [activeSkillIds.length, reportPromptControl, showSkillsPopover]);

  const cancelCloseSkillsPopover = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
      skillSubmenuCloseTimerRef.current = null;
    }
  }, []);

  // Closes whichever submenu of the add menu is open.
  const handleCloseSkillsPopover = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
      skillSubmenuCloseTimerRef.current = null;
    }
    setShowSkillsPopover(false);
    setFoldedTool(null);
  }, []);

  const scheduleCloseSkillsPopover = useCallback(() => {
    if (skillSubmenuCloseTimerRef.current) {
      clearTimeout(skillSubmenuCloseTimerRef.current);
    }
    skillSubmenuCloseTimerRef.current = setTimeout(() => {
      const activeElement = document.activeElement;
      if (activeElement && addMenuRef.current?.contains(activeElement)) {
        logPromptModelSelection('debug', 'kept skill submenu open because focus remains inside prompt tools menu');
        skillSubmenuCloseTimerRef.current = null;
        return;
      }
      setShowSkillsPopover(false);
      setFoldedTool(null);
      skillSubmenuCloseTimerRef.current = null;
    }, 120);
  }, []);

  /** Opens or closes a picker in the prompt's add menu. */
  const handleFoldedToolChange = useCallback((tool: PromptFoldedTool, open: boolean) => {
    cancelCloseSkillsPopover();
    if (!open) {
      setFoldedTool(current => (current === tool ? null : current));
      return;
    }
    if (tool === PromptFoldedTool.Kits && foldedTool !== tool) {
      reportPromptControl('kit_menu_open', { activeKitCount: activeKitIds.length });
    }
    setShowSkillsPopover(false);
    setFoldedTool(tool);
  }, [activeKitIds.length, cancelCloseSkillsPopover, foldedTool, reportPromptControl]);
  const handleKitsMenuItemChange = useCallback((open: boolean) => {
    handleFoldedToolChange(PromptFoldedTool.Kits, open);
  }, [handleFoldedToolChange]);
  const handleMediaMenuItemChange = useCallback((open: boolean) => {
    handleFoldedToolChange(PromptFoldedTool.Media, open);
  }, [handleFoldedToolChange]);
  const handleAgentPresetMenuItemChange = useCallback((open: boolean) => {
    handleFoldedToolChange(PromptFoldedTool.AgentPreset, open);
  }, [handleFoldedToolChange]);
  const handleWorktreeMenuItemChange = useCallback((open: boolean) => {
    handleFoldedToolChange(PromptFoldedTool.Worktree, open);
  }, [handleFoldedToolChange]);
  const handleOpenWorktreePickerFromChip = useCallback(() => {
    if (disabled || voiceInputLocksEditing) return;
    if (showAddMenu && foldedTool === PromptFoldedTool.Worktree) {
      setShowAddMenu(false);
      setFoldedTool(null);
      return;
    }
    setShowSkillsPopover(false);
    setShowAddMenu(true);
    setFoldedTool(PromptFoldedTool.Worktree);
  }, [disabled, foldedTool, showAddMenu, voiceInputLocksEditing]);
  const handleSelectDshAgentPreset = useCallback((presetId: string) => {
    onDshAgentPresetChange?.(presetId);
    setFoldedTool(null);
    setShowAddMenu(false);
  }, [onDshAgentPresetChange]);
  const handleToggleAgentPresetFromPill = useCallback(() => {
    if (disabled || voiceInputLocksEditing) return;
    if (showAddMenu && foldedTool === PromptFoldedTool.AgentPreset) {
      setShowAddMenu(false);
      setFoldedTool(null);
      return;
    }
    setShowSkillsPopover(false);
    setShowAddMenu(true);
    setFoldedTool(PromptFoldedTool.AgentPreset);
  }, [disabled, foldedTool, showAddMenu, voiceInputLocksEditing]);
  const handleResetDshAgentPreset = useCallback(() => {
    if (disabled || voiceInputLocksEditing) return;
    onDshAgentPresetChange?.(DEFAULT_DSH_AGENT_PRESET_ID);
  }, [disabled, onDshAgentPresetChange, voiceInputLocksEditing]);

  const handleToggleMediaPickerFromPill = useCallback(() => {
    if (disabled || voiceInputLocksEditing) return;
    if (showAddMenu && foldedTool === PromptFoldedTool.Media) {
      setShowAddMenu(false);
      setFoldedTool(null);
      return;
    }
    setShowSkillsPopover(false);
    setShowAddMenu(true);
    setFoldedTool(PromptFoldedTool.Media);
  }, [disabled, foldedTool, showAddMenu, voiceInputLocksEditing]);

  const handleResetCustomMediaModels = useCallback(async () => {
    if (disabled || voiceInputLocksEditing || !authOwnerAccountKey || !customMediaModelBadge) return;
    const scope = {
      draftKey,
      ownerAccountKey: authOwnerAccountKey,
      accountGeneration: authAccountGeneration,
    };
    await Promise.all(
      customMediaModelBadge.types.map((type) => (
        setMediaPreference(dispatch, scope, type, { mode: MediaPreferenceMode.Inherit })
      )),
    );
  }, [
    authAccountGeneration,
    authOwnerAccountKey,
    customMediaModelBadge,
    disabled,
    dispatch,
    draftKey,
    voiceInputLocksEditing,
  ]);

  const handleTogglePlanMode = useCallback(() => {
    const nextActive = !isPlanMode;
    const nextMode = nextActive ? CoworkCollaborationMode.Plan : CoworkCollaborationMode.Default;
    handleCloseSkillsPopover();
    setShowAddMenu(false);
    logPromptModelSelection('debug', `plan mode ${nextActive ? 'enabled' : 'disabled'} for draft ${draftKey}`);
    reportPromptControl(nextActive ? 'plan_mode_enabled' : 'plan_mode_disabled', {
      entry: LogReporterEntry.PromptToolsMenu,
    });
    if (nextActive && goalInputActive) {
      logPromptModelSelection('debug', `goal input mode disabled because plan mode was enabled for draft ${draftKey}`);
      resetGoalInput(true);
    }
    const kitSkillIds = activeKitIds.flatMap(kitId => getInstalledKitSkillIds(installedKits[kitId]));
    const allSkillIds = [...new Set([...activeSkillIds, ...kitSkillIds])];
    const pptOutlineSelected = shouldUsePptOutlinePrompt(
      allSkillIds,
      currentAgent?.skillIds ?? [],
      currentSession && currentSession.id === sessionId ? currentSession.systemPrompt : '',
    );
    if (isRealSession && sessionId && !remoteManaged && (!pptOutlineSelected || (!nextActive && hasNativePlanState))) {
      void coworkService.setPlanMode({ sessionId, active: nextActive });
      dispatch(setDraftCollaborationMode({ draftKey, mode: CoworkCollaborationMode.Default }));
    } else {
      dispatch(setDraftCollaborationMode({ draftKey, mode: nextMode }));
    }
    if (!nextActive && planConfirmation?.state === PlanConfirmationState.Awaiting) {
      dispatch(setPlanConfirmationHandled({
        sessionId: draftKey,
        messageId: planConfirmation.messageId,
      }));
    }
    if (nextActive) {
      void reportYdAnalyzer({
        action: LogReporterAction.PlanModeEnabled,
        entry: LogReporterEntry.PromptToolsMenu,
      });
    }
  }, [activeKitIds, activeSkillIds, currentAgent?.skillIds, currentSession, dispatch, draftKey, goalInputActive, handleCloseSkillsPopover, hasNativePlanState, installedKits, isPlanMode, isRealSession, planConfirmation?.messageId, planConfirmation?.state, remoteManaged, reportPromptControl, resetGoalInput, sessionId]);

  const handleEnableGoalInput = useCallback(async (mode: GoalInputMode = 'start', initialValue?: string) => {
    if (disabled || voiceInputLocksEditing || !onGoalCommand) return;
    handleCloseSkillsPopover();
    setShowAddMenu(false);
    if (isRealSession && sessionId && effectivePlanModeActive(sessionPlanState)) {
      const exited = await coworkService.setPlanMode({ sessionId, active: false, silent: true }).catch(() => false);
      if (!exited || store.getState().cowork.currentSession?.id !== sessionId) return;
    }
    goalInputReturnDraftRef.current = value;
    goalInputBaselineRef.current = mode === 'set' && initialValue !== undefined
      ? initialValue.trim()
      : null;
    if (isPlanMode) {
      logPromptModelSelection('debug', `plan mode disabled because goal input mode was enabled for draft ${draftKey}`);
      dispatch(setDraftCollaborationMode({
        draftKey,
        mode: CoworkCollaborationMode.Default,
      }));
      if (planConfirmation?.state === PlanConfirmationState.Awaiting) {
        dispatch(setPlanConfirmationHandled({
          sessionId: draftKey,
          messageId: planConfirmation.messageId,
        }));
      }
      reportPromptControl('plan_mode_disabled', {
        entry: 'goal_mode',
      });
    }
    setGoalInputMode(mode);
    setGoalInputActive(true);
    if (initialValue !== undefined) {
      setValue(initialValue);
      dispatch(setDraftPrompt({ sessionId: draftKey, draft: initialValue }));
    }
    reportPromptControl('goal_mode_open', {
      entry: LogReporterEntry.PromptToolsMenu,
      hasGoal: !!goal,
      mode,
    });
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [
    disabled,
    dispatch,
    draftKey,
    goal,
    handleCloseSkillsPopover,
    isPlanMode,
    isRealSession,
    onGoalCommand,
    planConfirmation?.messageId,
    planConfirmation?.state,
    reportPromptControl,
    sessionId,
    sessionPlanState,
    value,
    voiceInputLocksEditing,
  ]);

  const handleOpenGoalEditModal = useCallback((initialValue: string) => {
    if (disabled || voiceInputLocksEditing || !onGoalCommand) return;
    handleCloseSkillsPopover();
    setShowAddMenu(false);
    setGoalEditDraft(initialValue);
    setGoalEditMaxRoundsDraft(typeof goal?.maxGoalRounds === 'number' ? String(goal.maxGoalRounds) : '');
    setGoalEditModalOpen(true);
    console.debug('[CoworkGoal] opening goal edit modal.');
    requestAnimationFrame(() => {
      goalEditTextareaRef.current?.focus();
      goalEditTextareaRef.current?.select();
    });
  }, [disabled, goal?.maxGoalRounds, handleCloseSkillsPopover, onGoalCommand, voiceInputLocksEditing]);

  const handleCloseGoalEditModal = useCallback(() => {
    if (goalEditSaving) return;
    setGoalEditModalOpen(false);
    setGoalEditDraft('');
    setGoalEditMaxRoundsDraft('');
    console.debug('[CoworkGoal] closing goal edit modal.');
  }, [goalEditSaving]);

  const handleSubmitGoalEditModal = useCallback(async () => {
    if (!goal || !sessionId || !onGoalCommand || goalEditSaving) return;
    const trimmedValue = goalEditDraft.trim();
    if (!trimmedValue) return;
    const parsedMaxRounds = goalEditMaxRoundsDraft.trim() ? Number(goalEditMaxRoundsDraft.trim()) : undefined;
    const validMaxRounds = parsedMaxRounds !== undefined && Number.isSafeInteger(parsedMaxRounds) && parsedMaxRounds >= 1
      ? parsedMaxRounds
      : undefined;
    const objectiveChanged = trimmedValue !== goal.objective.trim();
    const roundsChanged = validMaxRounds !== undefined && validMaxRounds !== goal.maxGoalRounds;
    if (!objectiveChanged && !roundsChanged) {
      handleCloseGoalEditModal();
      return;
    }
    setGoalEditSaving(true);
    console.debug(`[CoworkGoal] submitting goal edit modal for session ${sessionId}.`);
    try {
      let accepted: boolean;
      if (isRealSession && !remoteManaged && coworkService.hasGoalActionApi()) {
        const res = await coworkService.runGoalAction({
          sessionId,
          action: CoworkGoalActionKind.Edit,
          ...(typeof goal.revision === 'number' ? { ref: { id: goal.id, revision: goal.revision } } : {}),
          ...(objectiveChanged ? { objective: trimmedValue } : {}),
          ...(roundsChanged ? { maxGoalRounds: validMaxRounds } : {}),
        });
        accepted = res.success;
      } else {
        accepted = await Promise.resolve(onGoalCommand(`/goal edit ${trimmedValue}`))
          .then((result) => result !== false);
      }
      if (!accepted) {
        console.warn(`[CoworkGoal] goal edit modal command was rejected for session ${sessionId}.`);
        return;
      }
      setGoalEditModalOpen(false);
      setGoalEditDraft('');
      setGoalEditMaxRoundsDraft('');
    } catch (error) {
      console.warn(`[CoworkGoal] failed to submit goal edit modal for session ${sessionId}.`, error);
    } finally {
      setGoalEditSaving(false);
    }
  }, [goal, goalEditDraft, goalEditMaxRoundsDraft, goalEditSaving, handleCloseGoalEditModal, isRealSession, onGoalCommand, remoteManaged, sessionId]);

  const handleGoalActionClick = useCallback((action: CoworkGoalActionKind, fallbackCommand: string) => {
    if (disabled || voiceInputLocksEditing || !onGoalCommand || goalActionInFlightRef.current) return;
    if (action === CoworkGoalActionKind.Resume && goal && isGoalRoundLimitReached(goal)) {
      showToast(i18nService.t('coworkGoalRoundLimitReached'));
      handleOpenGoalEditModal(goal.objective);
      return;
    }
    console.debug(`[CoworkGoal] prompt goal status action=${action}`);
    reportPromptControl('goal_status_action', {
      action,
      hasGoal: !!goal,
    });
    if (isRealSession && sessionId && !remoteManaged && coworkService.hasGoalActionApi()) {
      goalActionInFlightRef.current = true;
      void coworkService.runGoalAction({
        sessionId,
        action,
        ...(goal && typeof goal.revision === 'number' ? { ref: { id: goal.id, revision: goal.revision } } : {}),
      }).finally(() => {
        goalActionInFlightRef.current = false;
      });
      return;
    }
    goalActionInFlightRef.current = true;
    void Promise.resolve(onGoalCommand(fallbackCommand)).then((result) => {
      if (result === false || !sessionId) return;
      const optimisticGoal = applyOptimisticGoalCommand(fallbackCommand, goal, sessionId);
      if (optimisticGoal !== undefined) {
        console.debug(`[CoworkGoal] applying optimistic goal action=${action} for session ${sessionId}.`);
        dispatch(updateSessionGoal({ sessionId, goal: optimisticGoal }));
      }
    }).catch((error) => {
      console.warn(`[CoworkGoal] prompt goal status action=${action} failed.`, error);
    }).finally(() => {
      goalActionInFlightRef.current = false;
    });
  }, [disabled, dispatch, goal, handleOpenGoalEditModal, isRealSession, onGoalCommand, remoteManaged, reportPromptControl, sessionId, voiceInputLocksEditing]);

  const handleDisablePlanMode = useCallback((event?: React.MouseEvent) => {
    event?.stopPropagation();
    if (!showPlanChip) return;
    logPromptModelSelection('debug', `plan mode disabled from active badge for draft ${draftKey}`);
    reportPromptControl('plan_mode_disabled', {
      entry: 'active_context_badge',
    });
    if (isRealSession && sessionId && !remoteManaged && hasNativePlanState) {
      void coworkService.setPlanMode({ sessionId, active: false });
    }
    dispatch(setDraftCollaborationMode({
      draftKey,
      mode: CoworkCollaborationMode.Default,
    }));
    if (planConfirmation?.state === PlanConfirmationState.Awaiting) {
      dispatch(setPlanConfirmationHandled({
        sessionId: draftKey,
        messageId: planConfirmation.messageId,
      }));
    }
  }, [dispatch, draftKey, hasNativePlanState, isRealSession, planConfirmation?.messageId, planConfirmation?.state, remoteManaged, reportPromptControl, sessionId, showPlanChip]);

  const handleRemoveAttachment = useCallback((path: string) => {
    const attachment = attachments.find(item => item.path === path);
    discardStagedAttachment(attachment);
    reportPromptControl('attachment_remove', {
      ...getAttachmentAnalyticsParams(attachment ? [attachment] : []),
    });
    dispatch(setDraftAttachments({
      draftKey,
      attachments: attachments.filter((attachment) => attachment.path !== path),
    }));
  }, [attachments, dispatch, draftKey, reportPromptControl]);

  const showNewUserWelcomeLockOverlay = showNewUserWelcomeLoginOverlay && !isLoggedIn;
  const canAcceptFileDrop = !disabled
    && !voiceInputLocksEditing
    && !remoteManaged
    && !showNewUserWelcomeLockOverlay;

  const handlePageDropFiles = useCallback((files: File[]) => {
    if (!canAcceptFileDrop || files.length === 0) return;
    void handleIncomingFiles(files, AttachmentIntakeSource.Drop);
    textareaRef.current?.focus();
  }, [canAcceptFileDrop, handleIncomingFiles]);

  const isPageDraggingFiles = usePageFileDrop({
    enabled: enablePageFileDrop && canAcceptFileDrop,
    anchorRef: promptRootRef,
    onDropFiles: handlePageDropFiles,
  });

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    if (canAcceptFileDrop) {
      setIsDraggingFiles(true);
    }
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = canAcceptFileDrop ? 'copy' : 'none';
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (!canAcceptFileDrop) return;
    void handleIncomingFiles(event.dataTransfer.files, AttachmentIntakeSource.Drop);
    textareaRef.current?.focus();
  };

  const handlePaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || voiceInputLocksEditing) return;
    const files = getClipboardAttachmentFiles(event.clipboardData);
    if (files.length > 0) {
      event.preventDefault();
      void handleIncomingFiles(files, AttachmentIntakeSource.Paste);
      return;
    }
    // A message copied with its copy button carries its images in the HTML
    // flavor; attach them and let the message text paste as usual.
    const copiedMessageImages = getCopiedMessageImageFiles(event.clipboardData);
    if (copiedMessageImages.length > 0) {
      void handleIncomingFiles(copiedMessageImages, AttachmentIntakeSource.Paste);
    }
    // Steers and goal objectives are sent as plain text, so keep pastes inline there.
    if (steerInputActive || goalInputActive) return;
    const pastedText = event.clipboardData.getData('text/plain');
    if (!shouldPasteAsTextCard(pastedText)) return;
    event.preventDefault();
    const attachment = createPastedTextAttachment(pastedText);
    dispatch(addDraftAttachment({ draftKey, attachment }));
    reportPromptControl('pasted_text_card_create', {
      pastedTextLength: attachment.pastedText.length,
    });
  }, [disabled, dispatch, draftKey, goalInputActive, handleIncomingFiles, reportPromptControl, steerInputActive, voiceInputLocksEditing]);

  const handleInsertPastedTextAsText = useCallback((path: string) => {
    const attachment = attachments.find(item => item.path === path);
    if (!attachment || !isPastedTextAttachment(attachment)) return;
    const textarea = textareaRef.current;
    const selectionStart = textarea?.selectionStart ?? value.length;
    const selectionEnd = textarea?.selectionEnd ?? value.length;
    const nextValue = `${value.slice(0, selectionStart)}${attachment.pastedText}${value.slice(selectionEnd)}`;
    const caret = selectionStart + attachment.pastedText.length;
    setValue(nextValue);
    dispatch(setDraftAttachments({
      draftKey,
      attachments: attachments.filter(item => item.path !== path),
    }));
    reportPromptControl('pasted_text_card_insert', {
      pastedTextLength: attachment.pastedText.length,
    });
    requestAnimationFrame(() => {
      const nextTextarea = textareaRef.current;
      if (!nextTextarea) return;
      nextTextarea.focus();
      nextTextarea.setSelectionRange(caret, caret);
    });
  }, [attachments, dispatch, draftKey, reportPromptControl, value]);

  const canSubmit = !disabled && !stopPhase
    && !submitDisabled
    && !isVoiceRecognizing
    && !modelChangePending
    && !selectedModelUnavailable
    && (effectiveModelIsAvailable || resolveSubmitModelAccessPrompt() === ModelAccessPromptKind.Login)
    && (!!activeTextareaValue.trim() || (!steerInputActive && (hasAttachments || browserAnnotationBatches.length > 0)));
  const enhancedContainerClass = !enablePageFileDrop && isDraggingFiles
    ? `${containerClass} ring-2 ring-primary/50 border-primary/60`
    : containerClass;

  const [currentSendShortcut, setCurrentSendShortcut] = useState(
    () => configService.getConfig().shortcuts?.sendMessage ?? 'Enter'
  );
  const sendButtonTitle = `${i18nService.t('sendMessage')} (${getSendShortcutLabel(currentSendShortcut)})`;
  const stopping = Boolean(stopPhase);
  const stopShortcut = useShortcutHint(ShortcutAction.StopCurrentTask);
  const stopButtonLabel = i18nService.t(stopping ? 'coworkStopRequested' : 'stop');
  const goalCommandCanRunWhileStreaming = goalInputActive && !!sessionId && !!onGoalCommand;
  const followUpCanQueueWhileStreaming = !!sessionId && !remoteManaged;
  const streamingSubmitCanRun = goalCommandCanRunWhileStreaming || followUpCanQueueWhileStreaming;
  const currentAgentForDisplay: AgentPickerOption = currentAgent ?? {
    id: currentAgentId,
    name: currentAgentId,
    icon: '',
    enabled: true,
  };
  const enabledAgentOptions = agents.filter((agent) => agent.enabled || agent.id === currentAgentId);
  const agentOptions = enabledAgentOptions.some((agent) => agent.id === currentAgentForDisplay.id)
    ? enabledAgentOptions
    : [currentAgentForDisplay, ...enabledAgentOptions];
  const currentAgentName = getAgentDisplayName(currentAgentForDisplay);
  const homeContextAgentName = truncateDisplayText(currentAgentName, ContextLabelMaxLength.Agent);
  const useLargeToolbarCompactLayout = isLargeToolbarCompact && !narrow;
  const largeToolbarGapClass = useLargeToolbarCompactLayout ? 'gap-1.5' : narrow ? 'gap-2' : 'gap-3';
  const largeToolbarControlGapClass = useLargeToolbarCompactLayout || narrow ? 'gap-1' : 'gap-2';
  const largeModelTriggerMaxWidthClassName = useLargeToolbarCompactLayout
    ? 'max-w-[150px]'
    : narrow ? 'max-w-[200px]' : undefined;

  // Sync when config is updated elsewhere (e.g. Settings panel)
  useEffect(() => {
    const syncFromConfig = () => {
      const latest = configService.getConfig().shortcuts?.sendMessage ?? 'Enter';
      setCurrentSendShortcut(latest);
    };
    window.addEventListener(ConfigServiceEvent.Updated, syncFromConfig);
    return () => window.removeEventListener(ConfigServiceEvent.Updated, syncFromConfig);
  }, []);

  useEffect(() => {
    setPendingModelSwitch(null);
  }, [sessionId, sessionModelBusy]);

  const applySessionModelSelection = async (
    targetSessionId: string,
    selectedModel: Model,
    meta: ModelSelectorChangeMeta,
  ) => {
    const nextThinkingLevel = selectedModel.presetId
      ? meta.thinkingLevel ?? ''
      : resolveModelThinkingLevel(selectedModel, meta.thinkingLevel) ?? '';
    if (selectedModel.presetId) {
      setIsPatchingSessionModel(true);
      try {
        await coworkService.selectSessionModelPreset(targetSessionId, selectedModel.presetId, nextThinkingLevel || undefined);
        void coworkService.refreshContextUsage(targetSessionId, { notifyCompaction: false });
      } catch (error) {
        window.dispatchEvent(new CustomEvent('app:showToast', { detail: error instanceof Error ? error.message : i18nService.t('coworkModelSwitchFailed') }));
      } finally {
        setIsPatchingSessionModel(false);
      }
      return;
    }

    const modelRef = toOpenClawModelRef(selectedModel);
    const keepsSessionModel = meta.thinkingOnly === true
      || (!currentSession?.modelPresetId && currentSession?.modelOverride === modelRef);
    const requestId = modelPatchRequestIdRef.current + 1;
    modelPatchRequestIdRef.current = requestId;
    const previousModelOverride = currentSession?.id === targetSessionId
      ? currentSession.modelOverride
      : '';
    const previousThinkingLevel = currentSession?.id === targetSessionId
      ? currentSession.thinkingLevel ?? ''
      : '';

    setIsPatchingSessionModel(true);
    logPromptModelSelection(
      'debug',
      `switching session ${targetSessionId} to ${modelRef}; thinking level is ${nextThinkingLevel || 'default'}; selector group is ${meta.group}; server model is ${selectedModel.isServerModel === true}`,
    );
    dispatch(updateCurrentSessionModelOverride({
      sessionId: targetSessionId,
      modelOverride: modelRef,
      thinkingLevel: nextThinkingLevel,
    }));

    try {
      const patchedSession = await coworkService.patchSession(targetSessionId,
        buildSessionModelSelectionPatch(modelRef, nextThinkingLevel, keepsSessionModel));
      if (requestId !== modelPatchRequestIdRef.current) return;

      if (!patchedSession) {
        dispatch(updateCurrentSessionModelOverride({
          sessionId: targetSessionId,
          modelOverride: previousModelOverride,
          thinkingLevel: previousThinkingLevel,
        }));
        logPromptModelSelection('warn', `model switch for session ${targetSessionId} returned no session`);
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: i18nService.t('coworkModelSwitchFailed'),
        }));
        return;
      }

      logPromptModelSelection('debug', `switched session ${targetSessionId} to ${patchedSession.modelOverride || modelRef}`);
      reportModelSelected(selectedModel, meta.group, 'session', currentAgentId, targetSessionId);
      void coworkService.refreshContextUsage(targetSessionId, { notifyCompaction: false });
    } catch (error) {
      if (requestId === modelPatchRequestIdRef.current) {
        dispatch(updateCurrentSessionModelOverride({
          sessionId: targetSessionId,
          modelOverride: previousModelOverride,
          thinkingLevel: previousThinkingLevel,
        }));
        console.warn(`[CoworkPromptInput] model switch for session ${targetSessionId} failed:`, error);
        window.electron?.log?.fromRenderer?.('warn', 'CoworkPromptInput', `model switch for session ${targetSessionId} failed`);
        window.dispatchEvent(new CustomEvent('app:showToast', {
          detail: i18nService.t('coworkModelSwitchFailed'),
        }));
      }
    } finally {
      if (requestId === modelPatchRequestIdRef.current) {
        setIsPatchingSessionModel(false);
      }
    }
  };

  const handleConfirmModelSwitch = async (dontAskAgain: boolean) => {
    if (!pendingModelSwitch || modelSelectorDisabled) return;
    const nextPending = pendingModelSwitch;
    if (dontAskAgain) {
      setModelSwitchConfirmSkipped(true);
    }
    if (nextPending.sessionId !== sessionId) {
      setPendingModelSwitch(null);
      return;
    }
    try {
      await applySessionModelSelection(
        nextPending.sessionId,
        nextPending.selectedModel,
        nextPending.meta,
      );
    } finally {
      setPendingModelSwitch(null);
    }
  };

  const largeModelSelector = showModelSelector ? (
    <div
      className={`flex ${narrow ? 'shrink-0' : 'min-w-0'} flex-col items-start gap-1`}
      title={sessionModelBusy ? i18nService.t('modelPresetSessionBusy') : undefined}
    >
      <ModelSelector
        openMenuRef={openModelMenuRef}
        allowPresets
        allowContextWindowSelection={!sessionId || !!currentSession && isManualContextWindowSession(currentSession)}
        contextWindowSessionId={sessionId ?? undefined}
        contextWindowDisabled={sessionModelBusy}
        compact={useHomeContextLayout}
        iconOnly={narrow}
        anchorAccessPrompt={narrow}
        onLoginRequired={narrow ? () => setShowChatLoginExperiencePrompt(true) : undefined}
        dropdownDirection="up"
        alignDropdownToTriggerEnd={useHomeContextLayout || showReadOnlyContext}
        portal={showReadOnlyContext}
        triggerMaxWidthClassName={largeModelTriggerMaxWidthClassName}
        hideCustomProviderName={useLargeToolbarCompactLayout}
        disabled={modelSelectorDisabled}
        thinkingLevel={effectiveThinkingLevel ?? null}
        value={selectedModelUnavailable && unavailableModelRef
          ? { id: invalidSessionPresetId ? modelPresetModelId(invalidSessionPresetId) : '__invalid__',
            presetId: invalidSessionPresetId ?? undefined, isServerModel: unavailableModelIsServer,
            providerKey: unavailableModelIsServer ? ProviderName.LobsteraiServer : undefined,
            name: invalidSessionPresetId ? modelPresetName(invalidSessionPresetId)
              : unavailableModelRef.split('/').pop() || unavailableModelRef }
          : effectiveSelectedModel}
        onChange={async (nextModel, meta: ModelSelectorChangeMeta) => {
          if (modelSelectorDisabled) return;
          if (!nextModel) return;
          // Reuse only a valid binding. Reselecting a stale preset must resolve it again.
          const keepsBoundPreset = !!(!sessionModelIsInvalid && sessionId && nextModel.presetId && currentSession && currentSession.id === sessionId
            && currentSession.modelPresetId === nextModel.presetId && currentSession.modelOverride);
          if (keepsBoundPreset) return;
          const selectedModel = meta.group === ModelSelectorGroup.Server
            ? availableModels.find(model => (
              model.isServerModel
              && model.id === nextModel.id
              && model.accessible !== false
            )) ?? nextModel
            : nextModel;
          if (sessionId) {
            const matchedSession = currentSession?.id === sessionId ? currentSession : null;
            const confirmInfo = resolveModelSwitchConfirmation({
              session: matchedSession,
              availableModels,
              currentEffectiveModel: effectiveSelectedModel,
              nextModel: selectedModel,
              sessionModelIsInvalid,
              thinkingOnly: meta.thinkingOnly === true,
            });
            if (confirmInfo) {
              setPendingModelSwitch({
                sessionId,
                selectedModel,
                meta,
                previousModelName: confirmInfo.previousModelName,
                nextModelName: confirmInfo.nextModelName,
              });
              return;
            }
            await applySessionModelSelection(sessionId, selectedModel, meta);
            return;
          }
          const nextThinkingLevel = selectedModel.presetId
            ? meta.thinkingLevel ?? ''
            : resolveModelThinkingLevel(selectedModel, meta.thinkingLevel) ?? '';
          const modelRef = selectedModel.presetId ? selectedModel.id : toOpenClawModelRef(selectedModel);
          logPromptModelSelection(
            'debug',
            `persisting agent ${currentAgentId} model ${modelRef}; selector group is ${meta.group}; server model is ${selectedModel.isServerModel === true}`,
          );
          const persisted = await persistAgentModelSelection(selectedModel, nextThinkingLevel);
          if (persisted) {
            reportModelSelected(selectedModel, meta.group, 'agent', currentAgentId);
          }
        }}
      />
      {unavailableModelConnectionState ? (
        availableModels.length > 0 && (
          <AccountConnectionNotice state={unavailableModelConnectionState} className="max-w-60 text-[11px] leading-4" />
        )
      ) : selectedModelUnavailable && (
        <span className="max-w-60 text-[11px] leading-4 text-red-500">
          {invalidSessionPresetId
            ? i18nService.t('sessionModelPresetInvalidHint').replace('{preset}', modelPresetName(invalidSessionPresetId))
            : i18nService.t('agentModelInvalidHint')}
        </span>
      )}
    </div>
  ) : null;

  const worktreeMenuAvailable = Boolean(
    showFolderSelector && !sessionId && !remoteManaged && worktreeControl?.available,
  );
  const worktreeChip = worktreeMenuAvailable && worktreeControl?.enabled ? (
    <div ref={worktreeChipRef} className="inline-flex h-7 max-w-[220px] shrink-0 items-center overflow-hidden rounded-lg border border-border/80 bg-surface-raised/70 text-xs text-foreground transition-colors hover:bg-surface-raised">
      <button
        type="button"
        disabled={disabled || voiceInputLocksEditing}
        onClick={handleOpenWorktreePickerFromChip}
        title={`${i18nService.t('coworkWorktreeChipSwitch')}: ${worktreeControl.baseLabel}`}
        aria-label={`${i18nService.t('coworkWorktreeLabel')}: ${worktreeControl.baseLabel}`}
        className="flex min-w-0 flex-1 items-center gap-1 py-1 pl-2 pr-1 text-left transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
      >
        <ForkBranchIcon className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="min-w-0 truncate">
          {i18nService.t('coworkWorktreeLabel')} · {worktreeControl.baseLabel}
        </span>
        <ChevronDownIcon className="h-3 w-3 shrink-0 text-secondary" />
      </button>
      <button
        type="button"
        disabled={disabled || voiceInputLocksEditing}
        onClick={(event) => {
          event.stopPropagation();
          worktreeControl.onChangeEnabled(false);
        }}
        className="flex h-full shrink-0 items-center justify-center rounded-r-lg px-1 text-secondary transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        title={i18nService.t('coworkWorktreeChipRemove')}
        aria-label={i18nService.t('coworkWorktreeChipRemove')}
      >
        <XMarkIcon className="h-3 w-3" />
      </button>
    </div>
  ) : null;

  const addMenuAction = !remoteManaged ? (
    <div className="relative">
      <button
        ref={addMenuButtonRef}
        type="button"
        onClick={handleOpenAddMenu}
        className={`relative flex h-[34px] w-[34px] items-center justify-center rounded-lg transition-colors ${
          showAddMenu ? 'bg-surface-raised text-foreground' : 'text-secondary hover:bg-surface-raised hover:text-foreground'
        }`}
        title={i18nService.t('add')}
        aria-label={i18nService.t('add')}
        aria-haspopup="menu"
        aria-expanded={showAddMenu || showSkillsPopover}
      >
        <PromptAddIcon className="h-5 w-5" />
        {worktreeMenuAvailable && worktreeControl?.enabled && (
          <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
        )}
      </button>

      {/* A narrow prompt keeps the menu mounted: its media picker restores the saved models. */}
      {(showAddMenu || narrow) && (
        <div
          ref={addMenuRef}
          hidden={!showAddMenu}
          className="absolute bottom-full left-0 z-50 mb-2 w-48 origin-bottom-left animate-scale-in rounded-xl border border-border bg-surface py-1 shadow-popover"
          role="menu"
          onMouseEnter={cancelCloseSkillsPopover}
          onMouseLeave={scheduleCloseSkillsPopover}
        >
          <button
            type="button"
            onClick={handleAddFile}
            onMouseEnter={handleCloseSkillsPopover}
            onFocus={handleCloseSkillsPopover}
            disabled={disabled || isAddingFile || voiceInputLocksEditing}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
            role="menuitem"
          >
            <PaperClipIcon className="h-5 w-5 shrink-0 text-secondary" />
            <span className="min-w-0 truncate">{i18nService.t('coworkAddFile')}</span>
          </button>
          <div className="mx-3 my-1 h-px bg-border" role="separator" />
          <KitsButton
            onSelectKit={handleSelectKit}
            onManageKits={handleManageKits}
            menuItem={{ open: foldedTool === PromptFoldedTool.Kits, side: submenuSide, onOpenChange: handleKitsMenuItemChange }}
          />
          <button
            ref={skillMenuItemRef}
            type="button"
            onClick={handleOpenSkillsPopover}
            onMouseEnter={handleOpenSkillsPopover}
            onFocus={handleOpenSkillsPopover}
            className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-foreground transition-colors ${
              showSkillsPopover ? 'bg-surface-raised' : 'hover:bg-surface-raised'
            }`}
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={showSkillsPopover}
          >
            <SkillIcon className="h-5 w-5 shrink-0 text-secondary" />
            <span className="min-w-0 flex-1 truncate">{i18nService.t('useSkill')}</span>
            <ChevronRightIcon className="h-4 w-4 shrink-0 text-secondary" />
          </button>
          <MediaModelPicker
            draftKey={draftKey}
            disabled={disabled || voiceInputLocksEditing}
            menuItem={{ open: foldedTool === PromptFoldedTool.Media, side: submenuSide, onOpenChange: handleMediaMenuItemChange }}
          />
          {!sessionId && dshAgentPresetSettings.enabled && (
            <DshAgentPresetMenuItem
              value={dshAgentPreset}
              presets={dshAgentPresets}
              onSelect={handleSelectDshAgentPreset}
              disabled={disabled || voiceInputLocksEditing}
              menuItem={{
                open: foldedTool === PromptFoldedTool.AgentPreset,
                side: submenuSide,
                onOpenChange: handleAgentPresetMenuItemChange,
              }}
            />
          )}
          {worktreeMenuAvailable && worktreeControl && (
            <CoworkWorktreeMenuItem
              control={worktreeControl}
              disabled={disabled || voiceInputLocksEditing}
              menuItem={{
                open: foldedTool === PromptFoldedTool.Worktree,
                side: submenuSide,
                onOpenChange: handleWorktreeMenuItemChange,
              }}
            />
          )}
          <div className="mx-3 my-1 h-px bg-border" role="separator" />
          <button
            type="button"
            onClick={() => {
              if (goal?.objective) {
                handleOpenGoalEditModal(goal.objective);
              } else {
                void handleEnableGoalInput('start');
              }
            }}
            onMouseEnter={handleCloseSkillsPopover}
            onFocus={handleCloseSkillsPopover}
            disabled={disabled || voiceInputLocksEditing || !onGoalCommand}
            className={`flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              goalInputActive ? 'bg-surface-raised text-foreground' : 'text-foreground hover:bg-surface-raised'
            }`}
            role="menuitem"
          >
            <GoalIcon className="h-5 w-5 shrink-0 text-secondary" />
            <span className="shrink-0 text-foreground">{i18nService.t('coworkGoal')}</span>
            {goal?.objective && (
              <span className="min-w-0 flex-1 truncate text-secondary">
                {goal.objective}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={handleTogglePlanMode}
            onMouseEnter={handleCloseSkillsPopover}
            onFocus={handleCloseSkillsPopover}
            disabled={disabled || remoteManaged || (isStreaming && !isRealSession) || voiceInputLocksEditing}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
            role="menuitemcheckbox"
            aria-checked={isPlanMode}
          >
            <PlanModeIcon className="h-5 w-5 shrink-0 text-secondary" />
            <span className="min-w-0 flex-1 truncate">{i18nService.t('coworkPlanMode')}</span>
          </button>

          <SkillsPopover
            isOpen={showSkillsPopover}
            onClose={() => setShowSkillsPopover(false)}
            onSelectSkill={handleSelectSkill}
            onManageSkills={handleManageSkills}
            anchorRef={skillMenuItemRef as React.RefObject<HTMLElement>}
            asSubmenu
            side={submenuSide}
            autoFocusSearch={false}
            onMouseEnter={cancelCloseSkillsPopover}
            onMouseLeave={scheduleCloseSkillsPopover}
          />
        </div>
      )}
    </div>
  ) : null;

  const largeInputActions = !remoteManaged ? (
    <div className="flex items-center gap-0.5">
      {addMenuAction}
    </div>
  ) : null;

  const renderVoiceInputButton = (buttonClassName: string, iconClassName: string) => (
    <VoiceInputButton
      buttonClassName={buttonClassName}
      iconClassName={iconClassName}
      isLoggedIn={isLoggedIn}
      disabled={disabled}
      isQuotaExhausted={isAsrQuotaExhaustedToday}
      isRecording={isVoiceRecording}
      isRecognizing={isVoiceRecognizing}
      onClick={handleVoiceInputClick}
    />
  );
  const hasPromptText = Boolean(value.trim());
  const voiceRecordingUiState = getCoworkVoiceRecordingUiState({
    isLarge,
    isStreaming,
    isVoiceRecording,
  });

  const largeInputToolActions = (
    <div className={`flex shrink-0 items-center ${useLargeToolbarCompactLayout ? 'gap-0' : 'gap-0.5'}`}>
      {largeInputActions}
    </div>
  );
  const customMediaModelPill = !narrow && !remoteManaged && customMediaModelBadge ? (
    <div
      ref={mediaOverridePillRef}
      data-custom-media-pill="true"
      className={`inline-flex h-7 min-w-0 ${useLargeToolbarCompactLayout ? 'max-w-[116px]' : 'max-w-[168px]'} items-center overflow-hidden rounded-lg border border-border/80 bg-surface-raised/70 text-xs text-foreground transition-colors hover:bg-surface-raised`}
    >
      <button
        type="button"
        disabled={disabled || voiceInputLocksEditing}
        onClick={handleToggleMediaPickerFromPill}
        className="flex min-w-0 flex-1 items-center gap-1 py-1 pl-2 pr-1 text-left transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        title={`${i18nService.t('mediaCustomModelTooltipPrefix')}: ${customMediaModelBadge.names.join(' / ')}`}
        aria-label={`${i18nService.t('mediaCustomModelTooltipPrefix')}: ${customMediaModelBadge.names.join(' / ')}`}
      >
        <MagicIcon className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="min-w-0 truncate">
          {customMediaModelBadge.primaryName}
          {customMediaModelBadge.count > 1 ? ` +${customMediaModelBadge.count - 1}` : ''}
        </span>
      </button>
      <button
        type="button"
        disabled={disabled || voiceInputLocksEditing}
        onClick={(event) => {
          event.stopPropagation();
          void handleResetCustomMediaModels();
        }}
        className="flex h-full shrink-0 items-center justify-center rounded-r-lg px-1 text-secondary transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        title={i18nService.t('mediaCustomModelResetTooltip')}
        aria-label={i18nService.t('mediaCustomModelResetTooltip')}
      >
        <XMarkIcon className="h-3 w-3" />
      </button>
    </div>
  ) : null;
  const largeSendButtonSizeClass = useCompactSendButton ? 'h-7 w-7' : 'h-8 w-8';
  const largeSendIconSizeClass = useCompactSendButton ? 'h-4 w-4' : 'h-[18px] w-[18px]';
  const largeVoiceInputButton = !remoteManaged ? renderVoiceInputButton(
    `flex ${largeSendButtonSizeClass} shrink-0 items-center justify-center rounded-full`,
    largeSendIconSizeClass,
  ) : null;

  const taskStopButton = (
    <button
      type="button"
      onClick={handleStopClick}
      disabled={stopping}
      aria-busy={stopping}
      className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full transition-all hover:opacity-90 active:scale-95 focus:outline-none disabled:cursor-wait"
      aria-label={stopButtonLabel}
      title={!stopping && stopShortcut ? `${stopButtonLabel} (${stopShortcut})` : stopButtonLabel}
    >
      {stopping
        ? <span className="h-5 w-5 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />
        : <TaskPauseIcon className="h-[34px] w-[34px]" aria-hidden="true" />}
    </button>
  );

  const canUseSubmitButton = canSubmit
    && (!isStreaming || streamingSubmitCanRun);
  const largeSubmitButton = (
    <button
      type="button"
      data-onboarding-target={isLarge && useHomeContextLayout ? 'home-prompt-send' : undefined}
      onClick={() => handleSubmit('button')}
      disabled={!canUseSubmitButton}
      className={`flex ${largeSendButtonSizeClass} shrink-0 items-center justify-center rounded-full transition-all ${
        canUseSubmitButton
          ? 'bg-action text-action-foreground shadow-subtle hover:bg-action-hover active:scale-95'
          : 'cursor-not-allowed bg-neutral-300 text-white dark:bg-neutral-700 dark:text-neutral-500'
      }`}
      aria-label={i18nService.t('sendMessage')}
      title={sendButtonTitle}
    >
      <ArrowUpIcon className={largeSendIconSizeClass} />
    </button>
  );

  const largeSendButton = voiceRecordingUiState.showTaskStopButton
    ? taskStopButton
    : largeSubmitButton;

  const attachmentPreviewContent = hasAttachments ? (
    <div className="flex flex-wrap items-center gap-2">
      {attachments.map((attachment) => {
        if (attachment.imageEdit) return <ImageEditDraftCard key={attachment.path} request={attachment.imageEdit}
          onRemove={() => handleRemoveAttachment(attachment.path)} />;
        if (isPastedTextAttachment(attachment)) {
          return (
            <PastedTextAttachmentCard
              key={attachment.path}
              path={attachment.path}
              text={attachment.pastedText}
              onRemove={handleRemoveAttachment}
              onInsertAsText={handleInsertPastedTextAsText}
            />
          );
        }
        const ml = mediaLabels.find(m => m.attachment.path === attachment.path);
        return (
          <AttachmentCard
            key={attachment.path}
            attachment={attachment}
            onRemove={handleRemoveAttachment}
            label={ml?.label}
          />
        );
      })}
      {effectiveSelectedModel && !modelSupportsImage && attachments.some(a => a.isImage || isImagePath(a.path)) && (
        <span className="text-xs text-secondary">{i18nService.t('imageVisionHint')}</span>
      )}
    </div>
  ) : null;

  const largeAttachmentPreview = hasAttachments ? (
    <div className={`${isCompact ? 'max-h-[88px] px-3 pb-1 pt-2' : 'max-h-[156px] px-4 pb-1 pt-3'} overflow-y-auto`}>
      {attachmentPreviewContent}
    </div>
  ) : null;

  const selectedTextSnippetPreview = selectedTextSnippets.length > 0 ? (
    <div className={`${isCompact ? 'px-3 pt-2' : 'px-4 pt-3'}`}>
      <SelectedTextSnippetBadge
        snippets={selectedTextSnippets}
        onClear={() => dispatch(clearDraftSelectedTextSnippets(draftKey))}
        onRemove={(snippetId) => dispatch(removeDraftSelectedTextSnippet({ draftKey, snippetId }))}
      />
    </div>
  ) : null;

  const browserAnnotationPreview = browserAnnotationBatches.length > 0 ? (
    <div className={`${isCompact ? 'px-3 pt-2' : 'px-4 pt-3'}`}>
      <BrowserAnnotationAttachmentBadge
        draftKey={draftKey}
        batches={browserAnnotationBatches}
        onClear={() => {
          for (const batch of browserAnnotationBatches) {
            void window.electron?.artifact?.deleteBrowserAnnotationBatchAssets({
              draftKey,
              batchId: batch.id,
            });
          }
          dispatch(clearDraftBrowserAnnotationBatches(draftKey));
        }}
      />
    </div>
  ) : null;

  const handleEditQueuedSteer = (steer: CoworkPendingSteer, source: 'pending' | 'rejected') => {
    if (!sessionId) return;
    if (source === 'pending') {
      dispatch(removePendingSteer({ sessionId, steerId: steer.id }));
    } else {
      dispatch(removeRejectedSteer({ sessionId, steerId: steer.id }));
    }
    setValue(steer.text);
    dispatch(setDraftPrompt({ sessionId: draftKey, draft: steer.text }));
    dispatch(setDraftAttachments({ draftKey, attachments: steer.attachments ?? [] }));
    dispatch(setDraftSelectedTextSnippets({ draftKey, snippets: steer.selectedTextSnippets ?? [] }));
    dispatch(setDraftBrowserAnnotationBatches({ draftKey, batches: steer.browserAnnotations ?? [] }));
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const handleDeleteQueuedSteer = (steer: CoworkPendingSteer, source: 'pending' | 'rejected') => {
    if (!sessionId) return;
    if (source === 'pending') {
      dispatch(removePendingSteer({ sessionId, steerId: steer.id }));
    } else {
      dispatch(removeRejectedSteer({ sessionId, steerId: steer.id }));
    }
  };

  const queueSending = pendingSteers.some(item => item.delivery === CoworkSteerDelivery.Sending);
  const steerPreviewItems = useMemo(() => [
    ...pendingSteers.filter(steer => steer.delivery !== CoworkSteerDelivery.Waiting)
      .map(steer => ({ steer, source: 'pending' as const })),
    ...rejectedSteers.map(steer => ({ steer, source: 'rejected' as const })),
  ], [pendingSteers, rejectedSteers]);
  const runningTurn = useMemo(() => (
    isStreaming && steerPreviewItems.length && currentSession && currentSession.id === sessionId
      ? activeTurnMessage(currentSession) : undefined
  ), [isStreaming, steerPreviewItems.length, currentSession, sessionId]);
  // Text steers never stop the turn, so don't scan the transcript for media on every chunk.
  const mediaPending = useMemo(() => Boolean(runningTurn && currentSession
    && steerPreviewItems.some(({ steer }) => getNextTurnReason(steer, runningTurn))
    && hasUnsettledMedia(currentSession.messages)), [runningTurn, currentSession, steerPreviewItems]);
  const handleSteerQueuedInput = (steer: CoworkPendingSteer, interruptTurnId?: string) => {
    if (!sessionId || remoteManaged || disabled || submitDisabled || queueSending || modelChangePending) return;
    if (isStreaming && !canSteer) return;
    if (steer.status === CoworkSteerStatus.Rejected && pendingSteers.length >= COWORK_STEER_QUEUE_LIMIT) {
      showToast(i18nService.t('coworkSteerQueueFull'));
      return;
    }
    logCoworkSteer('debug', `queued input clicked; session=${sessionId}; id=${steer.id}; `
      + `streaming=${isStreaming}; interruptTurn=${interruptTurnId ?? ''}.`);
    void coworkService.submitQueuedFollowUp(sessionId, steer.id, interruptTurnId).then(sent => {
      const { currentSession, pendingSteers: queue, stopRequests } = store.getState().cowork;
      if (!sent && currentSession?.id === sessionId && currentSession.status === CoworkSessionStatusValue.Running
        && queue[sessionId]?.some(item => item.id === steer.id && !item.delivery)) {
        showToast(i18nService.t(stopRequests[sessionId] ? 'coworkStopQueueHeld' : 'coworkSteerBusy'));
      }
    }).catch(error => {
      logCoworkSteer('error', `queued input failed; session=${sessionId}; id=${steer.id}.`, error);
      if (store.getState().cowork.currentSession?.id === sessionId) showToast(i18nService.t('coworkSteerRejected'));
    });
  };

  const shouldUseExternalSteerPreview = steerPreviewPortalTarget !== undefined;
  const renderSteerQueueItem = (
    steer: CoworkPendingSteer,
    source: 'pending' | 'rejected',
    options: { external?: boolean; separated?: boolean } = {},
  ) => {
    const isRejected = source === 'rejected';
    const sending = steer.delivery === CoworkSteerDelivery.Sending;
    const nextTurnReason = isStreaming ? getNextTurnReason(steer, runningTurn) : undefined;
    const interruptBlocked = !!nextTurnReason && (mediaPending || !runningTurn || !isRealSession);
    const showSteerHint = !!nextTurnReason && !stopPhase && !sending;
    const actionLabel = i18nService.t(isRejected ? 'retry' : isStreaming ? 'coworkSteer' : 'coworkSteerSendNow');
    const tooltip = i18nService.t(stopPhase ? 'coworkStopQueueHeld' : !isStreaming ? 'coworkSteerSendNow'
      : nextTurnReason && mediaPending ? 'coworkSteerMediaPending'
      : interruptBlocked || !canSteer ? 'coworkSteerBusy' : nextTurnReason ?? 'coworkSteerTooltip');
    const statusLabel = i18nService.t(isRejected ? 'coworkSteerRejected' : sending ? 'coworkDeliverySending'
      : stopPhase ? 'coworkStopHeld' : 'coworkSteerQueued');
    const displayText = steer.text
      || steer.attachments?.map(attachment => attachment.imageEdit ? imageEditUserPrompt(attachment.imageEdit) : attachment.name).join(', ')
      || steer.browserAnnotations?.[0]?.pageTitle || i18nService.t('browserAnnotationsTitle');
    const title = `${statusLabel}: ${isRejected && steer.error ? steer.error : displayText}`;
    const shapeClass = options.external
      ? ''
      : 'rounded-lg';
    const surfaceClass = options.external ? 'bg-transparent' : 'border border-border bg-surface-raised/70';
    const dividerClass = options.separated ? 'border-t border-border' : '';
    return (
      <div
        key={steer.id}
        role="status"
        title={title}
        aria-label={title}
        className={`flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-xs ${shapeClass} ${surfaceClass} ${dividerClass} ${
          isRejected ? 'text-warning' : 'text-secondary'
        }`}
      >
        {isRejected
          ? <ExclamationTriangleIcon className="h-4 w-4 shrink-0 text-warning" />
          : <SteerQueueStatusIcon className="h-4 w-4 shrink-0" />}
        <span className={`shrink-0 font-medium ${isRejected ? 'text-warning' : 'text-foreground'}`}>
          {statusLabel}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block truncate ${showSteerHint && !isRejected ? 'text-foreground' : ''}`}>{displayText}</span>
          {showSteerHint && (
            <span className="mt-0.5 flex items-start gap-1 text-[length:max(11px,calc(var(--lobster-text-xs)-2px))] leading-4 text-secondary">
              <InformationCircleIcon aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />
              <span className="min-w-0 break-words">{tooltip}</span>
            </span>
          )}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => handleSteerQueuedInput(steer, nextTurnReason ? runningTurn?.id : undefined)}
            disabled={!!stopPhase || remoteManaged || disabled || submitDisabled || queueSending || modelChangePending || interruptBlocked || (isStreaming && !canSteer)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-secondary transition-colors hover:bg-surface hover:text-primary disabled:cursor-not-allowed disabled:opacity-40"
            title={tooltip}
            aria-label={actionLabel}
          >
            <SteerQueueIcon className="h-3.5 w-3.5" />
            <span>{actionLabel}</span>
          </button>
          <button
            type="button"
            disabled={sending}
            onClick={() => handleEditQueuedSteer(steer, source)}
            className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground"
            title={i18nService.t('edit')}
            aria-label={i18nService.t('edit')}
          >
            <EditIcon className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={sending}
            onClick={() => handleDeleteQueuedSteer(steer, source)}
            className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground"
            title={i18nService.t('delete')}
            aria-label={i18nService.t('delete')}
          >
            <TrashIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const externalSteerPreviewClass = `${isCompact ? 'mx-3' : 'mx-5'} max-h-[156px] overflow-y-auto rounded-t-2xl rounded-b-none border border-b-0 border-border bg-surface-raised/60`;
  const steerPreviewNode = steerPreviewItems.length > 0 ? (
    <div className={shouldUseExternalSteerPreview ? externalSteerPreviewClass : `${isCompact ? 'px-3 pt-2' : 'px-4 pt-3'}`}>
      <div className={shouldUseExternalSteerPreview ? '' : 'space-y-1.5'}>
        {steerPreviewItems.map(({ steer, source }, index) => renderSteerQueueItem(steer, source, {
          external: shouldUseExternalSteerPreview,
          separated: shouldUseExternalSteerPreview && index > 0,
        }))}
      </div>
    </div>
  ) : null;
  const steerPreview = steerPreviewNode
    ? steerPreviewPortalTarget
      ? createPortal(steerPreviewNode, steerPreviewPortalTarget)
      : shouldUseExternalSteerPreview ? null : steerPreviewNode
    : null;

  const goalActionsDisabled = disabled || voiceInputLocksEditing || !onGoalCommand;
  const shouldUseExternalGoalStatusBar = goalStatusBarPortalTarget !== undefined;
  const sessionGoalStatusBarNode = goal && !goalInputActive ? (() => {
    const summary = getGoalSummary(goal);
    const detail = goal.lastStatusNote
      ? `${summary}: ${goal.objective} - ${goal.lastStatusNote}`
      : `${summary}: ${goal.objective}`;
    const armedActive = isGoalArmedActive(goal);
    const canTogglePause = goal.status !== CoworkGoalStatus.Complete;
    const pauseAction = armedActive ? CoworkGoalActionKind.Pause : CoworkGoalActionKind.Resume;
    const pauseCommand = armedActive ? '/goal pause' : '/goal resume';
    const pauseLabel = armedActive
      ? i18nService.t('coworkGoalPause')
      : i18nService.t('coworkGoalResume');
    return (
      <div className={shouldUseExternalGoalStatusBar ? '' : `${isCompact ? 'px-3 pt-2' : 'px-4 pt-3'}`}>
        <div
          role="status"
          title={detail}
          aria-label={detail}
          className={`flex min-w-0 items-center gap-2 border border-border bg-surface-raised/60 px-2.5 py-1.5 text-xs text-secondary ${
            shouldUseExternalGoalStatusBar
              ? `${isCompact ? 'mx-3' : 'mx-5'} ${goalStatusBarAttached ? 'rounded-t-2xl rounded-b-none border-b-0' : 'rounded-xl'}`
              : 'rounded-xl shadow-subtle'
          }`}
        >
          <GoalIcon className={`h-4 w-4 shrink-0 ${
            armedActive
              ? 'text-primary'
              : goal.status === CoworkGoalStatus.Complete
                ? 'text-green-600 dark:text-green-400'
                : 'text-warning'
          }`} />
          <span className="shrink-0 font-semibold text-foreground">{summary}</span>
          <span className="min-w-0 flex-1 truncate">{goal.objective}</span>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => handleOpenGoalEditModal(goal.objective)}
              disabled={goalActionsDisabled}
              className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              title={i18nService.t('coworkGoalEdit')}
              aria-label={i18nService.t('coworkGoalEdit')}
            >
              <EditIcon className="h-3.5 w-3.5" />
            </button>
            {canTogglePause && (
              <button
                type="button"
                onClick={() => handleGoalActionClick(pauseAction, pauseCommand)}
                disabled={goalActionsDisabled}
                className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                title={pauseLabel}
                aria-label={pauseLabel}
              >
                {armedActive
                  ? <PauseCircleIcon className="h-3.5 w-3.5" />
                  : <PlayCircleIcon className="h-3.5 w-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleGoalActionClick(CoworkGoalActionKind.Clear, '/goal clear')}
              disabled={goalActionsDisabled}
              className="rounded-md p-1 text-secondary transition-colors hover:bg-surface hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              title={i18nService.t('coworkGoalClear')}
              aria-label={i18nService.t('coworkGoalClear')}
            >
              <TrashIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  })() : null;
  const sessionGoalStatusBar = sessionGoalStatusBarNode
    ? goalStatusBarPortalTarget
      ? createPortal(sessionGoalStatusBarNode, goalStatusBarPortalTarget)
      : shouldUseExternalGoalStatusBar ? null : sessionGoalStatusBarNode
    : null;

  // Modes lead because they change what the whole input means; skills and kits
  // follow in selection order, so Backspace at the start removes the newest.
  const inlineContextChipItems: InlineContextChipItem[] = [];
  if (steerInputActive) {
    inlineContextChipItems.push({
      id: 'mode:steer',
      label: i18nService.t('coworkSteer'),
      icon: ArrowTurnDownRightIcon,
      removeLabel: i18nService.t('coworkSteerExit'),
      tone: ContextChipTone.Mode,
      onRemove: handleToggleSteerInput,
    });
  }
  if (goalInputActive) {
    inlineContextChipItems.push({
      id: 'mode:goal',
      label: i18nService.t('coworkGoal'),
      icon: GoalIcon,
      removeLabel: i18nService.t('coworkGoalClearInputMode'),
      tone: ContextChipTone.Mode,
      onRemove: () => resetGoalInput(true),
    });
  }
  if (showPlanChip) {
    const planLabelKey = sessionPlanState?.pending
      ? (sessionPlanState.active ? 'coworkPlanModePendingExit' : 'coworkPlanModePendingEnter')
      : 'coworkPlanMode';
    inlineContextChipItems.push({
      id: 'mode:plan',
      label: i18nService.t(planLabelKey),
      icon: PlanModeIcon,
      removeLabel: i18nService.t('coworkClearPlanMode'),
      tone: ContextChipTone.Mode,
      onRemove: () => handleDisablePlanMode(),
    });
  }
  activeSkillIds.forEach((skillId) => {
    if (skillId === exampleConnectorId) return;
    const skill = skills.find(item => item.id === skillId);
    if (!skill) return;
    const connector = getImConnectorChatChip(skillId, i18nService.getLanguage());
    inlineContextChipItems.push({
      id: `skill:${skill.id}`,
      label: connector?.name ?? skill.name,
      icon: SkillIcon,
      iconUrl: connector?.iconUrl,
      title: connector && i18nService.t('contextChipSelectedConnector'),
      removeLabel: i18nService.t(connector ? 'contextChipRemoveConnector' : 'clearSkill'),
      tone: ContextChipTone.Reference,
      onRemove: () => dispatch(toggleActiveSkill(skill.id)),
    });
  });
  activeKitIds.forEach((kitId) => {
    const kit = marketplaceKits.find(item => item.id === kitId);
    if (!kit) return;
    inlineContextChipItems.push({
      id: `kit:${kit.id}`,
      label: resolveLocalizedText(kit.name),
      icon: SidebarKitsIcon,
      removeLabel: i18nService.t('clearKit'),
      tone: ContextChipTone.Reference,
      onRemove: () => dispatch(toggleActiveKit(kit.id)),
    });
  });
  const inlineContextChips = useInlineContextChips({
    textareaRef,
    items: inlineContextChipItems,
    enabled: isLarge,
  });
  const inlineContextChipTextOffsetTop = inlineContextChips.textStyle?.paddingTop;
  // Chip rows change the textarea's padding, which the value-driven resize misses.
  useLayoutEffect(() => {
    resizeTextarea();
  }, [inlineContextChipTextOffsetTop, resizeTextarea]);

  const compactAttachmentPreview = hasAttachments ? (
    <div className="mb-2 max-h-[164px] overflow-y-auto rounded-xl bg-black/[0.035] p-2 dark:bg-white/[0.055]">
      {attachmentPreviewContent}
    </div>
  ) : null;

  const textareaPlaceholder = steerInputActive
    ? i18nService.t('coworkSteerPlaceholder')
    : goalInputActive
      ? i18nService.t('coworkGoalInputPlaceholder')
      : placeholder;

  const renderMentionTextarea = ({
    rows,
    placeholder: textareaPlaceholderText,
    style: baseStyle,
    wrapperClassName = 'relative w-full',
  }: {
    rows: number;
    placeholder: string;
        style?: React.CSSProperties;
        wrapperClassName?: string;
      }) => {
    const style = { ...baseStyle, ...inlineContextChips.textStyle };
    return (
        <div className={wrapperClassName}>
      {activeTextareaValue && hasMediaMentionHighlight && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
        >
          <div
            className={`${textareaClass} whitespace-pre-wrap break-words text-transparent`}
            style={{
              ...style,
              transform: `translateY(-${textareaScrollTop}px)`,
            }}
          >
            {mediaMentionSegments.map((segment, idx) => (
              segment.kind === MediaMentionSegmentKind.Mention ? (
                <span
                  key={`${segment.kind}-${idx}`}
                  className="rounded bg-primary/15 text-transparent"
                >
                  {segment.text}
                </span>
              ) : (
                <React.Fragment key={`${segment.kind}-${idx}`}>
                  {segment.text}
                </React.Fragment>
              )
            ))}
            <span>{'\u200b'}</span>
          </div>
        </div>
      )}
      <InlineContextChipLayer chips={inlineContextChips} scrollTop={textareaScrollTop} />
        <textarea
          ref={textareaRef}
          data-onboarding-target={isLarge && useHomeContextLayout ? 'home-prompt-textarea' : undefined}
          value={activeTextareaValue}
        onChange={handleTextareaChange}
        onFocus={handleTextareaFocus}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onScroll={handleTextareaScroll}
        placeholder={voiceRecordingUiState.shouldHideInputPlaceholder ? '' : textareaPlaceholderText}
        disabled={disabled || voiceInputLocksEditing}
        rows={rows}
        className={`${textareaClass} relative z-10`}
        style={{
          ...style,
          caretColor: 'var(--lobster-text-primary)',
          }}
        />
      </div>
    );
  };

  const readOnlyContextRow = isLarge && showReadOnlyContext && !useHomeContextLayout
    ? (readOnlyContextFooter ?? (readOnlyContextTrailingText ? (
      <div
        data-session-footer-row="true"
        className="mt-1.5 flex min-h-[22px] items-center justify-center px-4"
      >
        <span className="pointer-events-none select-none truncate text-center text-[length:var(--lobster-text-sidebarMeta)] leading-5 text-secondary/85">
          {readOnlyContextTrailingText}
        </span>
      </div>
    ) : null))
    : null;

  const homeContextSelectors = useHomeContextLayout ? (
    <div
      data-prompt-context-tray
      className={narrow
        ? 'flex min-w-0 items-center gap-0.5'
        : 'flex h-[40px] items-center gap-1 px-3'}
    >
      {showFolderSelector && !narrow && (
        <div className="relative min-w-0 shrink">
          <button
            ref={folderButtonRef as React.RefObject<HTMLButtonElement>}
            type="button"
            onClick={() => {
              reportPromptControl(showFolderMenu ? 'working_directory_selector_close' : 'working_directory_selector_open', {
                source: 'home_context',
              });
              setShowFolderMenu(!showFolderMenu);
            }}
            className={`flex h-7 max-w-[260px] items-center gap-1.5 rounded-lg px-2 text-[13px] transition-colors ${
              showFolderRequiredWarning
                ? 'ring-1 ring-warning text-warning animate-shake'
                : `text-secondary hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.08] ${
                  showFolderMenu ? 'bg-black/[0.05] text-foreground dark:bg-white/[0.08]' : ''
                }`
            }`}
            aria-label={`${i18nService.t('coworkWorkingDirectory')}: ${truncatePath(workingDirectory)}`}
            aria-expanded={showFolderMenu}
            title={workingDirectory || i18nService.t('noFolderSelected')}
          >
            <WorkingDirectoryIcon className="h-4 w-4 shrink-0" />
            <span className="min-w-0 truncate">
              {truncatePath(workingDirectory, ContextLabelMaxLength.Folder)}
            </span>
            <ChevronDownIcon className="h-3.5 w-3.5 shrink-0" />
          </button>
          <FolderSelectorPopover
            isOpen={showFolderMenu}
            onClose={() => setShowFolderMenu(false)}
            onSelectFolder={handleFolderSelect}
            anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
            portal
            placement="top"
          />
          {showFolderRequiredWarning && (
            <div className="absolute bottom-full left-0 z-20 mb-1.5 whitespace-nowrap rounded-md bg-surface-raised px-2 py-1 text-xs text-warning shadow-subtle animate-fade-in-up">
              {i18nService.t('coworkSelectFolderFirst')}
            </div>
          )}
        </div>
      )}
      {!narrow && worktreeChip}
      <div className="relative min-w-0 shrink">
        <Tooltip
          content={`${i18nService.t('coworkCurrentAgent')}: ${currentAgentName}`}
          position={TooltipPosition.Top}
          align={TooltipAlign.Start}
          delay={300}
          multiline
          disabled={!narrow || showAgentMenu}
          className="min-w-0"
        >
          <button
            ref={agentButtonRef}
            type="button"
            onClick={() => {
              reportPromptControl(showAgentMenu ? 'agent_selector_close' : 'agent_selector_open', {
                agentCount: agentOptions.length,
              });
              setShowAgentMenu(!showAgentMenu);
            }}
            className={`flex min-w-0 items-center gap-1.5 rounded-lg ${narrow ? 'h-8 max-w-28 px-1.5 hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30' : 'h-7 max-w-[220px] px-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'} text-[13px] text-secondary transition-colors hover:text-foreground ${
              showAgentMenu ? (narrow ? 'bg-surface-raised text-foreground' : 'bg-black/[0.05] text-foreground dark:bg-white/[0.08]') : ''
            }`}
            aria-label={`${i18nService.t('coworkSelectAgent')}: ${currentAgentName}`}
            aria-expanded={showAgentMenu}
            title={narrow ? undefined : `${i18nService.t('coworkCurrentAgent')}: ${currentAgentName}`}
          >
            <AgentContextAvatar agent={currentAgentForDisplay} className={narrow ? 'h-3.5 w-3.5' : undefined} />
            <span className="min-w-0 truncate">{homeContextAgentName}</span>
            <ChevronDownIcon className={`${narrow ? 'h-3 w-3' : 'h-3.5 w-3.5'} shrink-0`} />
          </button>
        </Tooltip>
        <AgentPickerPopover
          isOpen={showAgentMenu}
          anchorRef={agentButtonRef as React.RefObject<HTMLElement>}
          agents={agentOptions}
          currentAgentId={currentAgentId}
          narrow={narrow}
          preferredPlacement="top"
          showExplorePlaza={!sessionId}
          onSelect={(agentId) => {
            handleSelectAgent(agentId);
            requestAnimationFrame(() => textareaRef.current?.focus());
          }}
          onExplore={() => {
            dispatch(setDraftPrompt({ sessionId: draftKey, draft: value }));
          }}
          onClose={() => setShowAgentMenu(false)}
        />
      </div>
    </div>
  ) : null;

  const voiceQuotaLimitSeconds = asrQuota.limitSecondsToday
    ?? (isAsrSubscribed ? DEFAULT_SUBSCRIBED_ASR_LIMIT_SECONDS : DEFAULT_FREE_ASR_LIMIT_SECONDS);
  const voiceQuotaLimitText = formatVoiceInputQuotaLimit(voiceQuotaLimitSeconds);
  const voiceSubscribedQuotaLimitText = formatVoiceInputQuotaLimit(DEFAULT_SUBSCRIBED_ASR_LIMIT_SECONDS);
  const voiceQuotaDescription = i18nService
    .t(isAsrSubscribed ? 'voiceInputQuotaExhaustedSubscribedDesc' : 'voiceInputQuotaExhaustedFreeDesc')
    .replace('{limit}', voiceQuotaLimitText)
    .replace('{subscriptionLimit}', voiceSubscribedQuotaLimitText);
  const handleVoiceQuotaPrimary = async () => {
    if (isAsrSubscribed) {
      setShowVoiceQuotaPrompt(false);
      return;
    }
    setShowVoiceQuotaPrompt(false);
    await window.electron.shell.openExternal(getPortalPricingUrl());
  };
  const normalizedGoalEditDraft = goalEditDraft.trim();
  const parsedGoalEditMaxRounds = goalEditMaxRoundsDraft.trim() ? Number(goalEditMaxRoundsDraft.trim()) : undefined;
  const hasValidGoalEditMaxRounds = parsedGoalEditMaxRounds === undefined
    || (Number.isSafeInteger(parsedGoalEditMaxRounds) && parsedGoalEditMaxRounds >= 1);
  const canSaveGoalEdit = Boolean(
    goal
    && normalizedGoalEditDraft
    && hasValidGoalEditMaxRounds
    && (
      normalizedGoalEditDraft !== goal.objective.trim()
      || (parsedGoalEditMaxRounds !== undefined && parsedGoalEditMaxRounds !== goal.maxGoalRounds)
    )
    && !goalEditSaving
  );

  return (
    <div ref={promptRootRef} data-skin-prompt-input="true" data-model-access-anchor={narrow || undefined} className="relative">
      <CoworkPageFileDropOverlay visible={isPageDraggingFiles} />
      {goalEditModalOpen && (
        <Modal
          onClose={handleCloseGoalEditModal}
          overlayClassName="fixed inset-0 z-[10050] flex items-center justify-center modal-backdrop px-4"
          className="w-full max-w-xl rounded-2xl border border-border bg-surface p-6 shadow-modal"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="cowork-goal-edit-title"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                handleCloseGoalEditModal();
              }
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void handleSubmitGoalEditModal();
              }
            }}
          >
            <div className="mb-5 flex items-start justify-between gap-4">
              <div className="flex flex-col gap-4">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-raised text-secondary">
                  <GoalIcon className="h-5 w-5" />
                </div>
                <h2 id="cowork-goal-edit-title" className="text-xl font-semibold text-foreground">
                  {i18nService.t('coworkGoalEdit')}
                </h2>
              </div>
              <button
                type="button"
                onClick={handleCloseGoalEditModal}
                disabled={goalEditSaving}
                className="rounded-lg p-1.5 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                aria-label={i18nService.t('cancel')}
                title={i18nService.t('cancel')}
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
            <textarea
              ref={goalEditTextareaRef}
              value={goalEditDraft}
              onChange={(event) => setGoalEditDraft(event.target.value)}
              disabled={goalEditSaving}
              placeholder={i18nService.t('coworkGoalInputPlaceholder')}
              className="min-h-[220px] w-full resize-none rounded-xl border border-border bg-background px-4 py-3 text-sm leading-6 text-foreground outline-none transition-colors placeholder:text-muted focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-70"
            />
            {typeof goal?.maxGoalRounds === 'number' && (
              <label className="mt-3 flex items-center justify-between gap-3 text-xs text-secondary">
                <span>{i18nService.t('coworkGoalMaxRoundsLabel')}</span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={goalEditMaxRoundsDraft}
                  onChange={(event) => setGoalEditMaxRoundsDraft(event.target.value)}
                  disabled={goalEditSaving}
                  className="w-28 rounded-lg border border-border bg-background px-2.5 py-1.5 text-right text-sm tabular-nums text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                />
              </label>
            )}
            <div className="mt-4 flex justify-end gap-3">
              <button
                type="button"
                onClick={handleCloseGoalEditModal}
                disabled={goalEditSaving}
                className="rounded-xl bg-surface-raised px-5 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                {i18nService.t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleSubmitGoalEditModal()}
                disabled={!canSaveGoalEdit}
                className="rounded-xl bg-action px-5 py-2 text-sm font-medium text-action-foreground transition-colors hover:bg-action-hover disabled:cursor-not-allowed disabled:bg-surface-hover disabled:text-muted disabled:opacity-100"
              >
                {i18nService.t('save')}
              </button>
            </div>
          </div>
        </Modal>
      )}
      {!isLarge && compactAttachmentPreview}
      {!isLarge && selectedTextSnippetPreview}
      {!isLarge && browserAnnotationPreview}
      {isRealSession && sessionId && !remoteManaged && <RecoveredSteers key={`recovered-steers:${authAccountGeneration}:${sessionId}`}
        sessionId={sessionId} disabled={disabled || sessionModelBusy || submitDisabled || modelChangePending} />}
      {!isLarge && steerPreview}
      {sessionId && currentSession?.id === sessionId && <DesktopStopStatus
        key={`desktop-stop:${authAccountGeneration}:${sessionId}`} session={currentSession} input={textareaRef}
        hasQueue={steerPreviewItems.length > 0} sendingQueuedInput={queueSending} />}
      {attachmentPermissionError && (
        <AttachmentPermissionBanner
          error={attachmentPermissionError}
          onOpenSettings={handleOpenAttachmentPermissionSettings}
          onPickViaDialog={() => { void handlePickAccessibleAttachment(); }}
          onDismiss={() => setAttachmentPermissionError(null)}
        />
      )}
      <div
        className={enhancedContainerClass}
        {...(!enablePageFileDrop
          ? {
              onDragEnter: handleDragEnter,
              onDragOver: handleDragOver,
              onDragLeave: handleDragLeave,
              onDrop: handleDrop,
            }
          : {})}
      >
        {!enablePageFileDrop && isDraggingFiles && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[inherit] bg-primary/10 text-xs font-medium text-primary">
            {i18nService.t('coworkDropFileHint')}
          </div>
        )}
        {showNewUserWelcomeLockOverlay && (
          <div className="absolute inset-0 z-40 flex items-center justify-center rounded-[inherit] bg-white/75 backdrop-blur-[1.5px] dark:bg-black/45">
            <button
              type="button"
              onClick={() => { void handleChatLoginExperienceStart('new_user_welcome_task'); }}
              disabled={chatLoginExperiencePending}
              className="sidebar-login-rainbow chat-login-experience-action relative inline-flex h-9 w-[8.5rem] items-center justify-center whitespace-nowrap rounded-lg px-5 text-base font-medium leading-none transition-[filter,transform] disabled:cursor-wait disabled:opacity-75"
              aria-label={i18nService.t('newUserWelcomeInputLockedLabel')}
            >
              <span className="relative">
                {i18nService.t('newUserOnboardingStartExperience')}
              </span>
            </button>
          </div>
        )}
        {isLarge ? (
          useHomeContextLayout ? (
            <>
              {!narrow && homeContextSelectors}
              <div
                data-onboarding-target="home-prompt"
                className={narrow
                  ? 'relative z-10 rounded-t-2xl'
                  : 'relative z-10 -mx-px -mb-px rounded-[23px] border border-border bg-surface'}
              >
              {topSlot && <div className={isCompact ? 'px-3 pt-2' : 'px-4 pt-2.5'}>{topSlot}</div>}
              {largeAttachmentPreview}
              {selectedTextSnippetPreview}
              {browserAnnotationPreview}
              {steerPreview}
              {sessionGoalStatusBar}
              {renderMentionTextarea({
                rows: narrow ? 1 : 2,
                placeholder: textareaPlaceholder,
                style: { minHeight: `${minHeight}px` },
                wrapperClassName: narrow ? 'relative w-full overflow-hidden rounded-t-2xl' : undefined,
              })}
              {mentionPickerOpen && (
                <MediaMentionPicker
                  items={mediaLabels}
                  collaborators={availableCollaborators}
                  filter={mentionFilter}
                  position={mentionPickerPosition}
                  onSelect={handleMentionSelect}
                  onSelectCollaborator={handleCollaboratorMentionSelect}
                  onDismiss={() => setMentionPickerOpen(false)}
                />
              )}
              <div ref={largeToolbarRef} className={`relative flex items-center justify-between ${largeToolbarGapClass} ${narrow ? 'px-3' : 'px-4'} pb-2 pt-1`}>
                {voiceRecordingUiState.showFooterRecordingStatus && (
                  <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 flex -translate-y-1/2 justify-center">
                    <VoiceInputRecordingStatus
                      elapsedSeconds={recordingElapsedSeconds}
                      showHint={!hasPromptText}
                    />
                  </div>
                )}
                <div className={`flex min-w-0 items-center ${largeToolbarControlGapClass}`}>
                  {voiceRecordingUiState.showLargeInputControls && largeInputToolActions}
                  {voiceRecordingUiState.showLargeInputControls && (
                    <PermissionModeSelector
                      sessionId={sessionId}
                      compact={narrow || isLargeToolbarCompact}
                      disabled={(permissionDisabled ?? (disabled && !remoteManaged)) || voiceInputLocksEditing}
                    />
                  )}
                  {voiceRecordingUiState.showLargeInputControls && (
                    <div ref={agentPresetPillRef} className="contents">
                      <DshAgentPresetPill
                        mode={sessionId ? 'locked' : 'active-pill'}
                        value={sessionId ? currentSession?.dshAgentPreset : dshAgentPreset}
                        presets={dshAgentPresets}
                        enabled={dshAgentPresetSettings.enabled}
                        compact={narrow || isLargeToolbarCompact}
                        disabled={(disabled && !remoteManaged) || voiceInputLocksEditing}
                        onOpenPicker={sessionId ? undefined : handleToggleAgentPresetFromPill}
                        onReset={sessionId ? undefined : handleResetDshAgentPreset}
                      />
                    </div>
                  )}
                  {voiceRecordingUiState.showLargeInputControls && customMediaModelPill}
                  {narrow && voiceRecordingUiState.showLargeInputControls && homeContextSelectors}
                  {narrow && voiceRecordingUiState.showLargeModelSelector && largeModelSelector}
                </div>
                <div className={`flex ${narrow ? 'shrink-0' : 'min-w-0'} items-center ${largeToolbarControlGapClass}`}>
                  {contextUsageControl && <div className="shrink-0">{contextUsageControl}</div>}
                  {!narrow && voiceRecordingUiState.showLargeModelSelector && largeModelSelector}
                  {largeVoiceInputButton}
                  {largeSendButton}
                </div>
              </div>
            </div>
            </>
          ) : (
            <>
              {topSlot && <div className={isCompact ? 'px-3 pt-2' : 'px-4 pt-2.5'}>{topSlot}</div>}
              {largeAttachmentPreview}
              {selectedTextSnippetPreview}
              {browserAnnotationPreview}
              {steerPreview}
              {sessionGoalStatusBar}
              {renderMentionTextarea({
                rows: 1,
                placeholder: textareaPlaceholder,
                style: { minHeight: `${minHeight}px` },
              })}
              {mentionPickerOpen && (
                <MediaMentionPicker
                  items={mediaLabels}
                  collaborators={availableCollaborators}
                  filter={mentionFilter}
                  position={mentionPickerPosition}
                  onSelect={handleMentionSelect}
                  onSelectCollaborator={handleCollaboratorMentionSelect}
                  onDismiss={() => setMentionPickerOpen(false)}
                />
              )}
              <div ref={largeToolbarRef} className={`relative flex items-center justify-between ${largeToolbarGapClass} px-4 ${isCompact ? 'pb-1.5 pt-0.5' : 'pb-2 pt-1.5'}`}>
                {voiceRecordingUiState.showFooterRecordingStatus && (
                  <div className="pointer-events-none absolute inset-x-0 top-1/2 z-20 flex -translate-y-1/2 justify-center">
                    <VoiceInputRecordingStatus
                      elapsedSeconds={recordingElapsedSeconds}
                      showHint={!hasPromptText}
                    />
                  </div>
                )}
                <div className={`relative flex min-w-0 items-center ${largeToolbarControlGapClass}`}>
                  {voiceRecordingUiState.showLargeInputControls && showFolderSelector && (
                    <>
                      <div className="flex min-w-0 items-center">
                        <button
                          ref={folderButtonRef as React.RefObject<HTMLButtonElement>}
                          type="button"
                          onClick={() => setShowFolderMenu(!showFolderMenu)}
                          className={`flex min-w-0 items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 rounded-lg text-sm transition-colors ${
                            showFolderRequiredWarning
                              ? 'ring-1 ring-warning text-warning animate-shake'
                              : 'text-secondary hover:bg-surface-raised hover:text-foreground'
                          }`}
                        >
                          <WorkingDirectoryIcon className="h-4 w-4 flex-shrink-0" />
                          <span className="max-w-[150px] truncate text-xs">
                            {truncatePath(workingDirectory)}
                          </span>
                          {workingDirectory && (
                            <span
                              role="button"
                              tabIndex={-1}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleFolderSelect('');
                              }}
                              className="flex-shrink-0 ml-0.5 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
                            >
                              <XMarkIcon className="h-3 w-3" />
                            </span>
                          )}
                        </button>
                      </div>
                      <FolderSelectorPopover
                        isOpen={showFolderMenu}
                        onClose={() => setShowFolderMenu(false)}
                        onSelectFolder={handleFolderSelect}
                        anchorRef={folderButtonRef as React.RefObject<HTMLElement>}
                      />
                      {showFolderRequiredWarning && (
                        <div className="absolute left-0 top-full mt-1 px-2 py-1 rounded-md bg-surface-raised text-warning text-xs whitespace-nowrap animate-fade-in-up shadow-subtle z-10">
                          {i18nService.t('coworkSelectFolderFirst')}
                        </div>
                      )}
                    </>
                  )}
                  {voiceRecordingUiState.showLargeInputControls && worktreeChip}
                  {voiceRecordingUiState.showLargeInputControls && largeInputToolActions}
                  {voiceRecordingUiState.showLargeInputControls && (
                    <PermissionModeSelector
                      sessionId={sessionId}
                      compact={isCompact || isLargeToolbarCompact}
                      disabled={(permissionDisabled ?? (disabled && !remoteManaged)) || voiceInputLocksEditing}
                    />
                  )}
                  {voiceRecordingUiState.showLargeInputControls && (
                    <div ref={agentPresetPillRef} className="contents">
                      <DshAgentPresetPill
                        mode={sessionId ? 'locked' : 'active-pill'}
                        value={sessionId ? currentSession?.dshAgentPreset : dshAgentPreset}
                        presets={dshAgentPresets}
                        enabled={dshAgentPresetSettings.enabled}
                        compact={isCompact || isLargeToolbarCompact}
                        disabled={(disabled && !remoteManaged) || voiceInputLocksEditing}
                        onOpenPicker={sessionId ? undefined : handleToggleAgentPresetFromPill}
                        onReset={sessionId ? undefined : handleResetDshAgentPreset}
                      />
                    </div>
                  )}
                  {voiceRecordingUiState.showLargeInputControls && customMediaModelPill}
                </div>
                <div className={`flex min-w-0 items-center ${largeToolbarControlGapClass}`}>
                  {voiceRecordingUiState.showLargeModelSelector && contextUsageControl && (
                    <div className="shrink-0">{contextUsageControl}</div>
                  )}
                  {voiceRecordingUiState.showLargeModelSelector && largeModelSelector}
                  {largeVoiceInputButton}
                  {largeSendButton}
                </div>
              </div>
            </>
          )
        ) : (
          <>
            {renderMentionTextarea({
              rows: 1,
              placeholder,
              wrapperClassName: 'relative flex-1',
            })}
            {mentionPickerOpen && (
              <MediaMentionPicker
                items={mediaLabels}
                collaborators={availableCollaborators}
                filter={mentionFilter}
                position={mentionPickerPosition}
                onSelect={handleMentionSelect}
                onSelectCollaborator={handleCollaboratorMentionSelect}
                onDismiss={() => setMentionPickerOpen(false)}
              />
            )}

            {!remoteManaged && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleAddFile}
                  className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-surface-raised hover:text-foreground transition-colors"
                  title={i18nService.t('coworkAddFile')}
                  aria-label={i18nService.t('coworkAddFile')}
                  disabled={disabled || isAddingFile || voiceInputLocksEditing}
                >
                  <PaperClipIcon className="h-5 w-5" />
                </button>
                {renderVoiceInputButton(
                  'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full',
                  'h-5 w-5',
                )}
              </div>
            )}

            {isStreaming ? (
              <div className="flex flex-shrink-0 items-center gap-3">
                {contextUsageControl}
                {taskStopButton}
              </div>
            ) : (
              <div className="flex flex-shrink-0 items-center gap-3">
                {contextUsageControl}
                <button
                  type="button"
                  onClick={() => handleSubmit('button')}
                  disabled={!canSubmit}
                  className={`flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full transition-all ${
                    canSubmit
                      ? 'bg-action text-action-foreground shadow-subtle hover:bg-action-hover active:scale-95'
                      : 'cursor-not-allowed bg-neutral-300 text-white dark:bg-neutral-700 dark:text-neutral-500'
                  }`}
                  aria-label={i18nService.t('sendMessage')}
                  title={sendButtonTitle}
                >
                  <ArrowUpIcon className="h-[17px] w-[17px]" />
                </button>
              </div>
            )}
          </>
        )}
      </div>
      {readOnlyContextRow}
      {showChatLoginExperiencePrompt && (
        <ChatLoginExperienceModal
          loginPending={chatLoginExperiencePending}
          onClose={() => {
            setShowChatLoginExperiencePrompt(false);
            setChatLoginExperiencePending(false);
          }}
          onStart={() => { void handleChatLoginExperienceStart(); }}
        />
      )}
      <ModelSwitchConfirmDialog
        isOpen={Boolean(pendingModelSwitch && pendingModelSwitch.sessionId === sessionId)}
        previousModelName={pendingModelSwitch?.previousModelName ?? ''}
        nextModelName={pendingModelSwitch?.nextModelName ?? ''}
        confirming={modelChangePending}
        onCancel={() => setPendingModelSwitch(null)}
        onConfirm={(dontAskAgain) => { void handleConfirmModelSwitch(dontAskAgain); }}
      />
      {modelAccessPrompt && (
        <ModelAccessPromptModal
          promptKind={modelAccessPrompt}
          onClose={() => setModelAccessPrompt(null)}
        />
      )}
      {showVoiceLoginPrompt && (
        <ModelAccessPromptModal
          promptKind={ModelAccessPromptKind.Login}
          titleKey="voiceInputLoginTitle"
          descriptionKey="voiceInputLoginDesc"
          showLearnMore={false}
          onClose={() => setShowVoiceLoginPrompt(false)}
        />
      )}
      {showVoiceQuotaPrompt && (
        <Modal
          onClose={() => setShowVoiceQuotaPrompt(false)}
          overlayClassName="fixed inset-0 z-[10050] flex items-center justify-center modal-backdrop px-4"
          className="modal-content w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-modal"
        >
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-base font-semibold leading-6 text-foreground">
                {i18nService.t('voiceInputQuotaExhaustedTitle')}
              </div>
              <div className="mt-1.5 text-sm leading-5 text-secondary">
                {voiceQuotaDescription}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowVoiceQuotaPrompt(false)}
              className="-mr-1 -mt-1 rounded-lg p-1 text-secondary transition-colors hover:bg-surface-raised hover:text-foreground"
              aria-label={i18nService.t('close')}
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => { void handleVoiceQuotaPrimary(); }}
            className="mt-5 w-full rounded-lg bg-action px-3 py-2.5 text-sm font-medium text-action-foreground transition-colors hover:bg-action-hover"
          >
            {i18nService.t(isAsrSubscribed ? 'voiceInputQuotaAcknowledge' : 'voiceInputUpgradeSubscription')}
          </button>
        </Modal>
      )}
    </div>
  );
  }
);

CoworkPromptInput.displayName = 'CoworkPromptInput';

export default CoworkPromptInput;
