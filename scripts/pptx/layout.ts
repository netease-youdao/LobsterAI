import { type DesignMark, designMarks, Mark } from '../../src/shared/pptCreation/designMarks';
import { MetricLanguage } from '../../src/shared/pptCreation/metrics';
import { findDesign } from '../../src/shared/pptCreation/scenarios';
import { composeEditorial, editorial } from './editorial';
import { PageRole, returnEdges } from './narrative';
import { photoPalette } from './photoPalette';
import { Arrangement, ChartType, Kind, Mode, type Page, type PreparedPlan, Theme } from './plan';

export const PictureName = { Main: 'illustration', Companion: 'illustration-2' } as const;
export const isIllustration = (name?: string) => name === PictureName.Main || name === PictureName.Companion;
export interface Illustration {
  width: number;
  height: number;
  png: Buffer;
  hue?: number;
}

export interface Box { x: number; y: number; w: number; h: number }
interface TextFrame extends Box {
  name: string;
  pattern: string;
  value: string;
  size: number;
  font?: string;
  fill?: string;
  color: string;
  bold: boolean;
  right: boolean;
  horizontal?: 'left' | 'center' | 'right' | 'justify';
  align: 'top' | 'middle' | 'bottom';
}
export interface Contents {
  background: string;
  marks?: DesignMark[];
  arrangement: Arrangement;
  attempts: number;
  alternatives?: Arrangement[];
  text: TextFrame[];
  connections?: { from: number; to: number; returning?: boolean }[];
  photo?: Picture;
  companion?: Picture;
  chart?: { box: Box; data: Extract<Page, { kind: typeof Kind.Chart }>['chart'] };
  table?: { box: Box; rows: string[][]; weights: number[]; size: number };
}
interface Picture { box: Box; alt: string; image: Illustration; bleed?: boolean }

export const palette = {
  [Theme.Brief]: { paper: 'F9FBFA', ink: '102E37', muted: '47616B', accent: '006D64', tint: 'D8EDE6', series: ['547B99', '007463', 'AE5425'] },
  [Theme.Story]: { paper: 'FFF9ED', ink: '302821', muted: '65594B', accent: 'A53F21', tint: 'F7E3CB', series: ['42655D', 'AC4228', '815990'] },
  [Theme.Lesson]: { paper: 'F7F9FF', ink: '192C59', muted: '46566F', accent: '374BA9', tint: 'E1E7FF', series: ['44786E', '374BA9', '9A462F'] },
};
export function resolvePalette(plan: PreparedPlan, assets: ReadonlyMap<string, Illustration>) {
  if (plan.appearance) return plan.appearance;
  if (plan.theme === Theme.Story) {
    for (const page of plan.pages) {
      const hue = 'image' in page && page.image ? assets.get(page.image.asset)?.hue : undefined;
      if (hue !== undefined) return photoPalette(hue);
    }
  }
  return palette[plan.theme];
}

const rect = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

// A conservative first pass. Final-file measurement in the preview is independent of this estimate.
function lineUnits(value: string) {
  return Array.from(value).reduce((units, ch) => units + (/[ il.,!|]/.test(ch) ? 0.34 : /[MW%]/.test(ch) ? 0.95
    : /[A-Za-z0-9]/.test(ch) ? 0.61 : ch.charCodeAt(0) < 128 ? 0.58 : 1), 0);
}
function lineCount(value: string, size: number, w: number) {
  return value.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(lineUnits(line) * size * 1.03 / w)), 0);
}
export function fits(value: string, size: number, w: number, h: number) {
  return lineCount(value, size, w) * size * 1.36 <= h;
}

/** Preserve explicit breaks. An isolated final glyph is a poor trade for a larger heading. */
function avoidsOrphan(value: string, size: number, width: number) {
  return value.split('\n').every(line => {
    if (!/[\u3400-\u9fff]/.test(line)) return true;
    const units = lineUnits(line), capacity = width / (size * 1.03);
    return units <= capacity || units % capacity >= Math.min(3, capacity * 0.35);
  });
}
function headingSize(value: string, sizes: number[], box: Box) {
  for (const max of [1, 2]) {
    const fitting = sizes.filter(pt => lineCount(value, pt, box.w) <= max && fits(value, pt, box.w, box.h));
    const size = fitting.find(pt => avoidsOrphan(value, pt, box.w)) ?? fitting[0];
    if (size) return size;
  }
}

export function contained(image: Illustration, box: Box): Box {
  const ratio = Math.min(box.w / image.width, box.h / image.height);
  const w = image.width * ratio, h = image.height * ratio;
  return rect(box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
}

/** A common baseline and scale in height let the eye compare two uncropped pictures.
 * Give the first image its true share of the row, including for a portrait/landscape mix. */
function picturePair(a: Illustration, b: Illustration, area: Box) {
  const gap = 16;
  const r1 = a.width / a.height, r2 = b.width / b.height;
  const h = Math.min(area.h, (area.w - gap) / (r1 + r2));
  if (Math.min(h, h * r1, h * r2) < 112) throw new Error('Pictures too narrow to compare. Give each picture a separate slide.');
  const x = area.x + (area.w - gap - h * (r1 + r2)) / 2, y = area.y + (area.h - h) / 2;
  return [rect(x, y, h * r1, h), rect(x + h * r1 + gap, y, h * r2, h)];
}

function compose(plan: PreparedPlan, index: number, assets: ReadonlyMap<string, Illustration>, arrangement: Arrangement, timeline: boolean): Contents {
  const wide = arrangement === Arrangement.Wide, stacked = arrangement === Arrangement.Stack;
  const page = plan.pages[index];
  const p = resolvePalette(plan, assets);
  const talk = plan.mode === Mode.Talk;
  const cn = plan.language === MetricLanguage.Chinese;
  const normal = talk ? 22 : 18, minimum = talk ? 20 : 16;
  const opener = page.kind === Kind.Cover || page.kind === Kind.Section || page.kind === Kind.Closing;
  const gallery = plan.theme === Theme.Story && 'image' in page && !!page.image;
  const photoIndex = gallery ? plan.pages.slice(0, index).filter(p => 'image' in p && p.image).length : 0;
  const reverse = gallery && !plan.appearance && photoIndex % 2 === 1;
  const dark = (page.kind === Kind.Compare && page.role === PageRole.Answer && !page.connections) || (opener && (plan.appearance?.darkOpeners ?? (plan.theme !== Theme.Story || page.kind === Kind.Section)))
    || ('image' in page && page.image && (plan.appearance?.darkPhotos ?? (gallery && (opener || (page.kind === Kind.Photo && !reverse)))));
  const highlight = 'highlight' in p && typeof p.highlight === 'string' ? p.highlight : gallery ? 'F7CA82' : plan.theme === Theme.Lesson ? 'B3CBFF' : '85E5CA';
  const ink = dark ? 'FFFFFF' : p.ink, accent = dark ? highlight : p.accent;
  const muted = dark ? gallery && !plan.appearance ? 'EFECE8' : 'D0E3E5' : p.muted;
  const output: Contents = { background: dark ? p.ink : p.paper, text: [], arrangement, attempts: 1 };
  const error = (name: string): never => {
    throw new Error('Slide ' + (index + 1) + ' has too much content in ' + name + '. Recompose this slide or request a split.');
  };
  function text(name: string, pattern: string | undefined, box: Box, sizes: number[], color = ink, bold = false, right = false) {
    if (pattern === undefined) return;
    const value = plan.format(pattern);
    const possible = sizes.filter(size => fits(value, size, box.w, box.h));
    // Keep a figure and unit on their intended line, including in decision captions.
    const single = name === 'caption' && (page.kind === Kind.Chart || page.kind === Kind.Decision)
      ? possible.find(pt => lineCount(value, pt, box.w) === value.split('\n').length) : undefined;
    const balanced = name === 'body' || name === 'caption' || name.startsWith('detail-') || name.startsWith('explanation-');
    const preferred = balanced ? possible.find(pt => avoidsOrphan(value, pt, box.w)) : undefined;
    const size = (name === 'title' ? headingSize(value, sizes, box) : single ?? preferred ?? possible[0]) ?? error(name);
    const column = !stacked && 'items' in page && page.items.length === 2 && page.role === PageRole.Answer;
    const top = name.startsWith('caption') || (name === 'body' && (opener || photo)) || name.startsWith('detail-') || name.startsWith('choice-')
      || (column && (name.startsWith('explanation-') || name.startsWith('item-')));
    const bottom = name === 'focus' || (name === 'title' && (opener || photo));
    output.text.push({ name, pattern, ...box, value, size, color, bold, right, align: top ? 'top' : bottom ? 'bottom' : 'middle' });
  }
  const pageNumber = (index + 1).toString().padStart(2, '0');
  const photo = 'image' in page ? page.image : undefined;
  if (opener && photo && 'bleed' in photo && photo.bleed) {
    const image = assets.get(photo.asset);
    if (!image) throw new Error('Supply the authorized local image for ' + photo.asset + '.');
    output.background = '151B24';
    output.photo = { box: rect(0, 0, 960, 540), image, alt: photo.alt, bleed: true };
    text('kicker', page.kicker, rect(54, 47, 438, 52), [19, 17, 15], 'FFE0A8', true);
    text('title', page.title, rect(51, 106, 448, 184), [92, 70, 58, 50, 44, 38, 32], 'FFFFFF', true);
    text('body', page.body, rect(55, 314, 432, 140), [25, 23, 21, 19], 'FFFFFF');
    text('source', page.source, rect(55, 478, 432, 45), [14, 12], 'F5F2EA');
    return output;
  } else if (photo && 'items' in page) {
    const image = assets.get(photo.asset);
    if (!image) throw new Error('Supply the authorized local image for ' + photo.asset + '.');
    const width = wide ? 488 : 380;
    const x = reverse ? 48 : 912 - width;
    const top = page.kicker ? 124 : 99;
    const target = rect(reverse ? x + width + 36 : 48, 32, 828 - width, 432);
    output.photo = { box: contained(image, target), image, alt: photo.alt };
    text('kicker', page.kicker, rect(x, 18, width, 30), [18, 16], accent, true);
    text('title', page.title, rect(x, top - 72, width, 64), [36, 32, 28, 24], ink, true);
    const row = (475 - top) / page.items.length;
    const ordered = page.kind === Kind.Timeline || page.kind === Kind.Process;
    const inset = ordered ? 26 : 0;
    if (ordered) output.marks = [{ shape: Mark.Square, color: accent, x: x + 5, y: top + 18, w: 2, h: row * (page.items.length - 1) }];
    page.items.forEach((item, i) => {
      const suffix = '-' + (i + 1), y = top + row * i;
      if (ordered) output.marks!.push({ shape: Mark.Circle, color: accent, x, y: y + 12, w: 12, h: 12 });
      text('item' + suffix, item.title, rect(x + inset, y, width - inset, 36), [23, 21, 18], accent, true);
      text('detail' + suffix, item.body, rect(x + inset, y + 37, width - inset, row - 41), [normal, minimum], ink);
    });
  } else if (photo && !('items' in page)) {
    const image = assets.get(photo.asset);
    if (!image) throw new Error('Supply the authorized local image for ' + photo.asset + '.');
    if ('alongside' in page && page.alongside) {
      const second = assets.get(page.alongside.asset);
      if (!second) throw new Error('Supply the authorized local image for ' + page.alongside.asset + '.');
      if (image.png.equals(second.png)) throw new Error('Use different pictures for the comparison on slide ' + (index + 1));
      const bottom = page.caption || page.alongside.caption ? 443 : 477;
      const top = wide ? (page.body ? 122 : 85) : 32;
      const [first, next] = picturePair(image, second, wide ? rect(40, top, 880, bottom - top) : rect(346, top, 580, bottom - top));
      output.photo = { image, box: first, alt: photo.alt };
      output.companion = { image: second, box: next, alt: page.alongside.alt };
      if (wide) {
        text('title', page.title, rect(40, 18, page.kicker ? 600 : 880, 58), [40, 36, 32, 30], ink, true);
        text('kicker', page.kicker, rect(656, 27, 264, 42), [20, 18, 16], accent, true, true);
        text('body', page.body, rect(40, 80, 880, 35), [24, normal, minimum], muted);
      } else {
        text('kicker', page.kicker, rect(40, 49, 280, 55), [18, 16], accent, true);
        text('title', page.title, rect(40, 112, 280, 152), [44, 36, 32, 30], ink, true);
        text('body', page.body, rect(40, 286, 280, 177), [normal, minimum], muted);
      }
      text('caption', page.caption, rect(first.x, first.y + first.h + 5, first.w, 32), [19, 17, 15, 14], accent, true);
      text('caption-2', page.alongside.caption, rect(next.x, next.y + next.h + 5, next.w, 32), [19, 17, 15, 14], accent, true);
      text('source', page.source, rect(40, 487, 766, 34), [15, 14, 13, 12], muted);
      text('page-number', pageNumber + '  /  ' + plan.pages.length, rect(838, 487, 82, 34), [14, 12], muted, false, true);
      return output;
    }
    const isCase = page.kind === Kind.Case;
    if (gallery && stacked && image.width >= 1.55 * image.height) {
      // A wide print gets the stage. All copy, including the credit, lives below the original image.
      const detail = 'caption' in page ? page.caption : undefined;
      const subtitle = page.body || detail;
      const band = page.kicker || (detail && page.body) ? 350 : 382;
      const box = contained(image, rect(0, 0, 960, band));
      output.photo = { box, image, alt: photo.alt };
      text('kicker', page.kicker, rect(40, band + 8, 500, 30), [18, 16], accent, true);
      const y = band + (page.kicker ? 40 : 8);
      text('title', page.title, rect(40, y, subtitle ? 508 : 880, 474 - y), [44, 38, 34, 30], ink, true);
      text('caption', detail, rect(580, band + 10, 340, 32), [19, 17, 15], accent, true);
      const bodyY = band + (detail ? 46 : 14);
      text('body', page.body, rect(580, bodyY, 340, 476 - bodyY), [24, normal, minimum], muted);
      text('source', page.source, rect(40, 487, 766, 34), [15, 14, 13, 12], muted);
      if (!opener) text('page-number', pageNumber + '  /  ' + plan.pages.length, rect(838, 487, 82, 34), [14, 12], muted, false, true);
      return output;
    }
    // A portrait can reach both edges without cropping. A landscape needs its own caption rail.
    // Keep credits and editable text entirely outside the image, including after a picture swap.
    if (gallery && !stacked && !wide) {
      const aspect = image.width / image.height;
      const portrait = aspect <= 0.94;
      const box = contained(image, portrait ? rect(0, 0, 510, 540) : rect(0, 0, 615, 452));
      const left = isCase || reverse;
      box.x = left ? 0 : 960 - box.w;
      if (!portrait) box.y = (464 - box.h) / 2;
      output.photo = { box, image, alt: photo.alt };
      const x = left ? box.w + 36 : 40;
      const width = 960 - box.w - 76;
      const longKicker = page.kicker && !fits(plan.format(page.kicker), 16, width, 36);
      text('kicker', page.kicker, longKicker ? rect(x, 39, width, 52) : rect(x, 54, width, 36), [20, 18, 16], accent, true);
      text('title', page.title, rect(x, 96, width, 155), opener ? [55, 48, 40, 34] : [48, 42, 36, 32, 30], ink, true);
      if ('body' in page) text('body', page.body, rect(x, 272, width, 166), [25, normal, minimum], muted);
      if ('caption' in page) text('caption', page.caption, rect(x, 447, width, 30), [16, 14], accent);
      text('source', page.source, rect(portrait ? x : 40, 487, portrait ? width : 760, 32), [15, 13, 12], muted);
      if (!opener) {
        const pageX = portrait && !left ? x + width - 82 : 836;
        text('page-number', pageNumber + '  /  ' + plan.pages.length, rect(pageX, portrait ? 14 : 487, 82, 30), [14, 12], muted, false, true);
      }
      return output;
    }
    const target = stacked ? rect(48, 20, 864, 265) : wide ? rect(490, 26, 422, 407)
      : opener ? rect(420, 0, 540, 540) : isCase ? rect(48, 50, 490, 384) : rect(404, 40, 508, 398);
    const box = contained(image, target);
    output.photo = { box, image, alt: photo.alt };
    const x = isCase && !wide ? 574 : 48, width = wide ? 410 : isCase ? 338 : 328;
    if (stacked) {
      text('kicker', page.kicker, rect(48, 300, 410, 29), [18, 16], accent, true);
      text('title', page.title, rect(48, 331, 414, 125), [42, 34, 30], ink, true);
      if ('body' in page) text('body', page.body, rect(488, 317, 424, 138), [normal, minimum], muted);
      if ('caption' in page) text('caption', page.caption, rect(488, 286, 424, 29), [16, 14], muted);
    } else {
      text('kicker', page.kicker, rect(x, 60, width, 34), [18, 16], accent, true);
      text('title', page.title, rect(x, 96, width, 164), opener ? [50, 41, 34] : [38, 34, 30], ink, true);
      if ('body' in page) text('body', page.body, rect(x, 282, width, 175), [normal, minimum], muted);
      if ('caption' in page) text('caption', page.caption, rect(target.x, 444, target.w, 30), [16, 14], muted);
    }
  } else if (page.kind === Kind.Section && page.role === PageRole.Audience) {
    text('kicker', page.kicker, rect(54, 66, 850, 40), [24, 20, 18], accent, true);
    text('title', page.title, rect(52, 132, 850, 170), [60, 54, 48, 40, 34], ink, true);
    text('body', page.body, rect(54, 324, 810, 134), [38, 32, 28, 24, minimum], accent);
  } else if (opener) {
    const design = findDesign(plan.design);
    if (design && fits(plan.format(page.title), 42, 534, 178)
      && (!page.body || fits(plan.format(page.body), minimum, 528, 135))
      && (!page.kicker || fits(plan.format(page.kicker), 16, 528, 40))) {
      output.marks = designMarks(design, page.kind === Kind.Cover ? 0 : index);
      text('kicker', page.kicker, rect(54, 66, 528, 40), [20, 18, 16], accent, true);
      text('title', page.title, rect(48, 111, 534, 178), [64, 58, 52, 46, 42], ink, true);
      text('body', page.body, rect(54, 315, 528, 135), [25, normal, minimum], muted);
    } else {
      text('kicker', page.kicker, rect(54, 66, 845, 40), [20, 18, 16], accent, true);
      text('title', page.title, rect(48, 111, 864, 178), [64, 52, 42], ink, true);
      text('body', page.body, rect(54, 315, 832, 135), [26, normal, minimum], muted);
    }
  } else {
    const titleY = page.kicker ? 58 : 34;
    if (plan.design) output.marks = [{ shape: Mark.Square, color: accent, x: 24, y: titleY + 9, w: 6, h: 37 }];
    const twoLines = !fits(plan.format(page.title), 30, 864, 55);
    const titleH = twoLines ? 88 : 55;
    text('kicker', page.kicker, rect(48, 22, 864, 28), [16, 14], accent, true);
    text('title', page.title, rect(46, titleY, 864, titleH), twoLines ? [32, 30] : [36, 33, 30], ink, true);
    let start = titleY + titleH + 16;
    if (page.kind === Kind.Compare && (page.role === PageRole.Question || page.role === PageRole.Answer)) {
      const mate = plan.pages[index + (page.role === PageRole.Question ? 1 : -1)];
      if (mate?.kind === Kind.Compare) {
        start = Math.max(start, (mate.kicker ? 58 : 34) + (fits(plan.format(mate.title), 30, 864, 55) ? 55 : 88) + 16);
      }
    }
    if ((page.kind === Kind.Chart || page.kind === Kind.Table) && page.body) {
      text('body', page.body, rect(48, start - 11, 864, 34), [normal, minimum], muted);
      start += 34;
    }
    const height = 463 - start;
    if (page.kind === Kind.Decision && stacked) {
      text('focus', page.focus, rect(46, start, 864, 114), [72, 52, 40], accent, true);
      text('caption', page.caption, rect(48, start + 120, 864, 62), [26, normal, minimum], ink, true);
      text('body', page.body, rect(48, start + 196, 864, height - 194), [normal, minimum], muted);
    } else if (page.kind === Kind.Decision) {
      text('focus', page.focus, rect(44, start + 35, 410, 145), [90, 52, 36], accent, true);
      text('caption', page.caption, rect(48, start + 202, 404, height - 204), [26, normal, minimum], ink, true);
      text('body', page.body, rect(504, start + 39, 408, height - 60), [25, normal, minimum], muted);
    } else if (page.kind === Kind.Chart) {
      const sidebar = page.focus || page.caption;
      if (sidebar && wide) {
        text('focus', page.focus, rect(44, 393, 226, 64), [36, 30, 26], accent, true);
        text('caption', page.caption, rect(294, 395, 618, 64), [normal, minimum], ink);
      } else if (sidebar) {
        text('focus', page.focus, rect(673, start + 34, 239, 112), [52, 38, 28], accent, true);
        text('caption', page.caption, rect(676, start + (page.focus ? 161 : 44), 236, height - (page.focus ? 161 : 44)), [normal, minimum], ink);
      }
      const capacity = sidebar && !wide ? 7 : 10;
      if (page.chart.type === ChartType.Bar && page.chart.series.length * page.chart.labels.length > capacity * 2) error('chart labels');
      if (wide && height < 280) error('chart height');
      output.chart = { box: rect(40, start, sidebar && !wide ? 606 : 880, height + (wide ? -79 : 8)), data: page.chart };
    } else if (page.kind === Kind.Table) {
      const weights = page.weights ?? page.rows[0].map((_, col) => {
        if (!wide && !stacked) return 1;
        const longest = Math.max(...page.rows.map(row => lineUnits(plan.format(row[col]))));
        return 2 + (wide ? longest : Math.sqrt(longest) * 3);
      });
      const sum = weights.reduce((a, b) => a + b, 0);
      const widths = weights.map(w => w * 864 / sum);
      const rowH = Math.min(81, height / page.rows.length);
      const size = [normal, minimum, 16].find(size => page.rows.every(row => row.every((cell, i) =>
        widths[i] > 30 && fits(plan.format(cell), size, widths[i] - 26, rowH - 8)))) ?? error('table');
      const h = rowH * page.rows.length;
      output.table = { box: rect(48, start + (height - h) * 0.35, 864, h), rows: page.rows, weights: widths, size };
    } else if (page.kind === Kind.Flow) {
      const rows = Math.max(...page.nodes.map(node => node.row));
      const cols = Math.max(...page.nodes.map(node => node.col));
      const w = cols === 3 ? 208 : 310;
      const h = Math.min(86, (height - (rows - 1) * 35) / rows);
      const dx = cols === 1 ? 0 : (864 - w) / (cols - 1);
      const dy = rows === 1 ? 0 : (height - h) / (rows - 1);
      const nodes = page.nodes.map(({ col, row }) => rect(cols === 1 ? (960 - w) / 2 : 48 + (col - 1) * dx,
        start + (rows === 1 ? (height - h) / 2 : (row - 1) * dy), w, h));
      const returning = returnEdges(page.connections);
      output.connections = page.connections.map(({ from, to }, i) => ({ from, to, returning: returning.has(i) }));
      const outgoing = new Set(page.connections.map(link => link.from));
      page.nodes.forEach((node, i) => {
        const box = nodes[i];
        const fill = !outgoing.has(i + 1) ? p.ink : node.emphasis ? p.accent : undefined;
        text('node-' + (i + 1), node.title, rect(box.x + 6, box.y, box.w - 12, h), [26, 24, 22, 20, 18],
          fill ? 'FFFFFF' : ink, true);
        if (fill) output.text.at(-1)!.fill = fill;
      });
      page.connections.forEach(({ from, to, when }, i) => {
        const a = nodes[from - 1], b = nodes[to - 1];
        const box = a.y === b.y ? rect(Math.min(a.x, b.x) + w, a.y + h / 2 - 32, dx - w, 30)
          : rect(a.x + w / 2 + 8, (a.y + b.y + h) / 2 - 15, w / 2 - 8, 30);
        text('condition-' + (i + 1), when, box, [19, 17, 16], accent, true);
      });
    } else if ('items' in page && page.connections) {
      const top = start + (page.items.length === 2 ? height / 2 - 46 : 8);
      const bottom = start + height - 100;
      const nodes = [rect(48, top, 320, 92), rect(592, top, 320, 92), rect(592, bottom, 320, 92), rect(48, bottom, 320, 92)];
      output.connections = page.connections;
      page.items.forEach((item, i) => text('node-' + (i + 1), item.title, nodes[i], [28, 24, 20], ink, true));
      page.connections.forEach(({ from, to, when }, i) => {
        const a = nodes[from - 1], b = nodes[to - 1];
        const label = a.y === b.y ? rect(378, a.y - 4, 204, 43) : rect(a.x + 176, (a.y + b.y) / 2 + 12, 144, 68);
        text('condition-' + (i + 1), when, label, [18, 16], accent, true);
      });
    } else if ('items' in page && editorial(page, plan.theme)) {
      composeEditorial(page, text, start, height, ink, accent, muted, minimum, stacked);
    } else if ('items' in page) {
      const horizontal = timeline || (!stacked && (page.kind === Kind.Process || (page.kind === Kind.Compare && page.items.length === 2)));
      const count = page.items.length;
      const itemH = page.items.every(item => fits(plan.format(item.title), 26, 898 / count - 34, 42)) ? 42 : 78;
      const detailW = 898 / count - 34;
      const compact = horizontal && page.items.some(item => {
        const value = plan.format(item.body ?? '');
        const width = lineUnits(value) * normal;
        return !value.includes('\n') && width > detailW && width <= detailW + normal * 2 && width * minimum / normal <= detailW;
      });
      if (timeline) {
        output.marks ??= [];
        output.marks.push({ shape: Mark.Square, color: accent, x: 56, y: start + 78, w: 898 * (count - 1) / count, h: 3 });
      }
      page.items.forEach((item, i) => {
        const suffix = '-' + (i + 1);
        if (horizontal) {
          const w = 898 / count, x = 48 + i * w;
          const order = (i + 1).toString().padStart(2, '0');
          if (timeline) output.marks!.push({ shape: Mark.Circle, color: accent, x, y: start + 71, w: 17, h: 17 });
          else text('step' + suffix, order, rect(x, start + 27, w - 34, 70), [46, 34], accent, true);
          text('choice' + suffix, item.title, rect(x, start + 112, w - 34, itemH), [28, 26, 24, 22], ink, true);
          text('detail' + suffix, item.body, rect(x, start + 124 + itemH, detailW, height - 124 - itemH), compact ? [minimum] : [normal, minimum], muted);
        } else {
          const h = height / count, y = start + i * h;
          const column = page.kind === Kind.Timeline ? 232 : 310;
          const step = page.kind === Kind.Process;
          if (step) text('step' + suffix, String(i + 1).padStart(2, '0'), rect(48, y, 48, h - 6), [26, 22, 20], accent, true);
          text('item' + suffix, item.title, rect(step ? 108 : 48, y, (item.body ? column : 864) - (step ? 60 : 0), h - 6), [26, 22, 20], accent, true);
          text('explanation' + suffix, item.body, rect(74 + column, y, 838 - column, h - 6), [normal, minimum], ink);
        }
      });
    }
  }
  const compact = photo && opener && !wide && !stacked;
  text('source', page.source, rect(48, 487, compact ? 335 : 766, 32), [13, 12], muted);
  if (!opener) text('page-number', pageNumber + (cn ? '  /  ' : ' / ') + plan.pages.length, rect(830, 487, 82, 32), [13, 12], muted, false, true);
  return output;
}

/** Only fitting alternatives enter the sequence. Explicit arrangements are locks. */
export function layoutOptions(plan: PreparedPlan, index: number, assets: ReadonlyMap<string, Illustration>, template = false) {
  const page = plan.pages[index];
  const { Side, Wide, Stack } = Arrangement;
  // Existing templates use item/explanation slots. A track has a different set of text anchors.
  const track = !template && page.kind === Kind.Timeline && (plan.theme === Theme.Story || plan.theme === Theme.Lesson)
    && !plan.appearance && !page.role && !page.image;
  let choices: Arrangement[] = [Side];
  if ('image' in page && page.image && 'bleed' in page.image && page.image.bleed) choices = [Side];
  else if ('alongside' in page && page.alongside) choices = [Wide, Side];
  else if ('items' in page && page.image) choices = [Side, Wide];
  else if (track) choices.push(Stack);
  else if (('image' in page && page.image) || (page.kind === Kind.Table && !page.weights)) choices = [Side, Wide, Stack];
  else if (page.kind === Kind.Chart && (page.focus || page.caption)) choices.push(Wide);
  else if (editorial(page, plan.theme) || page.kind === Kind.Decision || (page.kind === Kind.Compare && page.items.length === 2)
    || (page.kind === Kind.Process && !page.connections)) choices.push(Stack);
  if (page.arrangement) {
    if (!choices.includes(page.arrangement)) throw new Error('This arrangement is not supported on slide ' + (index + 1));
    choices = [page.arrangement];
  }
  const ranked: { candidate: Contents; score: number }[] = [];
  let failure: unknown;
  for (const variant of choices) {
    try {
      const candidate = compose(plan, index, assets, variant, track && variant === Side);
      const picture = candidate.photo?.box;
      const title = candidate.text.find(t => t.name === 'title')!;
      const body = candidate.text.filter(t => t.name === 'body' || t.name.startsWith('detail-') || t.name.startsWith('explanation-'));
      const size = body.length ? Math.min(...body.map(t => t.size)) : 0;
      let score = title.size * 2 + size * 3 + (candidate.table?.size ?? 0) * 6 + (picture ? picture.w * picture.h / 3500 : 0);
      if (lineCount(title.value, title.size, title.w) === 1) score += 16;
      if (candidate.companion) {
        const { w, h } = candidate.companion.box;
        score += w * h / 3500;
      } else if (picture && plan.theme === Theme.Story) {
        if (variant === Side) score += 35;
        if (variant === Stack && picture.w >= 640 && picture.w / picture.h >= 1.7) score += 58;
      }
      if (editorial(page, plan.theme) && variant === Side) score += 45;
      if (track && variant === Side) score += 18;
      if (page.kind === Kind.Decision && plan.theme === Theme.Lesson && variant === Stack) score += 20;
      if (page.kind === Kind.Process && plan.mode === Mode.Read && variant === Stack) score += 6;
      if (page.kind === Kind.Chart && page.chart.labels.length > 6 && variant === Wide) score += 5;
      candidate.attempts = choices.length;
      ranked.push({ candidate, score });
    } catch (error) { failure ??= error; }
  }
  if (!ranked.length) throw failure;
  return ranked.sort((a, b) => b.score - a.score);
}

export function transition(before: Contents, after: Contents, first: Page, second: Page) {
  if (first.role === PageRole.Question && second.role === PageRole.Answer) {
    return before.arrangement === after.arrangement ? 0 : -120;
  }
  if (before.photo && after.photo && !before.companion && !after.companion) {
    const a = before.photo.box, b = after.photo.box;
    if (Math.abs(a.x - b.x) < 50 && Math.abs(a.w - b.w) < 70) return -32;
  }
  if (first.kind === second.kind && second.kind !== Kind.Chart && second.kind !== Kind.Table
    && before.arrangement === after.arrangement) return -10;
  return 0;
}

export function layoutPage(plan: PreparedPlan, index: number, assets: ReadonlyMap<string, Illustration>, previous: Contents[] = [], template = false): Contents {
  const options = layoutOptions(plan, index, assets, template);
  if (index && previous.length) {
    for (const item of options) item.score += transition(previous.at(-1)!, item.candidate, plan.pages[index - 1], plan.pages[index]);
    options.sort((a, b) => b.score - a.score);
  }
  const [best, ...rest] = options;
  return { ...best.candidate, alternatives: rest.map(item => item.candidate.arrangement) };
}
