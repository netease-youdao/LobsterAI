import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { InstalledKitRecord } from '../../shared/kit/constants';
import { SkinToolName, SkinWorkflowKind } from '../../shared/skin/constants';
import { SkinPackKitId } from '../../shared/skin/kit';
import type { MediaSelectionState } from '../mediaGenerationPolicy';
import type { MediaAttachmentRefMain } from '../mediaGenerationReferences';
import { SkinMediaBridge, type SkinMediaBridgeOptions } from './skinMediaBridge';
import { SkinStore } from './skinStore';
import type { SkinToolRequest, SkinToolResult } from './skinToolHandler';
import {
  type PreparedSkinWorkflowTurn,
  type PrepareSkinWorkflowTurnInput,
  SkinWorkflowRegistry,
} from './skinWorkflowRegistry';

export interface SkinRuntimeControllerOptions {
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
  private readonly workflowRegistry: SkinWorkflowRegistry;
  private readonly mediaBridge: SkinMediaBridge;

  constructor(options: SkinRuntimeControllerOptions) {
    this.store = new SkinStore({ rootDir: options.rootDir });
    this.workflowRegistry = new SkinWorkflowRegistry({
      getInstalledKits: options.getInstalledKits,
      getParentSessionId: options.getParentSessionId,
    });
    this.mediaBridge = new SkinMediaBridge({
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
  ): Promise<SkinToolResult | null> {
    return this.mediaBridge.preflightLobsterImageGeneration(sessionId, selection);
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
