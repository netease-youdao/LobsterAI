export const AttachmentIpcChannel = {
  StageFromPath: 'attachment:stageFromPath',
  StageFromClipboard: 'attachment:stageFromClipboard',
  StageFromBytes: 'attachment:stageFromBytes',
  DiscardStaged: 'attachment:discardStaged',
  ReadDurableImage: 'attachment:readDurableImage',
  ResolveDurableFilePath: 'attachment:resolveDurableFilePath',
  OpenPermissionSettings: 'attachment:openPermissionSettings',
  PickAccessibleFile: 'attachment:pickAccessibleFile',
} as const;
export type AttachmentIpcChannel =
  typeof AttachmentIpcChannel[keyof typeof AttachmentIpcChannel];

export const AttachmentPermissionSettingsPane = {
  FullDiskAccess: 'full_disk_access',
  FilesAndFolders: 'files_and_folders',
} as const;
export type AttachmentPermissionSettingsPane =
  typeof AttachmentPermissionSettingsPane[keyof typeof AttachmentPermissionSettingsPane];

export const AttachmentIntakeSource = {
  Paste: 'paste',
  Drop: 'drop',
  Picker: 'picker',
  Unknown: 'unknown',
} as const;
export type AttachmentIntakeSource =
  typeof AttachmentIntakeSource[keyof typeof AttachmentIntakeSource];

export const AttachmentIntakeErrorCode = {
  PermissionDenied: 'permission_denied',
  NotFound: 'not_found',
  TooLarge: 'too_large',
  UnsupportedType: 'unsupported_type',
  Empty: 'empty',
  ClipboardEmpty: 'clipboard_empty',
  ClipboardConcealed: 'clipboard_concealed',
  ReadFailed: 'read_failed',
  StageFailed: 'stage_failed',
} as const;
export type AttachmentIntakeErrorCode =
  typeof AttachmentIntakeErrorCode[keyof typeof AttachmentIntakeErrorCode];

export const StagedAttachmentKind = {
  Image: 'image',
  File: 'file',
} as const;
export type StagedAttachmentKind =
  typeof StagedAttachmentKind[keyof typeof StagedAttachmentKind];

export const AttachmentStageResultKind = {
  Staged: 'staged',
  PathReference: 'path_reference',
} as const;
export type AttachmentStageResultKind =
  typeof AttachmentStageResultKind[keyof typeof AttachmentStageResultKind];

export const DshImageMediaType = {
  Png: 'image/png',
  Jpeg: 'image/jpeg',
  Webp: 'image/webp',
  Gif: 'image/gif',
} as const;
export type DshImageMediaType =
  typeof DshImageMediaType[keyof typeof DshImageMediaType];

export const DshPersistedAttachmentKind = {
  Image: 'image',
  File: 'file',
} as const;
export type DshPersistedAttachmentKind =
  typeof DshPersistedAttachmentKind[keyof typeof DshPersistedAttachmentKind];

export const STAGED_ATTACHMENT_PATH_PREFIX = 'staged:';
export const ATTACHMENT_DRAFT_DIR_NAME = 'attachment-drafts';
export const ATTACHMENT_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** Aligns with DSH LocalAttachmentStore default single-image admission cap (50 MiB). */
export const DSH_MAX_IMAGE_ATTACHMENT_BYTES = 50 * 1024 * 1024;
/** Aligns with DSH LocalAttachmentStore default per-message image count cap. */
export const DSH_MAX_IMAGES_PER_MESSAGE = 20;
/** Aligns with DSH LocalAttachmentStore default aggregate image bytes cap (200 MiB). */
export const DSH_MAX_MESSAGE_IMAGE_BYTES = 200 * 1024 * 1024;
/** Bounded cap for verbatim staged non-image files uploaded via DSH fileUploads. */
export const DSH_MAX_STAGED_FILE_BYTES = 200 * 1024 * 1024;
/** Safe cap for auto-staging external non-image files and renderer File.arrayBuffer() fallback (50 MiB). */
export const DSH_MAX_AUTO_STAGE_FILE_BYTES = 50 * 1024 * 1024;
/** Max long-edge dimension of thumbnail previews sent to renderer/SQLite. */
export const ATTACHMENT_PREVIEW_MAX_DIMENSION = 512;
/** Images at or below this byte threshold can serve as their own preview without re-encoding. */
export const ATTACHMENT_PREVIEW_PASSTHROUGH_MAX_BYTES = 512 * 1024;

export const DSH_FILE_UPLOAD_ROUTE_PATH = '/api/session/uploadFileBinary';

/**
 * Matches macOS TCC-protected App Sandbox containers and Group Containers:
 *   /Users/<user>/Library/Containers/<bundleId>/...
 *   /Users/<user>/Library/Group Containers/<groupId>/...
 */
const MACOS_PROTECTED_CONTAINER_PATTERN =
  /^\/users\/[^/]+\/library\/(containers|group containers)\/([^/]+)(?:\/|$)/i;

const DEFAULT_OWN_MACOS_BUNDLE_IDS = new Set([
  'com.netease.lobsterai',
  'com.youdao.lobsterai',
]);

export function isProtectedMacOsContainerPath(
  filePath: string,
  options: { platform?: string; ownBundleIds?: readonly string[] } = {},
): boolean {
  if (options.platform && options.platform !== 'darwin') return false;
  const trimmed = filePath.trim();
  if (!trimmed) return false;
  const normalized = trimmed.replace(/\\/g, '/');
  const match = MACOS_PROTECTED_CONTAINER_PATTERN.exec(normalized);
  if (!match) return false;
  const containerId = match[2].toLowerCase();
  const ownIds = options.ownBundleIds
    ? new Set(options.ownBundleIds.map(id => id.toLowerCase()))
    : DEFAULT_OWN_MACOS_BUNDLE_IDS;
  return !ownIds.has(containerId);
}

const DSH_IMAGE_MEDIA_TYPE_SET = new Set<string>(Object.values(DshImageMediaType));

const IMAGE_FILE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.svg',
  '.tiff',
  '.tif',
  '.ico',
  '.avif',
]);

const MIME_BY_IMAGE_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

const EXTENSION_BY_IMAGE_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
  'image/tiff': '.tiff',
  'image/x-icon': '.ico',
  'image/avif': '.avif',
};

export function normalizeMimeType(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase().split(';')[0].trim();
}

export function isDshImageMediaType(value: string | undefined): value is DshImageMediaType {
  return DSH_IMAGE_MEDIA_TYPE_SET.has(normalizeMimeType(value));
}

export function isImageMimeType(value: string | undefined): boolean {
  const normalized = normalizeMimeType(value);
  return normalized.startsWith('image/');
}

export function isImageFilePath(filePath: string | undefined): boolean {
  if (!filePath) return false;
  const dotIndex = filePath.lastIndexOf('.');
  if (dotIndex === -1) return false;
  return IMAGE_FILE_EXTENSIONS.has(filePath.slice(dotIndex).toLowerCase());
}

export function inferImageMimeFromPath(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined;
  const dotIndex = filePath.lastIndexOf('.');
  if (dotIndex === -1) return undefined;
  return MIME_BY_IMAGE_EXTENSION[filePath.slice(dotIndex).toLowerCase()];
}

export function inferImageExtensionFromMime(mimeType: string | undefined): string {
  return EXTENSION_BY_IMAGE_MIME[normalizeMimeType(mimeType)] ?? '.png';
}

export function isStagedAttachmentPath(filePath: string | undefined): boolean {
  return typeof filePath === 'string' && filePath.startsWith(STAGED_ATTACHMENT_PATH_PREFIX);
}

export function makeStagedAttachmentPath(stageId: string): string {
  return `${STAGED_ATTACHMENT_PATH_PREFIX}${stageId}`;
}

export function extractStageIdFromPath(filePath: string | undefined): string | undefined {
  if (!isStagedAttachmentPath(filePath)) return undefined;
  const id = filePath!.slice(STAGED_ATTACHMENT_PATH_PREFIX.length).trim();
  return id || undefined;
}
