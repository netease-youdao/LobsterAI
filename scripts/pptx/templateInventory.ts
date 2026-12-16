import { createHash } from 'node:crypto';

import { readSlides } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { layoutOf, masterOf, slideRefs, themeOf } from '../../src/renderer/services/office/slides/slidesDeck';
import { buildSlideView, fontsOf, type ShapeView } from '../../src/renderer/services/office/slides/slidesModel';
import { RelType, type SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { reviewSlides } from '../../src/renderer/services/office/slides/slidesReview';
import { shapeHandles } from '../../src/renderer/services/office/slides/slidesShapeIdentity';
import { placeholderOf, slideTree } from '../../src/renderer/services/office/slides/slidesShapes';
import { descendants, el } from '../../src/renderer/services/office/slides/slidesXml';
import { SlidesShapeKind } from '../../src/shared/office/slides/slidesAgent';
import { openPresentation } from './nativePackage';

export const Layer = { Master: 'M', Layout: 'L', Page: 'S' } as const;
export const Slot = { Table: 'table', Chart: 'chart', Image: 'image' } as const;
const names = /^(?:title|body|source|focus|kicker|caption|caption-2|page-number|(?:step|choice|detail|item|explanation)-[1-6])$/;
const asset = (kind: string) => kind === SlidesShapeKind.Chart ? Slot.Chart : kind === SlidesShapeKind.Table ? Slot.Table
  : kind === SlidesShapeKind.Picture ? Slot.Image : undefined;
const firstFont = (font: string) => font.split(',')[0].trim().replace(/["']/g, '');
const point = (px: number) => Math.round(px * 75) / 100;
export const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function layerItems(pkg: SlidesPackage, part: string, prefix: string) {
  return [...shapeHandles(slideTree(pkg.xml(part)))].map(([shape, id]) => ({
    token: prefix + '/' + id, placeholder: !!placeholderOf(shape), type: shape.localName,
    hasText: descendants(shape, 'a:t').some(n => n.textContent?.trim()), hasImage: !!descendants(shape, 'a:blip').length,
  }));
}

function typography(item: ShapeView | undefined, placeholder: boolean) {
  const paragraph = item?.text?.paragraphs[0];
  const style = paragraph?.runs[0]?.style ?? (placeholder ? paragraph?.endStyle : undefined);
  const inset = item?.text?.insets;
  if (!style || !inset || !item?.box.h) return;
  const font = firstFont(style.fontFamily);
  const margins = { left: point(inset.l), top: point(inset.t), right: point(inset.r), bottom: point(inset.b) };
  return { font, align: paragraph?.align, size: style.sizePt, bold: style.bold, color: style.color, margins,
    lines: Math.max(0, Math.floor(point(item.box.h - inset.t - inset.b) / (1.36 * style.sizePt))) };
}

/** Retain measurements and opaque local handles only. Never export free text, notes, customer labels, cell values or file paths. */
export function inspectTemplate(bytes: Uint8Array) {
  const pkg = openPresentation(bytes, true);
  const refs = slideRefs(pkg);
  if (!refs.length || refs.length > 100) throw new Error('Choose a template with 1–100 slides.');
  const summary = readSlides(pkg);
  const layers = new Map<string, string>();
  const register = (part: string | undefined, prefix: string) => {
    if (!part) throw new Error('Missing template master, layout or theme.');
    if (!layers.has(part)) layers.set(part, prefix + (layers.size + 1));
    return layers.get(part)!;
  };
  const pages = refs.map(({ part, index, hidden }) => {
    const page = summary.slides[index];
    const layout = layoutOf(pkg, part), master = layout && masterOf(pkg, layout);
    const layoutId = register(layout, Layer.Layout), masterId = register(master, Layer.Master);
    if (!themeOf(pkg, master!)) throw new Error('Missing template theme.');
    const view = buildSlideView(pkg, part);
    const visible = new Map(view.shapes.filter(s => s.own).map(s => [s.id, s]));
    const tree = slideTree(pkg.xml(part));
    const handles = shapeHandles(tree);
    // Handles include an occurrence index on a duplicate id, scoped to this exact file digest.
    const staticShapes = [...handles].filter(([node, id]) =>
      node.parentNode === tree && ['sp', 'cxnSp'].includes(node.localName)
      && /^\d+(?:@\d+)?$/.test(id) && !placeholderOf(node)
      && !descendants(node, 'a:t').some(t => t.textContent?.trim())
      && !['a:blip', 'a:fld', 'a:hlinkClick', 'a:hlinkHover', 'p:oleObj'].some(tag => descendants(node, tag).length))
      .map(([, id]) => Layer.Page + page.slide + '/' + id);
    const slots = page.shapes.map(s => {
      const item = visible.get(s.id);
      const role = asset(s.kind) ?? (names.test(s.name) ? s.name : s.placeholder);
      const ambiguous = !/^\d+(?:@[1-9]\d*)?$/.test(s.id);
      const validBox = s.x !== undefined && s.y !== undefined && !!s.width && !!s.height;
      const readonly = hidden || !!s.group || ambiguous || !validBox || !item || !!item.box.rot ||
        (!asset(s.kind) && !item.text) || item.text?.vertical || s.kind === SlidesShapeKind.Group;
      return {
        id: s.id, token: Layer.Page + page.slide + '/' + s.id, role, type: s.kind, group: s.group, placeholder: s.placeholder,
        readonly: Boolean(readonly), x: s.x, y: s.y, width: s.width, height: s.height, style: typography(item, !!s.placeholder),
        rows: s.table && s.table.length - 1, columns: s.table?.[0]?.length,
        ratio: item?.image && s.height && s.width ? Number((s.width / s.height).toFixed(3)) : undefined,
      };
    });
    // Infer by geometry only. Ordinary text boxes are common even on official templates.
    const text = slots.filter(s => !s.readonly && s.style && s.y !== undefined && s.width !== undefined)
      .sort((a, b) => a.y! - b.y! || a.x! - b.x!);
    const heading = text.find(s => s.role === 'title' || s.role === 'ctrTitle')
      ?? text.filter(s => s.y! < summary.slideHeight * (index ? 0.32 : 0.7) && s.width! >= summary.slideWidth * 0.25)
        .sort((a, b) => b.style!.size - a.style!.size)[0];
    const suggestedTitle = heading?.id;
    const textBoxes = text.filter(s => s !== heading).map(s => s.id);
    // Some donors draw a dashed frame and a separate centered label instead of a
    // picture. Offer the pair for explicit review only, never infer from its text.
    const frames = [...handles].flatMap(([node, id]) => {
      const props = el(node, 'p:spPr');
      if (!props || !['rect', 'roundRect'].includes(el(props, 'a:prstGeom')?.getAttribute('prst') ?? '')
        || descendants(props, 'a:prstDash')[0]?.getAttribute('val') !== 'dash') return [];
      const frame = slots.find(s => s.id === id);
      if (!frame || frame.readonly || !staticShapes.includes(frame.token)) return [];
      const { x, y, width, height } = frame;
      if (x === undefined || y === undefined || !width || !height || x < 0 || y < 0
        || x + width > summary.slideWidth || y + height > summary.slideHeight) return [];
      const inside = slots.filter(s => s !== frame && s.x !== undefined && s.y !== undefined && s.width && s.height
        && s.x < x + width && s.x + s.width > x && s.y < y + height && s.y + s.height > y
        && !(staticShapes.includes(s.token) && s.x <= x && s.y <= y && s.x + s.width >= x + width && s.y + s.height >= y + height));
      const label = inside[0];
      if (inside.length !== 1 || label.readonly || label.id === suggestedTitle || label.style?.align !== 'center'
        || label.x! < x || label.x! + label.width! > x + width || label.y! < y || label.y! + label.height! > y + height) return [];
      return [{ id, token: frame.token, label: label.id, box: [x, y, width, height] }];
    });
    return { suggestedTitle, textBoxes, staticShapes, frames, slide: page.slide, layout: layoutId, master: masterId, hidden, notes: !!page.notes, fonts: fontsOf(view), slots };
  });
  const report = reviewSlides(pkg);
  const decorations = [...layers].flatMap(([part, name]) => layerItems(pkg, part, name));
  const backgrounds: string[] = [];
  for (const [part, name] of [...layers, ...refs.map(ref => [ref.part, Layer.Page + (ref.index + 1)] as const)]) {
    const bg = el(pkg.xml(part).documentElement, 'p:cSld', 'p:bg');
    if (bg && descendants(bg, 'a:blip').length) backgrounds.push(name + '/0');
  }
  const warnings = report.issues.map(({ code, slide, shape }) => ({ code, slide, shape }));
  const external = pkg.parts.filter(name => name.endsWith('.rels')).some(name =>
    descendants(pkg.xml(name), 'rel:Relationship').some(node => node.getAttribute('TargetMode')?.toLowerCase() === 'external'));
  const count = (pattern: RegExp) => pkg.parts.filter(p => pattern.test(p)).length;
  const audit = {
    external, backgrounds, hidden: pages.filter(p => p.hidden).length, notes: pages.filter(p => p.notes).length,
    comments: count(/^ppt\/.*comments?[^/]*\.xml$/i), workbooks: count(/^ppt\/embeddings\//), media: count(/^ppt\/media\//),
    properties: count(/^docProps\//), charts: count(/^ppt\/charts\/chart\d+\.xml$/), notesMaster: !!pkg.parts.find(p => p.startsWith('ppt/notesMasters/')),
    altTexts: refs.reduce((n, ref) => n + descendants(pkg.xml(ref.part), 'p:cNvPr')
      .filter(p => p.hasAttribute('descr') || p.hasAttribute('title')).length, 0),
    fixed: decorations.filter(d => !d.placeholder && (d.hasText || d.hasImage)).map(d => d.token),
  };
  const inventory = { sha256: digest(bytes), width: summary.slideWidth, height: summary.slideHeight, pages, decorations, audit, warnings };
  return { pkg, refs, layers, inventory };
}

export type TemplateInspection = ReturnType<typeof inspectTemplate>;
export type TemplateSlot = TemplateInspection['inventory']['pages'][number]['slots'][number];

export function requireTemplateCanvas(template: TemplateInspection) {
  const { width, height, audit } = template.inventory;
  if (![width, height].every(Number.isFinite) || width < 360 || height < 270 || width > 4032 || height > 4032
    || width / height < 1.2 || width / height > 2.5) throw new Error('Choose a landscape template, including 16:9, 16:10 or 4:3. Original unchanged.');
  if (audit.external) throw new Error('External relationships need separate review. Use a local, self-contained template.');
  for (const { part } of template.refs) {
    if (template.pkg.relationships(part).some(r => r.type === RelType.Hyperlink)) throw new Error('Interactive objects require separate review.');
  }
}
