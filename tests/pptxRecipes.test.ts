import { readFile } from 'node:fs/promises';

import { expect, test } from 'vitest';

import { AssetOrigin, Usage } from '../scripts/pptx/evidence';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { Arrangement, Kind, preparePlan } from '../scripts/pptx/plan';
import { expandRecipe, Recipe } from '../scripts/pptx/recipes';
import { TableFormat } from '../scripts/pptx/sources';
import { exportStyle } from '../scripts/pptx/style';
import { reviseMetric } from '../scripts/pptx/verify';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';
import { MetricLanguage } from '../src/shared/pptCreation/metrics';
import { reviewPlan } from './fixtures/pptNativePilot';

const shared = { title: '门店订单复盘', audience: '区域负责人', decision: '确认复核范围和负责人', scope: '仅计入已支付且未取消的订单。',
  limits: '汇总记录无法解释渠道变化。', credit: '模拟数据' };
const brief = {
  ...shared, recipe: Recipe.Period, metric: '订单量', unit: '万单', periods: ['8月', '9月', '10月', '11月'],
  source: { key: '期间', unitColumn: '单位', actual: '实际', target: '目标', filter: { 区域: '南区' } },
  options: [{ title: '按渠道核对', body: '补齐渠道明细' }, { title: '按门店核对', body: '抽查异常门店' }],
  cadence: '环比', scopeTitle: '订单口径', scopeValue: '128', scopeCaption: '家持续营业门店',
};

test('the two plans printed in the bundled guide work with their declared inputs', async () => {
  const guide = await readFile('SKILLs/pptx/native-workflows.md', 'utf8');
  const [monthly, proposal] = [...guide.matchAll(/```json\n([\s\S]+?)\n```/g)].map(match => JSON.parse(match[1]));
  const bytes = Buffer.from('月份,区域,实际,目标,单位\n8 月,东区,82,90,万单\n9 月,东区,94,100,万单\n10 月,东区,100,100,万单\n11 月,东区,128,120,万单');
  const data = new Map([['data', { format: TableFormat.Csv, bytes }]]);
  const expanded = preparePlan(expandRecipe(monthly), data);
  expect((await createPresentation(expanded)).report).toMatchObject({ slideCount: 8, issueCount: 0 });
  const event = preparePlan(expandRecipe(proposal));
  expect([...event.assets]).toEqual(['cover']);
  expect(event.pages.map(p => p.kind)).toEqual([Kind.Cover, Kind.Section, Kind.Process, Kind.Section, Kind.Table, Kind.Closing]);
  expect(event.pages.every(page => !!page.notes)).toBe(true);
});

test('a presentation in English keeps the requested language in captions and speaker notes', () => {
  const input = { recipe: Recipe.Period, language: MetricLanguage.English, title: 'Sales', audience: 'Managers', decision: 'Choose a check',
    credit: 'Example', scope: 'Completed sales only.', limits: 'No channel breakdown.', metric: 'Orders', unit: 'orders',
    periods: ['Jan', 'Feb'], source: { key: 'Month', actual: 'Actual', target: 'Goal' }, cadence: 'MoM',
    scopeTitle: 'Scope', scopeCaption: 'stores', scopeValue: '42',
    options: [{ title: 'Stores', body: 'Review store totals.' }, { title: 'Channels', body: 'Collect channel data.' }] };
  const data = new Map([['data', { format: TableFormat.Csv, bytes: Buffer.from('Month,Actual,Goal\nJan,30,40\nFeb,20,25') }]]);
  const plan = preparePlan(expandRecipe(input), data);
  expect(plan.pages.map(page => plan.format(page.notes!)).join(' ')).not.toMatch(/[。，\u4e00-\u9fff]/);
  expect(plan.format(plan.pages[1].title)).toContain('below target');
});

test('expands a compact brief into a linked review where a same-valued scope fact is independent', async () => {
  const bytes = Buffer.from('区域,期间,目标,单位,实际\n南区,10月,100,万单,100\n其他,8月,90,万单,100\n南区,8月,90,万单,82\n南区,11月,120,万单,128\n南区,9月,100,万单,94');
  const data = new Map([['data', { format: TableFormat.Csv, bytes }]]);
  const plan = preparePlan(expandRecipe(brief), data);
  expect(plan.pages).toHaveLength(8);
  expect(plan.origins).toHaveLength(8);
  const deck = await createPresentation(plan);
  const updated = reviseMetric(deck.bytes, { key: 'actual3', expectedValue: 128, value: 112 });
  const { slides } = readSlides(openPresentation(updated.bytes));
  expect(slides[1].shapes[0].text).toContain('低于目标 8 万单');
  expect(slides[1].shapes.find(s => s.name === 'body')?.text).toBe('累计目标 410 万单\n实际低于目标 22 万单');
  expect(slides[4].shapes.find(s => s.table)?.table?.slice(-1)[0]).toEqual(['合计', '410', '388', '-22']);
  expect(slides[5].shapes.find(s => s.name === 'focus')?.text).toBe('128');
  expect(slides.every(s => s.notes)).toBe(true);
});
test('one approved illustration produces one photo, six pages and an editable terms table without image requests', () => {
  const item = { title: '读者见面会', body: '读者与作者直接交流。' };
  const plan = preparePlan(expandRecipe({ ...shared, title: '文学节', recipe: Recipe.Event, when: '五月', venue: '城西',
    idea: '在书店遇到作家。', invitation: item, placement: item, route: [item, item], images: { cover: '本地插画' },
    benefits: [['导览', '定稿', '源文件'], ['现场', '展位', '照片']] }));
  expect(plan.assets.size).toBe(1);
  expect(plan.pages.filter(p => 'image' in p && p.image)).toHaveLength(1);
  expect(plan.pages[4].kind).toBe(Kind.Table);
  expect(plan.pages).toHaveLength(6);
});

test('event participants and image credits follow each brief, without leaking into reusable design', () => {
  const item = { title: '观星', body: '对照星图寻找星座。' };
  const by = (author: string) => ({ author, origin: AssetOrigin.Licensed, source: '委托拍摄', credit: author,
    sha256: 'f'.repeat(64), distribution: Usage.Internal });
  const plan = expandRecipe({ ...shared, title: '观星夜', recipe: Recipe.Event, when: '秋季', venue: '山地公园',
    idea: '在营地学会辨认星座。', participant: '家庭', invitation: item, placement: item, route: [item, item],
    images: { cover: '现场图', audience: '星空' }, rights: { cover: by('甲摄影师'), audience: by('乙摄影师') },
    benefits: [['导览', '定稿', '源文件'], ['现场', '展位', '照片']] });
  const { pages } = preparePlan(plan);
  expect(pages[0].source).toContain('甲摄影师');
  expect(pages[1].source).toContain('乙摄影师');
  expect(pages[1].source).not.toContain('甲摄影师');
  expect(pages[1].kicker).toContain('家庭');
  expect(pages[2].title).toContain('家庭');
  expect(JSON.stringify(exportStyle(plan))).not.toMatch(/摄影师|观星夜|山地公园|家庭|现场图/);
});
test('layout comparison respects explicit arrangements and trials at most three alternatives', async () => {
  const pilot = reviewPlan();
  const plan = preparePlan({ ...pilot, pages: pilot.pages.map((page, i) => i === 1 ? { ...page, arrangement: Arrangement.Stack } : page) });
  const deck = await createPresentation(plan);
  expect(deck.layouts[1]).toMatchObject({ arrangement: Arrangement.Stack, attempts: 1 });
  expect(deck.layouts.every(item => item.attempts >= 1 && item.attempts <= 3)).toBe(true);
  expect(deck.layouts.some(item => item.attempts === 3)).toBe(true);
});
