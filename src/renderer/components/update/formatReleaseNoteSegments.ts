export const ReleaseNoteSegmentKind = {
  Text: 'text',
  Code: 'code',
} as const;
export type ReleaseNoteSegmentKind =
  typeof ReleaseNoteSegmentKind[keyof typeof ReleaseNoteSegmentKind];

export interface ReleaseNoteSegment {
  kind: ReleaseNoteSegmentKind;
  value: string;
}

const INLINE_CODE_PATTERN = /`([^`\r\n]+)`/g;

/**
 * Splits a release note line into plain text and inline backtick code spans
 * so slash commands and config keys render cleanly without raw backticks.
 */
export const parseReleaseNoteSegments = (text: string): ReleaseNoteSegment[] => {
  if (!text) return [];

  const segments: ReleaseNoteSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(INLINE_CODE_PATTERN)) {
    const matchIndex = match.index ?? 0;
    const rawMatch = match[0];
    const codeContent = match[1];

    if (codeContent.trim().length === 0) {
      continue;
    }

    if (matchIndex > cursor) {
      segments.push({
        kind: ReleaseNoteSegmentKind.Text,
        value: text.slice(cursor, matchIndex),
      });
    }

    segments.push({
      kind: ReleaseNoteSegmentKind.Code,
      value: codeContent,
    });

    cursor = matchIndex + rawMatch.length;
  }

  if (cursor < text.length) {
    segments.push({
      kind: ReleaseNoteSegmentKind.Text,
      value: text.slice(cursor),
    });
  }

  return segments;
};
