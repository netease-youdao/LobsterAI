import { EditorView as SourceView } from '@codemirror/view';
import type { Node as PreviewNode } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';
import type { EditorView as PreviewView } from 'prosemirror-view';

import type { MarkdownPreviewBaseline, MarkdownViewLocation } from './markdownEditorSession';
import { serializeDocToMarkdown } from './markdownWysiwyg/bridge';

interface BlockRange {
  sourceFrom: number;
  raw: string;
}

/** Use each actual block occurrence, including its Markdown prefixes and gaps. */
export function markdownPositions(doc: PreviewNode, baseline: MarkdownPreviewBaseline) {
  let blocks: readonly BlockRange[] = baseline.snapshot.blocks;
  if (!doc.eq(baseline.doc)) {
    const serialized: BlockRange[] = [];
    serializeDocToMarkdown(doc, baseline.snapshot, (sourceFrom, raw) => serialized.push({ sourceFrom, raw }));
    blocks = serialized;
  }
  const starts: number[] = [];
  doc.forEach((_node, pos) => { starts.push(pos); });

  function mapInside(index: number, offset: number, toSource: boolean, bias: number): number {
    const node = doc.child(index);
    const raw = blocks[index].raw;
    let textEnd = 0;
    let nearest: number | undefined;
    let distance = Infinity;
    node.descendants((child, pos) => {
      if (!child.isText || !child.text) return true;
      const start = raw.indexOf(child.text, textEnd);
      if (start < 0) return false;
      textEnd = start + child.text.length;
      const from = toSource ? pos + 1 : start;
      const within = Math.max(0, Math.min(child.text.length, offset - from));
      const gap = Math.abs(offset - from - within);
      if (gap < distance || (gap === distance && bias > 0)) {
        nearest = (toSource ? start : pos + 1) + within;
        distance = gap;
      }
      return false;
    });
    if (nearest !== undefined) return nearest;
    // Atomic blocks and escaped text can have no matching text positions.
    const fromSize = toSource ? node.nodeSize : raw.length;
    const toSize = toSource ? raw.length : node.nodeSize;
    return Math.round(Math.max(0, Math.min(1, offset / (fromSize || 1))) * toSize);
  }

  return {
    toSource(pos: number, bias = 1): number {
      if (!blocks.length) return Number(baseline.snapshot.hasBom);
      const resolved = doc.resolve(Math.min(pos, doc.content.size));
      const i = Math.min(resolved.index(0), blocks.length - 1);
      return blocks[i].sourceFrom + mapInside(i, pos - starts[i], true, bias);
    },
    toPreview(pos: number, bias = 1): number {
      if (!blocks.length) return Math.min(1, doc.content.size);
      let i = 0;
      while (i + 1 < blocks.length && blocks[i + 1].sourceFrom <= pos) i++;
      if (doc.childCount > blocks.length && pos >= blocks[i].sourceFrom + blocks[i].raw.length) {
        return starts[blocks.length] + 1;
      }
      return starts[i] + mapInside(i, pos - blocks[i].sourceFrom, false, bias);
    },
  };
}

export function captureSourceLocation(view: SourceView): MarkdownViewLocation | null {
  const rect = view.scrollDOM.getBoundingClientRect();
  if (!rect.height) return null;
  const { anchor, head } = view.state.selection.main;
  const caret = view.coordsAtPos(head);
  const visible = caret && caret.top >= rect.top && caret.bottom <= rect.bottom ? head
    : view.posAtCoords({ x: rect.left + rect.width / 2, y: rect.top + 2 }, false);
  const top = view.coordsAtPos(visible)?.top ?? rect.top;
  return { anchor, head, visible, margin: Math.max(0, top - rect.top) };
}

export function restoreSourceLocation(view: SourceView, location: MarkdownViewLocation): void {
  const clamp = (pos: number) => Math.min(pos, view.state.doc.length);
  view.dispatch({
    selection: { anchor: clamp(location.anchor), head: clamp(location.head) },
    effects: SourceView.scrollIntoView(clamp(location.visible), { y: 'start', yMargin: location.margin }),
  });
}

export function capturePreviewLocation(
  view: PreviewView, scroller: HTMLElement, baseline: MarkdownPreviewBaseline,
): MarkdownViewLocation | null {
  const rect = scroller.getBoundingClientRect();
  if (!rect.height) return null;
  const { anchor, head } = view.state.selection;
  const caret = view.coordsAtPos(head);
  const visible = caret.top >= rect.top && caret.bottom <= rect.bottom ? head
    : view.posAtCoords({ left: rect.left + rect.width / 2, top: rect.top + 2 })?.pos ?? head;
  const { toSource } = markdownPositions(view.state.doc, baseline);
  return {
    anchor: toSource(anchor, anchor <= head ? 1 : -1),
    head: toSource(head, head <= anchor ? 1 : -1),
    visible: toSource(visible),
    margin: Math.max(0, view.coordsAtPos(visible).top - rect.top),
  };
}

export function restorePreviewLocation(
  view: PreviewView, scroller: HTMLElement, baseline: MarkdownPreviewBaseline, location: MarkdownViewLocation,
): void {
  const { doc } = view.state;
  const { toPreview } = markdownPositions(doc, baseline);
  const { anchor, head } = location;
  const selection = TextSelection.between(
    doc.resolve(toPreview(anchor, anchor <= head ? 1 : -1)),
    doc.resolve(toPreview(head, head <= anchor ? 1 : -1)),
  );
  view.dispatch(view.state.tr.setSelection(selection));
  scroller.scrollTop += view.coordsAtPos(toPreview(location.visible)).top - scroller.getBoundingClientRect().top - location.margin;
}
