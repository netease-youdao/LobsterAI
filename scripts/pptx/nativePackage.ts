import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

import { readOfficeZip } from '../../src/main/office/core/officeZip';
import { inspectSlidesPackage } from '../../src/main/office/slides/slidesPackage';
import { parseRangeReference } from '../../src/renderer/services/office/sheet/sheetAddress';
import { syncColumnScale } from '../../src/renderer/services/office/slides/slidesColumnScale';
import { slideRefs } from '../../src/renderer/services/office/slides/slidesDeck';
import { SlidesPackage } from '../../src/renderer/services/office/slides/slidesPackage';
import { create, descendants, el, elements, ensure, remove, type XmlCodec } from '../../src/renderer/services/office/slides/slidesXml';
import { SLIDES_PACKAGE_LIMITS } from '../../src/shared/office/slides/slidesFile';

export const nodeXml: XmlCodec = {
  parse: text => new DOMParser({ onError: (_level, message) => { throw new Error(message); } })
    .parseFromString(text, 'application/xml') as unknown as Document,
  serialize: doc => new XMLSerializer().serializeToString(doc as unknown as Parameters<XMLSerializer['serializeToString']>[0]),
};

export function openPresentation(bytes: Uint8Array, requireWritable = false): SlidesPackage {
  const info = inspectSlidesPackage(bytes);
  if (requireWritable && info.readOnly.length) throw new Error('Read-only presentation. Original preserved.');
  const pkg = SlidesPackage.open(bytes, nodeXml, SLIDES_PACKAGE_LIMITS.maxExpandedBytes);
  for (const part of pkg.parts) {
    if (part.toLowerCase().endsWith('.xlsx')) {
      readOfficeZip(pkg.bytes(part)!, { ...SLIDES_PACKAGE_LIMITS, maxExpandedBytes: 32 * 1024 * 1024 });
    }
  }
  return pkg;
}

/** A plain data sheet still needs a concrete default for readers that resolve style zero. */
function addDefaultCellStyle(book: SlidesPackage) {
  const part = 'xl/styles.xml';
  if (!book.has(part)) return false;
  const root = book.xml(part).documentElement;
  if (['s:cellXfs', 's:cellStyleXfs', 's:cellStyles'].some(name => el(root, name))
    || !el(root, 's:fonts', 's:font') || !el(root, 's:fills', 's:fill') || !el(root, 's:borders', 's:border')) return false;
  const doc = book.edit(part);
  const add = (name: string, child: string, attrs: Record<string, string | number>) => {
    const parent = ensure(doc.documentElement, name, ['s:dxfs', 's:tableStyles', 's:colors', 's:extLst']);
    parent.setAttribute('count', '1');
    parent.appendChild(create(doc, child, attrs));
  };
  const format = { fontId: 0, fillId: 0, borderId: 0, numFmtId: 0 };
  add('s:cellStyleXfs', 's:xf', format);
  add('s:cellXfs', 's:xf', { ...format, xfId: 0 });
  add('s:cellStyles', 's:cellStyle', { name: 'Normal', xfId: 0, builtinId: 0 });
  return true;
}

/** Some readers drop a chart entirely if the embedded table's range has a stray quote.
 * Correct only our writer's known defect, after checking the actual worksheet dimension. */
function finalizeChartParts(pkg: SlidesPackage) {
  for (const part of pkg.parts) {
    if (/^ppt\/embeddings\/[^/]+\.xlsx$/i.test(part)) {
      const book = SlidesPackage.open(pkg.bytes(part)!, nodeXml, 32 * 1024 * 1024);
      const table = 'xl/tables/table1.xml';
      const sheet = 'xl/worksheets/sheet1.xml';
      if (!book.has(table) || !book.has(sheet)) continue;
      const dimension = el(book.xml(sheet).documentElement, 's:dimension')?.getAttribute('ref');
      const ref = book.xml(table).documentElement.getAttribute('ref');
      const fixRange = dimension && parseRangeReference(dimension) && ref === dimension + "'";
      if (fixRange) book.edit(table).documentElement.setAttribute('ref', dimension);
      const addedStyle = addDefaultCellStyle(book);
      if (fixRange || addedStyle) pkg.put(part, book.toBytes());
    } else if (/^ppt\/charts\/chart\d+\.xml$/.test(part)) {
      // A two-dimensional plot may also declare a third axis with no definition.
      const plot = el(pkg.xml(part).documentElement, 'c:chart', 'c:plotArea');
      if (el(plot, 'c:barChart')) syncColumnScale(pkg.edit(part), true);
      const ids = [el(plot, 'c:catAx', 'c:axId'), el(plot, 'c:valAx', 'c:axId')].map(a => a?.getAttribute('val'));
      const axes = elements(el(plot, 'c:barChart') ?? el(plot, 'c:lineChart'), 'c:axId');
      if (axes.length === 3 && ids.every(id => id && axes.some(axis => axis.getAttribute('val') === id))) {
        const extra = axes.filter(axis => !ids.includes(axis.getAttribute('val')));
        if (extra.length === 1) { pkg.edit(part); remove(extra[0]); }
      }
    }
  }
}

/**
 * Only for bytes produced here, before any bindings are created. Some table exports
 * reuse an id occupied by text and declare masters the writer did not actually emit.
 * Do not call on imported documents, which may have unknown shape references.
 */
export function finalizeNewPresentation(bytes: Uint8Array): SlidesPackage {
  const pkg = openPresentation(bytes, true);
  finalizeChartParts(pkg);
  for (const { part } of slideRefs(pkg)) {
    const page = pkg.xml(part);
    const props = descendants(page, 'p:cNvPr');
    const reserved = new Set(props.map(node => node.getAttribute('id') ?? ''));
    const used = new Set<string>();
    let next = 2;
    for (const node of props) {
      const id = node.getAttribute('id') ?? '';
      if (/^[1-9]\d*$/.test(id) && !used.has(id)) {
        used.add(id);
        continue;
      }
      const unknownExtension = descendants(page, 'p:ext').some(ext =>
        elements(ext).length !== 1 || !el(ext, 'p14:modId'));
      if (unknownExtension || ['p:spTgt', 'p:timing', 'p:control', 'p:oleObj', 'a:stCxn', 'a:endCxn', 'mc:AlternateContent', 'a:extLst']
        .some(tag => descendants(page, tag).length)) throw new Error('Ambiguous references in generated slide.');
      while (reserved.has(String(next))) next++;
      pkg.edit(part);
      node.setAttribute('id', String(next++));
    }
  }
  const types = '[Content_Types].xml';
  for (const entry of descendants(pkg.xml(types), 'ct:Override')) {
    const path = entry.getAttribute('PartName')?.slice(1);
    if (path && /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(path) && !pkg.has(path)) {
      pkg.edit(types);
      remove(entry);
    }
  }
  return pkg;
}
