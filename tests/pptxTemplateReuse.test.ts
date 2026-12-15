import { expect, test } from 'vitest';

import { applyBrand } from '../scripts/pptx/brand';
import { collectionPlan, CollectionRecipe } from '../scripts/pptx/collection';
import { createPresentation, type FrameTransform } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Kind, preparePlan } from '../scripts/pptx/plan';
import { expandRecipe } from '../scripts/pptx/recipes';
import { applyStyle, exportStyle } from '../scripts/pptx/style';
import { bindTemplate } from '../scripts/pptx/template';
import { fitCanvas } from '../scripts/pptx/templateGeometry';
import { digest, inspectTemplate, requireTemplateCanvas } from '../scripts/pptx/templateInventory';
import { testNativeEdits } from '../scripts/pptx/verify';
import { slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import { create, descendants, el, remove } from '../src/renderer/services/office/slides/slidesXml';
import { designs, findDesign } from '../src/shared/pptCreation/scenarios';

const title = '新展览';
const old = '旧客户编号XZ-007';
const cover = { title, kind: Kind.Cover, body: '周末开放' };

async function ordinary(width: number, height: number) {
  const transform: FrameTransform = frame => fitCanvas(frame, { width, height });
  transform.canvas = { width, height };
  const donor = await createPresentation(preparePlan({ title: old, pages: [
    { ...cover, title: old, body: '内部事项', notes: old },
  ] }), new Map(), transform);
  const pkg = openPresentation(donor.bytes);
  const doc = pkg.edit(slideRefs(pkg)[0].part);
  const tags = descendants(doc, 'p:sp').map(s => descendants(s, 'p:cNvPr')[0]);
  for (const tag of tags) {
    tag.setAttribute('name', '普通文本框');
    tag.setAttribute('id', '8');
  }
  return pkg.toBytes();
}

test.each([[720, 405], [720, 540], [900, 562.5]])('fills ordinary shapes on a %i by %i canvas, retaining no old text', async (width, height) => {
  const bytes = await ordinary(width, height);
  const { inventory } = inspectTemplate(bytes);
  const { textBoxes, suggestedTitle } = inventory.pages[0];
  expect(suggestedTitle).toBeTruthy();
  expect(textBoxes.some(id => id.includes('@'))).toBe(true);
  expect(JSON.stringify(inventory)).not.toContain(old);
  const page = { kind: Kind.Cover, templatePage: 1, title, fields: { [textBoxes[0]]: cover.body } };
  const settings = { sha256: digest(bytes), reviewed: true, decorations: true };
  const { plan, template } = bindTemplate(bytes, { title, template: settings, pages: [page] });
  const native = await createPresentation(preparePlan(plan, new Map(), template.capacity), new Map(), template.transform);
  const fresh = await applyBrand(native.bytes, template);
  expect(inspectTemplate(fresh.bytes).inventory).toMatchObject({ width, height });
  const pkg = openPresentation(fresh.bytes);
  const data = pkg.parts.map(p => new TextDecoder().decode(pkg.bytes(p))).join(' ');
  expect(data).toContain(title);
  expect(data).toContain(cover.body);
  expect(data).not.toContain(old);
  expect(data).not.toContain('内部事项');
  expect(testNativeEdits(fresh.bytes).text).toBe(1);
  expect(() => bindTemplate(bytes, { title, template: { ...settings, sha256: '0'.repeat(64) }, pages: [page] })).toThrow(/changed/);
  expect(() => bindTemplate(bytes, { title, template: { ...settings, keep: ['S1/' + suggestedTitle] }, pages: [page] })).toThrow(/protected/);
  expect(() => bindTemplate(bytes, { title, template: settings, pages: [{ ...page, templatePage: 99 }] })).toThrow(/visible/);
});

test('keeping a filled text box retains its geometry and paint but never the previous text or description', async () => {
  const raw = await createPresentation(preparePlan({ title: old, pages: [{ ...cover, title: old, body: old }] }));
  const donor = openPresentation(raw.bytes);
  const doc = donor.edit(slideRefs(donor)[0].part);
  const shape = descendants(doc, 'p:sp').find(s => descendants(s, 'p:cNvPr')[0].getAttribute('name') === 'body')!;
  const props = el(shape, 'p:spPr')!;
  descendants(shape, 'p:cNvPr')[0].setAttribute('descr', old);
  el(props, 'a:prstGeom')!.setAttribute('prst', 'roundRect');
  remove(el(props, 'a:noFill'));
  const fill = create(doc, 'a:solidFill');
  fill.appendChild(create(doc, 'a:srgbClr', { val: '1B7FD4' }));
  props.insertBefore(fill, el(props, 'a:ln') ?? null);
  const bytes = donor.toBytes();
  const { plan, template } = bindTemplate(bytes, {
    title, template: { reviewed: true, decorations: true, sha256: digest(bytes) }, pages: [{ ...cover, templatePage: 1 }],
  });
  const native = await createPresentation(preparePlan(plan, new Map(), template.capacity), new Map(), template.transform);
  const result = openPresentation((await applyBrand(native.bytes, template)).bytes);
  const part = slideRefs(result)[0].part;
  const painted = descendants(result.xml(part), 'p:sp').find(s => descendants(s, 'a:prstGeom')[0]?.getAttribute('prst') === 'roundRect')!;
  expect(descendants(painted, 'a:srgbClr')[0].getAttribute('val')).toBe('1B7FD4');
  expect(el(painted, 'p:txBody')).toBeFalsy();
  expect(new TextDecoder().decode(result.bytes(part))).not.toContain(old);
});

test('unsupported canvases and external sources require review', async () => {
  const input = inspectTemplate(await ordinary(720, 405));
  input.inventory.height = 900;
  expect(() => requireTemplateCanvas(input)).toThrow(/landscape/);
  input.inventory.height = 405;
  input.inventory.audit.external = 1;
  expect(() => requireTemplateCanvas(input)).toThrow(/External/);
});

test('all 48 style choices and legacy design ids support explicit sample creation, content-free style reuse and independent real plans', () => {
  expect(new Set(designs.map(d => d.id)).size).toBe(48);
  for (const d of designs) {
    const recipe = { recipe: CollectionRecipe, design: d.id };
    const plan = preparePlan(expandRecipe(recipe));
    expect(plan.pages).toHaveLength(15);
    expect(plan.pages.filter(p => p.kind === Kind.Table)).toHaveLength(2);
    expect(plan.pages.filter(p => p.kind === Kind.Chart)).toHaveLength(2);
    expect(plan.theme).toBe(d.theme);
    const real = { title, design: d.id, pages: [cover] };
    expect(preparePlan(real).pages).toEqual([cover]);
    const style = exportStyle(real);
    expect(style.appearance).toEqual(d.appearance);
    expect(preparePlan(applyStyle({ title, pages: [cover] }, style)).design).toBe(d.id);
    expect(JSON.stringify(style)).not.toContain(title);
    expect(() => applyStyle(real, style)).toThrow(/design/);
    expect(() => preparePlan({ ...real, appearance: d.appearance })).toThrow(/design/);
  }
  for (const legacyId of ['management.brief', 'conference.story', 'training.lesson']) {
    const legacy = findDesign(legacyId);
    expect(legacy).toBeDefined();
    const real = { title, design: legacyId, pages: [cover] };
    const style = exportStyle(real);
    expect(preparePlan(applyStyle({ title, pages: [cover] }, style)).design).toBe(legacyId);
  }
  expect(() => collectionPlan({ recipe: CollectionRecipe, design: 'fake' })).toThrow();
});

test('named text boxes accept a body without reusing the donor content', async () => {
  const source = await createPresentation(preparePlan({ title: old, pages: [{ ...cover, body: old }] }));
  const { plan, template } = bindTemplate(source.bytes, {
    title, template: { reviewed: true, sha256: digest(source.bytes) }, pages: [{ ...cover, templatePage: 1 }],
  });
  const native = await createPresentation(preparePlan(plan, new Map(), template.capacity), new Map(), template.transform);
  expect(testNativeEdits((await applyBrand(native.bytes, template)).bytes).text).toBe(1);
});
