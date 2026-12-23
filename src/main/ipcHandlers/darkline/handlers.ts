import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from 'electron';

import {
  type DarklineExecuteRequest,
  type DarklineExecuteResponse,
  DarklineIpc,
  DarklineOperation,
  type DarklineWebViewerRequest,
  type DarklineWebViewerResponse,
} from '../../../shared/darkline/constants';
import { t } from '../../i18n';
import { DarklineError, DarklineErrorCode, type DarklineManager, resolveDarklineWorkspacePath } from '../../libs/darkline/darklineManager';

export interface DarklineIpcHandlerDeps {
  manager: Pick<DarklineManager, 'execute'>;
  getSessionCwd: (sessionId: string) => string | undefined;
  getDefaultCwd: () => string | undefined;
  openWebViewer?: (request: DarklineWebViewerRequest) => Promise<DarklineWebViewerResponse>;
}

function resolveWorkspace(deps: DarklineIpcHandlerDeps, request: DarklineExecuteRequest): string | undefined {
  const cwd = request.sessionId?.trim()
    ? deps.getSessionCwd(request.sessionId.trim())
    : deps.getDefaultCwd();
  return cwd && path.isAbsolute(cwd) ? cwd : undefined;
}

function previewData(operation: DarklineOperation, data: unknown) {
  if (operation === DarklineOperation.Text || operation === DarklineOperation.Ocr) {
    const pageText = ({ page, text }: { page: number; text: string }) => ({ page, text });
    return Array.isArray(data) ? data.map(pageText) : pageText(data as Parameters<typeof pageText>[0]);
  }
  if (operation === DarklineOperation.Search) {
    const result = data as {
      hits: Array<{ page: number; before?: string; text: string; after?: string }>;
      query: string;
      hit_count: number;
    };
    return {
      query: result.query,
      hit_count: result.hit_count,
      hits: result.hits.map(({ page, before, text, after }) => ({ page, before, text, after })),
    };
  }
  return data;
}

const failureKeys: Partial<Record<DarklineErrorCode, string>> = {
  [DarklineErrorCode.PathOutsideWorkspace]: 'darklineOutsideWorkspace',
  [DarklineErrorCode.MissingExecutable]: 'darklineNotInstalled',
  [DarklineErrorCode.Timeout]: 'darklineTimeout',
  [DarklineErrorCode.OutputLimit]: 'darklineOutputLimit',
  [DarklineErrorCode.WriteFailed]: 'darklineWriteFailed',
  [DarklineErrorCode.InvalidRequest]: 'darklineInvalidSelection',
};

export function registerDarklineHandlers(deps: DarklineIpcHandlerDeps): void {
  ipcMain.handle(
    DarklineIpc.Execute,
    async (event, request: DarklineExecuteRequest): Promise<DarklineExecuteResponse> => {
      let startedAt = Date.now();
      try {
        if (!request || !Object.values(DarklineOperation).includes(request.operation)) {
          console.warn('[Darkline] rejected invalid IPC request');
          return { success: false, error: t('darklineInvalidSelection'), code: DarklineErrorCode.InvalidRequest };
        }
        const workspace = resolveWorkspace(deps, request);
        if (!workspace) {
          console.warn(`[Darkline] rejected ${request.operation}: no valid workspace`);
          return { success: false, error: t('darklineOutsideWorkspace'), code: DarklineErrorCode.InvalidRequest };
        }
        let picked: string[] | undefined;
        if (request.pickAdditionalPdfs) {
          const merge = request.operation === DarklineOperation.Merge;
          if ((!merge && request.operation !== DarklineOperation.Diff) || !request.filePath) {
            return { success: false, error: t('darklineInvalidSelection'), code: DarklineErrorCode.InvalidRequest };
          }
          const source = resolveDarklineWorkspacePath(workspace, request.filePath);
          const owner = BrowserWindow.fromWebContents(event.sender);
          const options: OpenDialogOptions = {
            title: t(merge ? 'darklineSelectMergePdf' : 'darklineSelectDiffPdf'),
            filters: [{ name: 'PDF', extensions: ['pdf'] }],
            properties: merge ? ['openFile', 'multiSelections'] : ['openFile'],
          };
          const selection = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
          if (selection.canceled || !selection.filePaths.length) return { success: false, canceled: true };
          if (event.sender.isDestroyed() || resolveWorkspace(deps, request) !== workspace) {
            return { success: false, canceled: true };
          }
          const selected = new Set<string>();
          for (const file of selection.filePaths) {
            const resolved = await realpath(file);
            if (path.extname(resolved).toLowerCase() !== '.pdf' || !(await stat(resolved)).isFile()) {
              return { success: false, error: t('darklineInvalidSelection'), code: DarklineErrorCode.InvalidRequest };
            }
            if (!merge || resolved !== source) selected.add(resolved);
          }
          if (!selected.size) return { success: false, error: t('darklineDuplicatePdf'), code: DarklineErrorCode.InvalidRequest };
          picked = [...selected];
          startedAt = Date.now();
          console.debug(`[Darkline] ${request.operation} selected ${picked.length} additional PDF(s)`);
        }
        console.debug(`[Darkline] ${request.operation} started`);
        const result = await deps.manager.execute(request, workspace, undefined, picked);
        console.debug(`[Darkline] ${request.operation} completed in ${Date.now() - startedAt}ms`);
        return {
          success: true,
          operation: result.operation,
          data: previewData(result.operation, result.data),
          ...(result.outputPath ? { outputPath: result.outputPath } : {}),
        };
      } catch (error) {
        const code = error instanceof DarklineError ? error.code : DarklineErrorCode.ProcessFailed;
        const operation = Object.values(DarklineOperation).includes(request?.operation) ? request.operation : 'unknown';
        console.warn(`[Darkline] ${operation} failed durationMs=${Date.now() - startedAt} code=${code}`);
        return { success: false, code, error: t(failureKeys[code] ?? 'darklineFailed') };
      }
    },
  );
  ipcMain.handle(
    DarklineIpc.OpenWebViewer,
    async (_event, request: DarklineWebViewerRequest = {}): Promise<DarklineWebViewerResponse> => {
      if (!deps.openWebViewer) {
        console.warn('[Darkline] Web viewer unavailable');
        return { success: false, error: t('darklineNotInstalled') };
      }
      try {
        let filePath: string | undefined;
        if (request.filePath) {
          const cwd = request.sessionId ? deps.getSessionCwd(request.sessionId) : deps.getDefaultCwd();
          if (!cwd || !path.isAbsolute(cwd)) throw new Error('Invalid PDF workspace');
          filePath = resolveDarklineWorkspacePath(cwd, request.filePath);
          if (path.extname(filePath).toLowerCase() !== '.pdf') throw new Error('Expected a PDF file');
        }
        const response = await deps.openWebViewer({ filePath });
        console.debug(`[Darkline] Web viewer open request completed success=${response.success}`);
        return response;
      } catch (error) {
        const code = error instanceof DarklineError ? error.code : DarklineErrorCode.ProcessFailed;
        console.warn(`[Darkline] Viewer open failed code=${code}`);
        return { success: false, error: t(failureKeys[code] ?? 'darklineFailed') };
      }
    },
  );
}
