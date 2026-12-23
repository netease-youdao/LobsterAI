import fs from 'node:fs';
import path from 'node:path';

import { ipcMain } from 'electron';

import {
  ArtifactWorkspaceIpc,
  BlankDocumentKind,
  type CreateBlankDocumentRequest,
  type CreateBlankDocumentResponse,
  type ListWorkspaceDirectoryRequest,
  type ListWorkspaceDirectoryResponse,
  type ProbeGitWorkspaceRequest,
  type ProbeGitWorkspaceResponse,
  type RenameArtifactFileRequest,
  type RenameArtifactFileResponse,
} from '../../../shared/artifactPreview/blankDocument';
import { t } from '../../i18n';
import type { LibraryFileAccessPolicy } from '../../library/libraryFileAccess';
import { createBlankDocumentInDirectory } from '../../office/blankDocuments';
import { workspaceErrorMessage } from './errors';
import { EMPTY_GIT_PROBE, probeGitWorkspaceDirectory } from './gitProbe';
import { listWorkspaceDirectoryEntries } from './listDirectory';
import { renameLocalFileInPlace } from './renameFile';

const VALID_KINDS = new Set<string>(Object.values(BlankDocumentKind));

export interface ArtifactWorkspaceHandlerDeps {
  capture: LibraryFileAccessPolicy['capture'];
  getSessionCwd: (sessionId: string) => string | undefined;
  getDefaultCwd: () => string | undefined;
}

function resolveTargetDirectory(
  deps: ArtifactWorkspaceHandlerDeps,
  operation: ArtifactWorkspaceIpc,
  sessionId?: string,
  cwd?: string,
): { directory: string } | { success: false; error: string } {
  // A supplied session ID must never fall back to a caller-provided or default directory.
  const candidate = sessionId !== undefined
    ? typeof sessionId === 'string' && sessionId.trim() && deps.getSessionCwd(sessionId.trim())?.trim()
    : (typeof cwd === 'string' ? cwd.trim() : '') || deps.getDefaultCwd()?.trim();
  if (candidate && path.isAbsolute(candidate)) return { directory: candidate };
  const source = sessionId !== undefined ? 'session' : cwd ? 'explicit' : 'default';
  console.debug(`[ArtifactWorkspace] ${operation} failed to resolve directory (source=${source}).`);
  return {
    success: false,
    error: sessionId !== undefined ? t('workspaceSessionUnavailable') : t('workspaceDirectoryInvalid'),
  };
}

export function registerArtifactWorkspaceHandlers(deps: ArtifactWorkspaceHandlerDeps): void {
  ipcMain.handle(
    ArtifactWorkspaceIpc.CreateBlankDocument,
    async (_event, input: CreateBlankDocumentRequest): Promise<CreateBlankDocumentResponse> => {
      try {
        if (!input || !VALID_KINDS.has(input.kind)) {
          return { success: false, error: 'Unsupported blank document kind' };
        }
        const target = resolveTargetDirectory(deps, ArtifactWorkspaceIpc.CreateBlankDocument, input.sessionId, input.cwd);
        if ('error' in target) return target;
        const { directory } = target;
        // A fresh workspace directory may be created by this operation.
        let ancestor = directory;
        while (!fs.existsSync(ancestor) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
        const lease = deps.capture(ancestor);
        const created = await createBlankDocumentInDirectory(directory, input.kind, input.baseName, () => lease.assertAllowed(directory));
        lease.assertAllowed(directory);
        return { success: true, filePath: created.filePath, fileName: created.fileName };
      } catch (error) {
        console.error('[ArtifactWorkspace] Failed to create blank document:', error);
        return {
          success: false,
          error: workspaceErrorMessage(error, t('workspaceCreateDocumentFailed')),
        };
      }
    },
  );

  ipcMain.handle(
    ArtifactWorkspaceIpc.ProbeGitWorkspace,
    async (_event, input: ProbeGitWorkspaceRequest): Promise<ProbeGitWorkspaceResponse> => {
      const target = resolveTargetDirectory(deps, ArtifactWorkspaceIpc.ProbeGitWorkspace, input?.sessionId, input?.cwd);
      if ('error' in target) return EMPTY_GIT_PROBE;
      const { directory } = target;
      try {
        const lease = deps.capture(directory);
        const result = await probeGitWorkspaceDirectory(directory);
        lease.assertAllowed();
        return result;
      } catch { return EMPTY_GIT_PROBE; }
    },
  );

  ipcMain.handle(
    ArtifactWorkspaceIpc.RenameFile,
    async (_event, input: RenameArtifactFileRequest): Promise<RenameArtifactFileResponse> => {
      if (!input || typeof input.filePath !== 'string' || typeof input.newBaseName !== 'string') {
        return { success: false, error: 'Invalid rename request' };
      }
      try {
        const lease = deps.capture(input.filePath);
        return await renameLocalFileInPlace(input.filePath, input.newBaseName, () => lease.assertAllowed());
      } catch (error) { return { success: false, error: String(error) }; }
    },
  );

  ipcMain.handle(
    ArtifactWorkspaceIpc.ListDirectory,
    async (_event, input?: ListWorkspaceDirectoryRequest): Promise<ListWorkspaceDirectoryResponse> => {
      const target = resolveTargetDirectory(deps, ArtifactWorkspaceIpc.ListDirectory, input?.sessionId, input?.cwd);
      if ('error' in target) return target;
      const { directory: rootDirectory } = target;
      try {
        const lease = deps.capture(rootDirectory);
        const result = await listWorkspaceDirectoryEntries(rootDirectory, {
          targetPath: input?.targetPath, includeHidden: input?.includeHidden, assertAllowed: lease.assertAllowed,
        });
        lease.assertAllowed();
        return result;
      } catch (error) {
        console.debug(`[ArtifactWorkspace] Directory access failed (sessionBound=${input?.sessionId !== undefined}).`);
        return { success: false, error: workspaceErrorMessage(error, t('workspaceDirectoryReadFailed')) };
      }
    },
  );
}
