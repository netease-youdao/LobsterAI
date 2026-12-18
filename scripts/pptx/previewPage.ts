import { slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { measureSlideObjects } from '../../src/renderer/services/office/slides/slidesMeasurement';
import { buildSlideView } from '../../src/renderer/services/office/slides/slidesModel';
import { SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { renderSlide, SlideElement } from '../../src/renderer/services/office/slides/slidesRender';
import { browserXmlCodec } from '../../src/renderer/services/office/slides/slidesXml';
import { SLIDES_PACKAGE_LIMITS } from '../../src/shared/office/slides/slidesFile';

export interface PageMeasurement {
  slide: number;
  overflow: string[];
  textBounds?: { id: string; outsidePt: { top?: number; bottom?: number; left?: number; right?: number } }[];
  placeholders: string[];
  images: number;
  charts: number;
  tables: number;
}

// Explain an existing failure in slide points. A top-aligned line can extend
// above its frame even when there is ample space below it. Do not relax the check.
function overflowingText(root: HTMLElement, ids: string[], scale: number): PageMeasurement['textBounds'] {
  if (!ids.length) return;
  const failed = new Set(ids);
  const points = (px: number) => px > 0 ? Math.ceil(px * 72 / (96 * scale)) : undefined;
  const bounds = [];
  for (const shape of root.querySelectorAll<HTMLElement>('.' + SlideElement.Shape)) {
    const id = shape.dataset.shapeId;
    if (!id || !failed.has(id) || !shape.dataset.own) continue;
    const text = shape.querySelector(':scope > .' + SlideElement.Text);
    if (!text?.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    const line = range.getBoundingClientRect(), box = shape.getBoundingClientRect();
    bounds.push({ id, outsidePt: { top: points(box.top - line.top), bottom: points(line.bottom - box.bottom),
      left: points(box.left - line.left), right: points(line.right - box.right) } });
  }
  return bounds;
}

declare global {
  interface Window {
    loadPresentation: (data: string) => number;
    verifyLocalFont: (name: string) => Promise<boolean>;
    showPage: (index: number, alternate?: boolean) => Promise<PageMeasurement>;
  }
}
let pkg: SlidesPackage;
const urls = new Map<string, string>();
const image = (part: string) => {
  if (!/\.(?:jpe?g|png|gif|webp)$/i.test(part)) return;
  if (urls.has(part)) return urls.get(part);
  const bytes = pkg.bytes(part);
  if (!bytes) return;
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/' + part.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg') }));
  urls.set(part, url);
  return url;
};

window.loadPresentation = data => {
  pkg = SlidesPackage.open(Uint8Array.from(atob(data), c => c.charCodeAt(0)), browserXmlCodec, SLIDES_PACKAGE_LIMITS.maxExpandedBytes);
  return slideRefs(pkg).length;
};

window.verifyLocalFont = async name => {
  try {
    const font = new FontFace('AlternateProof', 'local("' + name + '")');
    await font.load();
    document.fonts.add(font);
    return true;
  } catch { return false; }
};

window.showPage = async (index, alternate = false) => {
  const view = buildSlideView(pkg, slideRefs(pkg)[index].part);
  const root = renderSlide(view, {
    editing: false, image, labels: { titlePrompt: '', subtitlePrompt: '', textPrompt: '', chart: 'Chart', object: 'Object',
      picture: 'Picture', diagram: 'Diagram', series: 'Series {n}' },
  });
  const scale = Math.min(1280 / parseFloat(root.style.width), 720 / parseFloat(root.style.height));
  Object.assign(root.style, { transform: 'scale(' + scale + ')', transformOrigin: 'top left' });
  if (alternate) for (const item of root.querySelectorAll<HTMLElement>('span, p, td, text, tspan')) {
    item.style.setProperty('font-family', '"AlternateProof", sans-serif', 'important');
  }
  document.body.replaceChildren(root);
  await Promise.all([document.fonts.ready, ...[...document.images].map(img => img.decode().catch(() => undefined))]);
  const measured = measureSlideObjects(root);
  return { slide: index + 1, ...measured, textBounds: overflowingText(root, measured.overflow, scale),
    charts: root.querySelectorAll('.lobster-slide-chart svg').length, tables: root.querySelectorAll('table').length, images: document.images.length };
};
