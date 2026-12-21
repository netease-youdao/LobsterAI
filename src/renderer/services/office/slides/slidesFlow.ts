import { SlidesEditError } from './slidesDeck';
import { nvProps, shapeHandles, storedShapeId } from './slidesShapeIdentity';
import { create, descendants, el, elements, named, num } from './slidesXml';

const prefix = 'flow-link-';
const FLOW = 'urn:lobsterai:presentation:flow:1';
const Side = { Top: 0, Left: 1, Bottom: 2, Right: 3 } as const;
const fail = (): never => { throw new SlidesEditError('Check the flow endpoints.'); };

function point(node: Element, side: number) {
  const xfrm = el(node, 'p:spPr', 'a:xfrm');
  const off = el(xfrm, 'a:off'), ext = el(xfrm, 'a:ext');
  if (!off || !ext || num(xfrm, 'rot') || !Number.isInteger(side) || side < 0 || side > 3) return fail();
  const x = num(off, 'x')!, y = num(off, 'y')!, w = num(ext, 'cx')!, h = num(ext, 'cy')!;
  if (![x, y, w, h].every(Number.isFinite)) return fail();
  return {
    x: x + (side === Side.Left ? 0 : side === Side.Right ? w : Math.round(w / 2)),
    y: y + (side === Side.Top ? 0 : side === Side.Bottom ? h : Math.round(h / 2)),
  };
}

function position(link: Element, start: Element, end: Element) {
  const links = el(link, 'p:nvCxnSpPr', 'p:cNvCxnSpPr');
  const a = point(start, num(el(links, 'a:stCxn'), 'idx')!), b = point(end, num(el(links, 'a:endCxn'), 'idx')!);
  const xfrm = el(link, 'p:spPr', 'a:xfrm') ?? fail();
  const off = el(xfrm, 'a:off') ?? fail(), ext = el(xfrm, 'a:ext') ?? fail();
  for (const key of ['x', 'y'] as const) {
    const flag = key === 'x' ? 'flipH' : 'flipV';
    if (a[key] > b[key]) xfrm.setAttribute(flag, '1');
    else xfrm.removeAttribute(flag);
    off.setAttribute(key, String(Math.min(a[key], b[key])));
    ext.setAttribute('c' + key, String(Math.abs(a[key] - b[key])));
  }
}

function managedLink(link: Element) {
  const meta = el(link, 'p:nvCxnSpPr', 'p:cNvPr');
  return meta?.getAttribute('name')?.startsWith(prefix)
    && el(link, 'p:spPr', 'a:prstGeom')?.getAttribute('prst') === 'straightConnector1'
    && elements(el(meta, 'a:extLst'), 'a:ext').some(item => item.getAttribute('uri') === FLOW);
}

/** External exports may retain only a line's name and appearance. Never guess a new endpoint from those. */
export function hasDetachedFlow(nodes: ReadonlyMap<string, Element>) {
  for (const node of nodes.values()) {
    const name = named(nvProps(node), 'cNvPr')?.getAttribute('name');
    if (!name?.startsWith(prefix) || !/^\d+-\d+$/.test(name.slice(prefix.length))) continue;
    if (!managedLink(node) || node.parentNode?.nodeName.split(':').pop() !== 'spTree') return true;
    const props = el(node, 'p:nvCxnSpPr', 'p:cNvCxnSpPr');
    for (const tag of ['a:stCxn', 'a:endCxn']) {
      const endpoint = el(props, tag);
      const shape = nodes.get(endpoint?.getAttribute('id') ?? '');
      if (!shape || shape.localName !== 'sp' || shape.parentNode !== node.parentNode) return true;
      try { point(shape, num(endpoint, 'idx')!); } catch { return true; }
    }
  }
  return false;
}

/** Only reroute simple connections created here. Leave arbitrary imported connectors and custom paths alone. */
export function moveFlowEndpoints(node: Element) {
  if (node.localName !== 'sp' || node.parentNode?.nodeName.split(':').pop() !== 'spTree') return;
  const tree = node.parentNode as Element;
  const links = elements(tree, 'p:cxnSp').filter(managedLink);
  if (!links.length) return;
  const handles = new Map([...shapeHandles(tree)].map(([element, id]) => [id, element]));
  if (handles.get(storedShapeId(node)) !== node) return;
  for (const link of links) {
    const props = el(link, 'p:nvCxnSpPr', 'p:cNvCxnSpPr');
    const start = handles.get(el(props, 'a:stCxn')?.getAttribute('id') ?? '');
    const end = handles.get(el(props, 'a:endCxn')?.getAttribute('id') ?? '');
    if (start && end && (node === start || node === end)) position(link, start, end);
  }
}

export function connectFlow(tree: Element, start: Element, end: Element, color: string, dashed = false) {
  const doc = tree.ownerDocument!;
  const a = point(start, Side.Top), b = point(end, Side.Top);
  const vertical = Math.abs(a.y - b.y) > Math.abs(a.x - b.x);
  const from = vertical ? a.y < b.y ? Side.Bottom : Side.Top : a.x < b.x ? Side.Right : Side.Left;
  const to = (from + 2) % 4;
  const id = 1 + Math.max(1, ...descendants(tree, 'p:cNvPr').map(n => num(n, 'id') ?? 0));
  const link = create(doc, 'p:cxnSp');
  const meta = create(doc, 'p:nvCxnSpPr');
  const propsId = create(doc, 'p:cNvPr', { id, name: prefix + storedShapeId(start) + '-' + storedShapeId(end) });
  const marker = create(doc, 'a:ext', { uri: FLOW });
  marker.appendChild(doc.createElementNS(FLOW, 'flow:connection'));
  const extensions = create(doc, 'a:extLst');
  extensions.appendChild(marker);
  propsId.appendChild(extensions);
  meta.appendChild(propsId);
  const refs = create(doc, 'p:cNvCxnSpPr');
  refs.appendChild(create(doc, 'a:stCxn', { id: storedShapeId(start), idx: from }));
  refs.appendChild(create(doc, 'a:endCxn', { id: storedShapeId(end), idx: to }));
  meta.appendChild(refs);
  meta.appendChild(create(doc, 'p:nvPr'));
  link.appendChild(meta);
  const props = create(doc, 'p:spPr'), transform = create(doc, 'a:xfrm');
  transform.appendChild(create(doc, 'a:off'));
  transform.appendChild(create(doc, 'a:ext'));
  props.appendChild(transform);
  const geom = create(doc, 'a:prstGeom', { prst: 'straightConnector1' });
  geom.appendChild(create(doc, 'a:avLst'));
  props.appendChild(geom);
  const line = create(doc, 'a:ln', { w: 25400 }), fill = create(doc, 'a:solidFill');
  fill.appendChild(create(doc, 'a:srgbClr', { val: color }));
  line.appendChild(fill);
  if (dashed) line.appendChild(create(doc, 'a:prstDash', { val: 'dash' }));
  line.appendChild(create(doc, 'a:tailEnd', { type: 'triangle' }));
  props.appendChild(line);
  link.appendChild(props);
  position(link, start, end);
  tree.appendChild(link);
}
