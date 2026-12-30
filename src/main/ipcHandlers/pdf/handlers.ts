import fs from 'node:fs';
import path from 'node:path';

import { type BrowserWindow, ipcMain } from 'electron';

import { PdfEditAction, PdfIpcChannel } from '../../../shared/pdf/constants';
import type {
  PdfAnnotationItem,
  PdfDocumentUpdatedPayload,
  PdfEditRequest,
  PdfExportRequest,
  PdfIpcResult,
  PdfNavigatePayload,
  PdfOcrRequest,
  PdfReadTextRequest,
  PdfRenderRegionRequest,
  PdfSearchRequest,
} from '../../../shared/pdf/types';
import type { LibraryFileAccessPolicy } from '../../library/libraryFileAccess';
import type { DshPdfPluginClient } from '../../pdf/dshPdfPluginClient';

export interface PdfHandlerDeps {
  getWindow: () => BrowserWindow | null;
  pluginClient: DshPdfPluginClient;
  capture?: LibraryFileAccessPolicy['capture'];
}

export interface PdfPanelBridge {
  notifyNavigate: (payload: PdfNavigatePayload) => void;
  notifyDocumentUpdated: (payload: PdfDocumentUpdatedPayload) => void;
}

function assertPdfPath(filePath: unknown, capture?: LibraryFileAccessPolicy['capture']): string {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('A valid local PDF file path is required.');
  }
  const normalized = path.resolve(filePath.trim());
  if (!normalized.toLowerCase().endsWith('.pdf')) {
    throw new Error('Only local .pdf files are supported.');
  }
  if (!fs.existsSync(normalized) || !fs.statSync(normalized).isFile()) {
    throw new Error(`PDF file not found: ${normalized}`);
  }
  const lease = capture?.(normalized);
  lease?.assertAllowed();
  return normalized;
}

function assertOutputPath(outputPath: unknown, capture?: LibraryFileAccessPolicy['capture']): string | undefined {
  if (typeof outputPath !== 'string' || !outputPath.trim()) return undefined;
  const normalized = path.resolve(outputPath.trim());
  const lease = capture?.(normalized);
  lease?.assertAllowed();
  return normalized;
}

async function wrapIpc<T>(fn: () => Promise<T>): Promise<PdfIpcResult<T>> {
  try {
    const data = await fn();
    return { success: true, data };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[PdfIpc] Operation failed:', message);
    return { success: false, error: message };
  }
}

export function registerPdfHandlers(deps: PdfHandlerDeps): PdfPanelBridge {
  const { getWindow, pluginClient, capture } = deps;

  const notifyNavigate = (payload: PdfNavigatePayload): void => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send(PdfIpcChannel.NavigateEvent, payload);
  };

  const notifyDocumentUpdated = (payload: PdfDocumentUpdatedPayload): void => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;
    win.webContents.send(PdfIpcChannel.DocumentUpdatedEvent, payload);
  };

  ipcMain.handle(PdfIpcChannel.EngineStatus, () => wrapIpc(() => pluginClient.getStatus()));

  ipcMain.handle(PdfIpcChannel.InstallEngine, () => wrapIpc(() => pluginClient.installEngine()));

  ipcMain.handle(PdfIpcChannel.Inspect, (_event, filePath: unknown) => wrapIpc(async () => {
    const validPath = assertPdfPath(filePath, capture);
    return pluginClient.inspect(validPath);
  }));

  ipcMain.handle(PdfIpcChannel.Outline, (_event, filePath: unknown, generateIfEmpty?: unknown) => wrapIpc(async () => {
    const validPath = assertPdfPath(filePath, capture);
    return pluginClient.outline(validPath, generateIfEmpty !== false);
  }));

  ipcMain.handle(PdfIpcChannel.ReadText, (_event, request: PdfReadTextRequest) => wrapIpc(async () => {
    const validPath = assertPdfPath(request?.filePath, capture);
    return pluginClient.readText({ ...request, filePath: validPath });
  }));

  ipcMain.handle(PdfIpcChannel.Search, (_event, request: PdfSearchRequest) => wrapIpc(async () => {
    const validPath = assertPdfPath(request?.filePath, capture);
    return pluginClient.search({ ...request, filePath: validPath });
  }));

  ipcMain.handle(PdfIpcChannel.Ocr, (_event, request: PdfOcrRequest) => wrapIpc(async () => {
    const validPath = assertPdfPath(request?.filePath, capture);
    return pluginClient.ocr({ ...request, filePath: validPath });
  }));

  ipcMain.handle(PdfIpcChannel.Export, (_event, request: PdfExportRequest) => wrapIpc(async () => {
    const validPath = assertPdfPath(request?.filePath, capture);
    const outputPath = assertOutputPath(request?.outputPath, capture);
    return pluginClient.exportDocument({
      ...request,
      filePath: validPath,
      ...(outputPath ? { outputPath } : {}),
    });
  }));

  ipcMain.handle(PdfIpcChannel.RenderRegion, (_event, request: PdfRenderRegionRequest) => wrapIpc(async () => {
    const validPath = assertPdfPath(request?.filePath, capture);
    const outputPath = assertOutputPath(request?.outputPath, capture);
    return pluginClient.renderRegion({
      ...request,
      filePath: validPath,
      ...(outputPath ? { outputPath } : {}),
    });
  }));

  ipcMain.handle(PdfIpcChannel.Edit, (_event, request: PdfEditRequest) => wrapIpc(async () => {
    const validPath = assertPdfPath(request?.filePath, capture);
    const outputPath = assertOutputPath(request?.outputPath, capture);
    const result = await pluginClient.edit({
      ...request,
      filePath: validPath,
      ...(outputPath ? { outputPath } : {}),
    });
    notifyDocumentUpdated({ filePath: result.outputPath, action: request.action });
    return result;
  }));

  ipcMain.handle(PdfIpcChannel.GetTextRuns, (_event, filePath: unknown, page: unknown) => wrapIpc(async () => {
    const validPath = assertPdfPath(filePath, capture);
    const pageNum = Math.max(1, Math.floor(Number(page) || 1));
    return pluginClient.getTextRuns(validPath, pageNum);
  }));

  ipcMain.handle(PdfIpcChannel.UndoEdit, (_event, filePath: unknown) => wrapIpc(async () => {
    const validPath = assertPdfPath(filePath, capture);
    const result = await pluginClient.undoEdit(validPath);
    notifyDocumentUpdated({ filePath: result.filePath, action: PdfEditAction.Repair });
    return result;
  }));

  ipcMain.handle(PdfIpcChannel.ListAnnotations, (_event, filePath: unknown) => wrapIpc(async () => {
    const validPath = assertPdfPath(filePath, capture);
    return pluginClient.listAnnotations(validPath);
  }));

  ipcMain.handle(PdfIpcChannel.SaveAnnotations, (_event, filePath: unknown, items: unknown) => wrapIpc(async () => {
    const validPath = assertPdfPath(filePath, capture);
    const list = Array.isArray(items) ? (items as PdfAnnotationItem[]) : [];
    return pluginClient.saveAnnotations(validPath, list);
  }));

  ipcMain.handle(PdfIpcChannel.ExportNotesMarkdown, (_event, filePath: unknown, markdown: unknown) => wrapIpc(async () => {
    const validPath = assertPdfPath(filePath, capture);
    if (typeof markdown !== 'string' || !markdown.trim()) {
      throw new Error('Notes content is empty.');
    }
    const dir = path.dirname(validPath);
    const stem = path.basename(validPath, path.extname(validPath));
    const outputPath = path.join(dir, `${stem}-reading-notes.md`);
    capture?.(outputPath)?.assertAllowed();
    return pluginClient.exportNotesMarkdown(validPath, markdown);
  }));

  return {
    notifyNavigate,
    notifyDocumentUpdated,
  };
}
