import { z } from 'zod';

import { NATIVE_SLIDE_LIMIT } from './authoring';
import { designIds, Theme } from './designIds';

export { Theme };
export const Arrangement = { Side: 'side', Wide: 'wide', Stack: 'stack' } as const;
export type Arrangement = typeof Arrangement[keyof typeof Arrangement];
export const Kind = {
  Cover: 'cover', Section: 'section', Closing: 'closing', Decision: 'decision', Compare: 'compare', Chart: 'chart', Table: 'table',
  Process: 'process', Flow: 'flow', Structure: 'structure', Timeline: 'timeline', Case: 'case', Photo: 'photo',
} as const;
export const ChartType = { Bar: 'bar', Line: 'line' } as const;
export const ColumnRole = {
  Period: 'period', Label: 'label', Actual: 'actual', Target: 'target', Delta: 'delta',
  Share: 'share', Unit: 'unit', Amount: 'amount', Note: 'note',
} as const;

const color = z.string().regex(/^[0-9A-Fa-f]{6}$/).transform(c => c.toUpperCase());

function luminance(rgb: string) {
  const components = [0, 2, 4].map(i => parseInt(rgb.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * components[0] + 0.7152 * components[1] + 0.0722 * components[2];
}

function contrast(a: string, b: string) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Only explicit colors can travel in a reusable style. No text, images, paths or font files. */
export const appearance = z.strictObject({
  paper: color, ink: color, muted: color, accent: color, highlight: color, tint: color,
  series: z.array(color).length(3), darkOpeners: z.boolean(), darkPhotos: z.boolean(),
}).refine(a => [a.ink, a.muted, a.accent].every(c => contrast(a.paper, c) >= 4.5 && contrast('FFFFFF', c) >= 4.5)
  && [a.ink, a.accent].every(c => contrast(c, a.tint) >= 4.5)
  && contrast(a.highlight, a.ink) >= 4.5 && contrast('D0E3E5', a.ink) >= 4.5
  && new Set(a.series).size === a.series.length && a.series.every(c => contrast(c, a.paper) >= 3),
'Choose legible text and background colors and three distinct chart colors.');

export const styleSchema = z.strictObject({
  version: z.literal(1),
  design: z.enum(designIds).optional(),
  theme: z.enum(Theme),
  appearance: appearance.optional(),
  pages: z.array(z.strictObject({
    kind: z.enum(Kind), arrangement: z.enum(Arrangement).optional(), image: z.boolean(),
    paired: z.literal(true).optional(),
    chart: z.enum(ChartType).optional(),
    columns: z.int().min(2).max(7).optional(),
    roles: z.array(z.enum(ColumnRole)).min(2).max(7).optional(),
    weights: z.array(z.number().positive().max(100)).min(2).max(7).optional(),
  })).min(1).max(NATIVE_SLIDE_LIMIT),
});

export function parsePptStyle(raw: string) {
  return styleSchema.parse(JSON.parse(raw));
}
