import { mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { readSlides, slidesContent, type SlidesSummary } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { readSlideMetrics } from '../../src/renderer/services/office/slides/slidesMetricBindings';
import type { SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { blocksSlideDelivery, reviewSlides } from '../../src/renderer/services/office/slides/slidesReview';
import { descendants, el } from '../../src/renderer/services/office/slides/slidesXml';
import { SlidesShapeKind } from '../../src/shared/office/slides/slidesAgent';
import { sentenceCount } from '../../src/shared/pptCreation/decision';
import { finalizeNewPresentation, openPresentation } from './nativePackage';
import { asksForPair } from './rehearsal';
import { stripTemplateProperties, templatePrivacy } from './templatePrivacy';
import { visualReminders } from './visualReview';

export interface DeliveryRequest {
  visual?: boolean;
  expect?: string[];
  pages?: string;
  notes?: string;
  talk?: boolean;
  readPage?: string;
  content?: boolean;
}

export async function workDirectory(parent: string) {
  // Each attempt owns a new leaf. No shell cleanup, shared names or reusable destination.
  const folder = await mkdtemp(join(resolve(parent), '.ppt-work-'));
  return {
    folder, plan: join(folder, 'plan.json'), draft: join(folder, 'draft.pptx'), preview: join(folder, 'pages'),
    guidance: 'Write the plan here, then run draft PLAN FOLDER. For a custom new unbound deck use draft NEW.pptx FOLDER --fresh. Each run makes a fresh candidate with previews and a full readback. '
      + 'Check the pages before publishing once with deliver CANDIDATE NEW_FILE --sha256 DIGEST. '
      + 'Use check FILE --content for read-only verification. No extraction or cleanup. Keep every prior version.',
  };
}

const localPath = /^(?:file:|[a-z]:[\\/]|\/|\\\\|\.{1,2}[\\/]|~[\\/])/i;
function picturePaths(pkg: SlidesPackage, sanitize: boolean) {
  const counts: number[] = [];
  for (const { part, index } of slideRefs(pkg)) {
    const page = pkg.xml(part);
    for (const pic of descendants(page, 'p:pic')) {
      const meta = el(pic, 'p:nvPicPr', 'p:cNvPr');
      for (const key of ['descr', 'title']) {
        if (meta && localPath.test(meta.getAttribute(key)?.trim() ?? '')) {
          counts.push(index + 1);
          if (sanitize) {
            pkg.edit(part);
            meta.removeAttribute(key);
          }
        }
      }
    }
  }
  return counts;
}

/** Opt-in only for a freshly generated, unbound draft. Existing templates and
 * linked presentations are verified as-is. The source bytes are never written. */
export function finalizeCandidate(bytes: Uint8Array, fresh = false) {
  if (!fresh) return { bytes, removedPathCount: 0 };
  const original = openPresentation(bytes, true);
  if (readSlideMetrics(original)) throw new Error('Use deliver without --fresh for a linked deck.');
  const prepared = finalizeNewPresentation(bytes);
  const removedPathCount = picturePaths(prepared, true).length;
  return { bytes: prepared.toBytes(), removedPathCount };
}

/** Opt-in fallback for a separately authored, fully refilled template copy. */
export function cleanTemplateCopy(bytes: Uint8Array) {
  const pkg = openPresentation(bytes, true);
  const removedProperties = stripTemplateProperties(pkg);
  const removedPaths = picturePaths(pkg, true).length;
  const result = pkg.toBytes();
  const privacy = templatePrivacy(openPresentation(result, true));
  if (Object.values(privacy).some(Boolean)) throw new Error('Residual template information in saved candidate.');
  return { bytes: result, brand: { removedProperties, removedPaths, privacy } };
}

function limit(raw: string | undefined, label: string) {
  if (raw === undefined) return;
  if (!/^[1-9]\d{0,2}$/.test(raw) || Number(raw) > 100) throw new Error('Use a positive integer up to 100 for ' + label);
  return Number(raw);
}

function countLinks(doc: Document) {
  const ids = new Set(descendants(doc, 'p:sp').map(shape => el(shape, 'p:nvSpPr', 'p:cNvPr')?.getAttribute('id')));
  return descendants(doc, 'p:cxnSp').filter(line => {
    const props = el(line, 'p:nvCxnSpPr', 'p:cNvCxnSpPr');
    const a = el(props, 'a:stCxn')?.getAttribute('id'), b = el(props, 'a:endCxn')?.getAttribute('id');
    const style = el(line, 'p:spPr', 'a:ln');
    const arrow = [el(style, 'a:tailEnd'), el(style, 'a:headEnd')].some(t => /^(?:arrow|triangle|stealth)$/.test(t?.getAttribute('type') ?? ''));
    return arrow && a && b && a !== b && ids.has(a) && ids.has(b);
  }).length;
}

/** Collect only the text and data needed for a final review, without writing an extracted package. */
function contentProof(summary: SlidesSummary) {
  const slides = [];
  let remaining = 64 * 1024;
  for (const { slide, notes, shapes } of summary.slides) {
    const content = {
      slide, text: shapes.flatMap(s => s.text ? [s.text] : []), notes,
      tables: shapes.flatMap(s => s.table ? [s.table] : []),
      charts: shapes.flatMap(s => s.chart ? [s.chart.map(series => ({
        name: series.name, points: series.points.map(({ category, value }) => [category, value]),
      }))] : []),
    };
    remaining -= Buffer.byteLength(JSON.stringify(content)) + 1;
    if (remaining < 1) return { omitted: 'Content exceeds 64 KiB. Use check FILE --read-page N for individual pages.' };
    slides.push(content);
  }
  return { slides };
}

function readbackOf(pkg: SlidesPackage, refs: ReturnType<typeof slideRefs>, summary: SlidesSummary, request: DeliveryRequest) {
  if (request.content && request.readPage !== undefined) throw new Error('Select either --content or --read-page N.');
  const index = limit(request.readPage, '--read-page');
  if (index && index > summary.slideCount) throw new Error('Requested --read-page is outside the presentation.');
  // A page request must not disclose other pages. The general inventory contains no page text.
  const page = index && slidesContent({ ...summary, slides: [summary.slides[index - 1]] }).slides[0];
  if (page && Buffer.byteLength(JSON.stringify(page)) > 64 * 1024) throw new Error('Page content exceeds 64 KiB. Inspect it in the editor.');
  return {
    widthPt: summary.slideWidth, heightPt: summary.slideHeight, privacy: templatePrivacy(pkg),
    embeddedXlsx: pkg.parts.filter(part => /^ppt\/embeddings\/[^/]+\.xlsx$/i.test(part)).length,
    pages: summary.slides.map(({ slide, notes, shapes }, i) => ({
      slide, notes: sentenceCount(notes ?? ''),
      chart: shapes.filter(shape => shape.kind === SlidesShapeKind.Chart && shape.chart?.length).length,
      table: shapes.filter(shape => shape.kind === SlidesShapeKind.Table && shape.table?.length).length,
      picture: shapes.filter(shape => shape.kind === SlidesShapeKind.Picture).length,
      flow: countLinks(pkg.xml(refs[i].part)),
    })),
    ...(page ? { page } : {}),
    ...(request.content ? { content: contentProof(summary) } : {}),
  };
}

function checkExpectations(summary: SlidesSummary, request: DeliveryRequest, readback: ReturnType<typeof readbackOf>) {
  const missing: string[] = [];
  const count = limit(request.pages, '--pages');
  const maximum = limit(request.notes, '--notes');
  if (count && count !== summary.slideCount) missing.push('pages:expected=' + count + ',actual=' + summary.slideCount);
  for (const requirement of request.expect ?? []) {
    const match = /^([1-9]\d{0,2}):(chart|table|picture|flow)(?::([1-9]\d{0,2}))?$/.exec(requirement);
    if (!match) throw new Error('Expected --expect PAGE:chart|table|picture|flow[:COUNT]');
    const kind = match[2] as Exclude<keyof typeof readback.pages[number], 'slide' | 'notes'>;
    const found = readback.pages[Number(match[1]) - 1]?.[kind] ?? 0;
    if (found < Number(match[3] ?? 1)) missing.push(requirement);
  }
  const reminders: string[] = [];
  const picturePages: number[] = [];
  for (const { slide, shapes, notes } of summary.slides) {
    const { notes: sentences, picture } = readback.pages[slide - 1];
    if (maximum && (!sentences || sentences > maximum)) missing.push(slide + ':notes=' + sentences + ' (expected 1–' + maximum + ')');
    if (picture) picturePages.push(slide);
    if (picture < 2 && asksForPair(notes ?? '')) {
      reminders.push(slide + ':notes call for side-by-side pictures. Verify the objects in view or use alongside.');
    }
    const copy = [...shapes.flatMap(s => [s.text, ...s.table?.flat() ?? []]), notes].filter(Boolean).join('\n');
    if (/(?:任何|任意|一旦|无论|只要|只有|必然|一定会|guaranteed|always|any increase|the only).{0,30}(?:就|都|才|影响|决定|超支|达标|完成目标|budget|target)/i.test(copy)) {
      reminders.push(slide + ':verify absolute claim against a counterexample and the stated baseline');
    }
    if (request.talk) {
      const chars = shapes.reduce((sum, s) => sum + (s.text?.replace(/\s/g, '').length ?? 0), 0);
      if (chars > 190) reminders.push(slide + ':dense (' + chars + ' characters outside tables; move detail to notes)');
    }
  }
  if (request.talk && summary.slideCount >= 5 && picturePages.length >= 2 && picturePages.at(-1)! <= 2) {
    reminders.push('Pictures end on slide 2. Consider spacing them across the story.');
  }
  if (request.visual) reminders.push(...visualReminders(summary));
  return { missing, reminders };
}

/** Shared, read-only examination of the final package. A successful write alone is not a pass. */
export function inspectDelivery(pkg: SlidesPackage, request: DeliveryRequest = {}) {
  const refs = slideRefs(pkg);
  if (refs.length > 100) throw new Error('Delivery review supports up to 100 pages.');
  const summary = readSlides(pkg);
  const report = reviewSlides(pkg, undefined, summary);
  const readback = readbackOf(pkg, refs, summary, request);
  const { missing, reminders } = checkExpectations(summary, request, readback);
  for (const slide of new Set(picturePaths(pkg, false))) reminders.push(slide + ':picture description includes a local path');
  return { report, missing, reminders, readback, blocked: !!missing.length || blocksSlideDelivery(report) };
}

export function requireDelivery(bytes: Uint8Array, request: DeliveryRequest = {}) {
  const result = inspectDelivery(openPresentation(bytes, true), request);
  if (result.blocked) {
    const { missing, report } = result;
    throw new Error('Not published. Check the draft: ' + JSON.stringify({ missing, checks: report.checks, issues: report.issues.slice(0, 6) }));
  }
  return result;
}
