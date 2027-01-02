// Keys are the desktop choices. Values are persisted and passed directly to
// DSH's ui-chat.transcriptView, where detailed folds only after completion
// and verbose keeps the steps visible.
export const TranscriptView = {
  Compact: 'compact',
  Standard: 'detailed',
  Detailed: 'verbose',
} as const;
export type TranscriptView = typeof TranscriptView[keyof typeof TranscriptView];

export function isTranscriptView(value: unknown): value is TranscriptView {
  return Object.values(TranscriptView).some(mode => mode === value);
}

export function resolveTranscriptView(value: unknown): TranscriptView {
  // The former 'standard' (grouped with live targets) joins the new default.
  return isTranscriptView(value) ? value : TranscriptView.Standard;
}
