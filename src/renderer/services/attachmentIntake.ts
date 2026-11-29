import {
  AttachmentIntakeErrorCode,
  AttachmentIntakeSource,
  AttachmentPermissionSettingsPane,
  AttachmentStageResultKind,
  DSH_MAX_AUTO_STAGE_FILE_BYTES,
  extractStageIdFromPath,
  isImageFilePath,
  isImageMimeType,
  isProtectedMacOsContainerPath,
  makeStagedAttachmentPath,
  StagedAttachmentKind,
} from '../../shared/attachments/constants';
import type {
  AttachmentStageOutcome,
  DiscardStagedRequest,
  DshImageAttachmentRef,
  OpenAttachmentPermissionSettingsRequest,
  OpenAttachmentPermissionSettingsResponse,
  PickAccessibleFileRequest,
  PickAccessibleFileResponse,
  ReadDurableImageResponse,
  StagedAttachmentDescriptor,
  StageFromBytesRequest,
  StageFromClipboardRequest,
  StageFromPathRequest,
} from '../../shared/attachments/types';
import type { DraftAttachment } from '../store/slices/coworkSlice';

export interface AttachmentIntakeBridge {
  getPathForFile?: (file: File) => string | undefined;
  stageFromPath: (request: StageFromPathRequest) => Promise<AttachmentStageOutcome>;
  stageFromClipboard: (request?: StageFromClipboardRequest) => Promise<AttachmentStageOutcome>;
  stageFromBytes: (request: StageFromBytesRequest) => Promise<AttachmentStageOutcome>;
  discardStaged: (request: DiscardStagedRequest) => Promise<{ success: boolean }>;
  readDurableImage?: (request: { sessionId: string; attachment: DshImageAttachmentRef }) => Promise<ReadDurableImageResponse>;
  openPermissionSettings?: (
    request: OpenAttachmentPermissionSettingsRequest,
  ) => Promise<OpenAttachmentPermissionSettingsResponse>;
  pickAccessibleFile?: (
    request?: PickAccessibleFileRequest,
  ) => Promise<PickAccessibleFileResponse>;
}

export interface AttachmentIntakeError {
  code: AttachmentIntakeErrorCode;
  fileName: string;
  message: string;
  path?: string;
  isProtectedContainer?: boolean;
}

export interface AttachmentIntakeResult {
  attachments: DraftAttachment[];
  errors: AttachmentIntakeError[];
}

function getDefaultBridge(): AttachmentIntakeBridge | null {
  const electron = typeof window !== 'undefined' ? window.electron : undefined;
  if (!electron?.attachments) return null;
  return {
    getPathForFile: (file: File) => {
      try {
        return electron.dialog?.getPathForFile?.(file);
      } catch {
        return undefined;
      }
    },
    stageFromPath: request => electron.attachments.stageFromPath(request),
    stageFromClipboard: request => electron.attachments.stageFromClipboard(request),
    stageFromBytes: request => electron.attachments.stageFromBytes(request),
    discardStaged: request => electron.attachments.discardStaged(request),
    readDurableImage: request => electron.attachments.readDurableImage(request),
    openPermissionSettings: request => electron.attachments.openPermissionSettings(request),
    pickAccessibleFile: request => electron.attachments.pickAccessibleFile(request),
  };
}

function getFileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

function descriptorToDraftAttachment(staged: StagedAttachmentDescriptor): DraftAttachment {
  return {
    path: makeStagedAttachmentPath(staged.stageId),
    name: staged.name,
    isImage: staged.kind === StagedAttachmentKind.Image,
    dataUrl: staged.previewDataUrl,
    stageId: staged.stageId,
    mimeType: staged.mimeType,
    byteSize: staged.byteSize,
    sourceLocalPath: staged.sourceLocalPath,
  };
}

function outcomeToDraftAttachment(outcome: Extract<AttachmentStageOutcome, { success: true }>): DraftAttachment {
  if (outcome.resultKind === AttachmentStageResultKind.Staged) {
    return descriptorToDraftAttachment(outcome.staged);
  }
  return {
    path: outcome.path,
    name: outcome.name,
    isDirectory: outcome.isDirectory,
    ...(typeof outcome.byteSize === 'number' ? { byteSize: outcome.byteSize } : {}),
  };
}

async function defaultReadFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    const buffer = await file.arrayBuffer();
    return new Uint8Array(buffer);
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Failed to read file bytes'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file bytes'));
    reader.readAsArrayBuffer(file);
  });
}

function resolveNativeFilePath(file: File, bridge: AttachmentIntakeBridge): string | null {
  const bridgePath = bridge.getPathForFile?.(file);
  if (typeof bridgePath === 'string' && bridgePath.trim()) {
    return bridgePath.trim();
  }
  const maybePath = (file as File & { path?: string }).path;
  if (typeof maybePath === 'string' && maybePath.trim()) {
    return maybePath.trim();
  }
  return null;
}

/**
 * Unified attachment ingestion for paste and drag-and-drop across all composers
 * (main Cowork composer and SideChat).
 *
 * Aligns with DSH's intake model:
 * - Directories remain path references.
 * - Images are always staged as bytes for DSH `fileUploads` regardless of current model vision support.
 * - Readable non-image local files stay path references; virtual/web files stage as verbatim bytes.
 * - Unreadable sandbox/container files fail fast with structured error codes instead of silently
 *   degrading to broken paths.
 */
export async function intakeIncomingFiles(options: {
  files: FileList | readonly File[];
  source: AttachmentIntakeSource;
  sessionId?: string;
  workspaceDir?: string;
  bridge?: AttachmentIntakeBridge | null;
  readFileBytes?: (file: File) => Promise<Uint8Array>;
}): Promise<AttachmentIntakeResult> {
  const files = Array.from(options.files ?? []);
  if (files.length === 0) {
    return { attachments: [], errors: [] };
  }
  const bridge = options.bridge === undefined ? getDefaultBridge() : options.bridge;
  if (!bridge) {
    return {
      attachments: [],
      errors: [{
        code: AttachmentIntakeErrorCode.StageFailed,
        fileName: files[0]?.name || 'attachment',
        message: 'Attachment bridge is unavailable',
      }],
    };
  }

  const readBytes = options.readFileBytes ?? defaultReadFileBytes;
  const attachments: DraftAttachment[] = [];
  const errors: AttachmentIntakeError[] = [];

  type EagerReadOutcome =
    | { ok: true; bytes: Uint8Array }
    | { ok: false; error: unknown };

  const startEagerRead = (file: File): Promise<EagerReadOutcome> => {
    try {
      return Promise.resolve(readBytes(file)).then(
        (bytes): EagerReadOutcome => ({ ok: true, bytes }),
        (error): EagerReadOutcome => ({ ok: false, error }),
      );
    } catch (error) {
      return Promise.resolve({ ok: false, error });
    }
  };

  // Prepare descriptors AND kick off `file.arrayBuffer()` synchronously on the
  // paste/drop event turn before any `await` IPC roundtrip. On macOS, Chromium
  // drag/paste `File` handles for protected app containers (e.g. WeChat) or
  // virtual files can lose transient read access if not read synchronously.
  const preparedEntries = files.map((file) => {
    const nativePath = resolveNativeFilePath(file, bridge);
    const displayName = file.name?.trim() || (nativePath ? getFileBaseName(nativePath) : 'attachment');
    const isImage = isImageMimeType(file.type)
      || isImageFilePath(file.name)
      || isImageFilePath(nativePath ?? undefined);
    // Only allow native clipboard image fallback for single-image pastes so multi-file
    // or non-image Finder copies never capture a macOS file icon TIFF.
    const allowClipboardFallback = options.source === AttachmentIntakeSource.Paste
      && files.length === 1
      && isImage;
    const isProtectedContainer = Boolean(nativePath && isProtectedMacOsContainerPath(nativePath));
    const withinBlobFallbackLimit = typeof file.size !== 'number'
      || file.size <= DSH_MAX_AUTO_STAGE_FILE_BYTES;
    const shouldEagerReadBlob = withinBlobFallbackLimit
      && (!nativePath || (isProtectedContainer && !allowClipboardFallback));
    return {
      file,
      nativePath,
      displayName,
      isImage,
      allowClipboardFallback,
      isProtectedContainer,
      withinBlobFallbackLimit,
      eagerRead: shouldEagerReadBlob ? startEagerRead(file) : null,
    };
  });

  for (const entry of preparedEntries) {
    const {
      file,
      nativePath,
      displayName,
      isImage,
      allowClipboardFallback,
      isProtectedContainer,
      withinBlobFallbackLimit,
      eagerRead,
    } = entry;

    if (nativePath) {
      // DSH-first path for protected macOS app containers (e.g. WeChat `.html`,
      // `.pdf`, `.docx`, `.xlsx`, dropped images): try the synchronously started
      // Chromium `File` bytes first so we never hit Node `fs.open()` EPERM if
      // the browser handle can read the file directly.
      if (eagerRead) {
        const readOutcome = await eagerRead;
        if (readOutcome.ok && readOutcome.bytes.byteLength > 0) {
          try {
            const bytesOutcome = await bridge.stageFromBytes({
              bytes: readOutcome.bytes,
              fileName: displayName,
              mimeType: file.type || undefined,
              isImage,
              ...(options.sessionId ? { sessionId: options.sessionId } : {}),
            });
            if (bytesOutcome.success) {
              attachments.push(outcomeToDraftAttachment(bytesOutcome));
              continue;
            }
          } catch (error) {
            console.warn('[AttachmentIntake] stageFromBytes failed after eager File read:', {
              source: options.source,
              fileName: displayName,
              isImage,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        } else if (!readOutcome.ok) {
          console.warn('[AttachmentIntake] synchronous File.arrayBuffer() failed for protected container:', {
            source: options.source,
            fileName: displayName,
            isImage,
            path: nativePath,
            error: readOutcome.error instanceof Error
              ? `${readOutcome.error.name}: ${readOutcome.error.message}`
              : String(readOutcome.error),
          });
        }
      }

      let outcome: AttachmentStageOutcome;
      try {
        outcome = await bridge.stageFromPath({
          filePath: nativePath,
          source: options.source,
          fileName: displayName,
          mimeType: file.type || undefined,
          allowClipboardFallback,
          ...(options.sessionId ? { sessionId: options.sessionId } : {}),
          ...(options.workspaceDir ? { workspaceDir: options.workspaceDir } : {}),
        });
      } catch (error) {
        outcome = {
          success: false,
          errorCode: AttachmentIntakeErrorCode.ReadFailed,
          error: error instanceof Error ? error.message : 'Failed to stage file',
          path: nativePath,
          ...(isProtectedContainer ? { isProtectedContainer: true } : {}),
        };
      }

      if (outcome.success) {
        attachments.push(outcomeToDraftAttachment(outcome));
        continue;
      }

      // Secondary universal fallback for non-eager files (e.g. `~/Downloads` or
      // single pasted images whose clipboard buffer was overwritten before IPC).
      if (!eagerRead && outcome.errorCode !== AttachmentIntakeErrorCode.TooLarge && withinBlobFallbackLimit) {
        try {
          const bytes = await readBytes(file);
          if (bytes.byteLength > 0) {
            const bytesOutcome = await bridge.stageFromBytes({
              bytes,
              fileName: displayName,
              mimeType: file.type || undefined,
              isImage,
              ...(options.sessionId ? { sessionId: options.sessionId } : {}),
            });
            if (bytesOutcome.success) {
              attachments.push(outcomeToDraftAttachment(bytesOutcome));
              continue;
            }
          }
        } catch (error) {
          console.warn('[AttachmentIntake] fallback File.arrayBuffer() failed:', {
            source: options.source,
            fileName: displayName,
            isImage,
            path: nativePath,
            error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          });
        }
      }

      errors.push({
        code: outcome.errorCode,
        fileName: displayName,
        message: outcome.error,
        path: outcome.path ?? nativePath,
        ...(outcome.isProtectedContainer || isProtectedContainer ? { isProtectedContainer: true } : {}),
      });
      continue;
    }

    // No native path (screenshot, copied browser image, virtual drag/drop).
    let bytes: Uint8Array | null = null;
    if (eagerRead) {
      const readOutcome = await eagerRead;
      if (readOutcome.ok) {
        bytes = readOutcome.bytes;
      }
    } else {
      try {
        bytes = await readBytes(file);
      } catch {
        bytes = null;
      }
    }

    if (bytes && bytes.byteLength > 0) {
      try {
        const bytesOutcome = await bridge.stageFromBytes({
          bytes,
          fileName: displayName,
          mimeType: file.type || undefined,
          isImage,
          ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        });
        if (bytesOutcome.success) {
          attachments.push(outcomeToDraftAttachment(bytesOutcome));
          continue;
        }
        errors.push({
          code: bytesOutcome.errorCode,
          fileName: displayName,
          message: bytesOutcome.error,
        });
        continue;
      } catch (error) {
        errors.push({
          code: AttachmentIntakeErrorCode.StageFailed,
          fileName: displayName,
          message: error instanceof Error ? error.message : 'Failed to stage attachment',
        });
        continue;
      }
    }

    if (allowClipboardFallback) {
      try {
        const clipOutcome = await bridge.stageFromClipboard({
          preferredName: displayName,
          ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        });
        if (clipOutcome.success) {
          attachments.push(outcomeToDraftAttachment(clipOutcome));
          continue;
        }
        errors.push({
          code: clipOutcome.errorCode,
          fileName: displayName,
          message: clipOutcome.error,
        });
        continue;
      } catch (error) {
        errors.push({
          code: AttachmentIntakeErrorCode.ReadFailed,
          fileName: displayName,
          message: error instanceof Error ? error.message : 'Failed to read clipboard image',
        });
        continue;
      }
    }

    errors.push({
      code: AttachmentIntakeErrorCode.ReadFailed,
      fileName: displayName,
      message: 'Failed to read attachment bytes',
    });
  }

  return { attachments, errors };
}

/**
 * Unified ingestion for OS file-picker paths (`dialog.selectFiles`).
 */
export async function intakeNativePaths(options: {
  paths: readonly string[];
  sessionId?: string;
  workspaceDir?: string;
  bridge?: AttachmentIntakeBridge | null;
}): Promise<AttachmentIntakeResult> {
  if (options.paths.length === 0) {
    return { attachments: [], errors: [] };
  }
  const bridge = options.bridge === undefined ? getDefaultBridge() : options.bridge;
  if (!bridge) {
    return {
      attachments: [],
      errors: [{
        code: AttachmentIntakeErrorCode.StageFailed,
        fileName: getFileBaseName(options.paths[0]),
        message: 'Attachment bridge is unavailable',
      }],
    };
  }

  const attachments: DraftAttachment[] = [];
  const errors: AttachmentIntakeError[] = [];

  for (const filePath of options.paths) {
    const trimmed = filePath.trim();
    if (!trimmed) continue;
    const displayName = getFileBaseName(trimmed);
    try {
      const outcome = await bridge.stageFromPath({
        filePath: trimmed,
        source: AttachmentIntakeSource.Picker,
        fileName: displayName,
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        ...(options.workspaceDir ? { workspaceDir: options.workspaceDir } : {}),
      });
      if (outcome.success) {
        attachments.push(outcomeToDraftAttachment(outcome));
      } else {
        errors.push({
          code: outcome.errorCode,
          fileName: displayName,
          message: outcome.error,
          path: outcome.path ?? trimmed,
          ...(outcome.isProtectedContainer ? { isProtectedContainer: true } : {}),
        });
      }
    } catch (error) {
      errors.push({
        code: AttachmentIntakeErrorCode.ReadFailed,
        fileName: displayName,
        message: error instanceof Error ? error.message : 'Failed to stage selected file',
        path: trimmed,
      });
    }
  }

  return { attachments, errors };
}

export async function openAttachmentPermissionSettings(
  error: Pick<AttachmentIntakeError, 'isProtectedContainer'>,
  bridge?: AttachmentIntakeBridge | null,
): Promise<boolean> {
  const resolvedBridge = bridge === undefined ? getDefaultBridge() : bridge;
  if (!resolvedBridge?.openPermissionSettings) return false;
  const pane = error.isProtectedContainer
    ? AttachmentPermissionSettingsPane.FullDiskAccess
    : AttachmentPermissionSettingsPane.FilesAndFolders;
  try {
    const result = await resolvedBridge.openPermissionSettings({ pane });
    return Boolean(result.success);
  } catch {
    return false;
  }
}

export async function pickAccessibleAttachmentFiles(options: {
  defaultPath?: string;
  fileName?: string;
  sessionId?: string;
  workspaceDir?: string;
  bridge?: AttachmentIntakeBridge | null;
}): Promise<AttachmentIntakeResult & { canceled: boolean }> {
  const resolvedBridge = options.bridge === undefined ? getDefaultBridge() : options.bridge;
  if (!resolvedBridge?.pickAccessibleFile) {
    return { attachments: [], errors: [], canceled: true };
  }
  try {
    const response = await resolvedBridge.pickAccessibleFile({
      ...(options.defaultPath ? { defaultPath: options.defaultPath } : {}),
      ...(options.fileName ? { fileName: options.fileName } : {}),
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options.workspaceDir ? { workspaceDir: options.workspaceDir } : {}),
    });
    if (!response.success || response.canceled) {
      return { attachments: [], errors: [], canceled: true };
    }
    const attachments: DraftAttachment[] = [];
    const errors: AttachmentIntakeError[] = [];
    for (const outcome of response.outcomes ?? []) {
      if (outcome.success) {
        attachments.push(outcomeToDraftAttachment(outcome));
      } else {
        errors.push({
          code: outcome.errorCode,
          fileName: outcome.path ? getFileBaseName(outcome.path) : (options.fileName || 'attachment'),
          message: outcome.error,
          path: outcome.path,
          ...(outcome.isProtectedContainer ? { isProtectedContainer: true } : {}),
        });
      }
    }
    return { attachments, errors, canceled: false };
  } catch (error) {
    return {
      attachments: [],
      errors: [{
        code: AttachmentIntakeErrorCode.ReadFailed,
        fileName: options.fileName || 'attachment',
        message: error instanceof Error ? error.message : 'Failed to pick file',
        path: options.defaultPath,
      }],
      canceled: false,
    };
  }
}

export function discardStagedAttachment(
  attachment: Pick<DraftAttachment, 'stageId' | 'path'> | undefined,
  bridge?: AttachmentIntakeBridge | null,
): void {
  if (!attachment) return;
  const stageId = attachment.stageId ?? extractStageIdFromPath(attachment.path);
  if (!stageId) return;
  const resolvedBridge = bridge === undefined ? getDefaultBridge() : bridge;
  if (!resolvedBridge) return;
  void resolvedBridge.discardStaged({ stageId }).catch(() => undefined);
}

export async function readDurableImageDataUrl(
  sessionId: string,
  attachment: DshImageAttachmentRef,
  bridge?: AttachmentIntakeBridge | null,
): Promise<string | null> {
  const resolvedBridge = bridge === undefined ? getDefaultBridge() : bridge;
  if (!resolvedBridge?.readDurableImage) return null;
  try {
    const result = await resolvedBridge.readDurableImage({ sessionId, attachment });
    return result.success && result.dataUrl ? result.dataUrl : null;
  } catch {
    return null;
  }
}

export function formatAttachmentIntakeError(
  error: AttachmentIntakeError,
  translate: (key: string) => string,
): string {
  const key = (() => {
    switch (error.code) {
      case AttachmentIntakeErrorCode.PermissionDenied:
        return 'coworkAttachmentPermissionDenied';
      case AttachmentIntakeErrorCode.NotFound:
        return 'coworkAttachmentNotFound';
      case AttachmentIntakeErrorCode.TooLarge:
        return 'coworkAttachmentTooLarge';
      case AttachmentIntakeErrorCode.Empty:
        return 'coworkAttachmentEmpty';
      case AttachmentIntakeErrorCode.ClipboardConcealed:
        return 'coworkAttachmentClipboardConcealed';
      default:
        return 'coworkAttachmentReadFailed';
    }
  })();
  return translate(key).replace('{name}', error.fileName);
}
