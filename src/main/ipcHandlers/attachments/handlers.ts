import fs from 'node:fs/promises';
import path from 'node:path';

import type { IpcMain, IpcMainInvokeEvent } from 'electron';

import {
  AttachmentIntakeErrorCode,
  AttachmentIntakeSource,
  AttachmentIpcChannel,
  AttachmentPermissionSettingsPane,
  AttachmentStageResultKind,
  DSH_MAX_IMAGE_ATTACHMENT_BYTES,
  DSH_MAX_STAGED_FILE_BYTES,
  isImageFilePath,
  isImageMimeType,
} from '../../../shared/attachments/constants';
import type {
  AttachmentStageOutcome,
  DiscardStagedRequest,
  DshFileAttachmentRef,
  OpenAttachmentPermissionSettingsRequest,
  OpenAttachmentPermissionSettingsResponse,
  PickAccessibleFileRequest,
  PickAccessibleFileResponse,
  ReadDurableImageRequest,
  ReadDurableImageResponse,
  StageFromBytesRequest,
  StageFromClipboardRequest,
  StageFromPathRequest,
} from '../../../shared/attachments/types';
import {
  type ClipboardBackend,
  readClipboardImageBytes,
} from '../../libs/attachments/clipboardImageReader';
import type {
  CoworkAttachmentStageService,
  DshAttachmentUploader,
} from '../../libs/attachments/coworkAttachmentStageService';
import { resolveDshLocalFileAttachmentPath } from '../../libs/attachments/dshLocalAttachmentReader';
import {
  classifyFsErrorCode,
  isProtectedAppContainerPath,
  probeNativePath,
  shouldStageReadableFileAttachment,
} from '../../libs/attachments/pathAccess';

export interface AttachmentHandlerDeps {
  stageService: CoworkAttachmentStageService;
  dshHomeDir?: string;
  clipboard: ClipboardBackend;
  platform?: NodeJS.Platform;
  /** Optional lookup for active DSH session context to enable eager background upload. */
  resolvePreUploadTarget?: (coworkSessionId: string) => Promise<{
    dshSessionId: string;
    uploader: DshAttachmentUploader;
  } | null>;
  /** Reads a persisted DSH ImageAttachmentRef for full-size preview or re-edit. */
  readDurableImage?: (
    coworkSessionId: string,
    attachment: Record<string, unknown>,
  ) => Promise<{ data?: string; mediaType?: string } | null>;
  /** Opens macOS System Settings deep links for privacy permission recovery. */
  openExternal?: (url: string) => Promise<void>;
  /** Opens a native OS file picker so macOS Powerbox grants read access to the chosen file. */
  showOpenDialog?: (
    event: IpcMainInvokeEvent,
    options: { defaultPath?: string; title?: string },
  ) => Promise<{ canceled: boolean; filePaths: string[] }>;
}

const MAC_PERMISSION_SETTINGS_URLS: Record<AttachmentPermissionSettingsPane, readonly string[]> = {
  [AttachmentPermissionSettingsPane.FullDiskAccess]: [
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  ],
  [AttachmentPermissionSettingsPane.FilesAndFolders]: [
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_FilesAndFolders',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
  ],
};

const DURABLE_IMAGE_CACHE_MAX_ENTRIES = 24;

function triggerOptionalPreUpload(
  deps: AttachmentHandlerDeps,
  sessionId: string | undefined,
  stageId: string,
): void {
  if (!sessionId || !deps.resolvePreUploadTarget) return;
  void deps.resolvePreUploadTarget(sessionId)
    .then((target) => {
      if (!target) return;
      return deps.stageService.preUploadForSession({
        stageId,
        dshSessionId: target.dshSessionId,
        uploader: target.uploader,
      });
    })
    .catch((): void => {});
}

export function registerAttachmentHandlers(
  ipc: Pick<IpcMain, 'handle'>,
  deps: AttachmentHandlerDeps,
): void {
  const platform = deps.platform ?? process.platform;
  const durableImageCache = new Map<string, { dataUrl: string; mimeType: string }>();

  const stageClipboardImage = async (
    preferredName: string | undefined,
    sessionId: string | undefined,
  ): Promise<AttachmentStageOutcome> => {
    const read = readClipboardImageBytes(deps.clipboard, platform);
    if ('errorCode' in read) {
      return {
        success: false,
        errorCode: read.errorCode,
        error: read.error,
      };
    }
    const staged = await deps.stageService.stageBytes({
      bytes: read.bytes,
      fileName: preferredName,
      mimeType: read.mimeType,
      isImage: true,
    });
    if ('errorCode' in staged) {
      return {
        success: false,
        errorCode: staged.errorCode,
        error: staged.error,
      };
    }
    triggerOptionalPreUpload(deps, sessionId, staged.staged.stageId);
    return {
      success: true,
      resultKind: AttachmentStageResultKind.Staged,
      staged: staged.staged,
    };
  };

  const stageSinglePath = async (
    request?: StageFromPathRequest,
  ): Promise<AttachmentStageOutcome> => {
    const rawPath = typeof request?.filePath === 'string' ? request.filePath.trim() : '';
    if (!rawPath) {
      return {
        success: false,
        errorCode: AttachmentIntakeErrorCode.NotFound,
        error: 'Missing file path',
      };
    }

    const source = request?.source ?? AttachmentIntakeSource.Unknown;
    const fileName = request?.fileName?.trim() || path.basename(rawPath);
    const fileIsImage = isImageFilePath(rawPath)
      || isImageFilePath(fileName)
      || isImageMimeType(request?.mimeType);
    const isProtectedContainer = isProtectedAppContainerPath(rawPath, { platform });
    const allowClipboard = Boolean(request?.allowClipboardFallback)
      && source === AttachmentIntakeSource.Paste
      && fileIsImage;

    // On macOS, pasting an image from sandboxed apps like WeChat carries a file URL
    // inside `~/Library/Containers/<bundleId>/...`. Skip `fs.open()` entirely so we
    // avoid both `EPERM` and the intrusive macOS TCC "access data from other apps" prompt.
    if (allowClipboard && isProtectedContainer) {
      const clipOutcome = await stageClipboardImage(fileName, request?.sessionId);
      if (clipOutcome.success) {
        return clipOutcome;
      }
      console.warn('[Attachments] Protected container pasted image could not be read from clipboard:', {
        source,
        fileName,
        path: rawPath,
        error: 'error' in clipOutcome ? clipOutcome.error : 'unknown',
      });
      return {
        success: false,
        errorCode: AttachmentIntakeErrorCode.PermissionDenied,
        error: ('error' in clipOutcome ? clipOutcome.error : '') || 'Protected app container image could not be read from clipboard',
        path: rawPath,
        isProtectedContainer: true,
      };
    }

    const probe = await probeNativePath(rawPath);
    if (probe.isDirectory) {
      return {
        success: true,
        resultKind: AttachmentStageResultKind.PathReference,
        path: probe.resolvedPath,
        name: path.basename(probe.resolvedPath),
        isDirectory: true,
      };
    }

    if (!probe.readable) {
      if (allowClipboard) {
        const clipOutcome = await stageClipboardImage(fileName, request?.sessionId);
        if (clipOutcome.success) {
          return clipOutcome;
        }
      }
      const errorCode = probe.errorCode ?? AttachmentIntakeErrorCode.ReadFailed;
      console.warn('[Attachments] stageFromPath unreadable:', {
        source,
        fileName,
        isImage: fileIsImage,
        isProtectedContainer,
        errorCode,
        path: probe.resolvedPath,
        detail: probe.errorMessage,
      });
      return {
        success: false,
        errorCode,
        error: probe.errorMessage ?? 'File cannot be read',
        path: probe.resolvedPath,
        ...(isProtectedContainer ? { isProtectedContainer: true } : {}),
      };
    }

    // Non-image readable local files:
    // - Files inside macOS app containers or outside the active workspace (<= 50 MiB)
    //   stage verbatim into DSH `$DSH_HOME/attachments/v1/files/` so Seatbelt sandboxes
    //   (`workspace-write` / `read-only`) can always read them.
    // - Workspace-local files stay lightweight `PathReference`s (zero copy, editable in place).
    if (!fileIsImage) {
      const shouldStageVerbatim = request.commandAttachment === true || shouldStageReadableFileAttachment({
        resolvedPath: probe.resolvedPath,
        source,
        workspaceDir: request?.workspaceDir,
        byteSize: probe.size,
        platform,
      });
      if (!shouldStageVerbatim) {
        return {
          success: true,
          resultKind: AttachmentStageResultKind.PathReference,
          path: probe.resolvedPath,
          name: path.basename(probe.resolvedPath),
          isDirectory: false,
          ...(typeof probe.size === 'number' ? { byteSize: probe.size } : {}),
        };
      }
      if (typeof probe.size === 'number' && probe.size > DSH_MAX_STAGED_FILE_BYTES) {
        return {
          success: false,
          errorCode: AttachmentIntakeErrorCode.TooLarge,
          error: `File exceeds the ${Math.floor(DSH_MAX_STAGED_FILE_BYTES / (1024 * 1024))}MB limit`,
          path: probe.resolvedPath,
        };
      }
      let fileBytes: Buffer;
      try {
        fileBytes = await fs.readFile(probe.resolvedPath);
      } catch (error) {
        const errorCode = classifyFsErrorCode(error);
        console.warn('[Attachments] stageFromPath readFile failed for non-image:', {
          source,
          fileName,
          isProtectedContainer,
          errorCode,
          path: probe.resolvedPath,
          detail: error instanceof Error ? error.message : String(error),
        });
        return {
          success: false,
          errorCode,
          error: error instanceof Error ? error.message : 'Failed to read file',
          path: probe.resolvedPath,
          ...(isProtectedContainer ? { isProtectedContainer: true } : {}),
        };
      }
      const stagedFile = await deps.stageService.stageBytes({
        bytes: fileBytes,
        fileName,
        mimeType: request?.mimeType,
        isImage: false,
        // Never persist an external app container path as a local path reference.
        ...(isProtectedContainer ? {} : { sourceLocalPath: probe.resolvedPath }),
      });
      if ('errorCode' in stagedFile) {
        return {
          success: false,
          errorCode: stagedFile.errorCode,
          error: stagedFile.error,
          path: probe.resolvedPath,
        };
      }
      triggerOptionalPreUpload(deps, request?.sessionId, stagedFile.staged.stageId);
      console.info('[Attachments] staged non-image from path:', {
        source,
        fileName: stagedFile.staged.name,
        byteSize: stagedFile.staged.byteSize,
        isProtectedContainer,
      });
      return {
        success: true,
        resultKind: AttachmentStageResultKind.Staged,
        staged: stagedFile.staged,
      };
    }

    if (typeof probe.size === 'number' && probe.size > DSH_MAX_IMAGE_ATTACHMENT_BYTES) {
      return {
        success: false,
        errorCode: AttachmentIntakeErrorCode.TooLarge,
        error: `Image exceeds the ${Math.floor(DSH_MAX_IMAGE_ATTACHMENT_BYTES / (1024 * 1024))}MB limit`,
        path: probe.resolvedPath,
      };
    }

    let bytes: Buffer;
    try {
      bytes = await fs.readFile(probe.resolvedPath);
    } catch (error) {
      if (allowClipboard) {
        const clipOutcome = await stageClipboardImage(fileName, request?.sessionId);
        if (clipOutcome.success) {
          return clipOutcome;
        }
      }
      const errorCode = classifyFsErrorCode(error);
      console.warn('[Attachments] stageFromPath readFile failed for image:', {
        source,
        fileName,
        isProtectedContainer,
        errorCode,
        path: probe.resolvedPath,
        detail: error instanceof Error ? error.message : String(error),
      });
      return {
        success: false,
        errorCode,
        error: error instanceof Error ? error.message : 'Failed to read image file',
        path: probe.resolvedPath,
        ...(isProtectedContainer ? { isProtectedContainer: true } : {}),
      };
    }

    const staged = await deps.stageService.stageBytes({
      bytes,
      fileName,
      mimeType: request?.mimeType,
      isImage: true,
      ...(isProtectedContainer ? {} : { sourceLocalPath: probe.resolvedPath }),
    });
    if ('errorCode' in staged) {
      return {
        success: false,
        errorCode: staged.errorCode,
        error: staged.error,
        path: probe.resolvedPath,
      };
    }
    triggerOptionalPreUpload(deps, request?.sessionId, staged.staged.stageId);
    return {
      success: true,
      resultKind: AttachmentStageResultKind.Staged,
      staged: staged.staged,
    };
  };

  ipc.handle(
    AttachmentIpcChannel.StageFromPath,
    async (_event, request?: StageFromPathRequest): Promise<AttachmentStageOutcome> => (
      stageSinglePath(request)
    ),
  );

  ipc.handle(
    AttachmentIpcChannel.StageFromClipboard,
    async (_event, request?: StageFromClipboardRequest): Promise<AttachmentStageOutcome> => (
      stageClipboardImage(request?.preferredName, request?.sessionId)
    ),
  );

  ipc.handle(
    AttachmentIpcChannel.StageFromBytes,
    async (_event, request?: StageFromBytesRequest): Promise<AttachmentStageOutcome> => {
      if (!request?.bytes) {
        return {
          success: false,
          errorCode: AttachmentIntakeErrorCode.Empty,
          error: 'Missing attachment bytes',
        };
      }
      const bytes = Buffer.isBuffer(request.bytes)
        ? request.bytes
        : Buffer.from(request.bytes instanceof Uint8Array ? request.bytes : Uint8Array.from(request.bytes));
      const staged = await deps.stageService.stageBytes({
        bytes,
        fileName: request.fileName,
        mimeType: request.mimeType,
        isImage: request.isImage,
        sourceLocalPath: request.sourceLocalPath,
      });
      if ('errorCode' in staged) {
        return {
          success: false,
          errorCode: staged.errorCode,
          error: staged.error,
        };
      }
      triggerOptionalPreUpload(deps, request.sessionId, staged.staged.stageId);
      console.info('[Attachments] staged from bytes:', {
        kind: staged.staged.kind,
        fileName: staged.staged.name,
        byteSize: staged.staged.byteSize,
      });
      return {
        success: true,
        resultKind: AttachmentStageResultKind.Staged,
        staged: staged.staged,
      };
    },
  );

  ipc.handle(
    AttachmentIpcChannel.DiscardStaged,
    async (_event, request?: DiscardStagedRequest): Promise<{ success: boolean }> => {
      if (typeof request?.stageId === 'string' && request.stageId.trim()) {
        await deps.stageService.discard(request.stageId.trim());
      }
      return { success: true };
    },
  );

  ipc.handle(
    AttachmentIpcChannel.ResolveDurableFilePath,
    async (_event, ref?: DshFileAttachmentRef): Promise<string | null> => {
      if (!deps.dshHomeDir || typeof ref?.attachmentId !== 'string' || typeof ref.name !== 'string') return null;
      const filePath = resolveDshLocalFileAttachmentPath(deps.dshHomeDir, ref);
      if (!filePath) return null;
      const stat = await fs.stat(filePath).catch((): null => null);
      return stat?.isFile() ? filePath : null;
    },
  );

  ipc.handle(
    AttachmentIpcChannel.ReadDurableImage,
    async (_event, request?: ReadDurableImageRequest): Promise<ReadDurableImageResponse> => {
      const sessionId = request?.sessionId?.trim() ?? '';
      const attachment = request?.attachment;
      if (!sessionId || !attachment?.attachmentId) {
        return { success: false, error: 'Missing attachment reference' };
      }
      const cacheKey = `${attachment.attachmentId}:${attachment.mediaType}`;
      const cached = durableImageCache.get(cacheKey);
      if (cached) {
        // Refresh LRU order.
        durableImageCache.delete(cacheKey);
        durableImageCache.set(cacheKey, cached);
        return { success: true, dataUrl: cached.dataUrl, mimeType: cached.mimeType };
      }
      if (!deps.readDurableImage) {
        return { success: false, error: 'Durable attachment reader is unavailable' };
      }
      try {
        const result = await deps.readDurableImage(
          sessionId,
          attachment as unknown as Record<string, unknown>,
        );
        if (!result?.data) {
          return { success: false, error: 'Attachment could not be loaded from DSH' };
        }
        const mimeType = result.mediaType || attachment.mediaType || 'image/png';
        const dataUrl = `data:${mimeType};base64,${result.data}`;
        if (durableImageCache.size >= DURABLE_IMAGE_CACHE_MAX_ENTRIES) {
          const oldestKey = durableImageCache.keys().next().value;
          if (oldestKey) durableImageCache.delete(oldestKey);
        }
        durableImageCache.set(cacheKey, { dataUrl, mimeType });
        return { success: true, dataUrl, mimeType };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to read durable image',
        };
      }
    },
  );

  ipc.handle(
    AttachmentIpcChannel.OpenPermissionSettings,
    async (
      _event,
      request?: OpenAttachmentPermissionSettingsRequest,
    ): Promise<OpenAttachmentPermissionSettingsResponse> => {
      if (platform !== 'darwin' || !deps.openExternal) {
        return { success: false, error: 'System permission settings deep link is unavailable' };
      }
      const pane = request?.pane === AttachmentPermissionSettingsPane.FilesAndFolders
        ? AttachmentPermissionSettingsPane.FilesAndFolders
        : AttachmentPermissionSettingsPane.FullDiskAccess;
      const urls = MAC_PERMISSION_SETTINGS_URLS[pane];
      let lastError: unknown;
      for (const url of urls) {
        try {
          await deps.openExternal(url);
          return { success: true };
        } catch (error) {
          lastError = error;
        }
      }
      return {
        success: false,
        error: lastError instanceof Error ? lastError.message : 'Failed to open System Settings',
      };
    },
  );

  ipc.handle(
    AttachmentIpcChannel.PickAccessibleFile,
    async (
      event,
      request?: PickAccessibleFileRequest,
    ): Promise<PickAccessibleFileResponse> => {
      if (!deps.showOpenDialog) {
        return { success: false, outcomes: [], error: 'File picker is unavailable' };
      }
      let defaultPath: string | undefined;
      const rawDefault = request?.defaultPath?.trim();
      if (rawDefault) {
        const candidateDir = path.dirname(rawDefault);
        const dirExists = await fs.stat(candidateDir)
          .then((stat): boolean => stat.isDirectory())
          .catch((): boolean => false);
        if (dirExists) {
          defaultPath = candidateDir;
        }
      }
      try {
        const picked = await deps.showOpenDialog(event, {
          ...(defaultPath ? { defaultPath } : {}),
          ...(request?.fileName ? { title: request.fileName } : {}),
        });
        if (picked.canceled || !picked.filePaths.length) {
          return { success: true, canceled: true, outcomes: [] };
        }
        const outcomes: AttachmentStageOutcome[] = [];
        for (const filePath of picked.filePaths) {
          outcomes.push(await stageSinglePath({
            filePath,
            source: AttachmentIntakeSource.Picker,
            sessionId: request?.sessionId,
            workspaceDir: request?.workspaceDir,
          }));
        }
        return { success: true, outcomes };
      } catch (error) {
        return {
          success: false,
          outcomes: [],
          error: error instanceof Error ? error.message : 'Failed to open file picker',
        };
      }
    },
  );
}
