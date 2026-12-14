import { expect, test } from 'vitest';

import { requireDelivery } from '../scripts/pptx/delivery';
import { createPresentation } from '../scripts/pptx/nativeDeck';
import { openPresentation } from '../scripts/pptx/nativePackage';
import { preparePlan } from '../scripts/pptx/plan';
import { Billing, calculateQuotes } from '../scripts/pptx/quotes';
import { expandRecipe, Recipe } from '../scripts/pptx/recipes';
import { testNativeEdits } from '../scripts/pptx/verify';
import { readSlides } from '../src/renderer/services/office/slides/slidesAgentOperations';

const source = [
  '两间教室各用六天，预算 1.2 万元。两家服务均满足要求。',
  '海风按每间每天 960 元计费，包含安装。可选加急需另付 360 元。',
  '松山每间每天 850 元，每间运费 650 元。季度续用另有优惠。',
  '仅确认询价。周一由教务核实教室，周三由财务核对发票。两项齐备后另行审批。',
];
const docs = (data = source) => new Map([['brief', Buffer.from(data.join('\r\n'))]]);
const first = { name: '海风', line: 2, fees: [{ name: '服务费', amount: 960, per: Billing.Both, excerpt: '每间每天 960 元' }],
  included: ['包含安装'], excluded: ['可选加急需另付 360 元'] };
const second = { name: '松山', line: 3, fees: [{ name: '服务费', amount: 850, per: Billing.Both, excerpt: '每间每天 850 元' },
  { name: '运费', amount: 650, per: Billing.Unit, excerpt: '每间运费 650 元' }], excluded: ['季度续用另有优惠'] };
const memo = {
  recipe: Recipe.Quote, title: '短期教学服务比价', audience: '年级组', credit: '询价记录',
  units: 2, periods: 6, unit: '间', period: '天', budget: 12000, comparable: '两家服务均满足要求',
  scopeLine: 1, actionLine: 4, decision: '仅确认询价', gate: '两项齐备后另行审批',
  actions: [{ title: '周一', body: '教务核实教室' }, { title: '周三', body: '财务核对发票' }],
  options: [first, second],
};

test('orders by comparable charges and retains the owner and exact source of each exclusion', async () => {
  const plan = preparePlan(expandRecipe(memo, docs()), undefined, undefined, docs());
  const expanded = await createPresentation(plan);
  const pages = readSlides(openPresentation(expanded.bytes)).slides;
  expect(plan.coverage.sources.map(o => o.line)).toEqual([1, 4, 3, 2]);
  expect(pages[0].shapes.map(s => s.text).join(' ')).toContain('优先复核松山');
  expect(pages[0].notes).toContain('少 20 元');
  expect(pages[1].shapes.find(s => s.table)!.table![1]).toEqual(['松山', '11,500', '95.83%', '预算结余 500 元']);
  expect(pages[2].shapes.find(s => s.table)!.table![2]).toEqual(['松山', '运费', '每间', '650', '2', '1,300']);
  const terms = pages[3].shapes;
  expect(terms.find(s => s.name === 'explanation-1')!.text).toContain('季度续用另有优惠');
  expect(terms.find(s => s.name === 'explanation-2')!.text).not.toContain('季度');
  expect(pages[3].notes).toContain('超过 500 元才会超支');
  expect(pages[4].notes).toContain(memo.gate);
  expect(requireDelivery(expanded.bytes, { pages: '5', notes: '2', expect: ['2:table', '3:table'] }).blocked).toBe(false);
  expect(testNativeEdits(expanded.bytes)).toMatchObject({ table: 2 });
});

test('rejects swapped offers, claimed excerpts from a different owner and unsupported approval terms', () => {
  const check = (change: object) => calculateQuotes({ ...memo, ...change }, docs());
  expect(() => check({ options: [first, { ...second, line: 2 }] })).toThrow('one option');
  expect(() => check({ options: [{ ...first, excluded: second.excluded }, second] })).toThrow('exact excerpt');
  expect(() => check({ options: [first, { ...second, fees: second.fees.slice(0, 1) }] })).toThrow('every price');
  expect(() => check({ options: [{ ...first, fees: [{ ...first.fees[0], amount: 60, excerpt: '60 元' }] }, second] })).toThrow('exact excerpt');
  expect(() => check({ gate: '无须审批' })).toThrow('exact excerpt');
  expect(() => check({ units: 3 })).toThrow('quantities');
  expect(() => check({ budget: 1.2 })).toThrow('budget');
  expect(() => check({ options: [{ ...first, fees: [...first.fees, ...first.fees] }, second] })).toThrow('Repeated');
  expect(() => check({ options: [{ ...first, fees: [{ ...first.fees[0], per: Billing.Once }] }, second] })).toThrow('scope');
  expect(() => check({ options: [{ ...first, fees: [{ ...first.fees[0], amount: 60 }] }, second] })).toThrow('price');
  expect(() => check({ options: [{ ...first, fees: [{ ...first.fees[0], amount: 360, excerpt: first.excluded[0] }] }, second] })).toThrow('price');
});

test('prevents multiplying a single-dimension fee by both quantities', () => {
  const fee = second.fees[1];
  const check = (excerpt: string, per: typeof Billing[keyof typeof Billing]) => {
    const options = [first, { ...second, fees: [second.fees[0], { ...fee, excerpt, per }] }];
    return calculateQuotes({ ...memo, options }, docs(source.map(line => line.replace(fee.excerpt, excerpt))));
  };
  expect(() => check('每间运费 650 元', Billing.Both)).toThrow('scope');
  expect(() => check('每天运费 650 元', Billing.Both)).toThrow('scope');
  expect(() => check('每间一次性运费 650 元', Billing.Period)).toThrow('scope');
  expect(check('每间一次性运费 650 元', Billing.Unit).owners[0].total).toBe(1150000n);
  expect(check('每天运费 650 元', Billing.Period).owners[1].total).toBe(1410000n);
  expect(check('一次性运费 650 元', Billing.Once).owners[0].total).toBe(1085000n);
});

test('a precise scope noun may have a documented shorter billing unit but not an unrelated one', () => {
  const renamed = docs(source.map(line => line.replace('两间教室', '两个校区').replaceAll('每间', '每区')));
  const renamedOffers = [first, second].map(o => ({ ...o, fees: o.fees.map(f => ({ ...f, excerpt: f.excerpt.replace('每间', '每区') })) }));
  const check = (scopeUnit: string, unit: string) => calculateQuotes({ ...memo, scopeUnit, unit, options: renamedOffers }, renamed);
  expect(check('校区', '区').owners[0].total).toBe(1150000n);
  expect(() => check('校区', '楼')).toThrow('quantities');
  expect(() => check('街区', '区')).toThrow('quantities');
  expect(() => check('校区', '校区')).toThrow('scope');
});

test('uses integer cents, separates the denominators and does not pick an arbitrary winner on a tie', async () => {
  const changed = (price: number, ceiling = 12000) => {
    const revised = docs(source.map(s => s.replace('960', String(price)).replace('1.2 万元', ceiling + ' 元')));
    const opts = [{ ...first, fees: [{ ...first.fees[0], amount: price, excerpt: '每天 ' + price + ' 元' }] }, second];
    return preparePlan(expandRecipe({ ...memo, pages: 6, budget: ceiling, options: opts }, revised), undefined, undefined, revised);
  };
  const precise = changed(900.05);
  expect(precise.pages[0].notes).toContain('10,800.60');
  const limit = (await createPresentation(precise)).bytes;
  const slide = readSlides(openPresentation(limit)).slides[4];
  expect(slide.shapes.find(s => s.name === 'body')!.text).toContain('90.01%\n余额占报价 11.10%');
  expect(changed(900, 8000).pages[0].title).toContain('均超预算');
  expect(changed(900, 10800).pages[3].kicker).toContain('任何净增支');
  const equality = docs(source.map(s => s.replace('960', '950').replace('650', '600')));
  const options = [{ ...first, fees: [{ ...first.fees[0], amount: 950, excerpt: '每天 950 元' }] },
    { ...second, fees: [second.fees[0], { ...second.fees[1], amount: 600, excerpt: '运费 600 元' }] }];
  const tie = preparePlan(expandRecipe({ ...memo, options }, equality), undefined, undefined, equality);
  expect(tie.pages[0].title).toContain('并列最低');
});
