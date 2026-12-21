import type { SlidesEditResult } from './slidesAgentOperations';
import { slideRefs, SlidesEditError } from './slidesDeck';
import { buildSlideView } from './slidesModel';
import type { SlidesPackage } from './slidesPackage';
import { renderSlide, SlideElement, type SlideRenderOptions } from './slidesRender';

function outside(rect: DOMRect, bounds: DOMRect) {
  return rect.width > 0 && rect.height > 0 && (rect.left < bounds.left - 4 || rect.right > bounds.right + 4
    || rect.top < bounds.top - 4 || rect.bottom > bounds.bottom + 4);
}

/** Measure final DOM boxes in the same renderer as the slideshow. CSS only, no canvas text estimates. */
export function measureSlideObjects(root: HTMLElement, targets?: Set<string>) {
  const missing = new Set(targets);
  const slideBox = root.getBoundingClientRect();
  const overflow = new Set<string>(), placeholders = new Set<string>();
  for (const shape of root.querySelectorAll<HTMLElement>('.' + SlideElement.Shape)) {
    const id = shape.dataset.shapeId!;
    if (targets && (!targets.has(id) || !shape.dataset.own)) continue;
    const box = shape.getBoundingClientRect();
    if (targets) {
      if (!box.width || !box.height || outside(box, slideBox)) overflow.add(id);
      if (!shape.style.transform && !shape.classList.contains('lobster-slide-group')) missing.delete(id);
    }
    if (shape.querySelector('.lobster-slide-graphic, img:not([src])')
      || (!targets && [...shape.querySelectorAll('img')].some(img => !img.naturalWidth))) placeholders.add(id);
    if (shape.style.transform || shape.classList.contains('lobster-slide-group')) continue;
    for (const text of shape.querySelectorAll('.' + SlideElement.Text)) {
      // Drawing tools often attach an empty text body to a divider. The editing
      // placeholder <br> has a line box, but there is no glyph that could be clipped.
      if (!text.textContent?.trim() && !text.querySelector('[data-bullet]')) continue;
      const cell = text.closest('td');
      const range = document.createRange();
      range.selectNodeContents(text);
      if ([...range.getClientRects()].some(rect => outside(rect, box) || (cell && outside(rect, cell.getBoundingClientRect())))) overflow.add(id);
    }
    for (const component of shape.querySelectorAll('table, .lobster-slide-chart svg text')) {
      if (outside(component.getBoundingClientRect(), box)) overflow.add(id);
    }
  }
  return { overflow: [...overflow], placeholders: [...placeholders, ...missing] };
}

export class LinkedLayoutError extends SlidesEditError {
  constructor(readonly slide: number) {
    super('Cannot fit or verify the linked content on slide ' + slide + '. Adjust the layout and try again. Nothing changed.');
  }
}

/** Inside the transaction, so a failed measurement rolls back text, charts, and their workbooks together. */
export function checkLinkedLayout(pkg: SlidesPackage, changed: SlidesEditResult['changed'], options: SlideRenderOptions) {
  const pages = new Map<number, Set<string>>();
  for (const { slide, shape } of changed) {
    if (!shape) continue; // Speaker notes do not occupy slide space.
    const set = pages.get(slide) ?? new Set<string>();
    set.add(shape);
    pages.set(slide, set);
  }
  const refs = slideRefs(pkg);
  for (const [slide, targets] of pages) {
    const view = buildSlideView(pkg, refs[slide - 1].part);
    const root = renderSlide(view, options);
    Object.assign(root.style, { position: 'fixed', left: '0', top: '0', visibility: 'hidden', pointerEvents: 'none' });
    root.setAttribute('aria-hidden', 'true');
    document.body.appendChild(root);
    try {
      const { overflow, placeholders } = measureSlideObjects(root, targets);
      if (overflow.length || placeholders.length) throw new LinkedLayoutError(slide);
    } finally { root.remove(); }
  }
}
