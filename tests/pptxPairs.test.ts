import { readFile } from 'node:fs/promises';

import { expect, test } from 'vitest';

import { requireDelivery } from '../scripts/pptx/delivery';
import { AssetOrigin, Unconfirmed, Usage, verifyImageRights } from '../scripts/pptx/evidence';
import { type Box, layoutPage, PictureName } from '../scripts/pptx/layout';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Arrangement, Kind, preparePlan, Theme } from '../scripts/pptx/plan';
import { reviseImage } from '../scripts/pptx/reviseImage';
import { applyStyle, exportStyle } from '../scripts/pptx/style';
import { prepareTemplate } from '../scripts/pptx/template';
import { digest, inspectTemplate, Slot } from '../scripts/pptx/templateInventory';
import { testNativeEdits } from '../scripts/pptx/verify';
import { slideRefs } from '../src/renderer/services/office/slides/slidesDeck';
import { buildSlideView } from '../src/renderer/services/office/slides/slidesModel';
import { descendants } from '../src/renderer/services/office/slides/slidesXml';

const hall = { width: 8, height: 6, png: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGPod5bCihgGUgIADgksQTLKuc0AAAAASUVORK5CYII=', 'base64') };
const street = { width: 6, height: 8, png: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAYAAAAICAIAAABVpBlvAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVR4nGNgcFJBR4NBCACnoxMhLZe6GQAAAABJRU5ErkJggg==', 'base64') };
const next = { width: 8, height: 6, png: Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGNgClbDihgGUgIAu+AXETVUuHgAAAAASUVORK5CYII=', 'base64') };
const photos = new Map([['hall', hall], ['street', street]]);
const page = {
  kind: Kind.Photo, title: '窗里与窗外', kicker: '城市观察', body: '两束光从哪里来？',
  image: { asset: 'hall', alt: '走廊向外开窗' }, caption: '室内',
  alongside: { asset: 'street', alt: '对面街区的窗', caption: '街角' },
  source: '摄影  甲组 / 乙组', notes: '请把两张并排看。',
};
const input = { title: '看光', theme: Theme.Story, pages: [page] };
const plan = preparePlan(input);
const disjoint = (a: Box, b: Box) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

test('both comparison arrangements retain image ratios, an aligned baseline, separate pictures and full captions', () => {
  for (const arrangement of [Arrangement.Wide, Arrangement.Side]) {
    const p = preparePlan({ ...input, pages: [{ ...page, arrangement }] });
    const layout = layoutPage(p, 0, photos);
    const a = layout.photo!.box, b = layout.companion!.box;
    expect(a.h).toBe(b.h);
    expect(a.y).toBe(b.y);
    expect(a.w / a.h).toBeCloseTo(4 / 3);
    expect(b.w / b.h).toBeCloseTo(3 / 4);
    expect(a.x + a.w).toBeLessThan(b.x);
    expect(layout.text.every(t => disjoint(a, t) && disjoint(b, t))).toBe(true);
    expect(layout.text.map(t => t.value)).toEqual(expect.arrayContaining([page.title, page.body, page.caption, page.alongside.caption, page.source]));
  }
  expect(() => layoutPage(plan, 0, new Map([['hall', hall]]))).toThrow('street');
  expect(() => layoutPage(plan, 0, new Map([['hall', hall], ['street', hall]]))).toThrow('different pictures');
  expect(() => preparePlan({ ...input, pages: [{ ...page, alongside: page.image }] })).toThrow('distinct');
  expect(() => layoutPage(plan, 0, new Map([...photos, ['street', { ...street, width: 1, height: 40 }]]))).toThrow('narrow');
});

test('comparison pictures and their descriptions are replaceable by slot with no edits to the other media', async () => {
  const { bytes } = await createPresentation(plan, photos);
  const pkg = openPresentation(bytes);
  const part = slideRefs(pkg)[0].part;
  const view = buildSlideView(pkg, part).shapes.filter(s => s.image);
  const media = view.map(s => s.image!.part!);
  expect(new Set(media).size).toBe(2);
  expect(testNativeEdits(bytes)).toMatchObject({ picture: 2, text: 1 });
  expect(requireDelivery(bytes, { expect: ['1:picture:2'] }).reminders).toEqual([]);
  expect(() => reviseImage(bytes, 1, next, '门廊')).toThrow('--picture');
  expect(() => reviseImage(bytes, 1, next, '门廊', 3)).toThrow('requested slot');
  for (const index of [1, 2]) {
    const changed = openPresentation(reviseImage(bytes, 1, next, '门廊', index).bytes);
    expect(pkg.parts.filter(k => !Buffer.from(pkg.bytes(k)!).equals(changed.bytes(k)!)).sort()).toEqual([part, media[index - 1]].sort());
    expect(next.png.equals(changed.bytes(media[index - 1])!)).toBe(true);
    const names = descendants(changed.xml(part), 'p:cNvPr').filter(e => e.hasAttribute('descr'));
    const selected = names.find(e => e.getAttribute('name') === (index === 1 ? PictureName.Main : PictureName.Companion));
    expect(selected?.getAttribute('descr')).toBe('门廊');
    expect(names.some(e => e.getAttribute('descr') === (index === 1 ? page.alongside.alt : page.image.alt))).toBe(true);
  }
  const single = preparePlan({ ...input, pages: [{ ...page, alongside: undefined }] });
  const rendered = await createPresentation(single, photos);
  expect(requireDelivery(rendered.bytes).reminders.join(' ')).toContain('alongside');
  expect(() => reviseImage(rendered.bytes, 1, next, '路灯', 2)).toThrow('requested slot');
});

test('the documented comparison works as written with two declared picture inputs', async () => {
  const doc = await readFile('SKILLs/pptx/field-guide.md', 'utf8');
  const comparison = Array.from(doc.matchAll(/```json\s+([\s\S]+?)```/g), ([, raw]) => JSON.parse(raw)).find(p => p.alongside);
  const { bytes } = await createPresentation(preparePlan({ ...input, pages: [comparison] }), photos);
  const report = requireDelivery(bytes, { notes: '2', expect: ['1:picture:2'], content: true });
  expect(report.readback.content?.slides?.[0].text).toContain(comparison.alongside.caption);
});

test('a second photo needs matching scope and credit, and only its visible caption can satisfy a checklist', () => {
  const photosSha = new Map([...photos].map(([id, photo]) => [id, digest(photo.png)]));
  const rights = Object.fromEntries([...photosSha].map(([id, sha256]) => [id, {
    sha256, author: id, origin: AssetOrigin.Supplied, distribution: Usage.Internal, source: '档案', credit: id === 'hall' ? '甲组' : '乙组',
  }]));
  expect(verifyImageRights({ ...plan, rights }, photosSha)).toHaveLength(2);
  const missing = preparePlan({ ...input, pages: [{ ...page, source: '甲组' }] });
  expect(() => verifyImageRights({ ...missing, rights }, photosSha)).toThrow('credit for street');
  const docs = new Map([['brief', Buffer.from('街角对面街区的窗')]]);
  const checklist = { document: 'brief', visible: [page.alongside.caption] };
  expect(preparePlan({ ...input, checklist }, new Map(), undefined, docs).coverage.verified?.phrases[0].slides).toEqual([1]);
  expect(() => preparePlan({ ...input, checklist: { ...checklist, visible: [page.alongside.alt] } }, new Map(), undefined, docs)).toThrow('visible');
  for (const key of ['alt', 'caption']) expect(() => preparePlan({ ...input,
    brief: { audience: '学员', decision: '试走', unconfirmed: [Unconfirmed.Price] },
    pages: [{ ...page, alongside: { ...page.alongside, [key]: '保证报价 800 元' } }] })).toThrow('price');
});

test('reusable layouts require a matched picture count and distinct reviewed template slots', async () => {
  const style = exportStyle(input);
  expect(style.pages[0].paired).toBe(true);
  expect(JSON.stringify(style)).not.toContain(page.alongside.asset);
  expect(applyStyle(input, style).pages).toHaveLength(1);
  const solo = { ...input, pages: [{ ...page, alongside: undefined }] };
  expect(() => applyStyle(solo, style)).toThrow('page type');
  expect(() => applyStyle(input, exportStyle(solo))).toThrow('page type');
  const { bytes } = await createPresentation(plan, photos);
  const { inventory } = inspectTemplate(bytes);
  const [a, b] = inventory.pages[0].slots.filter(s => s.role === Slot.Image);
  const make = (slots: Record<string, string>) => prepareTemplate(bytes, {
    sha256: inventory.sha256, reviewed: true, allowDefaults: true, layouts: [{ kind: page.kind, from: 1, slots }],
  });
  expect(() => make({ image: a.id, 'image-2': a.id })).toThrow('separate');
  await expect(createPresentation(plan, photos, make({ image: a.id }).transform)).rejects.toThrow('image-2');
  const updated = await createPresentation(plan, photos, make({ image: a.id, 'image-2': b.id }).transform);
  expect(testNativeEdits(updated.bytes).picture).toBe(2);
});
