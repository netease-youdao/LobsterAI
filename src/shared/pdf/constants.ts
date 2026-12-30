// Cross-process constants for LobsterAI's Darkline-powered PDF Reader & Paper Workbench.

export const DARKLINE_PINNED_VERSION = '1.7.7' as const;

export const PdfIpcChannel = {
  EngineStatus: 'pdf:engineStatus',
  InstallEngine: 'pdf:installEngine',
  Inspect: 'pdf:inspect',
  Outline: 'pdf:outline',
  ReadText: 'pdf:readText',
  Search: 'pdf:search',
  Ocr: 'pdf:ocr',
  Export: 'pdf:export',
  RenderRegion: 'pdf:renderRegion',
  Edit: 'pdf:edit',
  GetTextRuns: 'pdf:getTextRuns',
  UndoEdit: 'pdf:undoEdit',
  ListAnnotations: 'pdf:listAnnotations',
  SaveAnnotations: 'pdf:saveAnnotations',
  ExportNotesMarkdown: 'pdf:exportNotesMarkdown',
  NavigateEvent: 'pdf:navigateEvent',
  DocumentUpdatedEvent: 'pdf:documentUpdatedEvent',
} as const;

export type PdfIpcChannel = typeof PdfIpcChannel[keyof typeof PdfIpcChannel];

export const PdfEngineSource = {
  Bundled: 'bundled',
  Vendor: 'vendor',
  UserData: 'userData',
  System: 'system',
  Missing: 'missing',
} as const;

export type PdfEngineSource = typeof PdfEngineSource[keyof typeof PdfEngineSource];

export const PdfOcrMode = {
  Off: 'off',
  Auto: 'auto',
  Force: 'force',
} as const;

export type PdfOcrMode = typeof PdfOcrMode[keyof typeof PdfOcrMode];

export const PdfExportFormat = {
  Markdown: 'md',
  Text: 'txt',
  Docx: 'docx',
  Xlsx: 'xlsx',
  Json: 'json',
} as const;

export type PdfExportFormat = typeof PdfExportFormat[keyof typeof PdfExportFormat];

export const PdfTableDetectionMode = {
  Auto: 'auto',
  Lattice: 'lattice',
  Stream: 'stream',
  None: 'none',
} as const;

export type PdfTableDetectionMode = typeof PdfTableDetectionMode[keyof typeof PdfTableDetectionMode];

export const PdfEditAction = {
  Rotate: 'rotate',
  DeletePages: 'delete_pages',
  ExtractPages: 'extract_pages',
  Compress: 'compress',
  Highlight: 'highlight',
  Underline: 'underline',
  Strike: 'strike',
  Squiggly: 'squiggly',
  AddNote: 'add_note',
  Ink: 'ink',
  Square: 'square',
  Circle: 'circle',
  Line: 'line',
  Arrow: 'arrow',
  EditText: 'edit_text',
  AddText: 'add_text',
  Sign: 'sign',
  Stamp: 'stamp',
  Redact: 'redact',
  Repair: 'repair',
} as const;

export type PdfEditAction = typeof PdfEditAction[keyof typeof PdfEditAction];

export const PdfInteractiveTool = {
  Select: 'select',
  Highlight: 'highlight',
  Note: 'note',
  Draw: 'draw',
  EditText: 'edit_text',
  AddText: 'add_text',
  Sign: 'sign',
  Stamp: 'stamp',
  Redact: 'redact',
} as const;

export type PdfInteractiveTool = typeof PdfInteractiveTool[keyof typeof PdfInteractiveTool];

export const PdfMarkupKind = {
  Highlight: 'highlight',
  Underline: 'underline',
  Strike: 'strike',
  Squiggly: 'squiggly',
} as const;

export type PdfMarkupKind = typeof PdfMarkupKind[keyof typeof PdfMarkupKind];

export const PdfDrawKind = {
  Ink: 'ink',
  Square: 'square',
  Circle: 'circle',
  Line: 'line',
  Arrow: 'arrow',
} as const;

export type PdfDrawKind = typeof PdfDrawKind[keyof typeof PdfDrawKind];

export const PdfStampPreset = {
  Approved: 'approved',
  Draft: 'draft',
  Confidential: 'confidential',
  Reviewed: 'reviewed',
  Final: 'final',
  Rejected: 'rejected',
  Custom: 'custom',
} as const;

export type PdfStampPreset = typeof PdfStampPreset[keyof typeof PdfStampPreset];

export const PdfPageLayoutMode = {
  Single: 'single',
  Double: 'double',
} as const;

export type PdfPageLayoutMode = typeof PdfPageLayoutMode[keyof typeof PdfPageLayoutMode];

export const PdfHighlightColor = {
  Yellow: 'yellow',
  Green: 'green',
  Blue: 'blue',
  Red: 'red',
  Purple: 'purple',
} as const;

export type PdfHighlightColor = typeof PdfHighlightColor[keyof typeof PdfHighlightColor];

export const PDF_HIGHLIGHT_HEX: Record<PdfHighlightColor, string> = {
  [PdfHighlightColor.Yellow]: '#facc15',
  [PdfHighlightColor.Green]: '#4ade80',
  [PdfHighlightColor.Blue]: '#60a5fa',
  [PdfHighlightColor.Red]: '#f87171',
  [PdfHighlightColor.Purple]: '#c084fc',
};

export const PdfSidebarTab = {
  Outline: 'outline',
  Thumbnails: 'thumbnails',
  Notes: 'notes',
  Search: 'search',
} as const;

export type PdfSidebarTab = typeof PdfSidebarTab[keyof typeof PdfSidebarTab];

export const PdfReadingTheme = {
  Light: 'light',
  Sepia: 'sepia',
  Dark: 'dark',
} as const;

export type PdfReadingTheme = typeof PdfReadingTheme[keyof typeof PdfReadingTheme];

export const PdfNavigateSource = {
  Agent: 'agent',
  Citation: 'citation',
  Search: 'search',
  Note: 'note',
  Outline: 'outline',
} as const;

export type PdfNavigateSource = typeof PdfNavigateSource[keyof typeof PdfNavigateSource];

export const PdfAnnotationAuthor = {
  User: 'user',
  Agent: 'agent',
} as const;

export type PdfAnnotationAuthor = typeof PdfAnnotationAuthor[keyof typeof PdfAnnotationAuthor];

export const PdfQuickPromptAction = {
  PaperGuide: 'paper_guide',
  TranslateExplain: 'translate_explain',
  ExplainFormula: 'explain_formula',
  AutoAnnotate: 'auto_annotate',
  SummarizeSelection: 'summarize_selection',
} as const;

export type PdfQuickPromptAction = typeof PdfQuickPromptAction[keyof typeof PdfQuickPromptAction];

export const PDF_CITATION_HREF_PREFIX = '#pdf-ref' as const;

export const PDF_LIMITS = {
  MaxPagesPerRead: 20,
  MaxTextChars: 60_000,
  MaxSearchHits: 200,
  MaxFileBytes: 200 * 1024 * 1024,
  DefaultTimeoutMs: 30_000,
  OcrTimeoutMs: 120_000,
  ExportTimeoutMs: 90_000,
  MaxStdoutBytes: 16 * 1024 * 1024,
  MaxAnnotationsPerFile: 1_000,
  MaxRectsPerHighlight: 64,
} as const;
