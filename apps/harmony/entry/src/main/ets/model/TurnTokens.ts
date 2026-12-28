interface TokenEstimates {
  uncachedInput:string;
  cacheRead:string;
  cacheWrite:string;
  output:string;
  cacheSavings:string;
  pricingPeriod?:string;
}

export interface TurnTokens {
  uncachedInputTokens:number;
  cacheReadTokens:number;
  cacheWriteTokens:number;
  outputTokens:number;
  sessionTpsTenths?:number;
  estimates?:TokenEstimates;
}

export interface TokenRow {
  label:string;
  value:string;
  amount?:string;
  count?:number;
}

export function tokenRows(item?:TurnTokens):TokenRow[] {
  if (!item) return [];
  const counts = [item.uncachedInputTokens, item.cacheReadTokens, item.cacheWriteTokens, item.outputTokens];
  if (!counts.every(value => Number.isInteger(value) && value >= 0 && value <= 2147483647)) return [];
  const total = counts.reduce((sum, value) => sum + value, 0);
  if (!total) return [];
  const e = item.estimates;
  const costs = e && [e.uncachedInput, e.cacheRead, e.cacheWrite, e.output, e.cacheSavings]
    .every(value => typeof value === 'string' && /^(0|[1-9][0-9]{0,11})\.[0-9]{2}$/.test(value)) ? e : undefined;
  const rows:TokenRow[] = [
    { label:'本轮 Token', value:total.toLocaleString(), amount:costs ? '预估积分' : undefined },
    { label:'新输入', count:counts[0], value:counts[0].toLocaleString(), amount:costs?.uncachedInput },
    { label:'缓存读取', count:counts[1], value:counts[1].toLocaleString(), amount:costs?.cacheRead }
  ];
  if (counts[2]) rows.push({ label:'缓存写入', count:counts[2], value:counts[2].toLocaleString(), amount:costs?.cacheWrite });
  rows.push({ label:'输出', count:counts[3], value:counts[3].toLocaleString(), amount:costs?.output });
  if (costs && costs.cacheSavings !== '0.00') rows.push({ label:'缓存节省', value:costs.cacheSavings, amount:'积分' });
  const period = costs?.pricingPeriod;
  if (period === 'peak' || period === 'off_peak' || period === 'mixed') {
    rows.push({ label:'计价时段', value:period === 'peak' ? '高峰时段计价' : period === 'off_peak' ? '空闲时段计价' : '混合时段计价' });
  }
  const rate = item.sessionTpsTenths;
  if (rate && Number.isInteger(rate) && rate > 0 && rate <= 2147483647) {
    rows.push({ label:'会话生成速度', value:String(rate / 10) + ' tok/s' });
  }
  return rows;
}

export function compactTokens(count:number, language:string):string {
  if (count < 10000) return count.toLocaleString('en-US') + ' Token';
  if (language.startsWith('zh')) return Number((count / 10000).toFixed(2)) + ' 万 Token';
  if (count >= 1e9) return Number((count / 1e9).toFixed(1)) + 'B Token';
  if (count >= 1e6) return Number((count / 1e6).toFixed(1)) + 'M Token';
  return Number((count / 1e3).toFixed(1)) + 'K Token';
}
