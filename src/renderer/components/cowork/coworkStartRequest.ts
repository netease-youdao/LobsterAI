import type { CoworkStagedAttachmentInput } from '../../../shared/attachments/types';
import type { CoworkBrowserAnnotationMessageBatch } from '../../../shared/cowork/browserAnnotations';
import type { CoworkSelectedTextSnippet } from '../../../shared/cowork/selectedText';
import { OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';
import { isPptOutlineSystemPrompt } from '../../../shared/pptCreation/outline';
import type { CoworkCapabilitySelection } from '../../services/coworkCapabilitySelection';
import {
  CoworkCollaborationMode,
  type CoworkImageAttachment,
  type CoworkStartOptions,
  type OpenClawEngineStatus,
} from '../../types/cowork';
import type { MediaAttachmentRef } from '../../types/mediaGeneration';
import { buildCoworkSystemPrompt } from './skillSystemPrompt';

/** Why a new session cannot start right now, checked before anything is sent. */
export const CoworkStartBlock = {
  EnterpriseQuota: 'enterprise-quota',
  EngineNotReady: 'engine-not-ready',
  ModelBillingSide: 'model-billing-side',
} as const;
export type CoworkStartBlock = typeof CoworkStartBlock[keyof typeof CoworkStartBlock];

export const COWORK_START_BLOCK_MESSAGE_KEYS: Record<CoworkStartBlock, string> = {
  [CoworkStartBlock.EnterpriseQuota]: 'enterpriseQuotaHomeSubmitBlocked',
  [CoworkStartBlock.EngineNotReady]: 'coworkErrorEngineNotReady',
  [CoworkStartBlock.ModelBillingSide]: 'agentModelInvalidHint',
};

export function isOpenClawReadyForSession(status: OpenClawEngineStatus | null): boolean {
  if (!status) return false;
  // Cold start runs the engine in the background; submitting a prompt during
  // 'starting' enters main-process ensureOpenClawRunningForCowork() cleanly.
  return (
    status.phase === OpenClawEnginePhase.Running
    || status.phase === OpenClawEnginePhase.Ready
    || status.phase === OpenClawEnginePhase.Starting
  );
}

/**
 * Whether CoworkView should render a floating amber notice for the engine.
 * Cold start (`starting`), idle auto-start (`ready`), and `running` stay silent
 * so startup never flashes infrastructure chrome; blocking `error` states are
 * surfaced contextually by ComposerEngineDock and SidebarEngineStatusPill.
 */
export function shouldShowCoworkEngineNotice(status: OpenClawEngineStatus | null): boolean {
  if (!status) return false;
  return !isOpenClawReadyForSession(status) && status.phase !== OpenClawEnginePhase.Error;
}

/** An unknown engine status does not block: the start request reports its own failure. */
export function resolveCoworkStartBlock(input: {
  blockingQuotaReason: unknown;
  engineStatus: OpenClawEngineStatus | null;
  crossesBillingSide: boolean;
}): CoworkStartBlock | null {
  if (input.blockingQuotaReason) return CoworkStartBlock.EnterpriseQuota;
  if (input.engineStatus && !isOpenClawReadyForSession(input.engineStatus)) return CoworkStartBlock.EngineNotReady;
  if (input.crossesBillingSide) return CoworkStartBlock.ModelBillingSide;
  return null;
}

export interface CoworkStartRequestInput {
  prompt: string;
  title: string;
  skillPrompt?: string;
  configSystemPrompt?: string;
  /** Kits selected in the composer when it was submitted. */
  kitIds: string[];
  /** The selected skills and kits, resolved with buildCoworkCapabilitySelection. */
  capabilities: CoworkCapabilitySelection;
  inheritedSkillIds?: string[];
  collaborationMode: CoworkCollaborationMode;
  cwd: string;
  /** Start the session in a fresh Git worktree of `cwd`. */
  worktree?: boolean;
  /** Full Git ref the worktree's new branch starts from. */
  worktreeBaseRef?: string;
  agentId: string;
  modelRef: string;
  modelPresetId?: CoworkStartOptions['modelPresetId'];
  thinkingLevel?: CoworkStartOptions['thinkingLevel'];
  imageAttachments?: CoworkImageAttachment[];
  localInput?: CoworkStartOptions['localInput'];
  stagedAttachments?: CoworkStagedAttachmentInput[];
  mediaSelection?: CoworkStartOptions['mediaSelection'];
  mediaReferences?: MediaAttachmentRef[];
  selectedTextSnippets?: CoworkSelectedTextSnippet[];
  browserAnnotations?: CoworkBrowserAnnotationMessageBatch[];
}

export interface CoworkStartPlan {
  options: CoworkStartOptions;
  isPlanMode: boolean;
  /** Skills shown on the first message. */
  displaySkillIds: string[];
  displayKitIds: string[];
  /** Skills the run loads; Plan Mode loads none. */
  runtimeSkillIds: string[];
  /** Plan Mode dropped selected skills or kits from the run. */
  suppressedCapabilities: boolean;
}

/** Builds the startSession request a home composer submits. */
export function buildCoworkStartPlan(input: CoworkStartRequestInput): CoworkStartPlan {
  const { directSkillIds, runtimeSkillIds, kitReferences, resolvedKitCapabilities } = input.capabilities;
  const isPptOutline = Boolean(input.skillPrompt && isPptOutlineSystemPrompt(input.skillPrompt));
  const isPlanMode = input.collaborationMode === CoworkCollaborationMode.Plan || isPptOutline;
  const displayKitIds = input.kitIds;
  // Native DSH Plan Mode approves and executes in the next step of the same turn,
  // so keep selected skills available (DSH `plan:policy` constrains them to planning).
  // Decoupled PPT outline mode keeps suppressing skills for its outline-only turn.
  const suppressSkills = isPptOutline;
  const effectiveRuntimeSkillIds = suppressSkills ? [] : runtimeSkillIds;
  const nativeCollaborationMode = !isPptOutline && input.collaborationMode === CoworkCollaborationMode.Plan
    ? CoworkCollaborationMode.Plan
    : CoworkCollaborationMode.Default;
  return {
    isPlanMode,
    displaySkillIds: directSkillIds,
    displayKitIds,
    runtimeSkillIds: effectiveRuntimeSkillIds,
    suppressedCapabilities: suppressSkills && (directSkillIds.length > 0 || runtimeSkillIds.length > 0 || displayKitIds.length > 0),
    options: {
      prompt: input.prompt,
      title: input.title,
      cwd: input.cwd || undefined,
      ...(input.worktree === true ? { worktree: true } : {}),
      ...(input.worktree === true && input.worktreeBaseRef?.trim()
        ? { worktreeBaseRef: input.worktreeBaseRef.trim() }
        : {}),
      // OpenClaw loads skills natively via skills.load.extraDirs, so only the
      // selected skills' prompt is combined with the configured system prompt.
      systemPrompt: buildCoworkSystemPrompt(input.skillPrompt, input.configSystemPrompt),
      ...(nativeCollaborationMode === CoworkCollaborationMode.Plan
        ? { collaborationMode: nativeCollaborationMode }
        : {}),
      activeSkillIds: directSkillIds.length > 0 ? directSkillIds : undefined,
      inheritedSkillIds: input.inheritedSkillIds,
      runtimeSkillIds: suppressSkills ? [] : (effectiveRuntimeSkillIds.length > 0 ? effectiveRuntimeSkillIds : undefined),
      kitIds: displayKitIds.length > 0 ? displayKitIds : undefined,
      kitReferences: displayKitIds.length > 0 ? kitReferences : undefined,
      resolvedKitCapabilities: displayKitIds.length > 0 ? resolvedKitCapabilities : undefined,
      agentId: input.agentId,
      modelOverride: input.modelPresetId ? '' : input.modelRef,
      modelPresetId: input.modelPresetId,
      thinkingLevel: input.thinkingLevel,
      imageAttachments: input.imageAttachments,
      localInput: input.localInput,
      stagedAttachments: input.stagedAttachments,
      mediaSelection: input.mediaSelection,
      mediaReferences: input.mediaReferences,
      selectedTextSnippets: input.selectedTextSnippets,
      browserAnnotations: input.browserAnnotations,
    },
  };
}
