import React from 'react';

// ============================================================
// Unified 28×28 folded-sheet file-type SVG icon family
// Every file type shares the same rounded document silhouette,
// translucent folded corner, and pure-vector centered glyph so
// visual weight stays consistent across cards, lists, and trees.
// ============================================================

interface IconProps {
  className?: string;
}

const SHEET_BODY_PATH =
  'M7.5 2H17.1C17.85 2 18.57 2.3 19.1 2.83L23.17 6.9C23.7 7.43 24 8.15 24 8.9V22.5C24 24.43 22.43 26 20.5 26H7.5C5.57 26 4 24.43 4 22.5V5.5C4 3.57 5.57 2 7.5 2Z';

const SHEET_FOLD_PATH =
  'M23.8 8.2L17.8 2.2V5.7C17.8 7.08 18.92 8.2 20.3 8.2H23.8Z';

interface FoldedSheetProps {
  className?: string;
  muted?: boolean;
  markColor?: string;
  children?: React.ReactNode;
}

const FoldedSheet: React.FC<FoldedSheetProps> = ({
  className,
  muted = false,
  markColor = '#FFFFFF',
  children,
}) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 28 28"
    fill="none"
    className={className}
    aria-hidden="true"
  >
    <path d={SHEET_BODY_PATH} fill="currentColor" />
    {muted ? (
      <path d={SHEET_FOLD_PATH} fill="#000000" fillOpacity="0.16" />
    ) : (
      <path d={SHEET_FOLD_PATH} fill="#FFFFFF" fillOpacity="0.68" />
    )}
    {children && <g color={markColor}>{children}</g>}
  </svg>
);

/** HTML / web page icon — blue folded sheet with white globe */
export const HtmlFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <circle cx="14" cy="16.2" r="4.9" stroke="currentColor" strokeWidth="1.45" />
    <ellipse cx="14" cy="16.2" rx="2.15" ry="4.9" stroke="currentColor" strokeWidth="1.35" />
    <path d="M9.3 16.2H18.7" stroke="currentColor" strokeWidth="1.35" />
  </FoldedSheet>
);

/** Markdown document icon — deep slate-blue folded sheet with crisp pure-vector "MD" */
export const MarkdownFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M7.4 19.3V13.9H8.85L10.45 16.55L12.05 13.9H13.5V19.3H12.2V16.05L10.45 18.8L8.7 16.05V19.3H7.4ZM14.9 19.3V13.9H17.15C18.85 13.9 19.95 14.95 19.95 16.6C19.95 18.25 18.85 19.3 17.15 19.3H14.9ZM16.25 18.18H17.1C18.02 18.18 18.58 17.58 18.58 16.6C18.58 15.62 18.02 15.02 17.1 15.02H16.25V18.18Z"
      fill="currentColor"
    />
  </FoldedSheet>
);

/** Word document icon — royal blue folded sheet with pure-vector "W" */
export const WordIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M8.6 13.5H10.1L11.35 17.95L12.75 13.5H14.2L15.6 17.95L16.85 13.5H18.35L16.4 19.6H14.9L13.48 15.25L12.05 19.6H10.55L8.6 13.5Z"
      fill="currentColor"
    />
  </FoldedSheet>
);

/** Excel spreadsheet icon — emerald folded sheet with crisp grid */
export const ExcelIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <rect x="9.3" y="12.2" width="9.4" height="7.6" rx="1.2" stroke="currentColor" strokeWidth="1.35" />
    <path d="M9.3 15.1H18.7M13.5 12.2V19.8" stroke="currentColor" strokeWidth="1.3" />
  </FoldedSheet>
);

/** PowerPoint presentation icon — warm terracotta folded sheet with pure-vector "P" */
export const PptIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M11.1 19.6V13.4H14C15.45 13.4 16.35 14.2 16.35 15.45C16.35 16.7 15.45 17.5 14 17.5H12.55V19.6H11.1ZM12.55 16.4H13.9C14.52 16.4 14.88 16.08 14.88 15.45C14.88 14.82 14.52 14.5 13.9 14.5H12.55V16.4Z"
      fill="currentColor"
    />
  </FoldedSheet>
);

/** PDF document icon — refined crimson folded sheet with pure-vector "PDF" */
export const PdfIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M7.4 19.1V14.2H9.45C10.55 14.2 11.2 14.8 11.2 15.75C11.2 16.7 10.55 17.3 9.45 17.3H8.65V19.1H7.4ZM8.65 16.3H9.4C9.8 16.3 10.02 16.1 10.02 15.75C10.02 15.4 9.8 15.2 9.4 15.2H8.65V16.3ZM12.1 19.1V14.2H13.9C15.35 14.2 16.25 15.15 16.25 16.65C16.25 18.15 15.35 19.1 13.9 19.1H12.1ZM13.35 18.05H13.9C14.62 18.05 15.02 17.55 15.02 16.65C15.02 15.75 14.62 15.25 13.9 15.25H13.35V18.05ZM17.15 19.1V14.2H20.5V15.22H18.4V16.24H20.25V17.24H18.4V19.1H17.15Z"
      fill="currentColor"
    />
  </FoldedSheet>
);

/** JavaScript file icon — warm amber-gold folded sheet with dark "JS" */
export const JavaScriptFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className} markColor="#1F2937">
    <path
      d="M12.7 13.6V17.65C12.7 18.9 11.95 19.6 10.7 19.6C9.75 19.6 9.05 19.15 8.8 18.4L9.95 17.85C10.1 18.2 10.35 18.42 10.7 18.42C11.15 18.42 11.4 18.12 11.4 17.55V13.6H12.7ZM16.85 19.6C15.4 19.6 14.45 18.95 14.2 17.95L15.35 17.45C15.55 18.1 16.05 18.45 16.85 18.45C17.48 18.45 17.88 18.18 17.88 17.78C17.88 17.36 17.52 17.18 16.62 16.95L16.12 16.82C15.05 16.54 14.45 15.98 14.45 15.08C14.45 14.08 15.3 13.45 16.65 13.45C17.82 13.45 18.65 13.95 18.95 14.8L17.82 15.32C17.62 14.8 17.22 14.55 16.62 14.55C16.08 14.55 15.75 14.78 15.75 15.1C15.75 15.45 16.05 15.62 16.82 15.82L17.32 15.95C18.52 16.25 19.18 16.78 19.18 17.75C19.18 18.88 18.25 19.6 16.85 19.6Z"
      fill="currentColor"
    />
  </FoldedSheet>
);

/** TypeScript file icon — TypeScript blue folded sheet with white "TS" */
export const TypeScriptFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M8.6 14.75V13.6H13.4V14.75H11.65V19.5H10.35V14.75H8.6ZM16.85 19.6C15.4 19.6 14.45 18.95 14.2 17.95L15.35 17.45C15.55 18.1 16.05 18.45 16.85 18.45C17.48 18.45 17.88 18.18 17.88 17.78C17.88 17.36 17.52 17.18 16.62 16.95L16.12 16.82C15.05 16.54 14.45 15.98 14.45 15.08C14.45 14.08 15.3 13.45 16.65 13.45C17.82 13.45 18.65 13.95 18.95 14.8L17.82 15.32C17.62 14.8 17.22 14.55 16.62 14.55C16.08 14.55 15.75 14.78 15.75 15.1C15.75 15.45 16.05 15.62 16.82 15.82L17.32 15.95C18.52 16.25 19.18 16.78 19.18 17.75C19.18 18.88 18.25 19.6 16.85 19.6Z"
      fill="currentColor"
    />
  </FoldedSheet>
);

/** Python file icon — classic Python blue folded sheet with white emblem */
export const PythonFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M13.95 11.4C11.9 11.4 12.05 12.28 12.05 12.28V13.52H14.08V13.94H11.22C11.22 13.94 9.85 13.78 9.85 15.92C9.85 18.06 11.05 17.98 11.05 17.98H11.78V16.94C11.78 16.94 11.74 15.74 12.96 15.74H14.98C14.98 15.74 16.08 15.76 16.08 14.66V12.7C16.08 12.7 16.25 11.4 13.95 11.4ZM12.86 12.16C13.09 12.16 13.28 12.35 13.28 12.58C13.28 12.81 13.09 13 12.86 13C12.63 13 12.44 12.81 12.44 12.58C12.44 12.35 12.63 12.16 12.86 12.16Z"
      fill="currentColor"
    />
    <path
      d="M14.05 20.8C16.1 20.8 15.95 19.92 15.95 19.92V18.68H13.92V18.26H16.78C16.78 18.26 18.15 18.42 18.15 16.28C18.15 14.14 16.95 14.22 16.95 14.22H16.22V15.26C16.22 15.26 16.26 16.46 15.04 16.46H13.02C13.02 16.46 11.92 16.44 11.92 17.54V19.5C11.92 19.5 11.75 20.8 14.05 20.8ZM15.14 20.04C14.91 20.04 14.72 19.85 14.72 19.62C14.72 19.39 14.91 19.2 15.14 19.2C15.37 19.2 15.56 19.39 15.56 19.62C15.56 19.85 15.37 20.04 15.14 20.04Z"
      fill="#FDE047"
    />
  </FoldedSheet>
);

/** Archive / compressed file icon — amber folded sheet with zipper detail */
export const ArchiveIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M14 10.6V14.4M12.3 15.2H15.7V18.2C15.7 19.14 14.94 19.9 14 19.9C13.06 19.9 12.3 19.14 12.3 18.2V15.2Z"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M12.3 12.3H14M14 13.7H15.7" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
  </FoldedSheet>
);

/** Source code file icon — violet-indigo folded sheet with angle brackets */
export const CodeFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M11.1 13.8L8.6 16.3L11.1 18.8M16.9 13.8L19.4 16.3L16.9 18.8M14.8 13.2L13.2 19.4"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </FoldedSheet>
);

/** Plain text / config / default file icon — cool neutral folded sheet with text lines */
export const TextFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className} muted>
    <path
      d="M9.5 14.4H18.5M9.5 17.6H15.6"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </FoldedSheet>
);

/** Audio file icon — rose folded sheet with musical note */
export const AudioFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M12.2 18.4V13.4L17.4 12.2V17.2"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="10.9" cy="18.4" r="1.45" fill="currentColor" />
    <circle cx="16.1" cy="17.2" r="1.45" fill="currentColor" />
  </FoldedSheet>
);

/** Video file icon — violet folded sheet with rounded play mark */
export const VideoFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <path
      d="M11.6 13.3C11.6 12.68 12.28 12.3 12.82 12.62L17.22 15.27C17.74 15.58 17.74 16.34 17.22 16.65L12.82 19.3C12.28 19.62 11.6 19.24 11.6 18.62V13.3Z"
      fill="currentColor"
    />
  </FoldedSheet>
);

/** Image file icon — violet-blue folded sheet with sun and mountains */
export const ImageFileIcon: React.FC<IconProps> = ({ className }) => (
  <FoldedSheet className={className}>
    <circle cx="11" cy="13.6" r="1.25" fill="currentColor" />
    <path
      d="M8.7 19.4L11.4 16L13.25 18.1L15.45 15.25L19.1 19.4H8.7Z"
      fill="currentColor"
    />
  </FoldedSheet>
);

// ============================================================
// File extension → type info mapping
// ============================================================

export interface FileTypeInfo {
  icon: React.FC<IconProps>;
  color: string;
  label: string;
}

const EXT_MAP: Record<string, FileTypeInfo> = {};

const register = (extensions: string[], info: FileTypeInfo) => {
  for (const ext of extensions) {
    EXT_MAP[ext] = info;
  }
};

// HTML / Web page
register(['.html', '.htm'], { icon: HtmlFileIcon, color: '#4176E6', label: 'HTML' });
// Markdown
register(['.md', '.markdown', '.mdx'], { icon: MarkdownFileIcon, color: '#3B5168', label: 'Markdown' });
// Word
register(['.doc', '.docx'], { icon: WordIcon, color: '#2F6CE0', label: 'Word' });
// Excel
register(['.xls', '.xlsx', '.csv', '.tsv'], { icon: ExcelIcon, color: '#1F9D55', label: 'Excel' });
// PPT
register(['.ppt', '.pptx'], { icon: PptIcon, color: '#DF6D26', label: 'PPT' });
// PDF
register(['.pdf'], { icon: PdfIcon, color: '#D9383A', label: 'PDF' });
// Archive
register(['.zip', '.rar', '.7z', '.tar', '.gz', '.tgz', '.bz2', '.xz'], { icon: ArchiveIcon, color: '#C88A1E', label: 'Archive' });
// JavaScript
register(['.js', '.mjs', '.cjs', '.jsx'], { icon: JavaScriptFileIcon, color: '#ECC93B', label: 'JavaScript' });
// TypeScript
register(['.ts', '.mts', '.cts', '.tsx'], { icon: TypeScriptFileIcon, color: '#3178C6', label: 'TypeScript' });
// Python
register(['.py', '.pyi', '.pyw'], { icon: PythonFileIcon, color: '#3776AB', label: 'Python' });
// Code
register([
  '.java', '.go', '.rs', '.c', '.cpp', '.cc', '.cxx', '.h', '.hpp', '.cs',
  '.css', '.scss', '.sass', '.less', '.xml', '.plist',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd',
  '.rb', '.php', '.swift', '.kt', '.kts', '.lua', '.r', '.scala', '.dart',
  '.sql', '.graphql', '.gql', '.proto', '.vue', '.svelte', '.astro',
  '.tf', '.hcl', '.cmake', '.gradle', '.groovy', '.zig', '.m', '.mm',
], { icon: CodeFileIcon, color: '#6E5CE6', label: 'Code' });
// Text / Config
register([
  '.txt', '.log', '.json', '.jsonc', '.json5',
  '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.env',
  '.gitignore', '.gitattributes', '.dockerignore', '.editorconfig', '.npmrc',
  '.lock', '.diff', '.patch',
], { icon: TextFileIcon, color: '#94A3B8', label: 'Text' });
// Subtitle
register(['.srt'], { icon: TextFileIcon, color: '#94A3B8', label: 'SRT' });
register(['.vtt'], { icon: TextFileIcon, color: '#94A3B8', label: 'VTT' });
// Audio
register(['.mp3', '.wav', '.flac', '.ogg', '.aac', '.m4a', '.wma'], { icon: AudioFileIcon, color: '#DB3A7C', label: 'Audio' });
// Video
register(['.mp4', '.avi', '.mov', '.mkv', '.wmv', '.flv', '.webm'], { icon: VideoFileIcon, color: '#7C5CE6', label: 'Video' });
// Image (fallback — used when thumbnail rendering fails)
register(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.tiff', '.tif', '.ico', '.avif'], { icon: ImageFileIcon, color: '#7C5CFF', label: 'Image' });

const KNOWN_CODE_FILENAMES = new Set(['dockerfile', 'makefile', 'gnumakefile', 'gemfile', 'rakefile', 'podfile']);
const KNOWN_MARKDOWN_FILENAMES = new Set(['readme', 'changelog', 'contributing']);

/** Default info for unrecognized file types */
const DEFAULT_FILE_TYPE_INFO: FileTypeInfo = { icon: TextFileIcon, color: '#A1AAB5', label: 'File' };

/**
 * Get file type icon info from a file name.
 * Extension matching is case-insensitive.
 */
export function getFileTypeInfo(fileName: string): FileTypeInfo {
  const baseName = fileName.split(/[\\/]/).pop() ?? fileName;
  const lowerBaseName = baseName.toLowerCase();
  if (KNOWN_CODE_FILENAMES.has(lowerBaseName)) {
    return { icon: CodeFileIcon, color: '#6E5CE6', label: 'Code' };
  }
  if (KNOWN_MARKDOWN_FILENAMES.has(lowerBaseName)) {
    return { icon: MarkdownFileIcon, color: '#3B5168', label: 'Markdown' };
  }
  const dotIndex = baseName.lastIndexOf('.');
  if (dotIndex === -1) return DEFAULT_FILE_TYPE_INFO;
  const ext = baseName.slice(dotIndex).toLowerCase();
  return EXT_MAP[ext] || DEFAULT_FILE_TYPE_INFO;
}
