import DOMPurify from 'dompurify';
import katex from 'katex';
import mermaid from 'mermaid';
import type { Node as PmNode } from 'prosemirror-model';
import type { EditorView, NodeView, ViewMutationRecord } from 'prosemirror-view';
import { renderToStaticMarkup } from 'react-dom/server';

import MarkdownContent, { normalizeMarkdownLocalFilePath, resolveMarkdownImageSrc } from '@/components/MarkdownContent';
import { copyTextToClipboard } from '@/services/clipboard';
import { i18nService } from '@/services/i18n';
import { getCachedImageSize, rememberImageSize } from '@/utils/imageDisplaySize';

import { type MermaidRenderTask, startMermaidRender } from '../mermaidRenderLifecycle';
import { MarkdownNode } from './schema';

const t = (key: string) => i18nService.t(key);

const COPY_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const COMMON_LANGUAGES = [
  '', 'plaintext', 'typescript', 'javascript', 'python', 'bash', 'json',
  'html', 'css', 'sql', 'yaml', 'markdown', 'mermaid', 'go', 'rust', 'java', 'cpp',
];

function ensureMermaidInitialized(): void {
  const isDark = typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
  const theme = isDark ? 'dark' : 'default';
  const config = mermaid.mermaidAPI.getSiteConfig();
  if (config.theme === theme && config.securityLevel === 'strict' &&
    config.htmlLabels === false && config.flowchart?.htmlLabels === false) return;
  mermaid.initialize({
    startOnLoad: false,
    theme,
    securityLevel: 'strict',
    fontFamily: 'inherit',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  });
}

export interface MarkdownNodeViewCallbacks {
  resolveLocalFilePath?: (href: string, text: string) => string | null;
  onEditMath: (pos: number, node: PmNode, anchor: HTMLElement) => void;
  onEditImage: (pos: number, node: PmNode, anchor: HTMLElement) => void;
  onEditRawBlock: (pos: number, node: PmNode, anchor: HTMLElement) => void;
}

export function openMarkdownLink(href: string, resolveLocalFilePath?: (href: string, text: string) => string | null): void {
  if (!href) return;
  if (/^(?:https?|mailto|tel):/i.test(href)) {
    void window.electron?.shell?.openExternal(href);
    return;
  }
  const path = resolveLocalFilePath?.(href, '')
    ?? (/^(?:file|localfile):/i.test(href) ? normalizeMarkdownLocalFilePath(href) : null);
  if (path) void window.electron?.shell?.openPath(path);
}

// ---------------------------------------------------------------------------
// CodeBlockView (with language picker, copy button, and live Mermaid preview)
// ---------------------------------------------------------------------------

class CodeBlockView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private node: PmNode;
  private view: EditorView;
  private getPos: () => number | undefined;
  private langSelect: HTMLSelectElement;
  private preEl: HTMLPreElement;
  private mermaidToggleBtn: HTMLButtonElement;
  private mermaidPreviewEl: HTMLDivElement;
  private editingMermaid = false;
  private mermaidTask: MermaidRenderTask | null = null;
  private lastMermaidSource = '';
  private copyResetTimer: number | undefined;

  constructor(node: PmNode, view: EditorView, getPos: () => number | undefined) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;

    this.dom = document.createElement('div');
    this.dom.className = 'mdw-code-card';

    const header = document.createElement('div');
    header.className = 'mdw-code-header';
    header.contentEditable = 'false';

    const leftGroup = document.createElement('div');
    leftGroup.className = 'mdw-code-header-left';

    this.langSelect = document.createElement('select');
    this.langSelect.className = 'mdw-code-lang-select';
    this.langSelect.setAttribute('aria-label', t('markdownToolbarCodeLanguage'));
    this.populateLanguageOptions(String(node.attrs.language ?? ''));
    this.langSelect.addEventListener('change', () => {
      const pos = this.getPos();
      if (pos === undefined || !this.view.editable) return;
      const nextLang = this.langSelect.value;
      this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        language: nextLang,
      }));
    });
    leftGroup.append(this.langSelect);

    const actions = document.createElement('div');
    actions.className = 'mdw-code-header-actions';

    this.mermaidToggleBtn = document.createElement('button');
    this.mermaidToggleBtn.type = 'button';
    this.mermaidToggleBtn.className = 'mdw-code-action-btn';
    this.mermaidToggleBtn.addEventListener('mousedown', e => e.preventDefault());
    this.mermaidToggleBtn.addEventListener('click', () => {
      this.editingMermaid = !this.editingMermaid;
      this.syncMermaidMode();
      if (this.editingMermaid) this.view.focus();
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'mdw-code-copy-btn';
    copyBtn.title = t('copy');
    copyBtn.setAttribute('aria-label', t('copy'));
    copyBtn.innerHTML = COPY_SVG;
    copyBtn.addEventListener('mousedown', e => e.preventDefault());
    copyBtn.addEventListener('click', async () => {
      const copied = await copyTextToClipboard(this.node.textContent);
      if (!copied) return;
      copyBtn.innerHTML = CHECK_SVG;
      copyBtn.title = t('copied');
      window.clearTimeout(this.copyResetTimer);
      this.copyResetTimer = window.setTimeout(() => {
        copyBtn.innerHTML = COPY_SVG;
        copyBtn.title = t('copy');
      }, 1500);
    });

    actions.append(this.mermaidToggleBtn, copyBtn);
    header.append(leftGroup, actions);

    this.mermaidPreviewEl = document.createElement('div');
    this.mermaidPreviewEl.className = 'mdw-mermaid-preview';
    this.mermaidPreviewEl.contentEditable = 'false';

    this.preEl = document.createElement('pre');
    this.preEl.className = 'mdw-code-pre';
    this.contentDOM = document.createElement('code');
    this.contentDOM.className = 'mdw-code-content';
    this.preEl.append(this.contentDOM);

    this.dom.append(header, this.mermaidPreviewEl, this.preEl);
    this.syncMermaidMode();
  }

  private populateLanguageOptions(current: string): void {
    const normalized = current.trim();
    const values = normalized && !COMMON_LANGUAGES.includes(normalized)
      ? [normalized, ...COMMON_LANGUAGES]
      : COMMON_LANGUAGES;
    this.langSelect.innerHTML = '';
    for (const value of values) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = value || t('markdownCodePlainText');
      this.langSelect.append(opt);
    }
    this.langSelect.value = normalized;
    this.langSelect.disabled = !this.view.editable;
  }

  private isMermaid(): boolean {
    return String(this.node.attrs.language ?? '').trim().toLowerCase() === 'mermaid';
  }

  private syncMermaidMode(): void {
    const mermaidBlock = this.isMermaid();
    this.mermaidToggleBtn.style.display = mermaidBlock ? 'inline-flex' : 'none';
    if (!mermaidBlock) {
      this.mermaidPreviewEl.style.display = 'none';
      this.preEl.style.display = '';
      this.mermaidTask?.cancel();
      this.mermaidTask = null;
      return;
    }
    this.mermaidToggleBtn.textContent = this.editingMermaid
      ? t('markdownMermaidPreview')
      : t('markdownMermaidEdit');
    this.mermaidPreviewEl.style.display = '';
    this.preEl.style.display = this.editingMermaid ? '' : 'none';
    this.renderMermaidDiagram();
  }

  private renderMermaidDiagram(): void {
    const source = this.node.textContent.trim();
    if (!source) {
      this.mermaidPreviewEl.innerHTML = `<div class="mdw-mermaid-empty">${t('markdownMermaidEmpty')}</div>`;
      this.lastMermaidSource = '';
      return;
    }
    if (source === this.lastMermaidSource && this.mermaidPreviewEl.querySelector('svg')) return;
    this.lastMermaidSource = source;
    this.mermaidTask?.cancel();
    ensureMermaidInitialized();
    this.mermaidTask = startMermaidRender({
      source,
      api: mermaid,
      createContainer: () => {
        const container = document.createElement('div');
        container.style.position = 'fixed';
        container.style.left = '-99999px';
        container.style.top = '-99999px';
        container.style.visibility = 'hidden';
        document.body.append(container);
        return container;
      },
      onSuccess: svg => {
        this.mermaidPreviewEl.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } });
      },
      onError: () => {
        this.mermaidPreviewEl.innerHTML = `<div class="mdw-mermaid-error">${t('markdownMermaidError')}</div>`;
      },
    });
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    const prevLang = this.node.attrs.language;
    this.node = node;
    if (prevLang !== node.attrs.language) {
      this.populateLanguageOptions(String(node.attrs.language ?? ''));
    }
    this.langSelect.disabled = !this.view.editable;
    this.syncMermaidMode();
    return true;
  }

  stopEvent(event: Event): boolean {
    return Boolean((event.target as Element | null)?.closest('.mdw-code-header, .mdw-mermaid-preview'));
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    if (!this.contentDOM.contains(mutation.target)) return true;
    return false;
  }

  destroy(): void {
    this.mermaidTask?.cancel();
    window.clearTimeout(this.copyResetTimer);
  }
}

// ---------------------------------------------------------------------------
// TaskItemView (interactive checkbox)
// ---------------------------------------------------------------------------

class TaskItemView implements NodeView {
  dom: HTMLLIElement;
  contentDOM: HTMLDivElement;
  private node: PmNode;
  private view: EditorView;
  private getPos: () => number | undefined;
  private checkbox: HTMLInputElement;

  constructor(node: PmNode, view: EditorView, getPos: () => number | undefined) {
    this.node = node;
    this.view = view;
    this.getPos = getPos;

    this.dom = document.createElement('li');
    this.dom.className = 'mdw-task-item';
    this.dom.dataset.taskItem = 'true';

    const wrap = document.createElement('span');
    wrap.className = 'mdw-task-checkbox-wrap';
    wrap.contentEditable = 'false';

    this.checkbox = document.createElement('input');
    this.checkbox.type = 'checkbox';
    this.checkbox.className = 'mdw-task-checkbox';
    this.checkbox.setAttribute('aria-label', t('markdownEditorToggleTask'));
    this.checkbox.addEventListener('mousedown', e => e.preventDefault());
    this.checkbox.addEventListener('change', () => {
      const pos = this.getPos();
      if (pos === undefined || !this.view.editable) {
        this.checkbox.checked = Boolean(this.node.attrs.checked);
        return;
      }
      this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, undefined, {
        ...this.node.attrs,
        checked: this.checkbox.checked,
      }));
    });
    wrap.append(this.checkbox);

    this.contentDOM = document.createElement('div');
    this.contentDOM.className = 'mdw-task-content';

    this.dom.append(wrap, this.contentDOM);
    this.sync();
  }

  private sync(): void {
    const checked = Boolean(this.node.attrs.checked);
    this.checkbox.checked = checked;
    this.checkbox.disabled = !this.view.editable;
    this.dom.dataset.checked = checked ? 'true' : 'false';
    this.dom.classList.toggle('mdw-task-checked', checked);
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(event: Event): boolean {
    return (event.target as Element | null)?.closest('.mdw-task-checkbox-wrap') !== null;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return !this.contentDOM.contains(mutation.target);
  }
}

// ---------------------------------------------------------------------------
// ImageView (local path resolution + click-to-edit popover)
// ---------------------------------------------------------------------------

class ImageView implements NodeView {
  dom: HTMLSpanElement;
  private img: HTMLImageElement;
  private node: PmNode;
  private getPos: () => number | undefined;
  private callbacks: MarkdownNodeViewCallbacks;

  constructor(node: PmNode, getPos: () => number | undefined, callbacks: MarkdownNodeViewCallbacks) {
    this.node = node;
    this.getPos = getPos;
    this.callbacks = callbacks;

    this.dom = document.createElement('span');
    this.dom.className = 'mdw-image-wrap';
    this.dom.contentEditable = 'false';

    this.img = document.createElement('img');
    this.img.className = 'mdw-image';
    this.img.addEventListener('load', () => {
      rememberImageSize(this.img.src, this.img.naturalWidth, this.img.naturalHeight);
    });
    this.dom.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined) this.callbacks.onEditImage(pos, this.node, this.dom);
    });

    this.dom.append(this.img);
    this.sync();
  }

  private sync(): void {
    const rawSrc = String(this.node.attrs.src ?? '');
    const alt = String(this.node.attrs.alt ?? '');
    const resolved = resolveMarkdownImageSrc(rawSrc, alt, this.callbacks.resolveLocalFilePath) ?? rawSrc;
    this.img.src = resolved;
    this.img.alt = alt;
    if (this.node.attrs.title) this.img.title = String(this.node.attrs.title);
    else this.img.removeAttribute('title');
    const cached = getCachedImageSize(resolved);
    if (cached && cached.width > 0 && cached.height > 0) {
      this.img.style.aspectRatio = `${cached.width} / ${cached.height}`;
    } else {
      this.img.style.removeProperty('aspect-ratio');
    }
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  selectNode(): void {
    this.dom.classList.add('mdw-node-selected');
  }

  deselectNode(): void {
    this.dom.classList.remove('mdw-node-selected');
  }
}

// ---------------------------------------------------------------------------
// MathInlineView & MathBlockView (KaTeX rendering + click-to-edit popover)
// ---------------------------------------------------------------------------

class MathView implements NodeView {
  dom: HTMLElement;
  private node: PmNode;
  private displayMode: boolean;
  private getPos: () => number | undefined;
  private callbacks: MarkdownNodeViewCallbacks;

  constructor(node: PmNode, displayMode: boolean, getPos: () => number | undefined, callbacks: MarkdownNodeViewCallbacks) {
    this.node = node;
    this.displayMode = displayMode;
    this.getPos = getPos;
    this.callbacks = callbacks;

    this.dom = document.createElement(displayMode ? 'div' : 'span');
    this.dom.className = displayMode ? 'mdw-math-block' : 'mdw-math-inline';
    this.dom.contentEditable = 'false';
    this.dom.title = t('markdownMathClickToEdit');
    this.dom.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined) this.callbacks.onEditMath(pos, this.node, this.dom);
    });
    this.sync();
  }

  private sync(): void {
    const latex = String(this.node.attrs.latex ?? '').trim();
    if (!latex) {
      this.dom.textContent = this.displayMode ? t('markdownMathEmptyBlock') : '𝑓(x)';
      return;
    }
    try {
      katex.render(latex, this.dom, {
        displayMode: this.displayMode,
        throwOnError: false,
        trust: false,
      });
    } catch {
      this.dom.textContent = latex;
    }
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  selectNode(): void {
    this.dom.classList.add('mdw-node-selected');
  }

  deselectNode(): void {
    this.dom.classList.remove('mdw-node-selected');
  }
}

// ---------------------------------------------------------------------------
// FrontmatterView (clean collapsible YAML metadata card like DSH)
// ---------------------------------------------------------------------------

function parseFrontmatterFields(raw: string): { key: string; value: string }[] {
  const inner = raw.replace(/^---\n?/, '').replace(/\n?(?:---|\.\.\.)\s*$/, '');
  const fields: { key: string; value: string }[] = [];
  for (const line of inner.split('\n')) {
    const match = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (match) fields.push({ key: match[1], value: match[2].trim() });
  }
  return fields;
}

class FrontmatterView implements NodeView {
  dom: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private node: PmNode;
  private getPos: () => number | undefined;
  private callbacks: MarkdownNodeViewCallbacks;
  private collapsed = false;

  constructor(node: PmNode, getPos: () => number | undefined, callbacks: MarkdownNodeViewCallbacks) {
    this.node = node;
    this.getPos = getPos;
    this.callbacks = callbacks;

    this.dom = document.createElement('div');
    this.dom.className = 'mdw-frontmatter-card';
    this.dom.contentEditable = 'false';

    const header = document.createElement('div');
    header.className = 'mdw-frontmatter-header';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'mdw-frontmatter-toggle';
    toggleBtn.textContent = t('markdownFrontmatterTitle');
    toggleBtn.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.bodyEl.style.display = this.collapsed ? 'none' : '';
    });

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'mdw-raw-edit-btn';
    editBtn.textContent = t('edit');
    editBtn.addEventListener('click', event => {
      event.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined) this.callbacks.onEditRawBlock(pos, this.node, this.dom);
    });

    header.append(toggleBtn, editBtn);

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'mdw-frontmatter-body';
    this.dom.append(header, this.bodyEl);
    this.sync();
  }

  private sync(): void {
    const raw = String(this.node.attrs.raw ?? '');
    const fields = parseFrontmatterFields(raw);
    this.bodyEl.innerHTML = '';
    if (fields.length > 0) {
      const table = document.createElement('dl');
      table.className = 'mdw-frontmatter-grid';
      for (const field of fields) {
        const dt = document.createElement('dt');
        dt.textContent = field.key;
        const dd = document.createElement('dd');
        dd.textContent = field.value || '—';
        table.append(dt, dd);
      }
      this.bodyEl.append(table);
    } else {
      const pre = document.createElement('pre');
      pre.className = 'mdw-frontmatter-raw';
      pre.textContent = raw;
      this.bodyEl.append(pre);
    }
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(): boolean {
    return true;
  }
}

// ---------------------------------------------------------------------------
// HtmlBlockView, HtmlInlineView, FootnoteDefView, LinkDefinitionsView
// ---------------------------------------------------------------------------

class HtmlBlockView implements NodeView {
  dom: HTMLDivElement;
  private contentEl: HTMLDivElement;
  private node: PmNode;
  private getPos: () => number | undefined;
  private callbacks: MarkdownNodeViewCallbacks;

  constructor(node: PmNode, getPos: () => number | undefined, callbacks: MarkdownNodeViewCallbacks) {
    this.node = node;
    this.getPos = getPos;
    this.callbacks = callbacks;

    this.dom = document.createElement('div');
    this.dom.className = 'mdw-html-block-wrap';
    this.dom.contentEditable = 'false';

    this.contentEl = document.createElement('div');
    this.contentEl.className = 'mdw-html-block-content';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'mdw-html-block-edit';
    editBtn.textContent = t('edit');
    editBtn.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined) this.callbacks.onEditRawBlock(pos, this.node, this.dom);
    });

    this.dom.append(this.contentEl, editBtn);
    this.sync();
  }

  private sync(): void {
    const raw = String(this.node.attrs.raw ?? '').trim();
    const commentEndLength = raw.endsWith('--!>') ? 4 : raw.endsWith('-->') ? 3 : 0;
    if (raw.startsWith('<!--') && commentEndLength > 0 && raw.length >= 4 + commentEndLength) {
      const inner = raw.slice(4, raw.length - commentEndLength);
      if (!inner.includes('-->') && !inner.includes('--!>')) {
        const text = inner.trim();
        this.contentEl.innerHTML = '';
        const badge = document.createElement('div');
        badge.className = 'mdw-html-comment';
        badge.textContent = `<!-- ${text || '…'} -->`;
        this.contentEl.append(badge);
        return;
      }
    }
    if (/^<details(?:\s[^>]*)?>/i.test(raw)) {
      const html = renderToStaticMarkup(
        <MarkdownContent
          content={raw}
          resolveLocalFilePath={this.callbacks.resolveLocalFilePath}
          enableLargePreview={false}
        />,
      );
      this.contentEl.innerHTML = DOMPurify.sanitize(html, {
        ADD_TAGS: ['details', 'summary'],
        ADD_ATTR: ['open'],
      });
      return;
    }
    const sanitized = DOMPurify.sanitize(raw);
    if (sanitized.trim()) {
      this.contentEl.innerHTML = sanitized;
    } else {
      const pre = document.createElement('pre');
      pre.className = 'mdw-html-raw-fallback';
      pre.textContent = raw;
      this.contentEl.innerHTML = '';
      this.contentEl.append(pre);
    }
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(event: Event): boolean {
    return Boolean((event.target as Element | null)?.closest('summary, details, button, a'));
  }

  selectNode(): void {
    this.dom.classList.add('mdw-node-selected');
  }

  deselectNode(): void {
    this.dom.classList.remove('mdw-node-selected');
  }
}

class HtmlInlineView implements NodeView {
  dom: HTMLSpanElement;
  private node: PmNode;

  constructor(node: PmNode) {
    this.node = node;
    this.dom = document.createElement('span');
    this.dom.className = 'mdw-html-inline';
    this.dom.contentEditable = 'false';
    this.sync();
  }

  private sync(): void {
    const raw = String(this.node.attrs.raw ?? '');
    if (/^<!--[\s\S]*-->$/.test(raw.trim())) {
      this.dom.textContent = '';
      return;
    }
    const sanitized = DOMPurify.sanitize(raw);
    if (sanitized) this.dom.innerHTML = sanitized;
    else this.dom.textContent = raw;
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }
}

class MutedRawBlockView implements NodeView {
  dom: HTMLDivElement;
  private textEl: HTMLElement;
  private node: PmNode;
  private getPos: () => number | undefined;
  private callbacks: MarkdownNodeViewCallbacks;

  constructor(
    node: PmNode,
    label: string,
    getPos: () => number | undefined,
    callbacks: MarkdownNodeViewCallbacks,
  ) {
    this.node = node;
    this.getPos = getPos;
    this.callbacks = callbacks;

    this.dom = document.createElement('div');
    this.dom.className = 'mdw-muted-raw-card';
    this.dom.contentEditable = 'false';

    const header = document.createElement('div');
    header.className = 'mdw-muted-raw-header';

    const title = document.createElement('span');
    title.textContent = label;

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'mdw-raw-edit-btn';
    editBtn.textContent = t('edit');
    editBtn.addEventListener('click', event => {
      event.stopPropagation();
      const pos = this.getPos();
      if (pos !== undefined) this.callbacks.onEditRawBlock(pos, this.node, this.dom);
    });

    header.append(title, editBtn);

    this.textEl = document.createElement('pre');
    this.textEl.className = 'mdw-muted-raw-body';
    this.dom.append(header, this.textEl);
    this.sync();
  }

  private sync(): void {
    this.textEl.textContent = String(this.node.attrs.raw ?? '');
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }

  stopEvent(): boolean {
    return true;
  }
}

class TableWrapperView implements NodeView {
  dom: HTMLDivElement;
  contentDOM: HTMLTableSectionElement;
  private node: PmNode;

  constructor(node: PmNode) {
    this.node = node;
    this.dom = document.createElement('div');
    this.dom.className = 'mdw-table-wrap';
    const table = document.createElement('table');
    table.className = 'mdw-table';
    this.contentDOM = document.createElement('tbody');
    table.append(this.contentDOM);
    this.dom.append(table);
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    return true;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return !this.contentDOM.contains(mutation.target);
  }
}

/** ProseMirror can reuse unchanged node views when only editor editability changes. */
export function syncMarkdownControlEditability(view: EditorView): void {
  view.dom.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.mdw-task-checkbox, .mdw-code-lang-select')
    .forEach(control => { control.disabled = !view.editable; });
}

export function createMarkdownNodeViews(callbacks: MarkdownNodeViewCallbacks) {
  return {
    [MarkdownNode.Table]: (node: PmNode) => new TableWrapperView(node),
    [MarkdownNode.CodeBlock]: (node: PmNode, view: EditorView, getPos: () => number | undefined) => (
      new CodeBlockView(node, view, getPos)
    ),
    [MarkdownNode.TaskItem]: (node: PmNode, view: EditorView, getPos: () => number | undefined) => (
      new TaskItemView(node, view, getPos)
    ),
    [MarkdownNode.Image]: (node: PmNode, _view: EditorView, getPos: () => number | undefined) => (
      new ImageView(node, getPos, callbacks)
    ),
    [MarkdownNode.MathInline]: (node: PmNode, _view: EditorView, getPos: () => number | undefined) => (
      new MathView(node, false, getPos, callbacks)
    ),
    [MarkdownNode.MathBlock]: (node: PmNode, _view: EditorView, getPos: () => number | undefined) => (
      new MathView(node, true, getPos, callbacks)
    ),
    [MarkdownNode.Frontmatter]: (node: PmNode, _view: EditorView, getPos: () => number | undefined) => (
      new FrontmatterView(node, getPos, callbacks)
    ),
    [MarkdownNode.HtmlBlock]: (node: PmNode, _view: EditorView, getPos: () => number | undefined) => (
      new HtmlBlockView(node, getPos, callbacks)
    ),
    [MarkdownNode.HtmlInline]: (node: PmNode) => new HtmlInlineView(node),
    [MarkdownNode.FootnoteDef]: (node: PmNode, _view: EditorView, getPos: () => number | undefined) => (
      new MutedRawBlockView(node, t('markdownFootnoteDefinition'), getPos, callbacks)
    ),
    [MarkdownNode.LinkDefinitions]: (node: PmNode, _view: EditorView, getPos: () => number | undefined) => (
      new MutedRawBlockView(node, t('markdownLinkDefinitions'), getPos, callbacks)
    ),
  };
}
