import 'katex/dist/katex.min.css';

import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { parsePdfCitationHref } from '@shared/pdf/citation';
import React, { createContext, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { i18nService } from '../services/i18n';
import { emitPdfNavigate } from '../services/pdf/pdfNavigationBus';
import { normalizeShellFilePath } from '../services/shellAppsCache';
import { getCachedImageSize, rememberImageSize } from '../utils/imageDisplaySize';
import { showShellFailureToast, showToast } from '../utils/localFileActions';
import {
  groupMarkdownBlocksIntoChunks,
  groupStreamingBlocksIntoChunks,
  hasUnclosedDisplayMath,
  IncrementalMarkdownBlockSplitter,
  MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD,
  MARKDOWN_DEFERRED_INITIAL_CHUNKS,
  MARKDOWN_DEFERRED_STEP_CHUNKS,
  MARKDOWN_IDLE_HYDRATION_CHAR_LIMIT,
  scanMarkdownDocumentMetadata,
  shouldDeferMarkdownChunks,
  splitOversizedPlainBlocks,
} from '../utils/markdownBlocks';
import { transformMarkdownTextSegments } from '../utils/markdownCodeSegments';
import { type MarkdownComponents, markdownTreeToJsx, parseMarkdownTree, renderMarkdownToJsx } from '../utils/markdownRenderer';
import { getSettledMessageMarkdown, type SettledMarkdownBlock } from '../utils/settledMessageMarkdown';
import CodeBlock from './CodeBlock';
import LocalFileContextMenu from './common/LocalFileContextMenu';
import { MARKDOWN_PREVIEW_IMAGE_ATTR } from './cowork/imagePreviewNavigation';
import { hasMessageSpeechNode } from './cowork/messageSpeech/text';
import { type MarkdownLinkOpener, useMarkdownLinkOpener } from './markdownLinkOpener';

const SAFE_URL_PROTOCOLS = new Set(['http', 'https', 'mailto', 'tel', 'file', 'localfile', 'kit']);
const INTERNAL_URL_PROTOCOLS = new Set(['kit']);
// no-underline and the inherited weight override @tailwindcss/typography, whose
// `.prose a` rule otherwise underlines every link at weight 500 (lighter than
// the surrounding text inside **bold**).
const LINK_CLASS_NAME = 'text-primary no-underline [font-weight:inherit] decoration-primary/40 underline-offset-[3px] hover:text-primary-hover hover:underline transition-colors break-words [overflow-wrap:anywhere]';
const DEFERRED_TAIL_OBSERVER_MARGIN = '900px 0px 900px 0px';
const IDLE_HYDRATION_STEP_CHUNKS = 2;
const IDLE_HYDRATION_FALLBACK_DELAY_MS = 32;
type MarkdownSpacing = 'normal' | 'compact';

const encodeFileUrl = (url: string): string => {
  // Encode unescaped characters without double-encoding existing %XX sequences
  // (e.g. file:///Users/.../Application%20Support/... from encodeURI / pathToFileURL).
  const encoded = url
    .split(/(%[0-9A-Fa-f]{2})/g)
    .map((part, index) => (index % 2 === 1 ? part : encodeURI(part)))
    .join('');
  return encoded.replace(/\(/g, '%28').replace(/\)/g, '%29');
};

const encodeFileUrlDestination = (dest: string): string => {
  const trimmed = dest.trim();
  if (!/^<?file:\/\//i.test(trimmed)) {
    return dest;
  }

  let core = trimmed;
  let prefix = '';
  let suffix = '';
  if (core.startsWith('<') && core.endsWith('>')) {
    prefix = '<';
    suffix = '>';
    core = core.slice(1, -1);
  }

  const encoded = encodeFileUrl(core);
  return dest.replace(trimmed, `${prefix}${encoded}${suffix}`);
};

const findMarkdownLinkEnd = (input: string, start: number): number => {
  let depth = 1;
  for (let i = start; i < input.length; i += 1) {
    const char = input[i];
    if (char === '\\') {
      i += 1;
      continue;
    }
    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char === ')') {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
    if (char === '\n') {
      return -1;
    }
  }
  return -1;
};

const encodeFileUrlsInMarkdown = (content: string): string => {
  if (!content.includes('file://')) {
    return content;
  }

  let result = '';
  let cursor = 0;
  while (cursor < content.length) {
    const openIndex = content.indexOf('](', cursor);
    if (openIndex === -1) {
      result += content.slice(cursor);
      break;
    }

    result += content.slice(cursor, openIndex + 2);
    const destStart = openIndex + 2;
    const destEnd = findMarkdownLinkEnd(content, destStart);
    if (destEnd === -1) {
      result += content.slice(destStart);
      break;
    }

    const dest = content.slice(destStart, destEnd);
    result += encodeFileUrlDestination(dest);
    result += ')';
    cursor = destEnd + 1;
  }
  return result;
};

/**
 * Convert LaTeX-style math delimiters into the dollar delimiters that
 * remark-math understands: `\[...\]` becomes a `$$` display block and
 * `\(...\)` becomes `$...$` inline math. LLMs frequently emit the LaTeX
 * delimiters, which remark-math ignores, so the raw markup leaked into the
 * rendered message. Fenced code blocks and inline code spans are left
 * untouched, and `\\[...]` (a LaTeX line break with spacing) is not treated
 * as an opening delimiter.
 */
const convertSegmentLatexDelimiters = (segment: string): string => segment
  .replace(/(?<!\\)\\\[([\s\S]*?)\\\]/g, (match, inner: string) => {
    const trimmed = inner.trim();
    return trimmed ? `\n$$\n${trimmed}\n$$\n` : match;
  })
  .replace(/(?<!\\)\\\(([\s\S]*?)\\\)/g, (match, inner: string) => {
    const trimmed = inner.trim();
    return trimmed ? `$${trimmed}$` : match;
  });

export const convertLatexMathDelimiters = (content: string): string => {
  if (!content.includes('\\[') && !content.includes('\\(')) {
    return content;
  }
  return transformMarkdownTextSegments(content, convertSegmentLatexDelimiters);
};

/**
 * Normalize multi-line display math blocks for remark-math compatibility.
 * remark-math treats $$ like code fences: opening $$ must be on its own line,
 * and closing $$ must also be on its own line.
 * LLMs often output $$content\n...\ncontent$$ which breaks parsing and corrupts
 * all subsequent markdown. This function normalizes such blocks.
 */
const normalizeDisplayMath = (content: string): string => {
  return content.replace(/\$\$([\s\S]+?)\$\$/g, (match, inner) => {
    if (!inner.includes('\n')) {
      return match;
    }
    return `$$\n${inner.trim()}\n$$`;
  });
};

// Markdown's URI normalization percent-encodes backslashes before link rendering.
const isWindowsAbsoluteFileHref = (href: string): boolean => /^[A-Za-z]:(?:[\\/]|%5c|%2f)/i.test(href);

export const safeUrlTransform = (url: string): string => {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;

  if (isWindowsAbsoluteFileHref(trimmed)) {
    return trimmed;
  }

  const match = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!match) {
    return trimmed;
  }

  const protocol = match[1].toLowerCase();
  if (SAFE_URL_PROTOCOLS.has(protocol)) {
    return trimmed;
  }

  return '';
};

const getHrefProtocol = (href: string): string | null => {
  const trimmed = href.trim();
  // A Windows drive letter is a local path, not an external URL scheme.
  if (isWindowsAbsoluteFileHref(trimmed)) return null;
  const match = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
  if (!match) return null;
  return match[1].toLowerCase();
};

const isExternalHref = (href: string): boolean => {
  const protocol = getHrefProtocol(href);
  if (!protocol) return false;
  if (INTERNAL_URL_PROTOCOLS.has(protocol)) return false;
  return protocol !== 'file' && protocol !== 'localfile';
};

export const isInternalHref = (href: string): boolean => {
  const protocol = getHrefProtocol(href);
  return !!protocol && INTERNAL_URL_PROTOCOLS.has(protocol);
};

const openExternalViaDefaultBrowser = async (url: string): Promise<boolean> => {
  const openExternal = (window as any)?.electron?.shell?.openExternal;
  if (typeof openExternal !== 'function') {
    return false;
  }

  try {
    const result = await openExternal(url);
    return !!result?.success;
  } catch (error) {
    console.error('Failed to open external link with system browser:', url, error);
    return false;
  }
};

const openExternalViaAnchorFallback = (url: string): void => {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
};

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const stripHashAndQuery = (value: string): string => value.split('#')[0].split('?')[0];

export const normalizeMarkdownLocalFilePath = (value: string): string => {
  const cleaned = stripHashAndQuery(value.trim());
  if (/^file:/i.test(cleaned)) {
    return normalizeShellFilePath(cleaned);
  }
  let normalized = cleaned.replace(/^localfile:\/\//i, '');
  if (/^\/[A-Za-z]:/.test(normalized)) {
    normalized = normalized.slice(1);
  }
  return safeDecodeURIComponent(normalized);
};

const hasFileExtension = (value: string): boolean => /\.[A-Za-z0-9]{1,6}$/.test(value);

const looksLikeDirectory = (value: string): boolean => {
  if (!value) return false;
  if (value.endsWith('/') || value.endsWith('\\')) return true;
  return !hasFileExtension(value);
};

const isLikelyLocalFilePath = (href: string): boolean => {
  if (!href) return false;
  if (/^file:\/\//i.test(href)) return true;
  if (/^localfile:\/\//i.test(href)) return true;
  if (isWindowsAbsoluteFileHref(href)) return true;
  if (href.startsWith('/') || href.startsWith('./') || href.startsWith('../')) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return false;

  const base = stripHashAndQuery(href);
  if (base.includes('/') || base.includes('\\')) return true;

  const extMatch = base.match(/\.([A-Za-z0-9]{1,6})$/);
  if (!extMatch) return false;
  const ext = extMatch[1].toLowerCase();
  const commonTlds = new Set(['com', 'net', 'org', 'io', 'cn', 'co', 'ai', 'app', 'dev', 'gov', 'edu']);
  return !commonTlds.has(ext);
};

const toFileHref = (filePath: string): string => {
  const normalized = filePath.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(filePath)) {
    return `file:///${normalized}`;
  }
  if (normalized.startsWith('/')) {
    return `file://${normalized}`;
  }
  return `file://${normalized}`;
};

const encodeLocalPathForUrl = (filePath: string): string => {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .map((segment, index) => {
      if (index === 0 && segment === '') return '';
      if (/^[A-Za-z]:$/.test(segment)) return segment;
      return encodeURIComponent(segment);
    })
    .join('/');
};

const toLocalFileSrc = (filePath: string): string => {
  const normalized = normalizeMarkdownLocalFilePath(filePath);
  const encoded = encodeLocalPathForUrl(normalized);
  if (/^[A-Za-z]:/.test(normalized)) {
    return `localfile:///${encoded}`;
  }
  if (encoded.startsWith('/')) {
    return `localfile://${encoded}`;
  }
  return `localfile:///${encoded}`;
};

const isRemoteOrInlineImageSrc = (src: string): boolean => {
  return /^(?:https?|data|blob):/i.test(src);
};

export const resolveMarkdownImageSrc = (
  src: unknown,
  alt: unknown,
  resolveLocalFilePath?: (href: string, text: string) => string | null
): string | undefined => {
  if (typeof src !== 'string') return undefined;

  const srcValue = src.trim();
  if (!srcValue || isRemoteOrInlineImageSrc(srcValue)) {
    return srcValue || undefined;
  }

  const altText = typeof alt === 'string' ? alt : '';
  const resolvedPath = resolveLocalFilePath ? resolveLocalFilePath(srcValue, altText) : null;
  if (resolvedPath) {
    return toLocalFileSrc(resolvedPath);
  }

  if (/^(?:file|localfile):\/\//i.test(srcValue)) {
    return toLocalFileSrc(srcValue);
  }

  if (srcValue.startsWith('/') && !srcValue.startsWith('//')) {
    return toLocalFileSrc(srcValue);
  }

  if (/^[A-Za-z]:[\\/]/.test(srcValue)) {
    return toLocalFileSrc(srcValue);
  }

  return srcValue;
};

const getLocalPathFromLink = (
  href: string | null,
  text: string,
  resolveLocalFilePath?: (href: string, text: string) => string | null
): string | null => {
  if (!href) return null;
  const resolved = resolveLocalFilePath ? resolveLocalFilePath(href, text) : null;
  if (resolved) return resolved;
  if (!isLikelyLocalFilePath(href)) return null;
  return normalizeMarkdownLocalFilePath(href) || null;
};

const findFallbackPathFromContext = (
  anchor: HTMLAnchorElement | null,
  fileName: string,
  resolveLocalFilePath?: (href: string, text: string) => string | null
): string | null => {
  const trimmedName = fileName.trim();
  if (!trimmedName || trimmedName.includes('/') || trimmedName.includes('\\')) {
    return null;
  }

  if (!anchor || typeof anchor.closest !== 'function') return null;
  const container = anchor.closest('.markdown-content');
  if (!container) return null;

  const anchors = Array.from(container.querySelectorAll('a'));
  const index = anchors.indexOf(anchor);
  if (index <= 0) return null;

  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = anchors[i] as HTMLAnchorElement;
    const candidateHref = candidate.getAttribute('href');
    const candidateText = candidate.textContent ?? '';
    const basePath = getLocalPathFromLink(candidateHref, candidateText, resolveLocalFilePath);
    if (!basePath || !looksLikeDirectory(basePath)) {
      continue;
    }

    const normalizedBase = basePath.replace(/[\\/]+$/, '');
    return `${normalizedBase}/${trimmedName}`;
  }

  return null;
};

const openLocalFileInApp = async (
  linkOpener: MarkdownLinkOpener | null,
  filePath: string,
): Promise<boolean> => {
  if (!linkOpener) return false;
  try {
    return await linkOpener.openLocalFile(filePath);
  } catch (error) {
    console.warn('[MarkdownContent] Failed to open local file in app, using the system app instead:', error);
    return false;
  }
};

interface LocalFileLinkProps {
  filePath: string;
  isDirectory: boolean;
  linkText: string;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  anchorProps: Record<string, unknown>;
  children: React.ReactNode;
}

const LocalFileLink: React.FC<LocalFileLinkProps> = ({
  filePath,
  isDirectory,
  linkText,
  resolveLocalFilePath,
  anchorProps,
  children,
}) => {
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const anchorRef = useRef<HTMLAnchorElement>(null);
  const linkOpener = useMarkdownLinkOpener();

  const openLink = async () => {
    try {
      if (!isDirectory && await openLocalFileInApp(linkOpener, filePath)) {
        return;
      }
      const result = await window.electron.shell.openPath(filePath);
      if (result?.success) {
        return;
      }

      const fallbackPath = findFallbackPathFromContext(
        anchorRef.current,
        linkText,
        resolveLocalFilePath
      );
      if (fallbackPath) {
        if (await openLocalFileInApp(linkOpener, fallbackPath)) {
          return;
        }
        const fallbackResult = await window.electron.shell.openPath(fallbackPath);
        if (!fallbackResult?.success) {
          console.error('Failed to open file (fallback):', fallbackPath, fallbackResult?.error);
          showShellFailureToast(fallbackResult, 'openFileFailed');
        }
      } else {
        console.error('Failed to open file:', filePath, result?.error);
        showShellFailureToast(result, 'openFileFailed');
      }
    } catch (error) {
      console.error('Failed to open file:', filePath, error);
      showToast(i18nService.t('openFileFailed'));
    }
  };

  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    void openLink();
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuPosition({ x: e.clientX, y: e.clientY });
  };

  return (
    <>
      <a
        ref={anchorRef}
        href={toFileHref(filePath)}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        className={`${LINK_CLASS_NAME} cursor-pointer`}
        title={filePath}
        {...anchorProps}
      >
        {children}
      </a>
      {menuPosition && (
        <LocalFileContextMenu
          filePath={filePath}
          isDirectory={isDirectory}
          position={menuPosition}
          onOpen={linkOpener ? () => { void openLink(); } : undefined}
          onClose={() => setMenuPosition(null)}
        />
      )}
    </>
  );
};

interface ExternalLinkProps {
  href: string;
  anchorProps: Record<string, unknown>;
  children: React.ReactNode;
}

const ExternalLink: React.FC<ExternalLinkProps> = ({ href, anchorProps, children }) => {
  const linkOpener = useMarkdownLinkOpener();

  const handleClick = async (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (linkOpener?.openWebLink(href)) {
      e.preventDefault();
      return;
    }

    const openExternal = (window as any)?.electron?.shell?.openExternal;
    if (typeof openExternal !== 'function') {
      return;
    }

    e.preventDefault();
    const opened = await openExternalViaDefaultBrowser(href);
    if (!opened) {
      openExternalViaAnchorFallback(href);
    }
  };

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={handleClick}
      className={LINK_CLASS_NAME}
      {...anchorProps}
    >
      {children}
    </a>
  );
};

// Matches the max-h-96 limit on markdown images.
const MARKDOWN_IMAGE_MAX_HEIGHT = 384;

interface MarkdownRenderContextValue {
  hideImage?: (src: string) => boolean;
  spacing: MarkdownSpacing;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  onImageClick?: (image: { src: string; alt?: string | null }, element?: HTMLImageElement) => void;
}

const DEFAULT_MARKDOWN_RENDER_CONTEXT: MarkdownRenderContextValue = {
  spacing: 'normal',
};

const MarkdownRenderContext = createContext<MarkdownRenderContextValue>(DEFAULT_MARKDOWN_RENDER_CONTEXT);
// Scoped to the active streaming tail block only, so flipping streaming -> settled
// never forces already-frozen sibling blocks to re-render via context.
const MarkdownBlockStreamingContext = createContext<boolean>(false);

const MarkdownParagraph: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <p className={`${spacing === 'compact' ? 'my-1' : 'my-3'} text-foreground`} {...props}>
      {children}
    </p>
  );
};

const MarkdownStrong: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => (
  <strong className="font-semibold text-foreground" {...props}>
    {children}
  </strong>
);

const MarkdownHeading1: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <h1 className={`${spacing === 'compact' ? 'mt-3 mb-1.5' : 'mt-6 mb-3'} text-xl font-semibold leading-snug text-foreground`} {...props}>
      {children}
    </h1>
  );
};

const MarkdownHeading2: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <h2 className={`${spacing === 'compact' ? 'mt-2.5 mb-1' : 'mt-5 mb-2.5'} text-[length:var(--lobster-text-markdownH2)] font-semibold leading-snug text-foreground`} {...props}>
      {children}
    </h2>
  );
};

const MarkdownHeading3: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <h3 className={`${spacing === 'compact' ? 'mt-2 mb-1' : 'mt-4 mb-2'} text-[length:var(--lobster-text-markdownH3)] font-semibold leading-snug text-foreground`} {...props}>
      {children}
    </h3>
  );
};

const MarkdownHeading4: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <h4 className={`${spacing === 'compact' ? 'mt-2 mb-1' : 'mt-4 mb-1.5'} text-[length:var(--lobster-text-markdownH4)] font-semibold leading-snug text-foreground`} {...props}>
      {children}
    </h4>
  );
};

const MarkdownUnorderedList: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <ul className={`${spacing === 'compact' ? 'my-1 [li>&]:my-0.5' : 'my-3 [li>&]:my-2'} list-disc pl-5 marker:text-foreground/60 text-foreground`} {...props}>
      {children}
    </ul>
  );
};

const MarkdownOrderedList: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <ol className={`${spacing === 'compact' ? 'my-1 [li>&]:my-0.5' : 'my-3 [li>&]:my-2'} list-decimal pl-6 marker:text-foreground/70 text-foreground`} {...props}>
      {children}
    </ol>
  );
};

const MarkdownListItem: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <li className={`${spacing === 'compact' ? 'my-0.5' : 'my-2'} pl-1 text-foreground`} {...props}>
      {children}
    </li>
  );
};

const MarkdownBlockquote: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <blockquote className={`${spacing === 'compact' ? 'my-1.5' : 'my-3'} border-l-4 border-primary pl-4 py-1 bg-surface-raised/30 rounded-r-lg text-foreground/90 overflow-x-auto`} {...props}>
      {children}
    </blockquote>
  );
};

const MarkdownPre: React.FC<any> = ({ children }) => {
  const isStreaming = useContext(MarkdownBlockStreamingContext);
  return React.isValidElement<React.ComponentProps<typeof CodeBlock>>(children)
    ? <CodeBlock {...children.props} inline={false} isStreaming={isStreaming} />
    : <>{children}</>;
};

const MarkdownCode: React.FC<any> = (props) => <CodeBlock {...props} inline />;

const MarkdownTable: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <div className={`${spacing === 'compact' ? 'my-2' : 'my-4'} overflow-x-auto rounded-xl border border-border`}>
      <table className="border-collapse w-full" {...props}>
        {children}
      </table>
    </div>
  );
};

const MarkdownThead: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => (
  <thead className="bg-surface-raised" {...props}>
    {children}
  </thead>
);

const MarkdownTbody: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => (
  <tbody className="divide-y divide-border" {...props}>
    {children}
  </tbody>
);

const MarkdownTr: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => (
  <tr className="divide-x divide-border" {...props}>
    {children}
  </tr>
);

const MarkdownTh: React.FC<any> = ({ node: _node, className: _className, children, align, style, ...props }) => (
  <th className="px-4 py-2 align-top text-left font-semibold text-foreground" style={{ ...style, textAlign: align ?? style?.textAlign }} {...props}>
    {children}
  </th>
);

const MarkdownTd: React.FC<any> = ({ node: _node, className: _className, children, align, style, ...props }) => (
  <td className="px-4 py-2 align-top text-foreground" style={{ ...style, textAlign: align ?? style?.textAlign }} {...props}>
    {children}
  </td>
);

const MarkdownImage: React.FC<any> = ({ node: _node, className: _className, src, alt, ...props }) => {
  const { spacing, resolveLocalFilePath, onImageClick, hideImage } = useContext(MarkdownRenderContext);
  const resolvedSrc = resolveMarkdownImageSrc(src, alt, resolveLocalFilePath);
  if (resolvedSrc && hideImage?.(resolvedSrc)) return null;
  const altText = typeof alt === 'string' ? alt : null;
  // An image shown before (reopened task, remounted turn) reserves its final box,
  // so the content below it does not jump when it decodes again.
  const knownSize = props.width || props.height ? null : getCachedImageSize(resolvedSrc);
  return (
    <img
      className={`max-w-full max-h-96 object-contain rounded-xl ${spacing === 'compact' ? 'my-2' : 'my-4'}${onImageClick ? ' cursor-pointer hover:opacity-90 transition-opacity' : ''}`}
      src={resolvedSrc}
      alt={altText ?? undefined}
      style={knownSize ? {
        width: Math.min(knownSize.width, (MARKDOWN_IMAGE_MAX_HEIGHT * knownSize.width) / knownSize.height),
        aspectRatio: `${knownSize.width} / ${knownSize.height}`,
      } : undefined}
      onLoad={(event: React.SyntheticEvent<HTMLImageElement>) => rememberImageSize(
        resolvedSrc,
        event.currentTarget.naturalWidth,
        event.currentTarget.naturalHeight,
      )}
      onClick={onImageClick && resolvedSrc
        ? (event: React.MouseEvent<HTMLImageElement>) => onImageClick({ src: resolvedSrc, alt: altText }, event.currentTarget)
        : undefined}
      {...(onImageClick && resolvedSrc ? { [MARKDOWN_PREVIEW_IMAGE_ATTR]: 'true' } : {})}
      {...props}
    />
  );
};

const MarkdownDetails: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  // remarkDetailsBlocks always puts <summary> first; the rest is the collapsible body.
  const [summary, ...body] = React.Children.toArray(children);
  return (
    <details className={`${spacing === 'compact' ? 'my-2' : 'my-3'} overflow-hidden rounded-xl border border-border bg-surface-raised/30 text-foreground`} {...props}>
      {summary}
      {body.length > 0 && (
        <div className={`border-t border-border ${spacing === 'compact' ? 'px-3 py-2' : 'px-4 py-3'}`}>
          {body}
        </div>
      )}
    </details>
  );
};

const MarkdownSummary: React.FC<any> = ({ node: _node, className: _className, children, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return (
    <summary className={`flex cursor-pointer select-none list-none items-center gap-1.5 font-medium text-foreground transition-colors hover:bg-surface-raised/60 [&::-webkit-details-marker]:hidden ${spacing === 'compact' ? 'px-3 py-1.5' : 'px-4 py-2.5'}`} {...props}>
      <ChevronRightIcon className="h-4 w-4 shrink-0 text-muted transition-transform duration-150 [details[open]>summary>&]:rotate-90" aria-hidden="true" />
      <span className="min-w-0 break-words">
        {React.Children.count(children) > 0 ? children : i18nService.t('markdownDetailsSummary')}
      </span>
    </summary>
  );
};

const MarkdownHr: React.FC<any> = ({ node: _node, ...props }) => {
  const { spacing } = useContext(MarkdownRenderContext);
  return <hr className={`${spacing === 'compact' ? 'my-2' : 'my-5'} border-border`} {...props} />;
};

const MarkdownLink: React.FC<any> = ({ node: _node, href, className: _className, children, ...props }) => {
  const { resolveLocalFilePath } = useContext(MarkdownRenderContext);
  const linkOpener = useMarkdownLinkOpener();
  if (typeof href === 'string' && href.startsWith('#artifact-')) {
    return null;
  }

  const pdfCitation = typeof href === 'string' ? parsePdfCitationHref(href) : null;
  if (pdfCitation) {
    return (
      <button
        type="button"
        onClick={event => {
          event.preventDefault();
          const delivered = emitPdfNavigate(pdfCitation);
          if (!delivered && pdfCitation.filePath && linkOpener) {
            void openLocalFileInApp(linkOpener, pdfCitation.filePath);
          }
        }}
        className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.2 text-[0.88em] font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300 align-baseline"
        title={pdfCitation.quote || pdfCitation.label || `P.${pdfCitation.page}`}
      >
        <span>{children}</span>
      </button>
    );
  }

  const hrefValue = typeof href === 'string' ? href.trim() : '';
  const isInternalLink = !!hrefValue && isInternalHref(hrefValue);
  const isExternalLink = !!hrefValue && isExternalHref(hrefValue);
  const linkText = Array.isArray(children) ? children.join('') : String(children ?? '');
  const resolvedPath = hrefValue && !isInternalLink && !isExternalLink && resolveLocalFilePath
    ? resolveLocalFilePath(hrefValue, linkText)
    : null;
  const isLocalFilePath = !!hrefValue && !isInternalLink && !isExternalLink && (resolvedPath || isLikelyLocalFilePath(hrefValue));

  if (isInternalLink) {
    return (
      <span
        className="inline-flex max-w-full items-center rounded-md bg-surface-raised px-1.5 py-0.5 text-[0.9em] font-medium leading-normal text-foreground ring-1 ring-border/60 align-baseline"
        title={hrefValue}
      >
        <span className="min-w-0 truncate">{children}</span>
      </span>
    );
  }

  if (isLocalFilePath) {
    const filePath = normalizeMarkdownLocalFilePath(resolvedPath ?? hrefValue);

    return (
      <LocalFileLink
        filePath={filePath}
        isDirectory={looksLikeDirectory(filePath)}
        linkText={linkText}
        resolveLocalFilePath={resolveLocalFilePath}
        anchorProps={props}
      >
        {children}
      </LocalFileLink>
    );
  }

  if (isExternalLink) {
    return (
      <ExternalLink href={hrefValue} anchorProps={props}>
        {children}
      </ExternalLink>
    );
  }

  return (
    <a
      href={hrefValue}
      target="_blank"
      rel="noopener noreferrer"
      className={LINK_CLASS_NAME}
      {...props}
    >
      {children}
    </a>
  );
};

// Keep component identities fixed at module scope so prop updates (e.g.
// streaming callbacks or spacing changes) reconcile Markdown subtrees in place
// instead of unmounting stateful blocks like CodeBlock/CodeMirror.
export const MARKDOWN_COMPONENTS: MarkdownComponents = {
  p: MarkdownParagraph,
  strong: MarkdownStrong,
  h1: MarkdownHeading1,
  h2: MarkdownHeading2,
  h3: MarkdownHeading3,
  h4: MarkdownHeading4,
  ul: MarkdownUnorderedList,
  ol: MarkdownOrderedList,
  li: MarkdownListItem,
  blockquote: MarkdownBlockquote,
  pre: MarkdownPre,
  code: MarkdownCode,
  table: MarkdownTable,
  thead: MarkdownThead,
  tbody: MarkdownTbody,
  tr: MarkdownTr,
  th: MarkdownTh,
  td: MarkdownTd,
  img: MarkdownImage,
  details: MarkdownDetails,
  summary: MarkdownSummary,
  hr: MarkdownHr,
  a: MarkdownLink,
};

const normalizeMarkdownContent = (content: string): string => {
  if (!content.includes('file://') && !content.includes('\\(')
    && !content.includes('\\[') && !content.includes('$$')) {
    return content;
  }
  return transformMarkdownTextSegments(content, segment =>
    normalizeDisplayMath(convertSegmentLatexDelimiters(encodeFileUrlsInMarkdown(segment))));
};

const getMarkdownBlockSource = (content: string, referenceDefinitions: string) => {
  const normalized = normalizeMarkdownContent(content);
  return referenceDefinitions && normalized.includes('[') ? `${normalized}\n\n${referenceDefinitions}` : normalized;
};

function prepareSettledBlock(block: SettledMarkdownBlock) {
  if (!block.tree) {
    const source = getMarkdownBlockSource(block.content, block.referenceDefinitions);
    block.tree = parseMarkdownTree(source, { urlTransform: safeUrlTransform }, tree => {
      // Speech uses the original Markdown. Fall back to its own grammar for transformed math and URLs.
      if (source === block.content || source === `${block.content}\n\n${block.referenceDefinitions}`) {
        block.hasSpeech = hasMessageSpeechNode(tree);
      }
    });
  }
  return block.tree;
}

/** One syntax tree per idle slice, in the same layout that a settled assistant answer will mount. */
export function* prepareHistoryMarkdown(messageId: string, content: string): Generator<void> {
  const document = getSettledMessageMarkdown(messageId, content);
  for (const block of document?.blocks ?? []) {
    prepareSettledBlock(block);
    yield;
  }
}

interface MemoMarkdownBlockProps {
  content: string;
  referenceDefinitions: string;
  isStreamingBlock: boolean;
  deferMath: boolean;
  preparedBlock?: SettledMarkdownBlock;
  wrapStreamingContext?: boolean;
}

const MemoMarkdownBlock = memo<MemoMarkdownBlockProps>(({
  content,
  referenceDefinitions,
  isStreamingBlock,
  deferMath,
  preparedBlock,
  wrapStreamingContext = false,
}) => {
  const rendered = useMemo(() => {
    if (preparedBlock) return markdownTreeToJsx(prepareSettledBlock(preparedBlock), MARKDOWN_COMPONENTS);
    const source = getMarkdownBlockSource(content, referenceDefinitions);
    return renderMarkdownToJsx(source, {
      components: MARKDOWN_COMPONENTS,
      urlTransform: safeUrlTransform,
      deferMath,
    });
  }, [content, referenceDefinitions, deferMath, preparedBlock]);

  // Keep a stable provider wrapper in streaming layouts so flipping
  // `isStreamingBlock` from true to false never remounts stateful tail blocks.
  if (wrapStreamingContext) {
    return (
      <MarkdownBlockStreamingContext.Provider value={isStreamingBlock}>
        {rendered}
      </MarkdownBlockStreamingContext.Provider>
    );
  }
  return rendered;
});
MemoMarkdownBlock.displayName = 'MemoMarkdownBlock';

interface MarkdownContentProps {
  content: string;
  hideImage?: (src: string) => boolean;
  messageId?: string;
  className?: string;
  spacing?: MarkdownSpacing;
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  enableLargePreview?: boolean;
  forceExpanded?: boolean;
  isStreaming?: boolean;
  onImageClick?: (image: { src: string; alt?: string | null }, element?: HTMLImageElement) => void;
}

const MarkdownContentImpl: React.FC<MarkdownContentProps> = ({
  content,
  hideImage,
  messageId,
  className = '',
  spacing = 'normal',
  resolveLocalFilePath,
  enableLargePreview = true,
  forceExpanded = false,
  isStreaming = false,
  onImageClick,
}) => {
  const [mountedChunkCount, setMountedChunkCount] = useState(MARKDOWN_DEFERRED_INITIAL_CHUNKS);
  const splitterRef = useRef<IncrementalMarkdownBlockSplitter | null>(null);
  const streamSessionRef = useRef<{ active: boolean; lastContent: string }>({
    active: false,
    lastContent: '',
  });
  const deferredTailRef = useRef<HTMLDivElement>(null);

  const renderContext = useMemo<MarkdownRenderContextValue>(
    () => ({ spacing, resolveLocalFilePath, onImageClick, hideImage }),
    [spacing, resolveLocalFilePath, onImageClick, hideImage],
  );
  const compact = spacing === 'compact';
  const markdownTextClassName = compact ? 'text-markdown-body-compact' : 'text-markdown-body';

  // Once a mounted instance streams content, keep the streaming chunk layout
  // after it settles so already-mounted blocks/code/images never reparent or
  // flash, and completed replies never reverse-collapse.
  const useStreamingLayout = useMemo(() => {
    if (isStreaming) {
      streamSessionRef.current = { active: true, lastContent: content };
      return true;
    }
    const prev = streamSessionRef.current;
    const prevTrimmed = prev.lastContent.trimEnd();
    if (prev.active && prevTrimmed && content.startsWith(prevTrimmed)) {
      streamSessionRef.current = { active: true, lastContent: content };
      return true;
    }
    streamSessionRef.current = { active: false, lastContent: content };
    return false;
  }, [content, isStreaming]);

  const prepared = useMemo(() => (
    messageId && !useStreamingLayout && !compact && enableLargePreview
      ? getSettledMessageMarkdown(messageId, content) : undefined
  ), [messageId, useStreamingLayout, compact, enableLargePreview, content]);
  const rawBlocks = useMemo(() => {
    if (!content || prepared) {
      splitterRef.current?.reset();
      return [];
    }
    if (!splitterRef.current) {
      splitterRef.current = new IncrementalMarkdownBlockSplitter();
    }
    return splitterRef.current.update(content);
  }, [content, prepared]);

  const metadata = useMemo(() => prepared?.metadata ?? scanMarkdownDocumentMetadata(content), [content, prepared]);

  const settledChunks = useMemo(() => {
    if (prepared) return prepared.chunks;
    if (useStreamingLayout || metadata.hasFootnotes || !enableLargePreview) {
      return null;
    }
    const blocksForChunking = content.length > MARKDOWN_DEFERRED_HYDRATION_CHAR_THRESHOLD
      ? splitOversizedPlainBlocks(rawBlocks)
      : rawBlocks;
    return groupMarkdownBlocksIntoChunks(blocksForChunking, compact);
  }, [compact, content.length, enableLargePreview, metadata.hasFootnotes, prepared, rawBlocks, useStreamingLayout]);

  const streamingChunks = useMemo(() => {
    if (!useStreamingLayout || metadata.hasFootnotes) {
      return null;
    }
    return groupStreamingBlocksIntoChunks(rawBlocks, compact);
  }, [compact, metadata.hasFootnotes, rawBlocks, useStreamingLayout]);

  const totalSettledChunks = settledChunks?.length ?? 0;
  const canDeferTail = (
    settledChunks !== null
    && !forceExpanded
    && shouldDeferMarkdownChunks(content.length, totalSettledChunks)
  );
  const hasDeferredTail = canDeferTail && mountedChunkCount < totalSettledChunks;

  // Reset the auto-hydration cursor only when switching to a different giant
  // settled document on the same mounted component instance.
  useEffect(() => {
    setMountedChunkCount(MARKDOWN_DEFERRED_INITIAL_CHUNKS);
  }, [content, canDeferTail]);

  // Seamless viewport-proximity hydration for genuinely giant settled docs
  // (> 80 KB): mounts additional chunks automatically well before the user
  // scrolls into the tail, with zero manual "Load more" interruption.
  useEffect(() => {
    if (!hasDeferredTail) return undefined;
    const tailEl = deferredTailRef.current;
    if (!tailEl || typeof IntersectionObserver === 'undefined') return undefined;

    let rafId: number | null = null;
    const scheduleAdvance = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setMountedChunkCount(count => Math.min(totalSettledChunks, count + MARKDOWN_DEFERRED_STEP_CHUNKS));
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some(entry => entry.isIntersecting)) {
          scheduleAdvance();
        }
      },
      { rootMargin: DEFERRED_TAIL_OBSERVER_MARGIN },
    );
    observer.observe(tailEl);

    return () => {
      observer.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [hasDeferredTail, mountedChunkCount, totalSettledChunks]);

  // For moderately giant settled docs (80–300 KB), also trickle-hydrate
  // remaining chunks during idle frames so Cmd+F and scrollbar geometry settle
  // seamlessly without dropping frames.
  useEffect(() => {
    if (!hasDeferredTail || content.length > MARKDOWN_IDLE_HYDRATION_CHAR_LIMIT) {
      return undefined;
    }
    if (typeof window === 'undefined') return undefined;

    const advance = () => {
      setMountedChunkCount(count => Math.min(totalSettledChunks, count + IDLE_HYDRATION_STEP_CHUNKS));
    };

    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    if (typeof idleWindow.requestIdleCallback === 'function') {
      const idleId = idleWindow.requestIdleCallback(advance, { timeout: 200 });
      return () => idleWindow.cancelIdleCallback?.(idleId);
    }

    const timerId = window.setTimeout(advance, IDLE_HYDRATION_FALLBACK_DELAY_MS);
    return () => window.clearTimeout(timerId);
  }, [content.length, hasDeferredTail, mountedChunkCount, totalSettledChunks]);

  const renderedBody = (() => {
    if (!content) return null;

    if (metadata.hasFootnotes) {
      return (
        <MemoMarkdownBlock
          content={content}
          referenceDefinitions=""
          preparedBlock={prepared?.blocks[0]}
          isStreamingBlock={isStreaming}
          deferMath={isStreaming && hasUnclosedDisplayMath(content)}
          wrapStreamingContext={useStreamingLayout}
        />
      );
    }

    if (useStreamingLayout && streamingChunks) {
      const lastChunkIndex = streamingChunks.length - 1;
      const useChunkVisibility = streamingChunks.length > 1;
      return streamingChunks.map((chunk, chunkIndex) => {
        const isLastChunk = chunkIndex === lastChunkIndex;
        const shouldContain = !isLastChunk || (!isStreaming && useChunkVisibility);
        const lastBlockIndex = chunk.blocks.length - 1;
        return (
          <div
            key={chunk.key}
            className={shouldContain ? 'markdown-content-chunk' : 'markdown-content-chunk-live'}
            style={shouldContain ? { containIntrinsicBlockSize: `auto ${chunk.estimatedHeight}px` } : undefined}
          >
            {chunk.blocks.map((block, blockIndex) => {
              const isStreamingTail = isStreaming && isLastChunk && blockIndex === lastBlockIndex;
              return (
                <MemoMarkdownBlock
                  key={block.key}
                  content={block.content}
                  referenceDefinitions={metadata.referenceDefinitions}
                  isStreamingBlock={isStreamingTail}
                  deferMath={isStreamingTail && hasUnclosedDisplayMath(block.content)}
                  wrapStreamingContext={true}
                />
              );
            })}
          </div>
        );
      });
    }

    if (!settledChunks || settledChunks.length <= 1) {
      return (
        <MemoMarkdownBlock
          content={content}
          referenceDefinitions=""
          preparedBlock={prepared?.blocks[0]}
          isStreamingBlock={false}
          deferMath={false}
        />
      );
    }

    const visibleChunks = hasDeferredTail
      ? settledChunks.slice(0, mountedChunkCount)
      : settledChunks;
    const remainingHeight = hasDeferredTail
      ? settledChunks.slice(mountedChunkCount).reduce((sum, chunk) => sum + chunk.estimatedHeight, 0)
      : 0;

    return (
      <>
        {visibleChunks.map((chunk, index) => (
          <div
            key={chunk.key}
            className="markdown-content-chunk"
            style={{ containIntrinsicBlockSize: `auto ${chunk.estimatedHeight}px` }}
          >
            <MemoMarkdownBlock
              content={chunk.content}
              preparedBlock={prepared?.blocks[index]}
              referenceDefinitions={metadata.referenceDefinitions}
              isStreamingBlock={false}
              deferMath={false}
            />
          </div>
        ))}
        {hasDeferredTail && (
          <div
            ref={deferredTailRef}
            data-markdown-deferred-tail="true"
            aria-hidden="true"
            style={{ minHeight: remainingHeight }}
          />
        )}
      </>
    );
  })();

  return (
    <div className={`markdown-content min-w-0 max-w-full whitespace-normal ${markdownTextClassName} ${className}`}>
      <MarkdownRenderContext.Provider value={renderContext}>
        {renderedBody}
      </MarkdownRenderContext.Provider>
    </div>
  );
};

const MarkdownContent = memo(MarkdownContentImpl);
MarkdownContent.displayName = 'MarkdownContent';

export default MarkdownContent;
