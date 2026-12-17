export function editorHeightLimit(visibleHeight: number, hasAttachments: boolean): number {
  return Math.max(44, Math.min(180, visibleHeight - 220 - (hasAttachments ? 80 : 0)));
}

export function insertEditorNewline(text: string, anchor: number, focus: number): string {
  const start = Math.max(0, Math.min(text.length, anchor, focus));
  const end = Math.min(text.length, Math.max(start, anchor, focus));
  return text.slice(0, start) + '\n' + text.slice(end);
}

export function canImportAlbumMedia(bytes: number, video: boolean): boolean {
  return bytes > 0 && (!video || bytes <= 64 * 1024 * 1024);
}

export function composerCanSubmit(allowed: boolean, generating: boolean, importing: boolean,
  draft: string, attachmentCount: number): boolean {
  return allowed && !generating && !importing && (draft.trim().length > 0 || attachmentCount > 0);
}

export function minimumEditorHeight(lineHeight: number, compact: boolean): number {
  return Math.max(44, lineHeight + 12 + (compact ? 9 : 12));
}
