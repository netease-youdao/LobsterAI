import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { publishStyle } from '../scripts/pptx/files';
import { layoutPage } from '../scripts/pptx/layout';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Arrangement, ColumnRole, Kind, Mode, preparePlan, Theme } from '../scripts/pptx/plan';
import { applyStyle, exportStyle } from '../scripts/pptx/style';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';

const appearance = {
  paper: 'FAF9F5', ink: '101928', accent: '14665B', highlight: 'E8BB79', muted: '435366', tint: 'DFEEE7',
  series: ['227668', '386791', 'B05526'], darkOpeners: true, darkPhotos: true,
};
const page = {
  kind: Kind.Table, title: '收支', roles: [ColumnRole.Label, ColumnRole.Amount],
  rows: [['账目', '费用'], ['旧客户', '34819']],
};
const original = {
  title: '内部草稿', appearance, theme: Theme.Story,
  pages: [
    { kind: Kind.Cover, title: '原项目', body: '内部说明', id: 'private', notes: '联系人' },
    { ...page, id: 'sensitive', weights: [2, 3], source: '个人工作簿' },
  ],
};
const current = {
  title: '新计划', mode: Mode.Read,
  pages: [{ kind: Kind.Cover, title: '新项目' }, { ...page, rows: [['科目', '金额'], ['租金', '60']] }],
};

test('reuses design and column order without transporting any text, links, data, contacts or assets', async () => {
  const saved = exportStyle(original);
  expect(JSON.stringify(saved)).not.toMatch(/旧客户|34819|联系人|原项目|内部|个人|private|sensitive|费用|收支/);
  expect(saved.pages[1]).toMatchObject({ columns: 2, weights: [2, 3], roles: page.roles });
  const plan = preparePlan(applyStyle(current, saved));
  expect(plan.mode).toBe(Mode.Read);
  expect(plan.theme).toBe(Theme.Story);
  expect(layoutPage(plan, 0, new Map()).background).toEqual(appearance.ink);
  const result = readSlides(openPresentation((await createPresentation(plan)).bytes));
  expect(JSON.stringify(result)).not.toMatch(/旧客户|34819|联系人|原项目|内部|个人|private|sensitive/);
  expect(result.slides[1].shapes.find(s => s.table)?.table?.[1]).toEqual(['租金', '60']);
  const dir = await mkdtemp(join(tmpdir(), 'ppt-style-'));
  try {
    const file = join(dir, 'saved.pptstyle.json');
    const bytes = Buffer.from(JSON.stringify(saved));
    await publishStyle(file, bytes);
    await expect(publishStyle(file, Buffer.from('{}'))).rejects.toThrow();
    await expect(publishStyle(join(dir, 'input.pptx'), bytes)).rejects.toThrow('json');
    await expect(publishStyle(join(dir, 'invisible.json'), bytes)).rejects.toThrow('pptstyle.json');
    expect(await readFile(file)).toEqual(bytes);
  } finally { await rm(dir, { force: true, recursive: true }); }
});

test('rejects ambiguous roles, changed order, competing locks, untrusted fields and unreadable colors', () => {
  const saved = exportStyle(original);
  expect(() => applyStyle({ ...current, pages: current.pages.slice().reverse() }, saved)).toThrow('slide 1');
  expect(() => applyStyle({ ...current, pages: current.pages.slice(1) }, saved)).toThrow('page order');
  expect(() => applyStyle({ ...current, pages: [current.pages[0], { ...page, roles: page.roles.slice().reverse() }] }, saved)).toThrow('slide 2');
  expect(() => applyStyle({ ...current, pages: [current.pages[0], { ...page, roles: undefined }] }, saved)).toThrow('slide 2');
  expect(() => applyStyle({ ...current, pages: [current.pages[0], { ...page, weights: [3, 2] }] }, saved)).toThrow('slide 2');
  expect(() => preparePlan({ ...current, pages: [current.pages[0], { ...page, roles: [...page.roles, ColumnRole.Note] }] })).toThrow();
  expect(() => applyStyle(current, { ...saved, file: 'forbidden' })).toThrow();
  expect(() => exportStyle({ ...original, appearance: { ...appearance, accent: appearance.paper } })).toThrow('legible');
  expect(() => applyStyle({ ...current, appearance: { ...appearance, darkOpeners: false } }, saved)).toThrow('colors');
  const decision = { kind: Kind.Decision, title: '决定', focus: '展区', caption: '布置顺序' };
  const onePage = { ...current, pages: [{ ...decision, arrangement: Arrangement.Stack }] };
  const other = exportStyle({ ...original, pages: [{ ...decision, arrangement: Arrangement.Side }] });
  expect(() => applyStyle(onePage, other)).toThrow('slide 1');
});
