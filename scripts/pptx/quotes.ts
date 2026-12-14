import { createHash } from 'node:crypto';

import { z } from 'zod';

import { MetricLanguage } from '../../src/shared/pptCreation/metrics';
import { appearance } from '../../src/shared/pptCreation/style';
import { Claim, containsQuote } from './evidence';
import { Kind, Mode, Theme } from './plan';

export const QuoteRecipe = 'quote';
export const Billing = { Once: 'once', Unit: 'unit', Period: 'period', Both: 'both' } as const;
const text = (max: number) => z.string().trim().min(1).max(max).refine(s => !/[{}\u0000-\u001f]/.test(s));
const amount = z.number().nonnegative().max(1e11).refine(n => Math.round(n * 100) / 100 === n, 'Use yuan with up to two decimals.');
const count = z.int().min(1).max(10000);
const line = z.int().positive();
const spec = z.strictObject({
  recipe: z.literal(QuoteRecipe), title: text(36), audience: text(36), credit: text(22), pages: z.int().min(4).max(6).default(5),
  language: z.literal(MetricLanguage.Chinese).optional(), mode: z.enum(Mode).default(Mode.Read), appearance: appearance.optional(),
  scopeLine: line, comparable: text(48), units: count, periods: count, unit: text(6), scopeUnit: text(6).optional(), period: text(6), budget: amount,
  options: z.array(z.strictObject({
    name: text(14), line,
    fees: z.array(z.strictObject({ name: text(12), amount, per: z.enum(Billing), excerpt: text(96) })).min(1).max(6),
    included: z.array(text(44)).max(3).default([]), excluded: z.array(text(44)).max(3).default([]),
  })).min(2).max(3),
  actionLine: line, decision: text(64), gate: text(70),
  actions: z.array(z.strictObject({ title: text(20), body: text(52) })).min(1).max(3),
});

const cents = (amount: number) => BigInt(Math.round(amount * 100));
function money(value: bigint) {
  const n = value < 0n ? -value : value;
  return (value < 0n ? '−' : '') + (n / 100n).toLocaleString('en-US') + (n % 100n ? '.' + String(n % 100n).padStart(2, '0') : '');
}
function difference(balance: bigint) {
  return balance === 0n ? '恰好用完预算' : balance > 0n ? '预算结余 ' + money(balance) + ' 元' : '超出预算 ' + money(-balance) + ' 元';
}
function percent(num: bigint, den: bigint) {
  if (den <= 0n) return '不适用';
  const magnitude = num < 0n ? -num : num;
  const points = (magnitude * 10000n + den / 2n) / den;
  return (num < 0n ? '−' : '') + String(points / 100n) + '.' + String(points % 100n).padStart(2, '0') + '%';
}

/** Match complete monetary amounts, without taking a component of a signed amount,
 * percent, date, decimal, range of digits or price in a different unit. */
function prices(text: string) {
  const result: bigint[] = [];
  const source = text.normalize('NFKC').replace(/(?<=\d),(?=\d{3}(?:[^\d]|$))/g, '');
  for (const match of source.matchAll(/(?<![\d.,−+/-])(\d+)(?:\.(\d{1,6}))?\s*(万|千)?\s*元/g)) {
    if (match[1].length > 14) continue;
    const micros = BigInt(match[1] + (match[2] ?? '').padEnd(6, '0')) * BigInt(match[3] === '万' ? 10000 : match[3] ? 1000 : 1);
    if (micros % 10000n === 0n) result.push(micros / 10000n);
  }
  return result;
}

function hasCount(scope: string, value: number, unit: string) {
  const digits = '零一二三四五六七八九';
  const number = value < 10 ? digits[value] : value < 100
    ? (value < 20 ? '' : digits[Math.floor(value / 10)]) + '十' + (value % 10 ? digits[value % 10] : '') : '';
  const candidates = [String(value), number, ...(value === 2 ? ['两'] : [])].filter(Boolean);
  const normalized = scope.normalize('NFKC').replace(/\s/g, '');
  for (const candidate of candidates) {
    for (const measure of [unit, '个' + unit]) {
      const end = candidate + measure;
      for (let i = normalized.indexOf(end); i >= 0; i = normalized.indexOf(end, i + 1)) {
        if (!i || !/[\d.一二三四五六七八九十百千万零两+-]/.test(normalized[i - 1])) return true;
      }
    }
  }
  return false;
}

function excerpt(line: string, value: string, owner: string) {
  if (!containsQuote(line, value)) throw new Error('Use an exact excerpt from the stated line for ' + owner + ': ' + value);
  return value;
}

/** Narrow support for simple comparable RMB quotations. Do not infer a supplier
 * from proximity, assign optional costs to everybody, or automate a signing decision. */
export function calculateQuotes(input: unknown, docs: ReadonlyMap<string, Uint8Array>) {
  const c = spec.parse(input);
  const bytes = docs.get('brief');
  if (!bytes || bytes.length > 2 * 1024 * 1024) throw new Error('Use --source brief=FILE for the original quotation memo.');
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split(/\r\n?|\n/);
  const at = (n: number) => {
    if (!lines[n - 1]?.trim()) throw new Error('Missing source at line ' + n);
    return lines[n - 1];
  };
  const scope = at(c.scopeLine), budget = cents(c.budget);
  const limits = prices(scope);
  excerpt(scope, c.comparable, 'comparable scope');
  const scopeUnit = c.scopeUnit ?? c.unit;
  if (c.unit === c.period || !scopeUnit.endsWith(c.unit) || !hasCount(scope, c.units, scopeUnit)
    || !hasCount(scope, c.periods, c.period) || limits.length !== 1 || limits[0] !== budget) {
    throw new Error('Confirm both quantities with their units and the full budget on scopeLine.');
  }
  const action = at(c.actionLine);
  for (const value of [c.decision, c.gate, ...c.actions.flatMap(a => [a.title, a.body])]) excerpt(action, value, 'next step');
  const factors = { [Billing.Once]: 1, [Billing.Unit]: c.units, [Billing.Period]: c.periods, [Billing.Both]: c.units * c.periods };
  const names = c.options.map(o => o.name);
  const owners = c.options.map(o => {
    const line = at(o.line);
    if (!line.includes(o.name) || names.filter(name => line.includes(name)).length !== 1) {
      throw new Error('Each quoted line must identify exactly one option: ' + o.name);
    }
    const extras = [...o.included, ...o.excluded];
    for (const value of extras) excerpt(line, value, o.name);
    if (new Set(extras).size !== extras.length || new Set(o.fees.map(f => f.excerpt)).size !== o.fees.length) {
      throw new Error('Repeated or contradictory charge for ' + o.name);
    }
    const fees = o.fees.map(fee => {
      const quoted = prices(excerpt(line, fee.excerpt, o.name));
      if (quoted.length !== 1 || quoted[0] !== cents(fee.amount) || extras.some(e => e.includes(fee.excerpt) || fee.excerpt.includes(e))) {
        throw new Error('Use one separately billed price from ' + o.name + ' per excerpt.');
      }
      const position = line.indexOf(fee.excerpt);
      const delimiter = /[，。；、;\n]|,(?!\d{3}(?!\d))/;
      const clause = line.slice(0, position).split(delimiter).at(-1)! + fee.excerpt +
        line.slice(position + fee.excerpt.length).split(delimiter)[0];
      const normalized = clause.normalize('NFKC').replace(/\s/g, '');
      const per = (measure: string) => ['每', '每个', '/'].some(prefix => normalized.includes(prefix + measure));
      const perPeriod = per(c.period);
      const perUnit = per(c.unit) || per(scopeUnit);
      // A fee billed once per unit still scales by the units, never by the periods.
      const statedBasis = perUnit && perPeriod ? Billing.Both : perUnit ? Billing.Unit : perPeriod ? Billing.Period
        : /一次性|整个项目|只收一次|全程仅/.test(normalized) ? Billing.Once : undefined;
      if ((statedBasis ? fee.per !== statedBasis : fee.per !== Billing.Once || normalized.includes('每'))
        || /不计入|明确不采购|另选|本次不含|可选/.test(normalized)) {
        throw new Error('Check the billing scope for ' + o.name + ' ' + fee.name);
      }
      const factor = factors[fee.per];
      return { ...fee, factor, subtotal: BigInt(factor) * quoted[0] };
    });
    // Reconcile complete price lists, including the prices explicitly excluded.
    // A short substring of a larger price cannot be used to conceal an additional charge.
    const stated = prices(line).sort();
    const assigned = [...fees.map(f => cents(f.amount)), ...extras.flatMap(prices)].sort();
    if (stated.length !== assigned.length || stated.some((value, i) => value !== assigned[i])) {
      throw new Error('Account for every price exactly once on the source line for ' + o.name);
    }
    if (new Set(fees.map(f => f.name)).size !== fees.length) throw new Error('Use distinct fee names per option.');
    const total = fees.reduce((sum, fee) => sum + fee.subtotal, 0n);
    return { ...o, fees, total, balance: budget - total };
  }).sort((a, b) => a.total === b.total ? 0 : a.total < b.total ? -1 : 1);
  return { c, budget, owners, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export function quotePlan(input: unknown, docs: ReadonlyMap<string, Uint8Array>) {
  const { c, budget, owners, sha256 } = calculateQuotes(input, docs);
  const [first, second] = owners;
  const ties = owners.filter(o => o.total === first.total);
  const gap = second.total - first.total;
  const decision = first.balance < 0n ? '所有报价均超预算，建议重新询价'
    : ties.length > 1 ? ties.map(o => o.name).join('、') + '并列最低，需进一步比较' : '建议优先复核' + first.name + '的报价';
  const reason = gap > 0n ? '比' + second.name + '少 ' + money(gap) + ' 元' : '不能仅凭费用确定唯一选择';
  const cheapest = first.name + '合计 ' + money(first.total) + ' 元，' + difference(first.balance);
  const boundary = first.balance > 0n ? '净增支超过 ' + money(first.balance) + ' 元才会超支'
    : first.balance === 0n ? '任何净增支都会超支' : '至少需下调 ' + money(-first.balance) + ' 元';
  const scope = c.units + ' ' + (c.scopeUnit ?? c.unit) + ' × ' + c.periods + ' ' + c.period;
  const budgetText = '预算 ' + money(budget) + ' 元';
  const citation = (line: number, excerpt: string) => ({ document: 'brief', title: c.credit, sha256, line, excerpt });
  const fact = (key: string, text: string) => ({ id: key, text, kind: Claim.Fact, refs: [key] });
  const ownerId = (i: number) => 'offer' + i;
  const evidence = { scope: citation(c.scopeLine, c.comparable), next: citation(c.actionLine, c.gate),
    ...Object.fromEntries(owners.map((o, i) => [ownerId(i), citation(o.line, o.name)])) };
  const opening = { id: 'recommendation', role: 'recommendation', kind: Kind.Decision, title: decision, kicker: c.title + '   /   ' + c.audience,
    focus: money(first.total) + ' 元', caption: first.name + ' · ' + difference(first.balance),
    body: budgetText + '\n' + reason + '\n' + c.comparable + '\n' + c.decision,
    claims: [fact('scope', c.comparable)], notes: cheapest + '。' + decision + '，' + reason + '。' };
  const comparison = { id: 'comparison', kind: Kind.Table, title: '按同一范围比较总支出', body: scope + '   /   ' + budgetText,
    rows: [['方案', '总计（元）', '占预算', '预算核对'],
      ...owners.map(o => [o.name, money(o.total), percent(o.total, budget), difference(o.balance)])], weights: [19, 23, 20, 38],
    source: c.credit, notes: owners.map(o => o.name + '支出 ' + money(o.total) + ' 元').join('，') + '。' + boundary + '。' };
  const factors = { [Billing.Once]: '一次', [Billing.Unit]: '每' + c.unit, [Billing.Period]: '每' + c.period, [Billing.Both]: '每' + c.unit + '每' + c.period };
  const fees = owners.flatMap(o => o.fees.map(f => [o.name, f.name, factors[f.per], money(cents(f.amount)), String(f.factor), money(f.subtotal)]));
  if (fees.length > 8) throw new Error('Use a separate table per option for more than eight billable charges.');
  const formula = { id: 'fees', kind: Kind.Table, title: '每项费用按实际计费次数计算',
    kicker: scope + '   /   金额单位为元',
    rows: [['方案', '费用', '计费范围', '单价', '次数', '小计'], ...fees],
    claims: owners.map((o, i) => fact(ownerId(i), o.name)),
    notes: '逐项用单价乘以次数，再按方案汇总。' + owners.map(o => o.name + '合计 ' + money(o.total) + ' 元').join('，') + '。' };
  const boundaries = { id: 'terms', kind: Kind.Structure, title: '哪些费用已经计入，哪些不在范围内？',
    kicker: boundary, source: c.credit, items: owners.map(o => ({
      title: o.name + ' · ' + money(o.total) + ' 元',
      body: [...o.included, ...o.excluded.map(e => '不计入本次费用的项目为“' + e + '”')].join('。') || o.fees.map(f => f.name).join('、') + '计入总价',
    })), notes: '只计入本次要求的费用。' + boundary + '。' };
  const sensitivity = { id: 'limit', kind: Kind.Decision, title: boundary, kicker: first.name + '   /   ' + budgetText,
    focus: money(first.balance < 0n ? -first.balance : first.balance) + ' 元',
    caption: first.balance < 0n ? '当前预算缺口' : '当前可用余额',
    body: '报价占预算 ' + percent(first.total, budget) + '\n' + (first.total > 0n ?
      '余额占报价 ' + percent(first.balance, first.total) : '报价为零，不计算相对涨幅'),
    source: c.credit, notes: '预算与当前报价的差额决定是否超支。比较金额时应保留到分。' };
  const next = { id: 'next', kind: Kind.Structure, title: c.decision, items: [...c.actions, { title: '决策条件', body: c.gate }],
    claims: [fact('next', c.gate)], notes: c.gate };
  const pages = [opening, ...(c.pages >= 5 ? [comparison] : []), formula, boundaries, ...(c.pages === 6 ? [sensitivity] : []), next];
  return { title: c.title, mode: c.mode, appearance: c.appearance, theme: Theme.Brief, pages,
    evidence, brief: { audience: c.audience, decision: c.decision }, pagination: { allowSplit: false, exactPages: c.pages, maxRows: 8 } };
}
