export const DarklineOperation = {
  Info: 'info',
  Text: 'text',
  Search: 'search',
  Ocr: 'ocr',
  Export: 'export',
  Diff: 'diff',
  Merge: 'merge',
  Split: 'split',
  Rotate: 'rotate',
} as const;

export type DarklineOperation = typeof DarklineOperation[keyof typeof DarklineOperation];

export const DarklineExportFormat = {
  Markdown: 'md',
  Text: 'txt',
  Word: 'docx',
  Excel: 'xlsx',
  Json: 'json',
} as const;

export type DarklineExportFormat = typeof DarklineExportFormat[keyof typeof DarklineExportFormat];

export const DarklineIpc = {
  Execute: 'darkline:execute',
  OpenWebViewer: 'darkline:open-web-viewer',
} as const;

export type DarklineIpc = typeof DarklineIpc[keyof typeof DarklineIpc];

export interface DarklineExecuteRequest {
  sessionId?: string;
  cwd?: string;
  operation: DarklineOperation;
  filePath?: string;
  filePaths?: string[];
  secondFilePath?: string;
  pickAdditionalPdfs?: boolean;
  outputPath?: string;
  query?: string;
  format?: DarklineExportFormat;
  pages?: string;
  degrees?: number;
  every?: number;
}

export interface DarklineExecuteResponse {
  success: boolean;
  canceled?: boolean;
  operation?: DarklineOperation;
  data?: unknown;
  outputPath?: string;
  error?: string;
  code?: string;
}

export interface DarklineWebViewerRequest {
  sessionId?: string;
  filePath?: string;
}

export interface DarklineWebViewerResponse {
  success: boolean;
  error?: string;
}

const WRITE_OPERATIONS = new Set<DarklineOperation>([
  DarklineOperation.Export,
  DarklineOperation.Merge,
  DarklineOperation.Split,
  DarklineOperation.Rotate,
]);

export function isDarklineWrite(operation: unknown): boolean {
  return WRITE_OPERATIONS.has(operation as DarklineOperation);
}
