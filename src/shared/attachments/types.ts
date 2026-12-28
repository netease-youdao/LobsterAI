import type {
  AttachmentIntakeErrorCode,
  AttachmentIntakeSource,
  AttachmentPermissionSettingsPane,
  AttachmentStageResultKind,
  DshImageMediaType,
  DshPersistedAttachmentKind,
  StagedAttachmentKind,
} from './constants';

export interface DshImageAttachmentRef {
  attachmentId: string;
  mediaType: DshImageMediaType;
  bytes: number;
  width: number;
  height: number;
  name?: string;
  originalDimensions?: {
    width: number;
    height: number;
  };
}

export interface DshFileAttachmentRef {
  attachmentId: string;
  name: string;
  bytes: number;
}

export type DshPersistedAttachmentRef =
  | ({
      kind: typeof DshPersistedAttachmentKind.Image;
    } & DshImageAttachmentRef)
  | ({
      kind: typeof DshPersistedAttachmentKind.File;
      /** Original desktop path for copying the message. Not part of the DSH upload. */
      sourceLocalPath?: string;
      /** Marks an image uploaded verbatim as a file (e.g. for text-only models or SVG). */
      originalIsImage?: boolean;
    } & DshFileAttachmentRef);

export interface CoworkStagedAttachmentInput {
  stageId: string;
  name: string;
  kind: StagedAttachmentKind;
  mimeType?: string;
  byteSize?: number;
  sourceLocalPath?: string;
  previewDataUrl?: string;
}

export interface StagedAttachmentDescriptor {
  stageId: string;
  kind: StagedAttachmentKind;
  name: string;
  mimeType: string;
  byteSize: number;
  previewDataUrl?: string;
  width?: number;
  height?: number;
  sourceLocalPath?: string;
}

export interface StageFromPathRequest {
  filePath: string;
  source: AttachmentIntakeSource;
  fileName?: string;
  mimeType?: string;
  /** True only when the paste event contains a single image item (guards against Finder icon TIFFs). */
  allowClipboardFallback?: boolean;
  /** Optional active session ID to enable eager background DSH pre-upload. */
  sessionId?: string;
  /** Plugin commands consume a DSH file receipt even for workspace-local files. */
  commandAttachment?: boolean;
  /** Optional active workspace root; readable files outside it (<= 50 MiB) stage into DSH verbatim. */
  workspaceDir?: string;
}

export interface StageFromClipboardRequest {
  preferredName?: string;
  sessionId?: string;
}

export interface StageFromBytesRequest {
  bytes: Uint8Array | number[];
  fileName: string;
  mimeType?: string;
  isImage?: boolean;
  sourceLocalPath?: string;
  sessionId?: string;
}

export interface DiscardStagedRequest {
  stageId: string;
}

export interface ReadDurableImageRequest {
  sessionId: string;
  attachment: DshImageAttachmentRef;
}

export interface OpenAttachmentPermissionSettingsRequest {
  pane: AttachmentPermissionSettingsPane;
}

export interface OpenAttachmentPermissionSettingsResponse {
  success: boolean;
  error?: string;
}

export interface PickAccessibleFileRequest {
  defaultPath?: string;
  fileName?: string;
  sessionId?: string;
  workspaceDir?: string;
}

export interface PickAccessibleFileResponse {
  success: boolean;
  canceled?: boolean;
  outcomes: AttachmentStageOutcome[];
  error?: string;
}

export type AttachmentStageOutcome =
  | {
      success: true;
      resultKind: typeof AttachmentStageResultKind.Staged;
      staged: StagedAttachmentDescriptor;
    }
  | {
      success: true;
      resultKind: typeof AttachmentStageResultKind.PathReference;
      path: string;
      name: string;
      isDirectory: boolean;
      byteSize?: number;
    }
  | {
      success: false;
      errorCode: AttachmentIntakeErrorCode;
      error: string;
      path?: string;
      isProtectedContainer?: boolean;
    };

export interface ReadDurableImageResponse {
  success: boolean;
  dataUrl?: string;
  mimeType?: string;
  error?: string;
}
