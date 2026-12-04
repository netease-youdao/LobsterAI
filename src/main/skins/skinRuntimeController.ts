import type Database from 'better-sqlite3';

import { PortraitAsset } from '../../shared/desktopCompanion/portraitAnimation';
import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { InstalledKitRecord } from '../../shared/kit/constants';
import { SKIN_ASSET_SLOTS, SkinToolName, SkinWorkflowKind } from '../../shared/skin/constants';
import { SkinPackKitId } from '../../shared/skin/kit';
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
  onChanged?: () => void;
}

export class SkinRuntimeController {
  readonly store: SkinStore;
  readonly records: DesignRecords;
  private readonly workflowRegistry: SkinWorkflowRegistry;
  private readonly mediaBridge: SkinMediaBridge;

  constructor(options: SkinRuntimeControllerOptions) {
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

  confirmImageOrder(sessionId: string | null, origin?: DesignAssetOrigin): void {
    if (!sessionId || !origin) return;
    const state = this.workflowRegistry.resolve(sessionId)?.state;
    if (state?.designId !== origin.designId || (origin.workflow === SkinWorkflowKind.CompanionPortrait && state.conceptOrder?.callId !== origin.revision)) {
      throw new Error('The active design changed before this image order was submitted.');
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
