import PptxGenJS from 'pptxgenjs';
import { describe, expect, test } from 'vitest';

import { makeSlidesFixture, nodeXmlCodec, SLIDES_FIXTURE_PARTS } from '../../../../../tests/fixtures/slides';
import { SlidesEditType as Edit } from '../../../../shared/office/slides/slidesAgent';
import { applySlidesEdits, readSlides } from './slidesAgentOperations';
import { buildSlideView } from './slidesModel';
import { numericReferences } from './slidesNumericReview';
import { SlidesPackage } from './slidesPackage';
import { shapeHandles, storedShapeId } from './slidesShapeIdentity';
import { findShape, slideTree } from './slidesShapes';
import { create, descendants } from './slidesXml';

const part = SLIDES_FIXTURE_PARTS.slide2;
const open = (bytes: Uint8Array) => SlidesPackage.open(bytes, nodeXmlCodec);
const apply = (pkg: SlidesPackage, ...edits: unknown[]) => pkg.transaction(() => applySlidesEdits(pkg, edits));

async function collision(first = false) {
  const pkg = open(await makeSlidesFixture());
  const doc = pkg.edit(part);
  const tree = slideTree(doc);
  const title = findShape(tree, 2);
  const table = findShape(tree, 6);
  descendants(table, 'p:cNvPr')[0].setAttribute('id', '2');
  if (first) tree.insertBefore(table, title);
  return open(pkg.toBytes());
}

describe('slide-local editing handles', () => {
  test.each([true, false])('table before title = %s, editor, tool and numeric review agree across reopen and undo', async first => {
    const pkg = await collision(first);
    const before = readSlides(pkg).slides[1].shapes;
    const title = before.find(item => item.text === '项目进展')!;
    const table = before.find(item => item.table)!;
    expect(title.id).not.toEqual(table.id);
    expect(new Set(before.map(shape => shape.id)).size).toBe(before.length);
    const view = buildSlideView(pkg, part);
    expect(view.shapes.find(shape => shape.table)?.id).toBe(table.id);
    expect([...numericReferences(pkg).values()].find(entry => entry.text.includes('1200'))?.id).toBe(table.id);
    const { change, result } = apply(pkg,
      { type: Edit.SetTableCell, slide: 2, shapeId: table.id, row: 2, column: 2, text: '1350' },
      { type: Edit.SetBounds, slide: 2, shape: table.id, x: 96 },
    );
    expect(result.changed).toEqual([{ slide: 2, shape: table.id }]);
    const saved = open(pkg.toBytes());
    const rows = readSlides(saved).slides[1].shapes;
    expect(rows.find(item => item.id === title.id)).toEqual(title);
    expect(rows.find(item => item.id === table.id)).toMatchObject({ x: 96, table: [['指标', '数值'], ['用户数', '1350']] });
    expect(storedShapeId(findShape(slideTree(saved.xml(part)), table.id))).toBe('2');
    pkg.undo(change);
    expect(readSlides(pkg).slides[1].shapes).toEqual(before);
    pkg.redo(change);
    expect(readSlides(pkg).slides[1].shapes).toEqual(rows);
  });

  test('rejects a bare ambiguous id and atomic deletion of a member with shared references', async () => {
    const pkg = await collision();
    const before = pkg.toBytes();
    const title = readSlides(pkg).slides[1].shapes[0];
    expect(() => apply(pkg, { type: Edit.SetText, slide: 2, shape: 3, text: 'changed' },
      { type: Edit.SetBounds, slide: 2, shape: 2, x: 96 })).toThrow('ambiguous');
    expect(() => apply(pkg, { type: Edit.DeleteShape, slide: 2, shape: title.id })).toThrow('shared id');
    expect(pkg.toBytes()).toEqual(before);
  });

  test('groups share the slide id namespace and cannot be deleted around a shared member', async () => {
    const pkg = await collision();
    const doc = pkg.edit(part);
    const tree = slideTree(doc);
    const group = create(doc, 'p:grpSp');
    const nv = create(doc, 'p:nvGrpSpPr');
    nv.appendChild(create(doc, 'p:cNvPr', { id: 9 }));
    group.appendChild(nv);
    const member = [...shapeHandles(tree).keys()].find(shape => storedShapeId(shape) === '2')!;
    group.appendChild(member);
    tree.appendChild(group);
    const summary = readSlides(pkg).slides[1].shapes;
    const child = summary.find(shape => shape.group === '9')!;
    expect(findShape(tree, child.id)).toBe(member);
    expect(() => apply(pkg, { type: Edit.DeleteShape, slide: 2, shape: 9 })).toThrow('shared id');
  });
});

test.each([0, 1, 2, 3, 4])('six-page import round-trip with table at drawing index %i', async index => {
  const deck = new PptxGenJS();
  deck.layout = 'LAYOUT_WIDE';
  for (let page = 0; page < 6; page++) {
    const slide = deck.addSlide();
    for (let position = 0; position < 5; position++) {
      const bounds = { x: 1, y: position + 0.2, w: 5, h: 0.7 };
      if (index === position) slide.addTable([['指标', '状态'], ['订单', '待核对']].map(row => row.map(text => ({ text }))), { ...bounds, autoPage: false });
      else slide.addText('保留 ' + position, bounds);
    }
  }
  const pkg = open(new Uint8Array(await deck.write({ outputType: 'arraybuffer' }) as ArrayBuffer));
  const before = readSlides(pkg).slides;
  for (const { slide, shapes } of before) {
    const id = shapes[index].id;
    expect(new Set(shapes.map(shape => shape.id)).size).toBe(5);
    apply(pkg,
      { type: Edit.SetTableCell, slide, shapeId: id, row: 2, column: 2, text: '已核对' },
      { type: Edit.SetBounds, slide, shapeId: id, x: 96 },
    );
  }
  const after = readSlides(open(pkg.toBytes())).slides;
  for (const { slide, shapes } of after) {
    expect(shapes).toEqual(before[slide - 1].shapes.map((shape, order) => order === index
      ? { ...shape, x: 96, table: [['指标', '状态'], ['订单', '已核对']] }
      : shape));
  }
});
