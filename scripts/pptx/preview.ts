import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Browser } from 'playwright-core';

import { readSlides, type SlidesSummary } from '../../src/renderer/services/office/slides/slidesAgentOperations';
import { ReviewStatus } from '../../src/renderer/services/office/slides/slidesReview';
import { SlidesShapeKind } from '../../src/shared/office/slides/slidesAgent';
import { pageFingerprint, type PresentationJob } from './jobs';
import { openPresentation } from './nativePackage';
import type { PageMeasurement } from './previewPage';
import { overviewSheets, pageImage, readingCopies } from './reading';

/** Prioritize the cover, the main evidence and the page most likely to run out of space. */
export function prioritySlides(summary: SlidesSummary): number[] {
  const pages = summary.slides;
  const withChart = pages.find(p => p.shapes.some(s => s.chart?.length));
  const withImage = pages.find(p => p.slide > 1 && p.shapes.some(s => s.kind === SlidesShapeKind.Picture));
  const withFocus = pages.find(p => p.shapes.some(s => s.name === 'focus'));
  let dense = 1, max = -1;
  for (const page of pages) {
    let weight = 0;
    for (const shape of page.shapes) {
      weight += (shape.text?.length ?? 0) + (shape.chart?.reduce((n, s) => n + s.points.length * 8, 0) ?? 0);
      for (const row of shape.table ?? []) for (const cell of row) weight += cell.length + 8;
    }
    if (weight > max) { max = weight; dense = page.slide; }
  }
  const evidence = withChart ?? withImage ?? withFocus ?? pages[1];
  return [...new Set([1, evidence?.slide ?? 1, dense, ...(withImage ? [withImage.slide] : [])])];
}

export interface PreviewOptions { alternate?: string; pdf?: boolean; job?: PresentationJob; language?: string; overview?: boolean }

// Give the author enough information to fix all affected boxes in a single revision.
// Restrict excerpts to drafts with a full readback. Page-scoped checks never return them.
export function previewFailures(bytes: Uint8Array, pages: PageMeasurement[], fullDraft: boolean) {
  const summary = fullDraft ? readSlides(openPresentation(bytes)) : undefined;
  return pages.filter(p => p.overflow.length || p.placeholders.length).map(page => {
    const shapes = summary?.slides[page.slide - 1]?.shapes;
    if (!shapes) return page;
    const bounds = new Map(page.textBounds?.map(item => [item.id, item.outsidePt]));
    const boxes = shapes.filter(s => page.overflow.includes(s.id)).map(s => ({
      id: s.id, text: s.text?.slice(0, 28), widthPt: s.width, heightPt: s.height,
      outsidePt: bounds.get(s.id),
    }));
    return { slide: page.slide, overflow: page.overflow, placeholders: page.placeholders, boxes };
  });
}

export async function previewPresentation(bytes: Uint8Array, folder?: string, proofOnly = false, options: PreviewOptions = {}) {
  const start = performance.now();
  if (options.alternate !== undefined && !/^[\p{L}\d ._-]{1,72}$/u.test(options.alternate)) throw new Error('Expected a local font family name.');
  if (options.pdf && (!folder || proofOnly)) throw new Error('Static PDF requires a full preview folder.');
  const pkg = openPresentation(bytes);
  const summary = readSlides(pkg);
  if (summary.slideCount > 100) throw new Error('Preview is limited to 100 slides.');
  let browser: Browser;
  try {
    const launch: () => Promise<Browser> = require(join(__dirname, '..', 'scripts', 'launchHeadlessBrowser.js'));
    browser = await launch();
  } catch {
    return { status: ReviewStatus.Unchecked, reason: 'Headless browser unavailable. Visual inspection still required.' };
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, offline: true, serviceWorkers: 'block' });
    await page.route('**/*', route => route.abort());
    const css = await readFile(join(__dirname, 'slides.css'), 'utf8');
    await page.setContent('<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" '
      + 'content="default-src \'none\'; img-src blob: data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'">'
      + '<style>body{margin:0} *{box-sizing:border-box}' + css + '</style><body></body>');
    await page.addScriptTag({ path: join(__dirname, 'preview.js') });
    const count = await page.evaluate(data => window.loadPresentation(data), Buffer.from(bytes).toString('base64'));
    if (count !== summary.slideCount) throw new Error('Preview is missing slides.');
    if (folder) await mkdir(folder, { recursive: false, mode: 0o700 });
    const pages: PageMeasurement[] = [], alternate: PageMeasurement[] = [];
    const available = options.alternate ? await page.evaluate(font => window.verifyLocalFont(font), options.alternate) : false;
    const renderId = options.job && createHash('sha256').update(css).update(browser.version()).update(await readFile(join(__dirname, 'preview.js'))).digest('hex');
    const reused: number[] = [];
    let firstPageMs = 0;
    const priority = prioritySlides(summary);
    const order = proofOnly ? priority : [...new Set([...priority, ...summary.slides.map(s => s.slide)])];
    for (const number of order) {
      const i = number - 1;
      const result = await page.evaluate(index => window.showPage(index), i);
      const { shapes } = summary.slides[i];
      if (shapes.filter(s => s.kind === SlidesShapeKind.Chart).length !== result.charts ||
        shapes.filter(s => s.kind === SlidesShapeKind.Table).length !== result.tables ||
        shapes.filter(s => s.kind === SlidesShapeKind.Picture).length > result.images) {
        result.placeholders.push('object-count');
      }
      pages.push(result);
      if (folder) {
        const key = renderId && pageFingerprint(pkg, i, renderId);
        const cached = key ? await options.job?.readPreview(key, result) : undefined;
        const screenshot = cached ?? await page.screenshot({ type: 'png', animations: 'disabled' });
        if (cached) reused.push(number);
        else if (key && !result.overflow.length && !result.placeholders.length) await options.job?.storePreview(key, result, screenshot);
        await writeFile(join(folder, pageImage(number)), screenshot, { flag: 'wx', mode: 0o600 });
      }
      if (!firstPageMs) firstPageMs = Math.round(performance.now() - start);
      if (available) {
        alternate.push(await page.evaluate(index => window.showPage(index, true), i));
        if (folder) await writeFile(join(folder, 'alternate-' + pageImage(number)),
          await page.screenshot({ type: 'png', animations: 'disabled' }), { flag: 'wx', mode: 0o600 });
      }
    }
    const failed = [...pages, ...alternate].some(p => p.overflow.length || p.placeholders.length);
    pages.sort((a, b) => a.slide - b.slide);
    if (folder && !failed) await readingCopies(browser, folder, pages.map(p => p.slide), Boolean(options.pdf), options.language);
    const font = options.alternate ? { name: options.alternate, available, pages: alternate } : undefined;
    const overview = folder && options.overview ? await overviewSheets(browser, folder, pages.map(p => p.slide)) : undefined;
    return { status: failed ? ReviewStatus.Failed : ReviewStatus.Passed, priority, pages, font, reused, firstPageMs, overview };
  } finally {
    await browser.close();
  }
}
