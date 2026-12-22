import { t } from '../../i18n';
import { LibraryFileAccessError } from '../../library/libraryFileAccess';

const FileError = {
  Missing: 'ENOENT',
  NotDirectory: 'ENOTDIR',
  AccessDenied: 'EACCES',
  NotPermitted: 'EPERM',
  ReadOnly: 'EROFS',
} as const;

export function workspaceErrorMessage(error: unknown, fallback: string): string {
  const code = error instanceof LibraryFileAccessError ? error.fsCode : (error as NodeJS.ErrnoException)?.code;
  switch (code) {
    case FileError.Missing:
      return t('workspaceDirectoryMissing');
    case FileError.NotDirectory:
      return t('workspaceDirectoryInvalid');
    case FileError.AccessDenied:
    case FileError.NotPermitted:
    case FileError.ReadOnly:
      return t('workspaceDirectoryPermissionDenied');
    default:
      return error instanceof LibraryFileAccessError ? error.message : fallback;
  }
}
