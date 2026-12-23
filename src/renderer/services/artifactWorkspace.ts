import type {
  BlankDocumentKind,
  CreateBlankDocumentRequest,
  CreateBlankDocumentResponse,
  ListWorkspaceDirectoryRequest,
  ListWorkspaceDirectoryResponse,
  ProbeGitWorkspaceRequest,
  ProbeGitWorkspaceResponse,
  RenameArtifactFileResponse,
  WorkspaceDirectoryEntry,
} from '../../shared/artifactPreview/blankDocument';
import type { ArtifactBrowserWindowOpenEvent } from '../../shared/artifactPreview/constants';
import { ReviewScope } from '../../shared/artifactPreview/reviewScopes';
import type { ResolvedArtifactOutput } from '../../shared/artifactPreview/workspace';
import { COWORK_TEMP_SESSION_ID_PREFIX } from '../../shared/cowork/constants';
import type { LocalArtifactItem } from '../../shared/library/types';
import type { LocalWebService } from '../../shared/localWebServices/constants';
import { CoworkArtifactScope } from '../types/artifact';
import { accountBoundRequest } from './accountBoundRequest';
import { i18nService } from './i18n';

export type {
  BlankDocumentKind,
  CreateBlankDocumentResponse,
  ListWorkspaceDirectoryRequest,
  ListWorkspaceDirectoryResponse,
  ProbeGitWorkspaceResponse,
  WorkspaceDirectoryEntry,
};

const EMPTY_GIT_PROBE: ProbeGitWorkspaceResponse = {
  isGitRepository: false,
  changedFileCount: 0,
  branch: null,
};

type WorkspaceTarget = Pick<ListWorkspaceDirectoryRequest, 'sessionId' | 'cwd'>;

function resolveWorkspaceTarget({ sessionId, cwd }: WorkspaceTarget): WorkspaceTarget | { error: string } {
  if (sessionId === CoworkArtifactScope.Home) {
    const directory = cwd?.trim();
    return directory ? { cwd: directory } : { error: i18nService.t('workspaceFilesSelectDirectory') };
  }
  if (sessionId?.startsWith(COWORK_TEMP_SESSION_ID_PREFIX)) {
    return { error: i18nService.t('workspaceSessionPending') };
  }
  // Only main can resolve a stored session's directory, including after an account change.
  return sessionId === undefined ? { cwd } : { sessionId };
}

export async function createBlankWorkspaceDocument({
  sessionId, cwd, ...document
}: CreateBlankDocumentRequest): Promise<CreateBlankDocumentResponse> {
  const target = resolveWorkspaceTarget({ sessionId, cwd });
  if ('error' in target) return { success: false, error: target.error };
  const api = window.electron?.artifact?.createBlankDocument;
  if (!api) return { success: false, error: i18nService.t('artifactCreateBlankDocumentFailed') };
  try {
    return await accountBoundRequest(() => api({ ...target, ...document }));
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : i18nService.t('artifactCreateBlankDocumentFailed'),
    };
  }
}

export async function probeWorkspaceGitStatus(options: ProbeGitWorkspaceRequest): Promise<ProbeGitWorkspaceResponse> {
  const target = resolveWorkspaceTarget(options);
  if ('error' in target) return EMPTY_GIT_PROBE;
  const api = window.electron?.artifact?.probeGitWorkspace;
  if (!api) return EMPTY_GIT_PROBE;
  const start = performance.now();
  try {
    const result = await accountBoundRequest(() => api(target));
    console.debug('[ArtifactWorkspace] Git probe completed', {
      elapsedMs: Math.round(performance.now() - start), isGitRepository: result.isGitRepository,
    });
    return result;
  } catch {
    console.debug('[ArtifactWorkspace] Git probe rejected or account changed');
    return EMPTY_GIT_PROBE;
  }
}

export async function readWorkspaceChangesReview(
  sessionId: string,
): Promise<ResolvedArtifactOutput | null> {
  const api = window.electron?.workspaceReview?.read;
  if (!api) return null;
  const start = performance.now();
  try {
    const review = await api({ sessionId, scope: ReviewScope.Repository });
    console.debug('[ArtifactWorkspace] Repository review completed', {
      elapsedMs: Math.round(performance.now() - start), available: Boolean(review),
    });
    return review;
  } catch (error) {
    // Git error text may include private remote URLs or local paths.
    console.warn('[ArtifactWorkspace] Repository review failed', { elapsedMs: Math.round(performance.now() - start) });
    throw error;
  }
}

export async function searchLocalLibraryFiles(
  keyword: string,
  pageSize = 6,
): Promise<LocalArtifactItem[]> {
  const api = window.electron?.library?.listLocal;
  if (!api) return [];
  try {
    const result = await api({ keyword: keyword.trim() || undefined, pageSize });
    return result?.success ? result.data.list : [];
  } catch {
    return [];
  }
}

export async function listRunningLocalWebServices(
  preferredPorts?: number[],
): Promise<LocalWebService[]> {
  const api = window.electron?.artifact?.listLocalWebServices;
  if (!api) return [];
  try {
    return await api(preferredPorts?.length ? { preferredPorts } : undefined);
  } catch {
    return [];
  }
}

export async function pickLocalFileForPreview(title?: string): Promise<string | null> {
  const api = window.electron?.dialog?.selectFile;
  if (!api) return null;
  const result = await api({ title });
  return result?.success && result.path ? result.path : null;
}

export async function openWorkspaceDirectoryInSystem(directoryPath: string): Promise<void> {
  if (!directoryPath.trim()) return;
  await window.electron?.shell?.openPath(directoryPath);
}

export async function renameLocalArtifactFile(
  filePath: string,
  newBaseName: string,
): Promise<RenameArtifactFileResponse> {
  const api = window.electron?.artifact?.renameFile;
  if (!api) {
    return { success: false, error: 'Rename file API is unavailable' };
  }
  return api({ filePath, newBaseName });
}

export async function listWorkspaceDirectory({
  sessionId, cwd, ...listing
}: ListWorkspaceDirectoryRequest): Promise<ListWorkspaceDirectoryResponse> {
  const target = resolveWorkspaceTarget({ sessionId, cwd });
  if ('error' in target) return { success: false, error: target.error };
  const api = window.electron?.artifact?.listWorkspaceDirectory;
  if (!api) return { success: false, error: i18nService.t('workspaceFilesLoadFailed') };
  try {
    return await accountBoundRequest(() => api({ ...target, ...listing }));
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : i18nService.t('workspaceFilesLoadFailed'),
    };
  }
}

type BrowserWindowOpenListener = (event: ArtifactBrowserWindowOpenEvent) => void;

const browserWindowOpenListeners = new Set<BrowserWindowOpenListener>();
let unsubscribeSharedBrowserWindowOpen: (() => void) | null = null;

/**
 * Multiplexes the main-process artifact browser window-open IPC event onto one
 * ipcRenderer listener so opening many browser tabs never leaks listeners.
 */
export function subscribeArtifactBrowserWindowOpen(
  listener: BrowserWindowOpenListener,
): () => void {
  const api = window.electron?.artifact?.onBrowserWindowOpen;
  if (!api) return () => {};

  if (browserWindowOpenListeners.size === 0) {
    unsubscribeSharedBrowserWindowOpen = api(event => {
      for (const callback of [...browserWindowOpenListeners]) {
        callback(event);
      }
    });
  }
  browserWindowOpenListeners.add(listener);

  return () => {
    browserWindowOpenListeners.delete(listener);
    if (browserWindowOpenListeners.size === 0 && unsubscribeSharedBrowserWindowOpen) {
      unsubscribeSharedBrowserWindowOpen();
      unsubscribeSharedBrowserWindowOpen = null;
    }
  };
}
