import { isDeepStrictEqual } from 'node:util';

import { readSlides } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { notesOf, slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { readSlideMetrics } from '../../src/renderer/services/office/slides/slidesMetricBindings';
import { relativeTarget, RelType, type SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { create, descendants, NS } from '../../src/renderer/services/office/slides/slidesXml';
import { nodeXml, openPresentation } from './nativePackage';
import type { PreparedTemplate } from './template';
import { digest, inspectTemplate, requireTemplateCanvas } from './templateInventory';
import { layerImporter, relsOf } from './templateLayers';
import { stripTemplateProperties } from './templatePrivacy';
import { assertReady } from './verify';

export interface ApprovedCover { bytes: Uint8Array; sha256: string }

/** Keep the approved slide XML byte for byte. Only its relationship destinations are relocated. */
async function applyCover(pkg: SlidesPackage, cover: ApprovedCover) {
  if (digest(cover.bytes) !== cover.sha256) throw new Error('Cover changed after approval.');
  const source = inspectTemplate(cover.bytes);
  requireTemplateCanvas(source);
  const targetSize = readSlides(pkg);
  if (source.inventory.width !== targetSize.slideWidth || source.inventory.height !== targetSize.slideHeight) {
    throw new Error('The approved cover and slides must have the same physical size.');
  }
  const { pkg: donor, refs } = source;
  const reject = (): never => { throw new Error('Choose an approved, self-contained single cover without interactive objects or linked data.'); };
  if (refs.length !== 1 || refs[0].hidden || readSlideMetrics(donor)) return reject();
  const original = refs[0].part, first = slideRefs(pkg)[0];
  if (readSlideMetrics(pkg)?.targets.some(t => t.slideId === first.id)
    || pkg.relationships(first.part).some(r => r.type !== RelType.NotesSlide && r.type !== RelType.SlideLayout)) return reject();
  const xml = donor.xml(original);
  if (['p:timing', 'p:controls', 'p:graphicFrame', 'p:oleObj', 'a:hlinkClick', 'a:hlinkHover', 'mc:AlternateContent']
    .some(tag => descendants(xml, tag).length)) return reject();
  const target = first.part;
  const notes = notesOf(pkg, target);
  const layout = await layerImporter(pkg, source, new Set(), true).connect(original);
  const rels = nodeXml.parse('<Relationships xmlns="' + NS.rel + '"/>');
  let hasLayout = false, hasNotes = false;
  for (const r of donor.relationships(original)) {
    if (r.external) return reject();
    let part: string;
    if (r.type === RelType.SlideLayout && !hasLayout) {
      hasLayout = true;
      part = layout;
    } else if (r.type === RelType.Image) {
      const type = donor.contentType(r.target);
      if (type !== 'image/jpeg' && type !== 'image/png') return reject();
      const data = donor.bytes(r.target) ?? reject();
      part = pkg.freePart('ppt/media/cover', type === 'image/png' ? '.png' : '.jpg');
      pkg.put(part, data, type);
    } else if (r.type === RelType.NotesSlide && !hasNotes && notes) {
      hasNotes = true;
      if (donor.relationships(r.target).some(link => link.external || (link.type !== RelType.Slide && link.type !== RelType.NotesMaster))) return reject();
      part = notes;
      pkg.put(part, donor.bytes(r.target) ?? reject());
    } else return reject();
    rels.documentElement.appendChild(create(rels, 'rel:Relationship', { Id: r.id, Target: relativeTarget(target, part), Type: r.type }));
  }
  if (!hasLayout) return reject();
  if (!hasNotes && notes) pkg.delete(notes);
  const data = donor.bytes(original) ?? reject();
  pkg.put(target, data);
  pkg.put(relsOf(target), nodeXml.serialize(rels));
  const before = readSlides(donor).slides[0], after = readSlides(pkg).slides[0];
  if (!isDeepStrictEqual(before.shapes, after.shapes) || before.notes !== after.notes) return reject();
  return { sha256: cover.sha256, slideSha256: digest(data) };
}

export async function applyBrand(bytes: Uint8Array, template?: PreparedTemplate, cover?: ApprovedCover) {
  const pkg = openPresentation(bytes, true);
  const before = readSlides(pkg);
  let templateAudit;
  let verifyLabels: ((saved: typeof pkg) => number) | undefined;
  if (template) {
    const { source, keep, selected } = template;
    if (source.inventory.width !== before.slideWidth || source.inventory.height !== before.slideHeight) {
      throw new Error('Generated page size differs from the reviewed template.');
    }
    if (!selected.size) throw new Error('The selected layouts were not used.');
    const importer = layerImporter(pkg, source, keep);
    for (const [page, from] of selected) {
      if (cover && page === 1) throw new Error('The approved cover must not be mapped to a second template.');
      await importer.applyPage(page, from, template.painted.get(page));
    }
    for (const token of keep) if (!importer.used.has(token)) throw new Error('A protected object was not retained: ' + token);
    verifyLabels = importer.checkLabels;
    templateAudit = { verifiedLabels: 0, sha256: source.inventory.sha256, pages: [...selected].map(([slide, from]) => ({ slide, from })),
      retained: [...keep], copiedImages: importer.media.size, excluded: source.inventory.audit };
  }
  const approved = cover && await applyCover(pkg, cover);
  if (template) stripTemplateProperties(pkg);
  const result = pkg.toBytes();
  const saved = openPresentation(result, true);
  if (approved && digest(saved.bytes(slideRefs(saved)[0].part)!) !== approved.slideSha256) throw new Error('Cover was altered.');
  if (templateAudit && verifyLabels) templateAudit.verifiedLabels = verifyLabels(saved);
  const after = readSlides(saved);
  for (const page of before.slides) {
    if (approved && page.slide === 1) continue;
    const updated = after.slides[page.slide - 1];
    const ids = new Set(page.shapes.map(s => s.id));
    if (page.notes !== updated.notes || !isDeepStrictEqual(page.shapes, updated.shapes.filter(s => ids.has(s.id)))) {
      throw new Error('Template changed a generated object unexpectedly.');
    }
  }
  const report = assertReady(saved, readSlideMetrics(pkg)?.targets.length ?? 0);
  return { bytes: result, report, brand: { template: templateAudit, cover: approved } };
}
