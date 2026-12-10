import type Database from 'better-sqlite3';

import { PortraitAsset } from '../../shared/desktopCompanion/portraitAnimation';
import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { InstalledKitRecord } from '../../shared/kit/constants';
import { TERMINAL_MEDIA_TASK_STATUSES } from '../../shared/media/constants';
import { SKIN_ASSET_SLOTS, SkinToolName, SkinWorkflowKind } from '../../shared/skin/constants';
import { SkinPackKitId } from '../../shared/skin/kit';
import { type ConceptScope, ConceptStage, conceptStatus, reserveConcept } from '../desktopCompanion/companionConceptOrder';
import { MediaGenerationAction, MediaGenerationTool, type MediaSelectionState } from '../mediaGenerationPolicy';
import type { MediaAttachmentRefMain } from '../mediaGenerationReferences';
import { type DesignAssetOrigin, DesignRecords, portraitOrigin } from './designRecords';
import { SkinMediaBridge, type SkinMediaBridgeOptions } from './skinMediaBridge';
import { SkinStore } from './skinStore';
import type { SkinToolRequest, SkinToolResult } from './skinToolHandler';
import {
  type PreparedSkinWorkflowTurn,
  type PrepareSkinWorkflowTurnInput,
  SkinWorkflowRegistry,
} from './skinWorkflowRegistry';

export interface SkinRuntimeControllerOptions {
  db: Database.Database;
  rootDir: string;
  getInstalledKits: () => Record<string, InstalledKitRecord>;
  getParentSessionId: (sessionId: string) => string | null;
  resolveSessionId: (sessionKey: string) => string | null;
  resolveMediaSelection: (sessionId: string | null) => MediaSelectionState | undefined;
  resolveMediaReferences?: (sessionId: string | null) => MediaAttachmentRefMain[] | undefined;
  saveCompanionPortrait?: SkinMediaBridgeOptions['saveCompanionPortrait'];
  repairCompanionPortrait?: SkinMediaBridgeOptions['repairCompanionPortrait'];
  resolveConcept?: SkinMediaBridgeOptions['resolveConcept'];
  reviewConcept?: SkinMediaBridgeOptions['reviewConcept'];
  lookupConceptTask?: SkinMediaBridgeOptions['lookupConceptTask'];
  onChanged?: () => void;
}

export class SkinRuntimeController {
  readonly store: SkinStore;
  readonly records: DesignRecords;
  private readonly workflowRegistry: SkinWorkflowRegistry;
  private readonly mediaBridge: SkinMediaBridge;

  constructor(private readonly options: SkinRuntimeControllerOptions) {
    this.store = new SkinStore({ rootDir: options.rootDir });
    this.records = new DesignRecords(options.db);
    this.workflowRegistry = new SkinWorkflowRegistry({
      records: this.records,
      getInstalledKits: options.getInstalledKits,
      getParentSessionId: options.getParentSessionId,
    });
    this.mediaBridge = new SkinMediaBridge({
      records: this.records,
      store: this.store,
      workflowRegistry: this.workflowRegistry,
      resolveSessionId: options.resolveSessionId,
      resolveMediaSelection: options.resolveMediaSelection,
      resolveMediaReferences: options.resolveMediaReferences,
      saveCompanionPortrait: options.saveCompanionPortrait,
      repairCompanionPortrait: options.repairCompanionPortrait,
      resolveConcept: options.resolveConcept,
      reviewConcept: options.reviewConcept,
      lookupConceptTask: options.lookupConceptTask,
      onChanged: options.onChanged,
    });
  }

  prepareTurn(input: PrepareSkinWorkflowTurnInput): PreparedSkinWorkflowTurn {
    return this.workflowRegistry.prepareTurn(input);
  }

  selectionForTool(sessionId: string | null, tool: string, action: string, asset: unknown, selection?: MediaSelectionState) {
    return tool === MediaGenerationTool.Image && action === MediaGenerationAction.Generate
      ? this.workflowRegistry.imageSelection(sessionId, asset, selection) : selection;
  }

  async imageOrder(sessionId: string | null, role: unknown, callId: string): Promise<DesignAssetOrigin | undefined> {
    const state = this.workflowRegistry.resolve(sessionId)?.state;
    if (state?.workflowKind === SkinWorkflowKind.CompanionPortrait) {
      const asset = Object.values(PortraitAsset).find(value => value === role);
      if (!asset) throw new Error('Specify this companion image’s purpose.');
      return portraitOrigin(state, asset, asset === PortraitAsset.Concept ? callId : undefined);
    }
    if (state?.workflowKind === SkinWorkflowKind.SkinPack) {
      const draft = state.draftSkinId && await this.store.getSkin(state.draftSkinId);
      if (!draft) throw new Error('Create the skin draft before generating an asset.');
      const slot = SKIN_ASSET_SLOTS.find(key => !draft.assets[key]);
      if (!slot) throw new Error('All skin assets are already registered.');
      return { designId: state.designId, workflow: SkinWorkflowKind.SkinPack, role: slot, revision: draft.id };
    }
    return undefined;
  }

  conceptRetryRevision(sessionId: string | null, origin?: DesignAssetOrigin): string | undefined {
    if (origin?.role !== PortraitAsset.Concept) return undefined;
    const design = this.workflowRegistry.resolve(sessionId);
    if (design && conceptStatus(design.ownerSessionId, design.state, this.records, this.options.lookupConceptTask).stage === ConceptStage.Retry) {
      return design.state.conceptOrder?.callId;
    }
    return undefined;
  }

  observeConceptTask(sessionId: string | null, origin: DesignAssetOrigin | undefined, task: Record<string, unknown>): void {
    if (!sessionId || origin?.role !== PortraitAsset.Concept) return;
    const state = this.companionState(sessionId);
    const order = state?.conceptOrder;
    if (!order || state?.designId !== origin.designId || order.callId !== origin.revision || order.revisionRequested || state.approvedConcept) return;
    if (order.taskStatus && TERMINAL_MEDIA_TASK_STATUSES.has(order.taskStatus)) return;
    const taskId = task.taskId == null ? order.taskId : String(task.taskId);
    if (order.taskId && order.taskId !== taskId) return;
    const status = typeof task.status === 'string' ? task.status : order.taskStatus;
    const reason = typeof task.errorMessage === 'string' ? task.errorMessage : order.reason;
    if (taskId === order.taskId && status === order.taskStatus && reason === order.reason) return;
    Object.assign(order, { taskId, taskStatus: status, reason });
    this.workflowRegistry.save(sessionId);
  }

  confirmImageOrder(sessionId: string | null, origin: DesignAssetOrigin | undefined, turnId: string, scope: ConceptScope, retryOf?: string): void {
    if (!sessionId || !origin) return;
    const design = this.workflowRegistry.resolve(sessionId);
    if (!design || design.state.designId !== origin.designId) {
      throw new Error('The active design changed before this image order was submitted.');
    }
    if (origin.role === PortraitAsset.Concept) {
      reserveConcept(design.state, conceptStatus(design.ownerSessionId, design.state, this.records, this.options.lookupConceptTask),
        origin.revision, turnId, scope, retryOf);
    } else if (origin.workflow === SkinWorkflowKind.CompanionPortrait && (!design.state.approvedConcept || design.state.conceptOrder?.callId !== origin.revision)) {
      throw new Error('Action sheets require the currently approved concept.');
    }
    this.workflowRegistry.save(sessionId);
  }

  companionState(sessionId: string | null) {
    const state = this.workflowRegistry.resolve(sessionId)?.state;
    return state?.workflowKind === SkinWorkflowKind.CompanionPortrait ? state : undefined;
  }

  imageKitId(sessionId: string | null): string | undefined {
    const kind = this.workflowRegistry.resolve(sessionId)?.state.workflowKind;
    if (kind === SkinWorkflowKind.CompanionPortrait) return CompanionPortrait.KitId;
    return kind === SkinWorkflowKind.SkinPack ? SkinPackKitId.BuiltIn : undefined;
  }

  isSkinWorkflow(sessionId: string | null): boolean {
    return !!this.workflowRegistry.resolve(sessionId);
  }

  handlesTool(tool: string): boolean {
    return tool === SkinToolName.Manage;
  }

  handleToolRequest(request: SkinToolRequest): Promise<SkinToolResult> {
    return this.mediaBridge.handleToolRequest(request);
  }

  preflightLobsterImageGeneration(
    sessionId: string | null,
    selection: MediaSelectionState | undefined,
    asset?: unknown,
  ): Promise<SkinToolResult | null> {
    return this.mediaBridge.preflightLobsterImageGeneration(sessionId, selection, asset);
  }

  handleRuntimeComplete(sessionId: string): void {
    this.workflowRegistry.handleRuntimeComplete(sessionId);
  }

  handleRuntimeError(sessionId: string): void {
    this.workflowRegistry.handleRuntimeError(sessionId);
  }

  handleSessionDeleted(sessionId: string): void {
    this.workflowRegistry.handleSessionDeleted(sessionId);
  }
}
