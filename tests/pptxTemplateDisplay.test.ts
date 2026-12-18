import { expect, test } from 'vitest';

import { applyBrand } from '../scripts/pptx/brand';
import { cleanTemplateCopy, finalizeCandidate } from '../scripts/pptx/delivery';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan } from '../scripts/pptx/plan';
import { bindTemplate } from '../scripts/pptx/template';
import { templateBrief } from '../scripts/pptx/templateBrief';
import { Display } from '../scripts/pptx/templateDisplay';
import { digest } from '../scripts/pptx/templateInventory';
import { templatePrivacy } from '../scripts/pptx/templatePrivacy';
import { testNativeEdits } from '../scripts/pptx/verify';
import { slideRefs } from '../src/renderer/services/office/slides/slidesDeck';

const old = '过往项目XZ888';
const credit = '演示日主办方';
const items = [['北馆', '34 箱'], ['南馆', '28 箱']];

async function fixture() {
  const { bytes } = await createPresentation(preparePlan({ title: old, pages: [
    { kind: Kind.Cover, kicker: credit, title: old, body: old, notes: old },
  ] }));
  const brief = templateBrief(bytes);
  const { text } = brief.slots[0];
  const label = text.find(t => t.role === 'kicker')!;
  const body = text.find(t => t.role === 'body')!;
  const title = '核对实收';
  const display = { type: Display.Compare, slot: body.id, items };
  const page = { kind: Kind.Section, title, templatePage: 1, notes: '请分馆核实。', display };
  const input = { title, template: { sha256: brief.sha256, reviewed: true, decorations: true, keep: [label.token] } };
  const fill = async (slide: unknown) => {
    const { plan, template } = bindTemplate(bytes, { ...input, pages: [slide] });
    const native = await createPresentation(preparePlan(plan, new Map(), template.capacity), new Map(), template.transform);
    return applyBrand(native.bytes, template);
  };
  return { bytes, brief, fill, page, label, display };
}

test.each(Object.values(Display))('renders editable %s inside the approved slot and verifies the saved credit', async type => {
  const { bytes, brief, fill, page, display } = await fixture();
  expect(JSON.stringify(brief)).not.toContain(old);
  const result = await fill({ ...page, display: { ...display, type } });
  expect(result.brand.template?.verifiedLabels).toBe(1);
  const pkg = openPresentation(result.bytes, true);
  expect(Object.values(templatePrivacy(pkg)).every(n => n === 0)).toBe(true);
  const raw = pkg.parts.map(p => new TextDecoder().decode(pkg.bytes(p))).join('');
  for (const text of [credit, ...items.flat(), page.notes]) expect(raw).toContain(text);
  expect(raw).not.toContain(old);
  expect(testNativeEdits(result.bytes).text).toBe(1);
  expect(digest(bytes)).toBe(brief.sha256);
});

test('conflicting assignments, protected boxes and excessive item counts fail closed', async () => {
  const { fill, page, display, label } = await fixture();
  await expect(fill({ ...page, fields: { [display.slot]: '冲突' } })).rejects.toThrow(/unused text slot/);
  await expect(fill({ ...page, display: { ...display, slot: label.id } })).rejects.toThrow(/unused|protected/);
  await expect(fill({ ...page, display: { ...display, items: [...items, ...items] } })).rejects.toThrow(/at most/);
});

test('only a new template copy sheds properties and a hidden page blocks publication', async () => {
  const { bytes } = await fixture();
  const pkg = openPresentation(bytes, true);
  pkg.put('docProps/custom.xml', new TextEncoder().encode('<Properties>old</Properties>'), 'application/xml');
  const source = pkg.toBytes();
  expect(finalizeCandidate(source).bytes).toBe(source);
  expect(cleanTemplateCopy(source).brand.removedProperties).toBeGreaterThan(0);
  expect(templatePrivacy(openPresentation(source)).documentProperties).toBeGreaterThan(0);
  pkg.edit(slideRefs(pkg)[0].part).documentElement.setAttribute('show', '0');
  expect(() => cleanTemplateCopy(pkg.toBytes())).toThrow(/hiddenSlides/);
});
