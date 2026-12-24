import { firstXmlElement, plainText, xmlAttribute, xmlElements } from './xlsxXml';

export const hasExtensionB = (text: string) => /[\u{20000}-\u{2a6df}]/u.test(text);

/** Offsets in both BIFF8 formatting runs and JavaScript strings count UTF-16 code units. */
export interface ExcelFontRun {
  start: number;
  font?: string;
}

export type ExcelText = string | { text: string; runs: ExcelFontRun[] };

const SYMBOL_FONTS = {
  wingdings: { 'ü': '✓', 'û': '✗', 'þ': '☑', 'ý': '☒', '¨': '☐', 'è': '➔' },
  'wingdings 2': { P: '✓', O: '✗', Q: '☒', R: '☑' },
  webdings: { a: '✓' },
  symbol: {
    ...Object.fromEntries(Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
      (letter, index) => [letter, 'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖαβχδεφγηιϕκλμνοπθρστυϖωξψζ'[index]])),
    '"': '∀', '$': '∃', "'": '∋', '*': '∗', '-': '−', '@': '≅', '\\': '∴', '^': '⊥', '~': '∼',
    '£': '≤', '³': '≥', '¹': '≠', '¥': '∞', '®': '→', '¬': '←', 'å': '∑', 'Ö': '√', 'ò': '∫',
  },
} as const;

function glyphsFor(font?: string): Readonly<Record<string, string>> | undefined {
  const name = font?.trim().toLowerCase();
  return name && Object.prototype.hasOwnProperty.call(SYMBOL_FONTS, name) ? SYMBOL_FONTS[name as keyof typeof SYMBOL_FONTS] : undefined;
}

/** Keep run boundaries only for font-encoded symbols. Ordinary strings stay on the plain text path. */
export function readExcelText(xml: string): ExcelText {
  if (!xml.includes('rFont')) return plainText(xml);
  let text = '';
  const runs: ExcelFontRun[] = [];
  for (const run of xmlElements(xml, 'r')) {
    const inner = run.inner ?? '';
    const name = firstXmlElement(inner, 'rFont');
    const font = name && xmlAttribute(name.open, 'val');
    runs.push({ start: text.length, font });
    text += plainText(inner);
  }
  return runs.some(run => glyphsFor(run.font)) ? { text, runs } : plainText(xml);
}

function symbolText(text: string, font?: string): string {
  const glyphs = glyphsFor(font);
  if (!glyphs) return text;
  // Some Excel writers use the Windows symbol-font private area, others store the low byte.
  return text.replace(/[\u0020-\u00ff\uf020-\uf0ff]/gu, char => glyphs[String.fromCharCode(char.charCodeAt(0) & 0xff)] ?? char);
}

/** Display projection only. Never replace source values used by formulas, editing or export. */
export function excelDisplayText(value: string, font?: string, runs?: ExcelFontRun[]): string {
  if (!runs?.length) return symbolText(value, font);
  let result = '';
  let start = 0;
  let family = font;
  for (const run of runs) {
    if (run.start < start || run.start > value.length) continue;
    result += symbolText(value.slice(start, run.start), family);
    start = run.start;
    family = run.font ?? font;
  }
  return result + symbolText(value.slice(start), family);
}
