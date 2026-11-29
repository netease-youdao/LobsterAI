import fs from 'node:fs/promises';
import path from 'node:path';

import {
  AttachmentIntakeErrorCode,
  AttachmentIntakeSource,
  DSH_MAX_AUTO_STAGE_FILE_BYTES,
  isProtectedMacOsContainerPath,
} from '../../../shared/attachments/constants';

export interface ProtectedContainerOptions {
  platform?: NodeJS.Platform;
  ownBundleIds?: readonly string[];
}

export interface NativePathProbeResult {
  readable: boolean;
  isFile: boolean;
  isDirectory: boolean;
  resolvedPath: string;
  size?: number;
  errorCode?: AttachmentIntakeErrorCode;
  errorMessage?: string;
}

export function isProtectedAppContainerPath(
  filePath: string,
  options: ProtectedContainerOptions = {},
): boolean {
  const platform = options.platform ?? process.platform;
  return isProtectedMacOsContainerPath(filePath, {
    platform,
    ownBundleIds: options.ownBundleIds,
  });
}

/**
 * Checks whether `targetPath` resides inside `directoryPath`.
 */
export function isPathWithinDirectory(
  targetPath: string,
  directoryPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const dirTrimmed = directoryPath?.trim() ?? '';
  const targetTrimmed = targetPath.trim();
  if (!dirTrimmed || !targetTrimmed) return false;
  const resolvedDir = path.resolve(dirTrimmed);
  const resolvedTarget = path.resolve(targetTrimmed);
  const lhs = platform === 'win32' ? resolvedDir.toLowerCase() : resolvedDir;
  const rhs = platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget;
  const rel = path.relative(lhs, rhs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Decides whether a readable non-image file should be staged verbatim into DSH's
 * durable `$DSH_HOME/attachments/v1/files/` store instead of remaining a raw local
 * `PathReference`.
 *
 * - Files inside macOS App Sandbox containers (`~/Library/Containers/...`) ALWAYS
 *   stage verbatim so Seatbelt sandboxes can read them and source temp purges do
 *   not break sessions.
 * - Files outside the active workspace (up to `DSH_MAX_AUTO_STAGE_FILE_BYTES`)
 *   also stage verbatim so `workspace-write` sessions can read dragged/pasted
 *   files (e.g. `~/Downloads/report.xlsx`) without sandbox denials.
 * - Files already inside the active workspace stay lightweight `PathReference`s
 *   (zero copy, editable in place, no size cap).
 */
export function shouldStageReadableFileAttachment(params: {
  resolvedPath: string;
  source: AttachmentIntakeSource;
  workspaceDir?: string;
  byteSize?: number;
  platform?: NodeJS.Platform;
}): boolean {
  const platform = params.platform ?? process.platform;
  if (isProtectedAppContainerPath(params.resolvedPath, { platform })) {
    return true;
  }
  const workspaceDir = params.workspaceDir?.trim();
  if (!workspaceDir) {
    return false;
  }
  if (params.source === AttachmentIntakeSource.Unknown) {
    return false;
  }
  if (isPathWithinDirectory(params.resolvedPath, workspaceDir, platform)) {
    return false;
  }
  if (typeof params.byteSize === 'number' && params.byteSize > DSH_MAX_AUTO_STAGE_FILE_BYTES) {
    return false;
  }
  return true;
}

export function classifyFsErrorCode(error: unknown): AttachmentIntakeErrorCode {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code;
  if (code === 'EPERM' || code === 'EACCES') {
    return AttachmentIntakeErrorCode.PermissionDenied;
  }
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return AttachmentIntakeErrorCode.NotFound;
  }
  return AttachmentIntakeErrorCode.ReadFailed;
}

/**
 * Verifies real file readability using `open('r')` rather than relying on `stat()`
 * alone — on macOS TCC-protected containers `stat()` often succeeds while `open()`
 * throws `EPERM`.
 */
export async function probeNativePath(filePath: string): Promise<NativePathProbeResult> {
  const trimmed = filePath.trim();
  const resolvedPath = path.resolve(trimmed);
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(resolvedPath);
  } catch (error) {
    return {
      readable: false,
      isFile: false,
      isDirectory: false,
      resolvedPath,
      errorCode: classifyFsErrorCode(error),
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  if (stat.isDirectory()) {
    return {
      readable: true,
      isFile: false,
      isDirectory: true,
      resolvedPath,
    };
  }

  if (!stat.isFile()) {
    return {
      readable: false,
      isFile: false,
      isDirectory: false,
      resolvedPath,
      errorCode: AttachmentIntakeErrorCode.UnsupportedType,
      errorMessage: 'Path is neither a regular file nor a directory',
    };
  }

  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(resolvedPath, 'r');
    return {
      readable: true,
      isFile: true,
      isDirectory: false,
      resolvedPath,
      size: stat.size,
    };
  } catch (error) {
    return {
      readable: false,
      isFile: true,
      isDirectory: false,
      resolvedPath,
      size: stat.size,
      errorCode: classifyFsErrorCode(error),
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await handle?.close().catch((): void => {});
  }
}
