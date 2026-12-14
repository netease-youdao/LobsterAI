import { type MetricCatalog, MetricDisplay, MetricOp, type MetricToken, type MetricValues } from './metrics';

export const DecisionRisk = {
  Target: 'targetVerdict', Trend: 'trendVerdict', Budget: 'budgetVerdict', Rank: 'rankVerdict',
} as const;
export type DecisionRisk = typeof DecisionRisk[keyof typeof DecisionRisk];

const claim = {
  [DecisionRisk.Trend]: /(?:增长|回落|下滑|减少|增加|上涨|上升|下降|下跌|转正|转负|反弹|持平|\b(?:up|down|rise|fell|rose|increase[ds]?|decrease[ds]?|flat)\b)/i,
  [DecisionRisk.Target]: /(?:达标|未达|超额|低于目标|高于目标|超过目标|达到目标|完成目标|差[额距]?为正|没完成|\b(?:met|missed|above|exceeded|below|on)\s+(?:the )?(?:goal|target)\b)/i,
  [DecisionRisk.Budget]: /(?:超支|超出预算|超过预算|预算内|预算外|结余|预算够|预算不足|尚余|\b(?:over|under|within|on) budget\b)/i,
  [DecisionRisk.Rank]: /(?:优先|首选|先查|先核查|排名|第一|最高|最低|最大|最小|领先|\b(?:prioriti[sz]e|first|leads?|highest|lowest)\b)/i,
};

// Punctuation delimits a claim. A changed number next to unrelated prose in another
// sentence must not cause a rejection. Only inspect fixed text, never a computed verdict.
function nearby(literals: string[], index: number) {
  const stop = /[。！？；\n;]|[.!?]\s/;
  return literals[index].split(stop).pop()!.slice(-24) + ' ' + literals[index + 1].split(stop)[0].slice(0, 24);
}

function rankGroup(catalog: MetricCatalog, key: string, values: MetricValues) {
  return catalog[key].inputs!.filter(id => values.get(id) === values.get(key)).sort().join('/');
}

/** Pause a linked change if it flips a boundary beside a *fixed* conclusion.
 * Never guess how to rewrite a sentence or change an unrelated number. */
export function fixedDecision(tokens: MetricToken[], literals: string[], catalog: MetricCatalog,
  before: MetricValues, after: MetricValues): DecisionRisk | undefined {
  if (before === after) return;
  for (const [i, { key, mode }] of tokens.entries()) {
    const metric = catalog[key];
    const from = before.get(key), to = after.get(key);
    const context = nearby(literals, i);
    if (metric.op === MetricOp.Ranked && (mode === MetricDisplay.Plain || mode === MetricDisplay.Fixed)
      && rankGroup(catalog, key, before) !== rankGroup(catalog, key, after) && claim[DecisionRisk.Rank].test(context)) return DecisionRisk.Rank;
    if (from === to || mode === MetricDisplay.Trend || mode === MetricDisplay.FixedTrend
      || mode === MetricDisplay.Budget || mode === MetricDisplay.Target
      || mode === MetricDisplay.Comparison || mode === MetricDisplay.Status) continue;
    const crosses = (threshold: number) => from == null || to == null || Math.sign(from - threshold) !== Math.sign(to - threshold);
    const ratio = metric.op === MetricOp.Share || (!metric.op && metric.unit === '%');
    if (metric.op === MetricOp.Growth && crosses(0) && claim[DecisionRisk.Trend].test(context)) return DecisionRisk.Trend;
    if (ratio ? crosses(100) : metric.op === MetricOp.Difference && crosses(0)) {
      if (claim[DecisionRisk.Target].test(context)) return DecisionRisk.Target;
      if (claim[DecisionRisk.Budget].test(context)) return DecisionRisk.Budget;
    }
  }
}

export function sentenceCount(notes: string): number {
  // Count utterances, not decimal points, quoted node labels, or a generated source inventory.
  const text = notes.replace(/^(?:资料依据|Sources) {2}.*$/gm, '').trim();
  return text.split(/[。！？!?]+(?![」』”"])|[.](?=\s|$)/u).filter(s => s.trim().length).length;
}
