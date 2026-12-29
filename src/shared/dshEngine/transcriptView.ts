// Matches ui-chat.transcriptView in the bundled DSH client.
export const TranscriptView = {
  Compact: 'compact',
  Standard: 'standard',
  Detailed: 'detailed',
  Verbose: 'verbose',
} as const;
export type TranscriptView = typeof TranscriptView[keyof typeof TranscriptView];

export function isTranscriptView(value: unknown): value is TranscriptView {
  return Object.values(TranscriptView).some(mode => mode === value);
}

export function resolveTranscriptView(value: unknown): TranscriptView {
  return isTranscriptView(value) ? value : TranscriptView.Standard;
}
