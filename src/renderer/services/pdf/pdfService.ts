import type {
  PdfAnnotationDocument,
  PdfAnnotationItem,
  PdfDocumentInfo,
  PdfDocumentUpdatedPayload,
  PdfEditRequest,
  PdfEditResult,
  PdfEngineStatus,
  PdfExportRequest,
  PdfExportResult,
  PdfNavigatePayload,
  PdfOcrRequest,
  PdfOcrResult,
  PdfOutlineResult,
  PdfReadTextRequest,
  PdfReadTextResult,
  PdfRenderRegionRequest,
  PdfRenderRegionResult,
  PdfSearchRequest,
  PdfSearchResult,
  PdfTextRunsResult,
  PdfUndoResult,
} from '@shared/pdf/types';

function requireBridge() {
  return window.electron?.pdf;
}

export const pdfService = {
  isAvailable(): boolean {
    return Boolean(requireBridge());
  },

  async getEngineStatus(): Promise<PdfEngineStatus | null> {
    const res = await requireBridge()?.getEngineStatus();
    return res?.success && res.data ? res.data : null;
  },

  async installEngine(): Promise<{ status?: PdfEngineStatus; error?: string }> {
    const res = await requireBridge()?.installEngine();
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { status: res.data } : { error: res.error || 'Install failed' };
  },

  async inspect(filePath: string): Promise<PdfDocumentInfo | null> {
    const res = await requireBridge()?.inspect(filePath);
    return res?.success && res.data ? res.data : null;
  },

  async outline(filePath: string, generateIfEmpty = true): Promise<PdfOutlineResult | null> {
    const res = await requireBridge()?.outline(filePath, generateIfEmpty);
    return res?.success && res.data ? res.data : null;
  },

  async readText(request: PdfReadTextRequest): Promise<PdfReadTextResult | null> {
    const res = await requireBridge()?.readText(request);
    return res?.success && res.data ? res.data : null;
  },

  async search(request: PdfSearchRequest): Promise<{ result?: PdfSearchResult; error?: string }> {
    const res = await requireBridge()?.search(request);
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { result: res.data } : { error: res.error };
  },

  async ocr(request: PdfOcrRequest): Promise<{ result?: PdfOcrResult; error?: string }> {
    const res = await requireBridge()?.ocr(request);
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { result: res.data } : { error: res.error };
  },

  async exportDocument(request: PdfExportRequest): Promise<{ result?: PdfExportResult; error?: string }> {
    const res = await requireBridge()?.exportDocument(request);
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { result: res.data } : { error: res.error };
  },

  async renderRegion(request: PdfRenderRegionRequest): Promise<{ result?: PdfRenderRegionResult; error?: string }> {
    const res = await requireBridge()?.renderRegion(request);
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { result: res.data } : { error: res.error };
  },

  async edit(request: PdfEditRequest): Promise<{ result?: PdfEditResult; error?: string }> {
    const res = await requireBridge()?.edit(request);
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { result: res.data } : { error: res.error };
  },

  async getTextRuns(filePath: string, page: number): Promise<{ result?: PdfTextRunsResult; error?: string }> {
    const res = await requireBridge()?.getTextRuns(filePath, page);
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { result: res.data } : { error: res.error };
  },

  async undoEdit(filePath: string): Promise<{ result?: PdfUndoResult; error?: string }> {
    const res = await requireBridge()?.undoEdit(filePath);
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { result: res.data } : { error: res.error };
  },

  async listAnnotations(filePath: string): Promise<PdfAnnotationDocument | null> {
    const res = await requireBridge()?.listAnnotations(filePath);
    return res?.success && res.data ? res.data : null;
  },

  async saveAnnotations(filePath: string, annotations: PdfAnnotationItem[]): Promise<PdfAnnotationDocument | null> {
    const res = await requireBridge()?.saveAnnotations(filePath, annotations);
    return res?.success && res.data ? res.data : null;
  },

  async exportNotesMarkdown(filePath: string, markdown: string): Promise<{ outputPath?: string; error?: string }> {
    const res = await requireBridge()?.exportNotesMarkdown(filePath, markdown);
    if (!res) return { error: 'PDF bridge unavailable' };
    return res.success && res.data ? { outputPath: res.data.outputPath } : { error: res.error };
  },

  onNavigate(listener: (payload: PdfNavigatePayload) => void): () => void {
    return requireBridge()?.onNavigate(listener) ?? (() => undefined);
  },

  onDocumentUpdated(listener: (payload: PdfDocumentUpdatedPayload) => void): () => void {
    return requireBridge()?.onDocumentUpdated(listener) ?? (() => undefined);
  },
};
