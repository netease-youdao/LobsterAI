import path from 'node:path';

import { ipcMain } from 'electron';

import {
  type DarklineExecuteRequest,
  type DarklineExecuteResponse,
  DarklineIpc,
  type DarklineWebViewerRequest,
  type DarklineWebViewerResponse,
} from '../../../shared/darkline/constants';
import { DarklineError, type DarklineManager } from '../../libs/darkline/darklineManager';

export interface DarklineIpcHandlerDeps {
  manager: Pick<DarklineManager, 'execute'>;
  getSessionCwd: (sessionId: string) => string | undefined;
  getDefaultCwd: () => string | undefined;
  openWebViewer?: (request: DarklineWebViewerRequest) => Promise<DarklineWebViewerResponse>;
}

function resolveWorkspace(deps: DarklineIpcHandlerDeps, request: DarklineExecuteRequest): string | undefined {
  const cwd = request.sessionId?.trim()
    ? deps.getSessionCwd(request.sessionId.trim())
    : request.cwd?.trim() || deps.getDefaultCwd();
  return cwd && path.isAbsolute(cwd) ? cwd : undefined;
}

export function registerDarklineHandlers(deps: DarklineIpcHandlerDeps): void {
  ipcMain.handle(
    DarklineIpc.Execute,
    async (_event, request: DarklineExecuteRequest): Promise<DarklineExecuteResponse> => {
      const startedAt = Date.now();
      try {
        if (!request || typeof request.operation !== 'string') {
          console.warn('[Darkline] rejected invalid IPC request');
          return { success: false, error: 'Invalid Darkline request', code: 'darkline/invalid-request' };
        }
        const workspace = resolveWorkspace(deps, request);
        if (!workspace) {
          console.warn(`[Darkline] rejected ${request.operation}: no valid workspace`);
          return { success: false, error: 'No valid session workspace is available', code: 'darkline/invalid-request' };
        }
        console.debug(`[Darkline] ${request.operation} started`);
        const result = await deps.manager.execute(request, workspace);
        console.debug(`[Darkline] ${request.operation} completed in ${Date.now() - startedAt}ms`);
        return {
          success: true,
          operation: result.operation,
          data: result.data,
          ...(result.outputPath ? { outputPath: result.outputPath } : {}),
        };
      } catch (error) {
        const darklineError = error instanceof DarklineError ? error : null;
        console.warn(`[Darkline] ${request?.operation || 'unknown'} failed after ${Date.now() - startedAt}ms:`, error);
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
          ...(darklineError?.code ? { code: darklineError.code } : {}),
        };
      }
    },
  );
  ipcMain.handle(
    DarklineIpc.OpenWebViewer,
    async (_event, request: DarklineWebViewerRequest = {}): Promise<DarklineWebViewerResponse> => {
      if (!deps.openWebViewer) {
        console.warn('[Darkline] Web viewer unavailable');
        return { success: false, error: 'Darkline Web viewer is unavailable.' };
      }
      try {
        const response = await deps.openWebViewer(request);
        console.debug(`[Darkline] Web viewer open request completed success=${response.success}`);
        return response;
      } catch (error) {
        console.warn('[Darkline] Web viewer open request failed:', error);
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  );
}
