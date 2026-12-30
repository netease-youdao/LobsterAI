import type { Artifact } from '../../renderer/types/artifact';
import type { BlankDocumentKind } from '../artifactPreview/blankDocument';
import type { ArtifactPreviewTab, ArtifactSpecialTab } from '../artifactPreview/tabs';
import type { CoworkSelectedTextSnippet } from '../cowork/selectedText';
import type { RightSidebarRect, TrustedRightSidebarKind } from './rightSidebarSlots';
import type { WorkbenchPalette } from './workbench';

export const ARTIFACT_SURFACE_ARGUMENT = '--lobsterai-artifact-surface';

export const ArtifactSurfaceIpc = {
  Sync: 'artifact-surface:sync',
  ResumeEditor: 'artifact-surface:resume-editor',
  Result: 'artifact-surface:result',
  Ready: 'artifact-surface:ready',
  Present: 'artifact-surface:present',
  Presented: 'artifact-surface:presented',
  Action: 'artifact-surface:action',
  Session: 'artifact-surface:session',
} as const;
export type ArtifactSurfaceIpc = typeof ArtifactSurfaceIpc[keyof typeof ArtifactSurfaceIpc];

export const ArtifactSurfaceKind = {
  Artifact: 'artifact',
  Files: 'files',
} as const;
export type ArtifactSurfaceKind = typeof ArtifactSurfaceKind[keyof typeof ArtifactSurfaceKind];

export const ArtifactSurfaceAction = {
  Call: 'call',
  Activate: 'activate',
  Closed: 'closed',
  Dirty: 'dirty',
  AddToChat: 'add-to-chat',
  OpenWorkspaceFile: 'open-workspace-file',
  OpenLocalFilePicker: 'open-local-file-picker',
  CreateBlankDocument: 'create-blank-document',
  RevealWorkspace: 'reveal-workspace',
  OpenExternal: 'open-external',
  Reveal: 'reveal',
  Share: 'share',
  Download: 'download',
  Refresh: 'refresh',
  Toast: 'toast',
  Failed: 'failed',
  Shortcut: 'shortcut',
} as const;
export type ArtifactSurfaceAction = typeof ArtifactSurfaceAction[keyof typeof ArtifactSurfaceAction];

export const ArtifactSurfaceSessionAction = {
  Hold: 'hold', Resume: 'resume',
  Refresh: 'refresh',
  Close: 'close',
  Discard: 'discard',
} as const;
export type ArtifactSurfaceSessionAction =
  typeof ArtifactSurfaceSessionAction[keyof typeof ArtifactSurfaceSessionAction];

// These properties only travel between the two trusted desktop renderers.
// DSH receives the opaque slot token, tab title and icon, never this model.
export interface ArtifactSurfaceProps {
  values: Record<string, unknown>;
  callbacks: string[];
}

export const SurfaceScope = { Body: 'body', Content: 'content', Launcher: 'launcher' } as const;
export type SurfaceScope = typeof SurfaceScope[keyof typeof SurfaceScope];

export interface ArtifactSurfaceAppearance {
  readonly language: 'en' | 'zh';
  readonly theme: string;
  readonly dark: boolean;
  readonly palette?: WorkbenchPalette;
}

export interface ArtifactSurfaceTab {
  appearance?: ArtifactSurfaceAppearance;
  /** Desktop-only file identity. A new message can replace the Redux preview id in place. */
  fileKey?: string;
  id: string;
  title: string;
  kind: TrustedRightSidebarKind;
  special?: ArtifactSpecialTab;
  preview?: ArtifactPreviewTab;
  body: ArtifactSurfaceProps;
  content?: ArtifactSurfaceProps;
  launcher?: ArtifactSurfaceProps;
}

// Only the trusted desktop can reattach an existing Office editor after
// the embedded workbench exits. Omitted bounds release this attachment.
export interface ResumeArtifactEditor {
  sessionId: string;
  tabId: string;
  filePath: string;
  bounds?: RightSidebarRect | null;
}

export interface ArtifactSurfaceSync {
  sessionId: string;
  tab: ArtifactSurfaceTab;
  activate: boolean;
  restore?: boolean;
}

export interface ArtifactSurfacePresentation extends ArtifactSurfaceAppearance {
  readonly tab?: ArtifactSurfaceTab;
  readonly token: string;
  readonly sessionId: string;
  readonly workingDirectory?: string;
  readonly kind: ArtifactSurfaceKind;
  readonly artifact?: Artifact;
  readonly autoFocus?: boolean;
}

export interface ArtifactSurfaceEvent {
  readonly token: string;
  readonly action: ArtifactSurfaceAction;
  readonly tabId?: string;
  readonly scope?: SurfaceScope;
  readonly callback?: string;
  readonly requestId?: string;
  readonly args?: unknown[];
  readonly dirty?: boolean;
  readonly text?: string;
  readonly snippet?: CoworkSelectedTextSnippet;
  readonly filePath?: string;
  readonly blankKind?: BlankDocumentKind;
  readonly shortcut?: {
    key: string;
    code: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
  };
}

export interface ArtifactSurfaceGuestBridge {
  ready(): void;
  presented(token: string): void;
  action(event: ArtifactSurfaceEvent): void;
  call(event: ArtifactSurfaceEvent): Promise<boolean>;
  onPresent(listener: (panel: ArtifactSurfacePresentation | null) => void): () => void;
  onSession(listener: (action: ArtifactSurfaceSessionAction, filePath: string) => Promise<boolean>): () => void;
}
