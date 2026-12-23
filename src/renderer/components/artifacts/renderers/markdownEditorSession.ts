import { history as sourceHistory, redo as sourceRedo, redoDepth as sourceRedoDepth, undo as sourceUndo, undoDepth as sourceUndoDepth } from '@codemirror/commands';
import { type EditorState as SourceState, StateEffect, type Transaction as SourceTransaction } from '@codemirror/state';
import { history as previewHistory, redo as previewRedo, redoDepth as previewRedoDepth, undo as previewUndo, undoDepth as previewUndoDepth } from 'prosemirror-history';
import type { Node as PreviewNode } from 'prosemirror-model';
import type { EditorState as PreviewState } from 'prosemirror-state';

import { applyMarkdownSourceChanges, normalizeMarkdownLineEndings } from './markdownSourceEdits';
import { type ParsedMarkdownSnapshot, serializeDocToMarkdown } from './markdownWysiwyg/bridge';

export const MarkdownHistoryAction = { Undo: 'undo', Redo: 'redo' } as const;
export type MarkdownHistoryAction = typeof MarkdownHistoryAction[keyof typeof MarkdownHistoryAction];

export function historyInputAction(inputType: string): MarkdownHistoryAction | null {
  if (inputType === 'historyUndo') return MarkdownHistoryAction.Undo;
  if (inputType === 'historyRedo') return MarkdownHistoryAction.Redo;
  return null;
}

/** Positions are offsets in the LF-normalized source, including any BOM. */
export interface MarkdownViewLocation {
  anchor: number;
  head: number;
  visible: number;
  margin: number;
}

interface HistorySegment {
  undo: number;
  redo: number;
  step: (action: MarkdownHistoryAction) => string | null;
}

interface HistoryEntry {
  segment: HistorySegment;
  remaining: number;
}

export function sourceMarkdownAfterTransaction(content: string, tr: SourceTransaction, initialContent: string): string {
  if (tr.isUserEvent(MarkdownHistoryAction.Undo) && sourceUndoDepth(tr.state) === 0 &&
    tr.state.doc.toString() === normalizeMarkdownLineEndings(initialContent)) {
    return initialContent;
  }
  return applyMarkdownSourceChanges(content, tr.changes);
}

// Retain each engine's native edit groups and inverted steps, without its DOM or UI plugins.
export function archiveSourceHistory(state: SourceState, content: string, initialContent: string): HistorySegment | null {
  const undo = sourceUndoDepth(state);
  const redo = sourceRedoDepth(state);
  if (!undo && !redo) return null;
  let saved = state.update({ effects: StateEffect.reconfigure.of(sourceHistory()) }).state;
  return {
    undo,
    redo,
    step(action) {
      const run = action === MarkdownHistoryAction.Undo ? sourceUndo : sourceRedo;
      const changed = run({
        state: saved,
        dispatch(tr) {
          content = sourceMarkdownAfterTransaction(content, tr, initialContent);
          saved = tr.state;
        },
      });
      return changed ? content : null;
    },
  };
}

export interface MarkdownPreviewBaseline {
  content: string;
  doc: PreviewNode;
  snapshot: ParsedMarkdownSnapshot;
}

export function previewMarkdown(doc: PreviewNode, baseline: MarkdownPreviewBaseline): string {
  return doc.eq(baseline.doc) ? baseline.content : serializeDocToMarkdown(doc, baseline.snapshot);
}

export function archivePreviewHistory(state: PreviewState, baseline: MarkdownPreviewBaseline): HistorySegment | null {
  const undo = previewUndoDepth(state);
  const redo = previewRedoDepth(state);
  if (!undo && !redo) return null;
  let saved = state.reconfigure({ plugins: [previewHistory()] });
  return {
    undo,
    redo,
    step(action) {
      const run = action === MarkdownHistoryAction.Undo ? previewUndo : previewRedo;
      const changed = run(saved, tr => { saved = saved.apply(tr); });
      return changed ? previewMarkdown(saved.doc, baseline) : null;
    },
  };
}

const HISTORY_DEPTH = 100;

function appendHistory(stack: HistoryEntry[], segment: HistorySegment, count: number): void {
  if (!count) return;
  const last = stack[stack.length - 1];
  if (last?.segment === segment) last.remaining += count;
  else stack.push({ segment, remaining: count });
  let depth = 0;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (depth + stack[i].remaining >= HISTORY_DEPTH) {
      stack[i].remaining = HISTORY_DEPTH - depth;
      stack.splice(0, i);
      break;
    }
    depth += stack[i].remaining;
  }
}

/** Owned by one open file. The mounted editor handles its own history first. */
export class MarkdownEditorSession {
  location: MarkdownViewLocation | null = null;
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];

  constructor(public content: string) {}

  synchronize(content: string): void {
    if (content === this.content) return;
    this.content = content;
    this.past = [];
    this.future = [];
    this.location = null;
  }

  discardRedo(): void {
    this.future = [];
  }

  archive(segment: HistorySegment | null): void {
    if (!segment) return;
    appendHistory(this.past, segment, segment.undo);
    appendHistory(this.future, segment, segment.redo);
  }

  can(action: MarkdownHistoryAction): boolean {
    return (action === MarkdownHistoryAction.Undo ? this.past : this.future).length > 0;
  }

  step(action: MarkdownHistoryAction): string | null {
    const undo = action === MarkdownHistoryAction.Undo;
    const stack = undo ? this.past : this.future;
    const entry = stack[stack.length - 1];
    if (!entry) return null;
    const content = entry.segment.step(action);
    if (content === null) return null;
    if (--entry.remaining === 0) stack.pop();
    appendHistory(undo ? this.future : this.past, entry.segment, 1);
    return content;
  }
}
