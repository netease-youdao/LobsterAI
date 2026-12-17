import { readSlides } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { readSlideMetrics } from '../../src/renderer/services/office/slides/slidesMetricBindings';
import { buildSlideView } from '../../src/renderer/services/office/slides/slidesModel';
import { nvProps } from '../../src/renderer/services/office/slides/slidesShapeIdentity';
import { findShape, slideTree } from '../../src/renderer/services/office/slides/slidesShapes';
import { create, descendants, el, named, relationshipId, remove } from '../../src/renderer/services/office/slides/slidesXml';
import { SlidesShapeKind } from '../../src/shared/office/slides/slidesAgent';
import { type Illustration, isIllustration, PictureName } from './layout';
import { openPresentation } from './nativePackage';
import { assertReady } from './verify';

/** Symmetric negative source percentages leave empty margins. Actual crops must never be discarded. */
function isPadding(rect: Element | undefined) {
  if (!rect) return true;
  const values = ['l', 'r', 't', 'b'].map(side => Number(rect.getAttribute(side) ?? 0));
  const [l, r, t, b] = values;
  return values.every(n => Number.isSafeInteger(n) && n <= 0) && l === r && t === b && (!l || !t);
}

/** Select by authored slot, never by object/z-order. Leave shared brand assets untouched. */
export function reviseImage(original: Uint8Array, slide: number, image: Illustration, alt: string, picture?: number) {
  if (!Number.isSafeInteger(slide) || slide <= 0 || !alt.trim() || alt.length > 180 || /[\p{Cc}]/u.test(alt) || !alt.isWellFormed()) {
    throw new Error('Supply a slide number and a short description.');
  }
  const pkg = openPresentation(original, true);
  const ref = slideRefs(pkg)[slide - 1];
  if (!ref) throw new Error('Unknown slide.');
  const summary = readSlides(pkg, { slides: slide });
  const candidates = summary.slides[0].shapes
    .filter(s => s.kind === SlidesShapeKind.Picture && isIllustration(s.name));
  if (picture === undefined && candidates.length > 1) throw new Error('Select a comparison image with --picture 1 or --picture 2.');
  const names = new Set(candidates.map(s => s.name));
  const selected = picture === 2 ? PictureName.Companion : PictureName.Main;
  const item = candidates.find(s => s.name === selected);
  if (!item || item.group || (picture !== undefined && picture !== 1 && picture !== 2) ||
    !names.has(PictureName.Main) || names.size !== candidates.length) throw new Error('Expected exactly one named illustration in the requested slot.');
  // Replacing a shaded backdrop with the unmodified photograph could make the overlay unreadable.
  if (item.x === 0 && item.y === 0 && item.width === summary.slideWidth && item.height === summary.slideHeight
    && summary.slides[0].shapes.some(s => s.text?.trim())) {
    throw new Error('Full-bleed image behind text. Check crop permissions and contrast when revising the background.');
  }
  const view = buildSlideView(pkg, ref.part).shapes.find(s => s.own && s.id === item.id);
  const part = view?.image?.part;
  const xml = pkg.xml(ref.part);
  const shape = findShape(slideTree(xml), item.id);
  const fill = named(shape, 'blipFill');
  const blipId = relationshipId(el(fill, 'a:blip'), 'embed');
  const stretch = el(fill, 'a:stretch'), previous = el(fill, 'a:srcRect');
  if (!part?.endsWith('.png') || !part.startsWith('ppt/media/') || !view || view.box.rot || view.box.flipH || view.box.flipV
    || !fill || !stretch || !isPadding(previous) || el(stretch, 'a:fillRect')?.attributes.length
    || !blipId || pkg.target(ref.part, blipId) !== part ||
    descendants(xml, 'a:blip').filter(node => relationshipId(node, 'embed') === blipId).length !== 1
    || pkg.parts.flatMap(source => pkg.relationships(source)).filter(rel => !rel.external && rel.target === part).length !== 1) {
    throw new Error('Unsupported or shared image. Keep the original and review the layout.');
  }
  const props = named(nvProps(shape), 'cNvPr');
  if (!props || !item.width || !item.height || item.x === undefined || item.y === undefined) throw new Error('Missing illustration bounds.');
  // Keep the actual shape frame unchanged, even after several portrait/landscape swaps.
  const ratio = item.width * image.height / (item.height * image.width);
  const pad = -Math.round(50000 * (Math.max(ratio, 1 / ratio) - 1));
  if (!Number.isSafeInteger(pad) || pad < -2147483647) throw new Error('Image proportions are outside the supported range.');
  pkg.edit(ref.part);
  props.setAttribute('descr', alt.trim());
  remove(previous);
  if (pad) fill.insertBefore(create(xml, 'a:srcRect', ratio > 1 ? { l: pad, r: pad } : { t: pad, b: pad }), stretch);
  pkg.put(part, image.png);
  const bytes = pkg.toBytes();
  const saved = openPresentation(bytes, true);
  const source = openPresentation(original);
  for (const name of source.parts) {
    if (name !== part && name !== ref.part && !Buffer.from(source.bytes(name)!).equals(saved.bytes(name)!)) {
      throw new Error('Unexpected changes outside the selected illustration.');
    }
  }
  if (!image.png.equals(saved.bytes(part)!)) throw new Error('Replaced image did not round-trip.');
  return { bytes, report: assertReady(saved, readSlideMetrics(source)?.targets.length ?? 0) };
}
