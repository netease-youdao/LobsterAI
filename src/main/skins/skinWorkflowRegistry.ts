import { type PortraitImageModel,withPortraitImageDefault } from '../../shared/desktopCompanion/portraitModel';
import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { InstalledKitRecord } from '../../shared/kit/constants';
import { MediaPreferenceMode } from '../../shared/media/defaultPolicy';
import {
  SkinWorkflowKind,
  type SkinWorkflowKind as SkinWorkflowKindValue,
} from '../../shared/skin/constants';
import { SkinPackKitId } from '../../shared/skin/kit';
import {
  MediaSelectionMode,
  type MediaSelectionState,
} from '../mediaGenerationPolicy';

export interface SkinWorkflowSessionState {
  workflowKind: SkinWorkflowKindValue;
  draftSkinId?: string;
  preferredModel?: PortraitImageModel;
  approvedConcept?: string;
  conceptOrder?: { turnId: string; callId: string };
  reviewing?: boolean;
}

export interface ResolvedSkinWorkflowState {
  ownerSessionId: string;
  state: SkinWorkflowSessionState;
}

export interface PrepareSkinWorkflowTurnInput {
  sessionId: string;
  kitIds?: string[];
  preferredModel?: PortraitImageModel;
  mediaSelection?: MediaSelectionState;
  mediaGenerationEntitled: boolean;
}

export interface PreparedSkinWorkflowTurn {
  workflowKind?: SkinWorkflowKindValue;
  mediaSelection?: MediaSelectionState;
}

export interface SkinWorkflowRegistryOptions {
  getInstalledKits: () => Record<string, InstalledKitRecord>;
  getParentSessionId: (sessionId: string) => string | null;
}

const MAX_PARENT_DEPTH = 16;

export class SkinWorkflowRegistry {
  private readonly states = new Map<string, SkinWorkflowSessionState | null>();

  constructor(private readonly options: SkinWorkflowRegistryOptions) {}

  prepareTurn(input: PrepareSkinWorkflowTurnInput): PreparedSkinWorkflowTurn {
    const requestedWorkflowKind = this.resolveTrustedWorkflowKind(input.kitIds);
    if (input.kitIds?.length && !requestedWorkflowKind) {
      // An explicit Kit switch detaches only this session, including from an inherited designer.
      if (this.resolve(input.sessionId)) this.states.set(input.sessionId, null);
      return { mediaSelection: input.mediaSelection };
    }
    const workflowKind = requestedWorkflowKind
      ?? this.resolve(input.sessionId)?.state.workflowKind;
    if (!workflowKind) {
      return { mediaSelection: input.mediaSelection };
    }

    if (requestedWorkflowKind) {
      const existing = this.states.get(input.sessionId);
      if (!existing || existing.workflowKind !== workflowKind) {
        this.states.set(input.sessionId, { workflowKind });
      }
    }

    if (workflowKind === SkinWorkflowKind.CompanionPortrait) {
      const state = this.resolve(input.sessionId)?.state;
      if (state && requestedWorkflowKind) state.preferredModel = input.preferredModel;
      input = { ...input, mediaSelection: withPortraitImageDefault(input.mediaSelection, state?.preferredModel) };
    }

    if (input.mediaSelection?.imagePreference === MediaPreferenceMode.Off
      || (input.mediaSelection?.mode === MediaSelectionMode.None && input.mediaSelection.preferencesRevision === undefined)) {
      return { workflowKind, mediaSelection: input.mediaSelection };
    }

    if (!input.mediaGenerationEntitled) {
      return { workflowKind };
    }

    const selectedImageModelId = input.mediaSelection?.imageModelId
      ?? (input.mediaSelection?.mode === MediaSelectionMode.Image
        ? input.mediaSelection.modelId
        : undefined);
    // A manually selected model may have no server default to carry the character's sheet budget.
    const imageDefault = input.mediaSelection?.imageDefault
      ?? (workflowKind === SkinWorkflowKind.CompanionPortrait && selectedImageModelId
        ? { enabled: true as const, modelId: selectedImageModelId, modelName: input.mediaSelection?.modelName ?? selectedImageModelId, params: {} }
        : undefined);
    return {
      workflowKind,
      mediaSelection: {
        ...input.mediaSelection,
        mode: MediaSelectionMode.Image,
        videoModelId: undefined,
        videoDefault: undefined,
        ...(imageDefault
          ? { imageDefault: { ...imageDefault, maxOutputsPerTurn: workflowKind === SkinWorkflowKind.CompanionPortrait ? 3 : 2 } }
          : {}),
        ...(selectedImageModelId ? { imageModelId: selectedImageModelId } : {}),
        ...(input.mediaSelection?.modelName
          ? { modelName: input.mediaSelection.modelName }
          : {}),
      },
    };
  }

  resolve(sessionId: string | null): ResolvedSkinWorkflowState | undefined {
    let current = sessionId?.trim() || null;
    const seen = new Set<string>();

    for (let depth = 0; current && depth < MAX_PARENT_DEPTH; depth += 1) {
      if (seen.has(current)) return undefined;
      seen.add(current);

      const state = this.states.get(current);
      if (state === null) return undefined;
      if (state) {
        return {
          ownerSessionId: current,
          state,
        };
      }

      try {
        current = this.options.getParentSessionId(current);
      } catch (error) {
        console.warn('[SkinWorkflow] failed to resolve parent workflow state:', error);
        return undefined;
      }
    }

    return undefined;
  }

  recordDraft(sessionId: string, skinId: string): void {
    const resolved = this.resolve(sessionId);
    if (resolved) resolved.state.draftSkinId = skinId;
  }

  finishWorkflow(sessionId: string): void {
    const resolved = this.resolve(sessionId);
    if (resolved) this.states.delete(resolved.ownerSessionId);
  }

  handleRuntimeComplete(_sessionId: string): void {
    // Native image_generate finishes through a background wake after the
    // runtime emits complete. Keep the transaction until apply/deactivate,
    // an error, or session deletion. Follow-up turns may omit the Kit after
    // the renderer clears its one-turn capability selection.
  }

  handleRuntimeError(sessionId: string): void {
    this.states.delete(sessionId);
  }

  handleSessionDeleted(sessionId: string): void {
    this.states.delete(sessionId);
  }

  private resolveTrustedWorkflowKind(
    kitIds: string[] | undefined,
  ): SkinWorkflowKindValue | undefined {
    if (kitIds?.includes(CompanionPortrait.KitId)
      && this.options.getInstalledKits()[CompanionPortrait.KitId]?.workflowKind === SkinWorkflowKind.CompanionPortrait) {
      return SkinWorkflowKind.CompanionPortrait;
    }
    if (!kitIds?.includes(SkinPackKitId.BuiltIn)) return undefined;
    const installedKit = this.options.getInstalledKits()[SkinPackKitId.BuiltIn];
    return installedKit?.workflowKind === SkinWorkflowKind.SkinPack
      ? SkinWorkflowKind.SkinPack
      : undefined;
  }
}
