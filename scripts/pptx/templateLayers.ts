import {
  layoutOf, masterOf, presentationPart, slideRefs, themeOf,
} from '../../src/renderer/services/office/slides/slidesDeck';
import { relativeTarget, RelType, type SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { shapeHandles } from '../../src/renderer/services/office/slides/slidesShapeIdentity';
import { placeholderOf, slideTree } from '../../src/renderer/services/office/slides/slidesShapes';
import { create, descendants, el, elements, ensure, NS, relationshipId, remove } from '../../src/renderer/services/office/slides/slidesXml';
import { normalizeIllustration } from './files';
import { nodeXml } from './nativePackage';
import { Layer, type TemplateInspection } from './templateInventory';

const safeShapes = new Set(['sp', 'pic', 'cxnSp']);
const unsafe = (): never => { throw new Error('Unsupported template decoration or relationship. Review a simpler static template.'); };
export const relsOf = (part: string) => part.replace(/([^/]+)$/, '_rels/$1.rels');

export function changeLayout(pkg: SlidesPackage, part: string, layout: string) {
  const old = pkg.relationships(part).filter(r => r.type === RelType.SlideLayout);
  if (old.length !== 1) return unsafe();
  const rel = elements(pkg.edit(relsOf(part)).documentElement, 'rel:Relationship').find(n => n.getAttribute('Id') === old[0].id);
  if (!rel) return unsafe();
  rel.setAttribute('Target', relativeTarget(part, layout));
}

/** Copy drawing primitives, never arbitrary XML subtrees, relationships, extensions, comments or embedded packages. */
function drawing(doc: Document, source: Element, includeText: boolean, depth = 0): Element | undefined {
  if (depth > 80) return unsafe();
  const name = source.localName;
  if (['extLst', 'timing', 'transition', 'custDataLst', 'tags', 'hlinkClick', 'hlinkHover', 'sldLayoutIdLst',
    'sldMasterIdLst', 'extraClrSchemeLst', 'objectDefaults', 'clrMapOvrExt', 'controls'].includes(name)) return;
  const prefix = source.namespaceURI === NS.a ? 'a' : source.namespaceURI === NS.p ? 'p' : undefined;
  if (!prefix || ['oleObj', 'videoFile', 'audioFile', 'contentPart', 'graphicFrame', 'sound', 'stCxn', 'endCxn'].includes(name)) return unsafe();
  const item = create(doc, prefix + ':' + name);
  for (const attr of Array.from(source.attributes)) {
    if (attr.namespaceURI === NS.r) {
      if (name !== 'blip' || attr.localName !== 'embed') return unsafe();
      item.setAttributeNS(NS.r, 'r:embed', attr.value);
    } else if (!attr.namespaceURI && !['name', 'descr', 'title', 'author', 'action', 'macro', 'tooltip', 'matchingName', 'userDrawn'].includes(attr.name)) {
      item.setAttribute(attr.name, attr.value);
    }
  }
  if (source.hasAttribute('name')) item.setAttribute('name', name === 'cNvPr' ? 'Fixed ' + item.getAttribute('id') : 'Brand');
  if (name === 't' && includeText) item.textContent = source.textContent ?? '';
  for (const child of elements(source)) {
    const cloned = drawing(doc, child, includeText, depth + 1);
    if (cloned) item.appendChild(cloned);
  }
  return item;
}

function decorativeCopy(doc: Document, shape: Element, placeholder: boolean) {
  if (!safeShapes.has(shape.localName) || descendants(shape, 'a:fld').length && !placeholder) return unsafe();
  const copy = drawing(doc, shape, !placeholder) ?? unsafe();
  if (placeholder) {
    // Keep placeholder style and dimensions, not sample text or dynamically evaluated fields.
    for (const name of ['a:fld', 'a:blip']) {
      if (name === 'a:blip' && descendants(copy, name).length) return unsafe();
      descendants(copy, name).forEach(remove);
    }
  }
  return copy;
}

// Retain the paint of a filled text container (for example white type in a blue
// ellipse). Rebuild the non-visual properties and never clone the previous text.
function textBackdrop(doc: Document, shape: Element) {
  const properties = el(shape, 'p:spPr');
  if (shape.localName !== 'sp' || !properties || !el(properties, 'a:xfrm')) return;
  if (!['a:solidFill', 'a:gradFill', 'a:pattFill', 'a:ln'].some(tag => el(properties, tag)) && !el(shape, 'p:style')) return;
  if (descendants(properties, 'a:blip').length) return unsafe();
  const result = create(doc, 'p:sp');
  const info = create(doc, 'p:nvSpPr');
  for (const name of ['p:cNvPr', 'p:cNvSpPr', 'p:nvPr']) info.appendChild(create(doc, name));
  result.appendChild(info);
  result.appendChild(drawing(doc, properties, false) ?? unsafe());
  const style = el(shape, 'p:style');
  if (style) result.appendChild(drawing(doc, style, false) ?? unsafe());
  return result;
}

/** Install just the masters/layouts used by the approved pages, with new non-colliding relationship and drawing ids. */
export function layerImporter(pkg: SlidesPackage, source: TemplateInspection, keep: ReadonlySet<string>, cover = false) {
  const original = source.pkg;
  const presentation = presentationPart(pkg);
  const imported = new Map<string, string>();
  const used = new Set<string>();
  const media = new Map<string, string>();
  const protectedLabels: { part: string; id: string; token: string; signature: string }[] = [];
  function signature(shape: Element) {
    const transform = el(shape, 'p:spPr', 'a:xfrm');
    const origin = transform && el(transform, 'a:off'), extent = transform && el(transform, 'a:ext');
    return JSON.stringify([
      origin?.getAttribute('x'), origin?.getAttribute('y'), extent?.getAttribute('cx'), extent?.getAttribute('cy'),
      transform?.getAttribute('rot'), ...descendants(shape, 'a:p').map(p => descendants(p, 'a:t').map(t => t.textContent).join('')),
    ]);
  }
  function checkLabels(saved: SlidesPackage) {
    const shapes = new Map<string, Map<string, Element>>();
    for (const { part, id, token, signature: expected } of protectedLabels) {
      if (!shapes.has(part)) shapes.set(part, new Map([...shapeHandles(slideTree(saved.xml(part)))].map(([shape, handle]) => [handle, shape])));
      const label = shapes.get(part)?.get(id);
      if (!label || signature(label) !== expected) throw new Error('Protected label moved or changed: ' + token);
    }
    return protectedLabels.length;
  }
  let nextId = 2147483648;
  for (const part of [presentation, ...pkg.parts.filter(p => /^ppt\/slideMasters\/[^/]+\.xml$/.test(p))]) {
    for (const tag of ['p:sldMasterId', 'p:sldLayoutId']) for (const node of descendants(pkg.xml(part), tag)) {
      nextId = Math.max(nextId, Number(node.getAttribute('id')) + 1);
    }
  }
  async function images(node: Element, origin: string, target: string) {
    for (const image of descendants(node, 'a:blip')) {
      const id = relationshipId(image, 'embed');
      const file = original.target(origin, id);
      if (!file || original.relationships(origin).find(r => r.id === id)?.type !== RelType.Image) return unsafe();
      if (!media.has(file)) {
        const bytes = original.bytes(file) ?? unsafe();
        const data = await normalizeIllustration(Buffer.from(bytes));
        const name = pkg.freePart('ppt/media/brand', '.png');
        pkg.put(name, data.png, 'image/png');
        media.set(file, name);
      }
      image.setAttributeNS(NS.r, 'r:embed', pkg.relate(target, RelType.Image, media.get(file)!));
    }
  }
  function decorations(doc: Document, from: string, layer: string, targetTree: Element, page = false, painted?: ReadonlySet<string>, part?: string) {
    const tree = slideTree(original.xml(from));
    let id = Math.max(1, ...descendants(targetTree, 'p:cNvPr').map(node => Number(node.getAttribute('id')) || 0)) + 1;
    const copies: Element[] = [];
    // Keep fixed layers behind new data, including full-page painted rectangles.
    const first = page ? elements(targetTree).find(el => !['nvGrpSpPr', 'grpSpPr'].includes(el.localName)) : undefined;
    for (const [shape, handle] of shapeHandles(tree)) {
      const token = layer + '/' + handle;
      const isPlaceholder = !page && !!placeholderOf(shape);
      const backdrop = page && painted?.has(handle) && !keep.has(token);
      if (!isPlaceholder && !keep.has(token) && !cover && !backdrop) continue;
      if (shape.parentNode !== tree || !/^\d+(?:@[1-9]\d*)?$/.test(handle)) return unsafe();
      const copy = backdrop ? textBackdrop(doc, shape) : decorativeCopy(doc, shape, isPlaceholder);
      if (!copy) continue;
      const prop = descendants(copy, 'p:cNvPr')[0] ?? unsafe();
      if (page) {
        prop.setAttribute('id', String(id++));
        prop.setAttribute('name', 'fixed-' + handle);
        if (part && keep.has(token) && descendants(shape, 'a:t').length) {
          protectedLabels.push({ part, id: prop.getAttribute('id')!, token, signature: signature(shape) });
        }
      }
      targetTree.insertBefore(copy, first ?? null);
      copies.push(copy);
      used.add(token);
    }
    return copies;
  }
  async function importLayer(from: string, relType: string) {
    if (imported.has(from)) return imported.get(from)!;
    const master = relType === RelType.SlideMaster, theme = relType === RelType.Theme;
    const root = theme ? 'a:theme' : master ? 'p:sldMaster' : 'p:sldLayout';
    const prefix = theme ? 'ppt/theme/theme' : master ? 'ppt/slideMasters/slideMaster' : 'ppt/slideLayouts/slideLayout';
    const name = pkg.freePart(prefix, '.xml');
    const doc = nodeXml.parse('<' + root + ' xmlns:a="' + NS.a + '" xmlns:p="' + NS.p + '" xmlns:r="' + NS.r + '"/>');
    const target = doc.documentElement;
    const sourceRoot = original.xml(from).documentElement;
    if (sourceRoot.localName !== target.localName || sourceRoot.namespaceURI !== target.namespaceURI) return unsafe();
    if (theme) target.setAttribute('name', 'Brand');
    for (const key of ['type', 'showMasterSp', 'preserve']) if (sourceRoot.hasAttribute(key)) target.setAttribute(key, sourceRoot.getAttribute(key)!);
    for (const child of elements(sourceRoot)) {
      if (child.localName === 'cSld') {
        const slide = create(doc, 'p:cSld', { name: 'Brand ' + source.layers.get(from) });
        target.appendChild(slide);
        const bg = el(child, 'p:bg');
        if (bg) {
          const token = source.layers.get(from) + '/0';
          if (descendants(bg, 'a:blip').length) {
            if (!cover && !keep.has(token)) return unsafe();
            used.add(token);
          }
          slide.appendChild(drawing(doc, bg, false) ?? unsafe());
        }
        const tree = create(doc, 'p:spTree');
        for (const tag of ['p:nvGrpSpPr', 'p:grpSpPr']) {
          const node = el(child, 'p:spTree', tag) ?? unsafe();
          tree.appendChild(drawing(doc, node, false) ?? unsafe());
        }
        slide.appendChild(tree);
        decorations(doc, from, source.layers.get(from)!, tree);
      } else if (['themeElements', 'clrMap', 'clrMapOvr', 'txStyles', 'hf'].includes(child.localName)) {
        target.appendChild(drawing(doc, child, false) ?? unsafe());
      }
    }
    if (master) ensure(target, 'p:sldLayoutIdLst', ['p:hf', 'p:txStyles']);
    if (!theme) await images(target, from, name);
    else if (descendants(target, 'a:blip').length) return unsafe();
    const contentType = theme ? 'application/vnd.openxmlformats-officedocument.theme+xml'
      : 'application/vnd.openxmlformats-officedocument.presentationml.' + (master ? 'slideMaster' : 'slideLayout') + '+xml';
    pkg.put(name, nodeXml.serialize(doc), contentType);
    imported.set(from, name);
    return name;
  }
  async function connect(from: string) {
    const layout = layoutOf(original, from) ?? unsafe();
    if (imported.has(layout)) return imported.get(layout)!;
    const master = masterOf(original, layout) ?? unsafe();
    const theme = themeOf(original, master) ?? unsafe();
    const firstUse = !imported.has(master);
    const newMaster = await importLayer(master, RelType.SlideMaster);
    if (firstUse) {
      pkg.relate(newMaster, RelType.Theme, await importLayer(theme, RelType.Theme));
      const doc = pkg.edit(presentation);
      const list = el(doc.documentElement, 'p:sldMasterIdLst') ?? unsafe();
      list.appendChild(create(doc, 'p:sldMasterId', { id: nextId++, 'r:id': pkg.relate(presentation, RelType.SlideMaster, newMaster) }));
    }
    const newLayout = await importLayer(layout, RelType.SlideLayout);
    pkg.relate(newLayout, RelType.SlideMaster, newMaster);
    const doc = pkg.edit(newMaster);
    const list = el(doc.documentElement, 'p:sldLayoutIdLst') ?? unsafe();
    list.appendChild(create(doc, 'p:sldLayoutId', { id: nextId++, 'r:id': pkg.relate(newMaster, RelType.SlideLayout, newLayout) }));
    return newLayout;
  }
  async function applyPage(destination: number, donor: number, painted?: ReadonlySet<string>) {
    const from = source.refs[donor - 1].part;
    const target = slideRefs(pkg)[destination - 1].part;
    changeLayout(pkg, target, await connect(from));
    const doc = pkg.edit(target), tree = slideTree(doc);
    const bg = el(original.xml(from).documentElement, 'p:cSld', 'p:bg');
    remove(el(doc.documentElement, 'p:cSld', 'p:bg'));
    if (bg) {
      const copy = drawing(doc, bg, false) ?? unsafe();
      if (descendants(copy, 'a:blip').length) {
        const token = Layer.Page + donor + '/0';
        if (!keep.has(token)) return unsafe();
        used.add(token);
      }
      await images(copy, from, target);
      tree.parentNode!.insertBefore(copy, tree);
    }
    for (const node of decorations(doc, from, Layer.Page + donor, tree, true, painted, target)) await images(node, from, target);
  }
  return { applyPage, connect, used, imported, media, checkLabels };
}
