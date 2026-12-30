import { HOME_SHOWCASE_EXPLORE_MORE_ID, HomeShowcaseCategoryId } from '../homeShowcase/constants';
import type { ModelPresetId } from '../modelPresets/constants';
import type { TerminalShell } from '../terminal/constants';
import type { ArtifactSurfaceEvent, ResumeArtifactEditor } from './artifactSurface';
import type { PluginPanel } from './pluginPanel';
import type { RightSidebarFallbackActionEvent, RightSidebarLayoutState } from './rightSidebarSlots';
import type { TranscriptView } from './transcriptView';
import type { WorkbenchCommand, WorkbenchCommandFiles, WorkbenchCommandResult, WorkbenchCommandTarget } from './workbenchCommands';

// Only the native shell can request a navigation. The DSH page can report UI state.
export const WorkbenchIpc = {
  AgentChoices: 'dshHost:workbench:agentChoices',
  ConfirmAgent: 'dshHost:workbench:confirmAgent',
  Preferences: 'dshHost:workbench:preferences',
  UpdatePreferences: 'dshHost:workbench:updatePreferences',
  Open: 'dshHost:workbench:open',
  Preview: 'dshHost:workbench:preview',
  WarmPreview: 'dshHost:workbench:warmPreview',
  ReleaseIdlePreview: 'dshHost:workbench:releaseIdlePreview',
  PreviewWarmed: 'dshHost:workbench:previewWarmed',
  CommitPreview: 'dshHost:workbench:commitPreview',
  ClosePreview: 'dshHost:workbench:closePreview',
  ClosePlugin: 'dshHost:workbench:closePlugin',
  CanOpenPreviewSession: 'dshHost:workbench:canOpenPreviewSession',
  PreviewAction: 'dshHost:workbench:previewAction',
  PreviewInteraction: 'dshHost:workbench:previewInteraction',
  PreviewDocument: 'dshHost:workbench:previewDocument',
  PreviewSubmitted: 'dshHost:workbench:previewSubmitted',
  PreviewDrop: 'dshHost:workbench:previewDrop',
  PreviewAttachment: 'dshHost:workbench:previewAttachment',
  HomeShells: 'dshHost:workbench:homeShells',
  PrepareHomeTool: 'dshHost:workbench:prepareHomeTool',
  OpenPreviewTab: 'dshHost:workbench:openPreviewTab',
  EmbeddedReady: 'dshHost:workbench:embeddedReady',
  EmbeddedDraft: 'dshHost:workbench:embeddedDraft',
  PreviewTurnMeta: 'dshHost:workbench:previewTurnMeta',
  PreviewTurnCommand: 'dshHost:workbench:previewTurnCommand',
  ListPreviewCommands: 'dshHost:workbench:listPreviewCommands',
  RunPreviewCommand: 'dshHost:workbench:runPreviewCommand',
  CoverPreview: 'dshHost:workbench:coverPreview',
  PreviewStarted: 'dshHost:workbench:previewStarted',
  PreviewSidebar: 'dshHost:workbench:previewSidebar',
  Resize: 'dshHost:workbench:resize',
  Hide: 'dshHost:workbench:hide',
  Detach: 'dshHost:workbench:detach',
  Commands: 'dshHost:workbench:commands',
  ToolGroups: 'dshHost:workbench:toolGroups',
  ModelSource: 'dshHost:workbench:modelSource',
  Closed: 'dshHost:workbench:closed',
  Navigate: 'dshHost:workbench:navigate',
  Ready: 'dshHost:workbench:ready',
  Reply: 'dshHost:workbench:reply',
} as const;

export const PreviewCoverAction = {
  Capture: 'capture',
  Hide: 'hide',
  StageResize: 'stage-resize',
  Show: 'show',
} as const;
export type PreviewCoverAction = typeof PreviewCoverAction[keyof typeof PreviewCoverAction];

export const PreviewAction = {
  Artifacts: 'artifacts', FocusInput: 'focusInput', ConversationSearch: 'conversationSearch',
  ComputerUse: 'computerUse',
  Settings: 'settings', NewTask: 'newTask', Search: 'search', ToggleSidebar: 'toggleSidebar',
  Slides: HomeShowcaseCategoryId.Pptx, Research: HomeShowcaseCategoryId.DeepResearch,
  Website: HomeShowcaseCategoryId.Website, Image: HomeShowcaseCategoryId.ImageCreation, Explore: HOME_SHOWCASE_EXPLORE_MORE_ID,
} as const;
export type PreviewAction = typeof PreviewAction[keyof typeof PreviewAction];
export interface PreviewShortcut {
  action: PreviewAction;
  key: string;
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
  commandOrControl: boolean;
}

// Only the isolated preload can forward files from a trusted drop. Never
// include these in the interaction parser for page-supplied window messages.
export interface PreviewDroppedFile {
  path: string;
  name: string;
  type: string;
  bytes?: ArrayBuffer;
}

export interface PreviewQuestion {
  ids: string[];
  callId?: string;
  /** Bound by main after validation. Never accepted from a preview page. */
  requestId?: string;
}
export type PreviewInteraction =
  | { question: PreviewQuestion | null } | { draft: string } | { pluginPanelOpen: boolean } | { chineseSlash: boolean };

export function validPluginDraft(text: unknown): text is string {
  return typeof text === 'string' && text.length <= 65536 && !!text.trim() && !text.includes('\0');
}

// A native card can advertise its identity, never a decision or a permission.
export function previewInteraction(input: unknown): PreviewInteraction | null {
  if (!input || typeof input !== 'object') return null;
  if ('draft' in input && validPluginDraft(input.draft)) return { draft: input.draft };
  if ('chineseSlash' in input && typeof input.chineseSlash === 'boolean') return { chineseSlash: input.chineseSlash };
  if ('pluginPanelOpen' in input && typeof input.pluginPanelOpen === 'boolean') {
    return { pluginPanelOpen: input.pluginPanelOpen };
  }
  if (!('question' in input)) return null;
  if (input.question === null) return { question: null };
  const q = input.question as Partial<PreviewQuestion> | undefined;
  const valid = (v: unknown) => typeof v === 'string' && !!v && v.length <= 256;
  if (!Array.isArray(q?.ids) || !q.ids.length || q.ids.length > 32 || !q.ids.every(valid)
    || (q.callId !== undefined && !valid(q.callId))) return null;
  return { question: { ids: q.ids, callId: q.callId } };
}

export const WorkbenchColors = [
  'background', 'surface', 'surface-raised', 'text-primary', 'text-secondary', 'accent',
] as const;
export type WorkbenchPalette = Partial<Record<typeof WorkbenchColors[number], string>>;

export type PreviewRequest = Pick<WorkbenchRequest, 'viewId' | 'top'> & {
  left: number;
  bottom: number;
  right?: number;
  shortcuts?: PreviewShortcut[];
  nativeInput: boolean;
  language: string;
  transcriptView?: TranscriptView;
  palette?: WorkbenchPalette;
  dark: boolean;
  currentSessionId?: string;
  staged?: boolean;
  panel?: PluginPanel;
};

// Display metadata only. No account credentials, local file paths, prompts or model keys.
export interface PreviewCatalog {
  panel?: PluginPanel;
  language: string;
  transcriptView?: TranscriptView;
  palette?: WorkbenchPalette;
  dark: boolean;
  collapsed: boolean;
  nativeInput: boolean;
  mac: boolean;
  unifiedRightbar?: boolean;
  shortcuts?: PreviewShortcut[];
}

export const PREVIEW_ARGUMENT = '--lobsterai-workbench-preview';
export const CUA_TEXTURE_ARGUMENT = '--lobsterai-cua-textures';

export const WorkbenchOffice = { Word: 'docx', Sheet: 'xlsx', Slides: 'pptx' } as const;
export type WorkbenchOffice = typeof WorkbenchOffice[keyof typeof WorkbenchOffice];

export function workbenchOfficeFormat(file: string) {
  const extension = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
  return file.includes('.') ? Object.values(WorkbenchOffice).find(value => value === extension) : undefined;
}

// Only document layout is user configurable. A null result means the
// current account/runtime cannot use the embedded client.
export interface WorkbenchPreferences {
  scope: string;
  office: WorkbenchOffice[];
}

export const WorkbenchPlacement = { Beside: 'beside', Float: 'float', Hide: 'hide' } as const;
export type WorkbenchPlacement = typeof WorkbenchPlacement[keyof typeof WorkbenchPlacement];

export interface HomeToolTarget {
  cwd: string;
  agentId: string;
  agentPreset?: string;
  modelOverride?: string;
  modelPresetId?: ModelPresetId;
  thinkingLevel?: string;
}

export interface WorkbenchTab {
  id: string;
  title: string;
}

export interface WorkbenchRequest {
  viewId: string;
  coworkSessionId: string;
  top: number;
  tabId?: string;
}

export interface WorkbenchResult {
  ok: boolean;
  useOriginal?: boolean;
  tabs?: WorkbenchTab[];
  tabMissing?: boolean;
  unifiedRightbar?: boolean;
}

export const PluginToolMode = { Auto: 'auto', Always: 'always', Hidden: 'hidden' } as const;
export type PluginToolMode = typeof PluginToolMode[keyof typeof PluginToolMode];
export const PluginToolId = { Pencil: 'openpencil', Game: 'game-studio' } as const;
export type PluginToolId = typeof PluginToolId[keyof typeof PluginToolId];

export interface PluginToolChoice {
  id: PluginToolId;
  mode: PluginToolMode;
  open: boolean;
}

// A snapshot of the currently selected model, never a payment receipt.
export const WorkbenchModelSource = {
  Plan: 'plan', Configured: 'configured', Independent: 'independent', Unknown: 'unknown',
} as const;
export type WorkbenchModelSource = typeof WorkbenchModelSource[keyof typeof WorkbenchModelSource];

export const PreviewTurnCommandKind = {
  ToggleSpeech: 'toggleSpeech',
  RefreshTurnUsage: 'refreshTurnUsage',
} as const;
export type PreviewTurnCommandKind = typeof PreviewTurnCommandKind[keyof typeof PreviewTurnCommandKind];

export type PreviewTurnCommand =
  | { readonly kind: typeof PreviewTurnCommandKind.ToggleSpeech; readonly messageId: string; readonly text: string }
  | { readonly kind: typeof PreviewTurnCommandKind.RefreshTurnUsage; readonly userMessageId: string };

export const PreviewTurnCreditsState = {
  Pending: 'pending',
  Failed: 'failed',
  Ready: 'ready',
} as const;
export type PreviewTurnCreditsState = typeof PreviewTurnCreditsState[keyof typeof PreviewTurnCreditsState];

export interface PreviewTurnCreditTokenRow {
  readonly label: string;
  readonly credits?: string;
  readonly creditsTitle?: string;
}

export interface PreviewTurnCreditModelRow {
  readonly label: string;
  readonly credits: string;
  readonly creditsTitle?: string;
  readonly modelName?: string;
  readonly dotColor: string;
  readonly tokens: readonly PreviewTurnCreditTokenRow[];
}

export interface PreviewTurnCredits {
  readonly state: PreviewTurnCreditsState;
  readonly chipLabel: string;
  readonly viewDetailsLabel: string;
  readonly title: string;
  readonly totalValue?: string;
  readonly unitLabel?: string;
  readonly periodLabel?: string;
  readonly partialLabel?: string;
  readonly failedLabel?: string;
  readonly failedRequestsLabel?: string;
  readonly cacheSavingsLabel?: string;
  readonly cacheSavingsTitle?: string;
  readonly refreshLabel?: string;
  readonly copyLabel: string;
  readonly copiedLabel: string;
  readonly detailsLabel: string;
  readonly detailsUrl?: string;
  readonly diagnosticsJson: string;
  readonly bars: readonly { readonly color: string; readonly ratio: number }[];
  readonly models: readonly PreviewTurnCreditModelRow[];
}

export interface PreviewTurnMeta {
  readonly turnIndex: number;
  readonly userMessageId?: string;
  readonly replyMessageId: string;
  readonly timestamp: number;
  readonly fullDate: string;
  readonly shortDate: string;
  readonly modelName?: string;
  readonly modelDetail?: string;
  readonly modelFullLabel?: string;
  readonly isBalanced?: boolean;
  readonly goalCompletionLabel?: string;
  readonly canSpeak: boolean;
  readonly credits?: PreviewTurnCredits;
}

export interface PreviewTurnFooterState {
  readonly sessionId: string;
  readonly speechMessageId: string | null;
  readonly speechStatus: string;
  readonly isLoggedIn: boolean;
  readonly turns: readonly PreviewTurnMeta[];
  readonly files?: readonly { name: string; isDirectory: boolean; label: string; color: string }[];
}

export interface WorkbenchApi {
  agentChoices(sessionId: string): Promise<Array<{ id: string; name: string }> | null>;
  confirmAgent(sessionId: string, agentId: string): Promise<boolean>;
  preferences(): Promise<WorkbenchPreferences | null>;
  updatePreferences(input: WorkbenchPreferences): Promise<WorkbenchPreferences | null>;
  preview(request: PreviewRequest): Promise<WorkbenchResult>;
  homeShells(target: HomeToolTarget): Promise<TerminalShell[]>;
  prepareHomeTool(target: HomeToolTarget): Promise<string | null>;
  openPreviewTab(viewId: string, tabId: string, placement?: WorkbenchPlacement): Promise<boolean>;
  warmPreview(): Promise<boolean>;
  releaseIdlePreview(): Promise<boolean>;
  onPreviewWarmed(listener: () => void): () => void;
  commitPreview(viewId: string): void;
  followPreviewSubmission(viewId: string): void;
  closePreview(): void;
  closePlugin(viewId: string): Promise<boolean>;
  syncPreviewTurnMeta(viewId: string, state: PreviewTurnFooterState): void;
  listPreviewCommands(target: WorkbenchCommandTarget): Promise<WorkbenchCommand[] | null>;
  runPreviewCommand(target: WorkbenchCommandTarget, line: string, files?: WorkbenchCommandFiles): Promise<WorkbenchCommandResult>;
  coverPreview(viewId: string, covered: boolean | PreviewCoverAction): Promise<string | null>;
  onPreviewStarted(listener: (viewId: string, sessionId: string) => void): () => void;
  onPreviewAction(listener: (id: string, action: PreviewAction) => void): () => void;
  onPreviewInteraction(listener: (id: string, value: PreviewInteraction | { tabs: WorkbenchTab[] } | { documentPath: string | null } | { droppedFiles: PreviewDroppedFile[] } | { attachmentHint: string }) => void): () => void;
  onPreviewTurnCommand(listener: (viewId: string, command: PreviewTurnCommand) => void): () => void;
  modelSource(viewId: string): Promise<WorkbenchModelSource>;
  toolGroups(viewId: string, id?: PluginToolId, mode?: PluginToolMode): Promise<PluginToolChoice[] | null>;
  open(request: WorkbenchRequest): Promise<WorkbenchResult>;
  resize(viewId: string, top: number, left?: number, bottom?: number, right?: number): void;
  hide(viewId: string): void;
  detach(viewId: string): Promise<boolean>;
  commands(viewId: string): Promise<string[] | null>;
  onClosed(listener: (viewId: string) => void): () => void;
  replyArtifactTab?(viewId: string, token: string, requestId: string, ok: boolean): void;
  resumeArtifactEditor?(update: ResumeArtifactEditor): Promise<boolean>;
  syncArtifactTab?(viewId: string, update: import('./artifactSurface').ArtifactSurfaceSync): void;
  toggleRightSidebar?(viewId: string): void;
  openRightSidebarWord?(viewId: string, filePath: string): Promise<boolean>;
  openRightSidebarFile?(viewId: string, filePath: string): Promise<boolean>;
  openRightSidebarFiles?(viewId: string): Promise<boolean>;
  openRightSidebarAgentBrowser?(viewId: string): Promise<boolean>;
  onRightSidebarLayout?(listener: (viewId: string, layout: RightSidebarLayoutState) => void): () => void;
  onRightSidebarFallbackAction?(listener: (action: RightSidebarFallbackActionEvent) => void): () => void;
  onArtifactSurfaceAction?(listener: (coworkSessionId: string, event: ArtifactSurfaceEvent) => void): () => void;
}

export interface WorkbenchNavigation {
  id: string;
  sessionId: string;
  tabId?: string;
  preview?: PreviewCatalog;
  placement?: WorkbenchPlacement;
}
