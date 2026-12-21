import { elements, named } from './slidesXml';

const SHAPE_NAMES = new Set(['sp', 'pic', 'graphicFrame', 'grpSp', 'cxnSp']);

export const nvProps = (shape: Element): Element | undefined => elements(shape).find(child => child.localName.startsWith('nv'));
export const storedShapeId = (shape: Element): string => named(nvProps(shape), 'cNvPr')?.getAttribute('id') ?? '';

/** Use the same branch as the preview. A choice and its fallback are not two separate objects. */
export function displayedShape(raw: Element): Element | undefined {
  return raw.localName === 'AlternateContent' ? elements(named(raw, 'Fallback') ?? named(raw, 'Choice'))[0] : raw;
}

export function shapesIn(tree: Element, group?: Element): { shape: Element; group?: Element }[] {
  const out: { shape: Element; group?: Element }[] = [];
  for (const raw of elements(tree)) {
    const shape = displayedShape(raw);
    if (!shape || !SHAPE_NAMES.has(shape.localName)) continue;
    out.push({ shape, group });
    if (shape.localName === 'grpSp') out.push(...shapesIn(shape, shape));
  }
  return out;
}

/**
 * A few writers reuse an id for a table and a text box. Only the editing handle
 * is qualified, never the OOXML id used by animations or connector endpoints.
 * Count all members, even those the preview cannot draw. Recompute per snapshot.
 */
export function shapeHandles(tree: Element): Map<Element, string> {
  const handles = new Map<Element, string>();
  const buckets = new Map<string, Element[]>();
  for (const { shape } of shapesIn(tree)) {
    const id = storedShapeId(shape);
    const bucket = buckets.get(id) ?? [];
    bucket.push(shape);
    buckets.set(id, bucket);
  }
  for (const [id, shapes] of buckets) {
    shapes.forEach((shape, index) => {
      handles.set(shape, shapes.length > 1 ? `${id}@${index + 1}` : id);
    });
  }
  return handles;
}
