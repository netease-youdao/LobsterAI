import type {
  PdfAnnotationAuthor,
  PdfEditAction,
  PdfEngineSource,
  PdfExportFormat,
  PdfHighlightColor,
  PdfNavigateSource,
  PdfOcrMode,
  PdfStampPreset,
  PdfTableDetectionMode,
} from './constants';

/** Normalized point in [0, 1] relative to displayed page width/height, top-left origin. */
export interface NormalizedPdfPoint {
  x: number;
  y: number;
}

/** Normalized rectangle in [0, 1] relative to displayed page width/height, top-left origin. */
export interface NormalizedPdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfEngineStatus {
  available: boolean;
  pluginActive?: boolean;
  version?: string;
  binaryPath?: string;
  platformSupported: boolean;
  source: PdfEngineSource;
  error?: string;
}

export interface PdfPageInfo {
  page: number;
  width: number;
  height: number;
  rotation: number;
  annotations: number;
  kind: string;
  hasText: boolean;
  chars: number;
  images: number;
  imageCoverage: number;
}

export interface PdfDocumentInfo {
  file: string;
  pageCount: number;
  title: string | null;
  author: string | null;
  subject: string | null;
  keywords: string | null;
  pdfVersion: string | null;
  encrypted: boolean;
  repaired: boolean;
  fileSize: number;
  scannedPages: number[];
  pages: PdfPageInfo[];
}

export interface PdfOutlineEntry {
  title: string;
  page: number | null;
  level: number;
  children: PdfOutlineEntry[];
}

export interface PdfOutlineResult {
  file: string;
  source: 'embedded' | 'generated';
  entries: PdfOutlineEntry[];
}

export interface PdfTextPage {
  page: number;
  width: number;
  height: number;
  source: string;
  text: string;
}

export interface PdfReadTextRequest {
  filePath: string;
  pages?: string;
  ocr?: PdfOcrMode;
  lang?: string;
  layout?: boolean;
}

export interface PdfReadTextResult {
  file: string;
  pages: PdfTextPage[];
  truncated: boolean;
}

export interface PdfSearchRequest {
  filePath: string;
  query: string;
  pages?: string;
  regex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  ignoreDiacritics?: boolean;
  maxHits?: number;
  ocr?: PdfOcrMode;
  lang?: string;
}

export interface PdfSearchHit {
  page: number;
  text: string;
  before: string;
  after: string;
  rects: NormalizedPdfRect[];
}

export interface PdfSearchResult {
  file: string;
  query: string;
  hitCount: number;
  hits: PdfSearchHit[];
}

export interface PdfOcrRequest {
  filePath: string;
  pages: string;
  lang?: string;
  force?: boolean;
  fast?: boolean;
}

export interface PdfOcrPageResult {
  page: number;
  width: number;
  height: number;
  engine: string;
  text: string;
  wordCount: number;
}

export interface PdfOcrResult {
  file: string;
  pages: PdfOcrPageResult[];
}

export interface PdfExportRequest {
  filePath: string;
  format: PdfExportFormat;
  pages?: string;
  tables?: PdfTableDetectionMode;
  outputPath?: string;
  ocr?: PdfOcrMode;
  lang?: string;
}

export interface PdfExportResult {
  file: string;
  format: PdfExportFormat;
  outputPath?: string;
  content?: string;
  truncated?: boolean;
}

export interface PdfRenderRegionRequest {
  filePath: string;
  page: number;
  dpi?: number;
  rect?: NormalizedPdfRect;
  outputPath?: string;
}

export interface PdfRenderRegionResult {
  file: string;
  page: number;
  outputPath: string;
  width?: number;
  height?: number;
}

export interface PdfTextRun {
  index: number;
  text: string;
  rect: NormalizedPdfRect;
  font?: string;
  size?: number;
}

export interface PdfTextRunsResult {
  file: string;
  page: number;
  runs: PdfTextRun[];
}

export interface PdfUndoResult {
  filePath: string;
  remainingUndos: number;
}

export interface PdfEditRequest {
  filePath: string;
  action: PdfEditAction;
  outputPath?: string;
  inPlace?: boolean;
  pages?: string;
  degrees?: number;
  targetSize?: string;
  page?: number;
  rects?: NormalizedPdfRect[];
  rect?: NormalizedPdfRect;
  point?: NormalizedPdfPoint;
  from?: NormalizedPdfPoint;
  to?: NormalizedPdfPoint;
  points?: NormalizedPdfPoint[];
  color?: PdfHighlightColor;
  colorHex?: string;
  strokeWidth?: number;
  noteText?: string;
  text?: string;
  runIndex?: number;
  font?: string;
  fontSize?: number;
  delete?: boolean;
  imageDataUrl?: string;
  stampKind?: PdfStampPreset;
  stampWord?: string;
  stampWidth?: number;
  author?: string;
}

export interface PdfEditResult {
  file: string;
  action: PdfEditAction;
  outputPath: string;
  backupPath?: string;
  undoAvailable?: number;
  summary: string;
}

export interface PdfAnnotationItem {
  id: string;
  page: number;
  color: PdfHighlightColor;
  quote: string;
  note?: string;
  rects: NormalizedPdfRect[];
  author: PdfAnnotationAuthor;
  createdAt: number;
  updatedAt: number;
}

export interface PdfAnnotationDocument {
  filePath: string;
  updatedAt: number;
  annotations: PdfAnnotationItem[];
}

export interface PdfNavigatePayload {
  filePath?: string;
  page: number;
  rects?: NormalizedPdfRect[];
  label?: string;
  quote?: string;
  source?: PdfNavigateSource;
}

export interface PdfDocumentUpdatedPayload {
  filePath: string;
  action: PdfEditAction;
}

export interface PdfIpcResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}

export interface PdfIpcBridge {
  getEngineStatus: () => Promise<PdfIpcResult<PdfEngineStatus>>;
  installEngine: () => Promise<PdfIpcResult<PdfEngineStatus>>;
  inspect: (filePath: string) => Promise<PdfIpcResult<PdfDocumentInfo>>;
  outline: (filePath: string, generateIfEmpty?: boolean) => Promise<PdfIpcResult<PdfOutlineResult>>;
  readText: (request: PdfReadTextRequest) => Promise<PdfIpcResult<PdfReadTextResult>>;
  search: (request: PdfSearchRequest) => Promise<PdfIpcResult<PdfSearchResult>>;
  ocr: (request: PdfOcrRequest) => Promise<PdfIpcResult<PdfOcrResult>>;
  exportDocument: (request: PdfExportRequest) => Promise<PdfIpcResult<PdfExportResult>>;
  renderRegion: (request: PdfRenderRegionRequest) => Promise<PdfIpcResult<PdfRenderRegionResult>>;
  edit: (request: PdfEditRequest) => Promise<PdfIpcResult<PdfEditResult>>;
  getTextRuns: (filePath: string, page: number) => Promise<PdfIpcResult<PdfTextRunsResult>>;
  undoEdit: (filePath: string) => Promise<PdfIpcResult<PdfUndoResult>>;
  listAnnotations: (filePath: string) => Promise<PdfIpcResult<PdfAnnotationDocument>>;
  saveAnnotations: (filePath: string, annotations: PdfAnnotationItem[]) => Promise<PdfIpcResult<PdfAnnotationDocument>>;
  exportNotesMarkdown: (filePath: string, markdown: string) => Promise<PdfIpcResult<{ outputPath: string }>>;
  onNavigate: (listener: (payload: PdfNavigatePayload) => void) => () => void;
  onDocumentUpdated: (listener: (payload: PdfDocumentUpdatedPayload) => void) => () => void;
}
