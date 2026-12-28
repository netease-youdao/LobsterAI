import type { IpcRenderer, IpcRendererEvent } from 'electron';

import { PdfIpcChannel } from '../../shared/pdf/constants';
import type {
  PdfDocumentUpdatedPayload,
  PdfIpcBridge,
  PdfNavigatePayload,
} from '../../shared/pdf/types';

export function createPdfBridge(ipc: IpcRenderer): PdfIpcBridge {
  return {
    getEngineStatus: () => ipc.invoke(PdfIpcChannel.EngineStatus),
    installEngine: () => ipc.invoke(PdfIpcChannel.InstallEngine),
    inspect: filePath => ipc.invoke(PdfIpcChannel.Inspect, filePath),
    outline: (filePath, generateIfEmpty = true) => ipc.invoke(PdfIpcChannel.Outline, filePath, generateIfEmpty),
    readText: request => ipc.invoke(PdfIpcChannel.ReadText, request),
    search: request => ipc.invoke(PdfIpcChannel.Search, request),
    ocr: request => ipc.invoke(PdfIpcChannel.Ocr, request),
    exportDocument: request => ipc.invoke(PdfIpcChannel.Export, request),
    renderRegion: request => ipc.invoke(PdfIpcChannel.RenderRegion, request),
    edit: request => ipc.invoke(PdfIpcChannel.Edit, request),
    getTextRuns: (filePath, page) => ipc.invoke(PdfIpcChannel.GetTextRuns, filePath, page),
    undoEdit: filePath => ipc.invoke(PdfIpcChannel.UndoEdit, filePath),
    listAnnotations: filePath => ipc.invoke(PdfIpcChannel.ListAnnotations, filePath),
    saveAnnotations: (filePath, annotations) => ipc.invoke(PdfIpcChannel.SaveAnnotations, filePath, annotations),
    exportNotesMarkdown: (filePath, markdown) => ipc.invoke(PdfIpcChannel.ExportNotesMarkdown, filePath, markdown),
    onNavigate: listener => {
      const handler = (_event: IpcRendererEvent, payload: PdfNavigatePayload) => listener(payload);
      ipc.on(PdfIpcChannel.NavigateEvent, handler);
      return () => { ipc.removeListener(PdfIpcChannel.NavigateEvent, handler); };
    },
    onDocumentUpdated: listener => {
      const handler = (_event: IpcRendererEvent, payload: PdfDocumentUpdatedPayload) => listener(payload);
      ipc.on(PdfIpcChannel.DocumentUpdatedEvent, handler);
      return () => { ipc.removeListener(PdfIpcChannel.DocumentUpdatedEvent, handler); };
    },
  };
}
