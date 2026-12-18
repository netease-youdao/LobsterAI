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
import type { LibraryFileAccessPolicy } from '../../library/libraryFileAccess';
import { createBlankDocumentInDirectory } from '../../office/blankDocuments';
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
  sessionId?: string,
  cwd?: string,
): string | undefined {
  const candidate = sessionId !== undefined
    ? typeof sessionId === 'string' && sessionId.trim() && deps.getSessionCwd(sessionId.trim())?.trim()
    : (typeof cwd === 'string' ? cwd.trim() : '') || deps.getDefaultCwd()?.trim();
  return candidate && path.isAbsolute(candidate) ? candidate : undefined;
}

export function registerArtifactWorkspaceHandlers(deps: ArtifactWorkspaceHandlerDeps): void {
  ipcMain.handle(
    ArtifactWorkspaceIpc.CreateBlankDocument,
    async (_event, input: CreateBlankDocumentRequest): Promise<CreateBlankDocumentResponse> => {
      try {
        if (!input || !VALID_KINDS.has(input.kind)) {
          return { success: false, error: 'Unsupported blank document kind' };
        }
        const directory = resolveTargetDirectory(deps, input.sessionId, input.cwd);
        if (!directory) {
          return { success: false, error: 'No valid working directory available' };
        }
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
          error: error instanceof Error ? error.message : 'Failed to create blank document',
        };
      }
    },
  );

  ipcMain.handle(
    ArtifactWorkspaceIpc.ProbeGitWorkspace,
    async (_event, input: ProbeGitWorkspaceRequest): Promise<ProbeGitWorkspaceResponse> => {
      const directory = resolveTargetDirectory(deps, input?.sessionId, input?.cwd);
      if (!directory) return EMPTY_GIT_PROBE;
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
      const rootDirectory = resolveTargetDirectory(deps, input?.sessionId, input?.cwd);
      if (!rootDirectory) {
        return { success: false, error: 'No valid working directory available' };
      }
      try {
        const lease = deps.capture(rootDirectory);
        const result = await listWorkspaceDirectoryEntries(rootDirectory, {
          targetPath: input?.targetPath, includeHidden: input?.includeHidden, assertAllowed: lease.assertAllowed,
        });
        lease.assertAllowed();
        return result;
      } catch (error) { return { success: false, error: String(error) }; }
    },
  );
}
