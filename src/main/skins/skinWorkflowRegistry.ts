import { randomUUID } from 'node:crypto';

import { PortraitAsset } from '../../shared/desktopCompanion/portraitAnimation';
import { type PortraitImageModel, withPortraitImageDefault } from '../../shared/desktopCompanion/portraitModel';
import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { InstalledKitRecord } from '../../shared/kit/constants';
import { MediaPreferenceMode } from '../../shared/media/defaultPolicy';
import {
  DesignWorkflow, SkinWorkflowKind,
} from '../../shared/skin/constants';
import { SkinPackKitId } from '../../shared/skin/kit';
import type { ConceptOrder } from '../desktopCompanion/companionConceptOrder';
import {
  MediaSelectionMode,
  type MediaSelectionState,
} from '../mediaGenerationPolicy';
import type { DesignRecords } from './designRecords';

export interface SkinWorkflowSessionState {
  workflowKind: DesignWorkflow;
  designId: string;
  draftSkinId?: string;
  preferredModel?: PortraitImageModel;
  approvedConcept?: string;
  conceptOrder?: ConceptOrder;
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
  workflowKind?: DesignWorkflow;
  mediaSelection?: MediaSelectionState;
}

export interface SkinWorkflowRegistryOptions {
  records?: DesignRecords;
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
      if (this.resolve(input.sessionId)) this.store(input.sessionId, null);
      return { mediaSelection: input.mediaSelection };
    }
    const existing = this.resolve(input.sessionId);
    const workflowKind = requestedWorkflowKind === DesignWorkflow.Choose && existing
      ? existing.state.workflowKind : requestedWorkflowKind ?? existing?.state.workflowKind;
    if (!workflowKind) {
      return { mediaSelection: input.mediaSelection };
    }

    if (requestedWorkflowKind) {
      if (!existing || existing.state.workflowKind !== workflowKind || existing.ownerSessionId !== input.sessionId) {
        this.store(input.sessionId, { workflowKind, designId: randomUUID(), preferredModel: input.preferredModel });
      }
    }

    if (workflowKind === SkinWorkflowKind.CompanionPortrait) {
      const state = this.resolve(input.sessionId)?.state;
      if (state && requestedWorkflowKind && input.preferredModel) {
        state.preferredModel = input.preferredModel;
        this.save(input.sessionId);
      }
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

  bind(sessionId: string | null, kind: SkinWorkflowKind): void {
    const design = this.resolve(sessionId);
    if (design?.state.workflowKind === DesignWorkflow.Choose) {
      design.state.workflowKind = kind;
      this.store(design.ownerSessionId, design.state);
    }
  }

  imageSelection(sessionId: string | null, asset: unknown, selection?: MediaSelectionState): MediaSelectionState | undefined {
    if (asset === PortraitAsset.Concept) this.bind(sessionId, SkinWorkflowKind.CompanionPortrait);
    const state = this.resolve(sessionId)?.state;
    if (state?.workflowKind !== SkinWorkflowKind.CompanionPortrait) return selection;
    const result = withPortraitImageDefault(selection, state.preferredModel);
    if (!result || result.imagePreference === MediaPreferenceMode.Off || result.mode === MediaSelectionMode.None) return result;
    const model = result.imageModelId ?? (result.mode === MediaSelectionMode.Image ? result.modelId : undefined);
    const imageDefault = result.imageDefault ?? (model && { enabled: true as const, modelId: model, modelName: result.modelName ?? model, params: {} });
    if (!imageDefault) return result;
    return { ...result, imageDefault: { ...imageDefault, maxOutputsPerTurn: state.approvedConcept ? 4 : 3 } };
  }

  private store(sessionId: string, state: SkinWorkflowSessionState | null): void {
    this.states.set(sessionId, state);
    this.options.records?.save(sessionId, state);
  }

  save(sessionId: string): void {
    const design = this.resolve(sessionId);
    if (design) this.options.records?.save(design.ownerSessionId, design.state);
  }

  resolve(sessionId: string | null): ResolvedSkinWorkflowState | undefined {
    let current = sessionId?.trim() || null;
    const seen = new Set<string>();

    for (let depth = 0; current && depth < MAX_PARENT_DEPTH; depth += 1) {
      if (seen.has(current)) return undefined;
      seen.add(current);

      if (!this.states.has(current)) {
        const saved = this.options.records?.load(current);
        if (saved !== undefined) this.states.set(current, saved);
      }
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
    if (resolved) {
      resolved.state.draftSkinId = skinId;
      this.save(sessionId);
    }
  }

  finishWorkflow(sessionId: string): void {
    const resolved = this.resolve(sessionId);
    if (resolved) this.handleSessionDeleted(resolved.ownerSessionId);
  }

  handleRuntimeComplete(_sessionId: string): void {
    // Native image_generate finishes through a background wake after the
    // runtime emits complete. Keep the transaction until apply/deactivate,
    // an error, or session deletion. Follow-up turns may omit the Kit after
    // the renderer clears its one-turn capability selection.
  }

  handleRuntimeError(sessionId: string): void {
    // A failed agent turn can resume a paid concept order or its review in the next turn.
    if (this.resolve(sessionId)?.state.conceptOrder) return;
    this.handleSessionDeleted(sessionId);
  }

  handleSessionDeleted(sessionId: string): void {
    this.states.delete(sessionId);
    this.options.records?.end(sessionId);
  }

  private resolveTrustedWorkflowKind(
    kitIds: string[] | undefined,
  ): DesignWorkflow | undefined {
    if (!kitIds?.length) return undefined;
    const installed = this.options.getInstalledKits();
    const portrait = kitIds.includes(CompanionPortrait.KitId) && installed[CompanionPortrait.KitId]?.workflowKind === SkinWorkflowKind.CompanionPortrait;
    const skin = kitIds.includes(SkinPackKitId.BuiltIn) && installed[SkinPackKitId.BuiltIn]?.workflowKind === SkinWorkflowKind.SkinPack;
    if (portrait && skin) return DesignWorkflow.Choose;
    if (portrait) return SkinWorkflowKind.CompanionPortrait;
    return skin ? SkinWorkflowKind.SkinPack : undefined;
  }
}
