export function thinkingBody(text: string): string {
  if (!text.startsWith('<signature>')) { return text; }
  const close = '</signature>';
  const end = text.indexOf(close);
  return end < 0 ? '' : text.slice(end + close.length).replace(/^[\r\n]+/, '');
}

// Keep composed accents, emoji modifiers, flags and joined emoji intact in previews.
export function previewGlyphs(text: string): string[] {
  return text.match(/(?:\p{Regional_Indicator}{2}|[^])(?:\p{M}|\p{Emoji_Modifier}|\uFE0F)*(?:\u200D[^](?:\p{M}|\p{Emoji_Modifier}|\uFE0F)*)*/gu) ?? [];
}

export function thinkingSummary(body: string): string {
  for (const line of body.split(/\r\n|\r|\n/)) {
    const clean = line.replace(/\*\*/g, '').replace(/^#{1,6}(?=\s)/, '').replace(/\s+/g, ' ').trim();
    if (clean) {
      const glyphs = previewGlyphs(clean);
      return glyphs.length > 160 ? glyphs.slice(0, 157).join('') + '...' : clean;
    }
  }
  return '';
}

export function thinkingTail(glyphs: string[], count: number): string {
  return (count > 220 ? '…' : '') + glyphs.slice(Math.max(0, count - 220), count).join('');
}
