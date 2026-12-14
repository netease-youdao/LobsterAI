/** Bounded expressions for source-backed figures. Documents never supply executable formula text. */
export const MetricOp = {
  Sum: 'sum', Scale: 'scale', Difference: 'difference', Growth: 'growth', Share: 'share', Ranked: 'ranked', Missing: 'missing',
} as const;
export type MetricOp = typeof MetricOp[keyof typeof MetricOp];
export const MetricDisplay = {
  Name: 'name', Leaders: 'leaders', Place: 'place', Plain: 'plain', Fixed: 'fixed', Signed: 'signed', Percent: 'percent',
  Target: 'target', Comparison: 'comparison', Budget: 'budget', Trend: 'trend', Quantity: 'quantity',
  Status: 'status', Rate: 'rate', Priority: 'priority', Shortfall: 'shortfall', FixedTrend: 'fixedtrend',
} as const;
export type MetricDisplay = typeof MetricDisplay[keyof typeof MetricDisplay];
export const MetricLanguage = { Chinese: 'zh', English: 'en' } as const;
export type MetricLanguage = typeof MetricLanguage[keyof typeof MetricLanguage];

export interface MetricDefinition {
  label: string;
  unit?: string;
  decimals?: number;
  op?: MetricOp;
  inputs?: string[];
  position?: number;
  basis?: string;
}
export type MetricCatalog = Record<string, MetricDefinition>;
export type MetricValues = Map<string, number | null>;
export const MAX_METRICS = 160;
const METRIC_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,47}$/;
export const validMetricKey = (key: string) => METRIC_KEY.test(key) && !Object.prototype.hasOwnProperty.call(Object.prototype, key);
export const validMetricNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;

function validLabel(label: unknown): label is string {
  return typeof label === 'string' && label.length > 0 && label.length <= 96 && !/[\u0000-\u001f{}]/.test(label);
}

export function validateMetricCatalog(raw: unknown): asserts raw is MetricCatalog {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length > MAX_METRICS) throw new Error('Invalid metric list.');
  for (const [key, entry] of Object.entries(raw)) {
    if (!validMetricKey(key) || !entry || !validLabel(entry.label) || (entry.unit !== undefined && !validLabel(entry.unit))
      || Object.keys(entry).some(field => !['label', 'unit', 'decimals', 'op', 'inputs', 'position', 'basis'].includes(field))
      || (entry.basis !== undefined && ((entry.op && entry.op !== MetricOp.Missing) || typeof entry.basis !== 'string' || !validMetricKey(entry.basis)))
      || (entry.position !== undefined && entry.op !== MetricOp.Ranked)
      || (entry.op === MetricOp.Ranked && (!Number.isInteger(entry.position) || entry.position < 1 || entry.position > (entry.inputs?.length ?? 0)))
      || (entry.decimals !== undefined && (!Number.isInteger(entry.decimals) || entry.decimals < 0 || entry.decimals > 6))) {
      throw new Error('Invalid metric definition.');
    }
    if (entry.op === undefined && entry.inputs === undefined) continue;
    if (!Object.values(MetricOp).includes(entry.op) || !Array.isArray(entry.inputs)
      || (entry.op === MetricOp.Sum || entry.op === MetricOp.Ranked ? !entry.inputs.length || entry.inputs.length > MAX_METRICS
        : entry.inputs.length !== (entry.op === MetricOp.Missing ? 0 : 2))
      || entry.inputs.some((id: unknown) => typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(raw, id))) {
      throw new Error('Invalid metric inputs for ' + key);
    }
  }
}

function decimalParts(value: number) {
  const [mantissa, exponent] = String(value).split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  return { digits: BigInt(integer + fraction), scale: fraction.length - Number(exponent ?? 0) };
}

/** A percentage is stored in points, so 6% contributes 0.06 times the amount. */
function scaleDecimal(amount: number, factor: number, percent: boolean) {
  const a = decimalParts(amount), b = decimalParts(factor);
  const value = Number((a.digits * b.digits) + 'e' + -(a.scale + b.scale + (percent ? 2 : 0)));
  if (!value && amount !== 0 && factor !== 0) throw new Error('Scaled value is too small.');
  return value;
}

/** Sum the decimal representations before converting back to a chart number. A cent of input precision
 * must not turn equality into a microscopic shortfall through repeated binary additions. */
function addDecimals(numbers: number[]) {
  if (numbers.every(Number.isSafeInteger)) return Number(numbers.reduce((sum, n) => sum + BigInt(n), 0n));
  const terms = numbers.map(decimalParts);
  const scale = Math.max(0, ...terms.map(item => item.scale));
  const total = terms.reduce((sum, term) => sum + term.digits * 10n ** BigInt(scale - term.scale), 0n);
  return Number(total + 'e-' + scale);
}

/** Keep unrounded values until display. Unknown ratios (including a zero denominator) stay unknown. */
export function evaluateMetrics(catalog: MetricCatalog, inputs: ReadonlyMap<string, number>): MetricValues {
  return evaluateMetricSet(catalog, inputs).values;
}

/** A chart shares one numeric scale. Resolve inherited units with the same rules as the calculation. */
export function evaluateMetricSet(catalog: MetricCatalog, inputs: ReadonlyMap<string, number>) {
  validateMetricCatalog(catalog);
  const values: MetricValues = new Map();
  const units = new Map<string, string>();
  const visiting = new Set<string>();
  const scopes = new Map<string, Set<string>>();
  function resolve(key: string): number | null {
    if (values.has(key)) return values.get(key)!;
    if (visiting.has(key)) throw new Error('Metric cycle at ' + key);
    visiting.add(key);
    const metric = catalog[key];
    const keys = metric.inputs ?? [];
    const args = keys.map(resolve);
    const factorUnit = units.get(keys[1]);
    if (metric.op === MetricOp.Scale) {
      if (factorUnit !== '' && factorUnit !== '%') throw new Error('Expected a dimensionless factor or percentage for ' + key);
    } else if (new Set(keys.map(id => units.get(id))).size > 1) throw new Error('Incompatible units for ' + key);
    const ratio = metric.op === MetricOp.Growth || metric.op === MetricOp.Share;
    const unit = ratio ? '%' : keys.length ? units.get(keys[0])! : metric.unit ?? '';
    const bases = new Set(keys.flatMap(id => [...scopes.get(id)!]));
    if (metric.basis) bases.add(metric.basis);
    scopes.set(key, bases);
    if (metric.unit !== undefined && metric.unit !== unit) throw new Error('Unexpected output unit for ' + key);
    units.set(key, unit);
    let value: number | null;
    if (!metric.op) {
      const raw = inputs.get(key);
      if (!validMetricNumber(raw)) throw new Error('Missing or invalid input for ' + key);
      value = raw;
    } else if (args.includes(null) || bases.size > 1) value = null;
    else {
      const [a, b] = args as number[];
      switch (metric.op) {
        case MetricOp.Missing: value = null; break;
        case MetricOp.Ranked:
          if (new Set(keys.map(id => catalog[id].label)).size !== keys.length) throw new Error('Ranking requires unique labels.');
          value = (args as number[]).slice().sort((x, y) => y - x)[metric.position! - 1];
          break;
        case MetricOp.Sum: value = addDecimals(args as number[]); break;
        case MetricOp.Scale: value = scaleDecimal(a, b, factorUnit === '%'); break;
        case MetricOp.Difference: value = addDecimals([a, -b]); break;
        case MetricOp.Growth: value = b > 0 ? addDecimals([a, -b]) / b * 100 : null; break;
        case MetricOp.Share: value = b !== 0 ? a / b * 100 : null; break;
      }
      if (value !== null && !validMetricNumber(value)) throw new Error('Metric out of range: ' + key);
    }
    visiting.delete(key);
    values.set(key, value);
    return value;
  }
  for (const key of Object.keys(catalog)) resolve(key);
  return { values, units };
}

const decimalFormats = new Map<number, Intl.NumberFormat>();
function roundedValue(value: number, precision: number): number {
  let format = decimalFormats.get(precision);
  if (!format) {
    format = new Intl.NumberFormat('en-US', { maximumFractionDigits: precision, useGrouping: false });
    decimalFormats.set(precision, format);
  }
  return Number(format.format(value));
}

export function displayMetric(value: number | null, metric: MetricDefinition, mode: MetricDisplay, language: MetricLanguage,
  context?: { catalog: MetricCatalog; values: MetricValues }): string {
  const zh = language === MetricLanguage.Chinese;
  const ratio = metric.op === MetricOp.Growth || metric.op === MetricOp.Share;
  if (((mode === MetricDisplay.Target || mode === MetricDisplay.Comparison || mode === MetricDisplay.Budget
      || mode === MetricDisplay.Status) && metric.op !== MetricOp.Difference)
    || ((mode === MetricDisplay.Trend || mode === MetricDisplay.FixedTrend) && metric.op !== MetricOp.Growth)
    || (mode === MetricDisplay.Shortfall && (metric.op !== MetricOp.Ranked || metric.position !== 1
      || !context || !metric.inputs?.every(key => context.catalog[key].op === MetricOp.Difference)))
    || ((mode === MetricDisplay.Percent || mode === MetricDisplay.Rate) && !ratio && metric.unit !== '%')) {
    throw new Error('This metric cannot be displayed as ' + mode + '.');
  }
  if (value === null && metric.op === MetricOp.Missing) return zh ? '待补' : 'Missing';
  if (value === null) return zh ? '不可比' : 'N/A';
  if (mode === MetricDisplay.Name || mode === MetricDisplay.Place || mode === MetricDisplay.Leaders || mode === MetricDisplay.Priority) {
    if (metric.op !== MetricOp.Ranked || !context || ((mode === MetricDisplay.Leaders || mode === MetricDisplay.Priority) && metric.position !== 1)) {
      throw new Error('Select a ranked metric for ' + mode);
    }
    const score = (key: string) => context.values.get(key)!;
    const keys = [...metric.inputs!].sort((a, b) => score(b) - score(a));
    const matches = keys.filter(key => score(key) === value);
    if (mode === MetricDisplay.Name) return context.catalog[keys[metric.position! - 1]].label;
    const place = keys.findIndex(key => score(key) === value) + 1;
    if (mode === MetricDisplay.Place) return (matches.length > 1 ? (zh ? '并列 ' : 'T-') : '') + place;
    const names = matches.map(key => context.catalog[key].label).join(zh ? '、' : ', ');
    if (mode === MetricDisplay.Priority) {
      if (!metric.inputs!.every(key => context.catalog[key].op === MetricOp.Difference)) throw new Error('Rank target minus actual for priority.');
      if (value <= 0) return zh ? '各期均达标' : 'All periods met target';
      if (matches.length > 1) return zh ? names + '缺口并列最大' : names + ' tie for the largest shortfall';
      return zh ? '先核查' + names : 'Check ' + names + ' first';
    }
    return names + (matches.length > 1 ? (zh ? '并列第一' : ' tied for first') : (zh ? '领先' : ' leads'));
  }
  const precision = metric.decimals ?? (ratio ? 1 : 2);
  const rounded = roundedValue(value, precision);
  const tiny = !rounded && value !== 0;
  const magnitude = tiny ? '<' + (10 ** -precision).toFixed(precision) : String(Math.abs(rounded));
  const signed = (rounded > 0 ? '+' : '') + String(rounded);
  const suffix = ratio || metric.unit === '%' ? '%' : metric.unit ? ' ' + metric.unit : '';
  const quantity = magnitude + suffix;
  switch (mode) {
    case MetricDisplay.Plain: return String(rounded);
    case MetricDisplay.Fixed: return rounded.toFixed(precision);
    case MetricDisplay.Rate: return rounded.toFixed(precision) + '%';
    case MetricDisplay.Shortfall:
      if (value <= 0) return zh ? '没有单期缺口' : 'No period fell short';
      return zh ? '最大单期缺口为 ' + quantity : 'Largest shortfall: ' + quantity;
    case MetricDisplay.Status: return zh ? (value >= 0 ? '达标' : '未达标') : (value >= 0 ? 'met target' : 'missed target');
    case MetricDisplay.Quantity: return String(rounded) + suffix;
    case MetricDisplay.Signed: return signed;
    case MetricDisplay.Percent: return (metric.op === MetricOp.Growth ? signed : String(rounded)) + '%';
    case MetricDisplay.Comparison: {
      if (!context || metric.inputs?.length !== 2) throw new Error('Select two metrics to compare.');
      const [left, right] = metric.inputs.map(id => context.catalog[id].label);
      if (left === right) throw new Error('A comparison requires distinct labels.');
      if (!value) return zh ? left + '与' + right + '持平' : left + ' equals ' + right;
      const delta = metric.unit === '%' ? magnitude + (zh ? ' 个百分点' : ' percentage points') : quantity;
      if (zh) return left + '比' + right + (value > 0 ? '高 ' : '低 ') + delta;
      return left + ' is ' + delta + (value > 0 ? ' higher than ' : ' lower than ') + right;
    }
    case MetricDisplay.Budget:
      if (!rounded && !tiny) return zh ? '恰好用完预算' : 'on budget';
      if (zh) return (value > 0 ? '超出预算 ' : '预算结余 ') + quantity;
      return quantity + (value > 0 ? ' over budget' : ' under budget');
    case MetricDisplay.Target:
      if (!rounded && !tiny) return zh ? '达到目标' : 'on target';
      if (zh) return (value > 0 ? '超过目标 ' : '低于目标 ') + quantity;
      return quantity + (value > 0 ? ' above target' : ' below target');
    case MetricDisplay.Trend:
    case MetricDisplay.FixedTrend: {
      const fixed = mode === MetricDisplay.FixedTrend;
      if (!rounded && !tiny) return (zh ? '持平' : 'flat') + (fixed ? ' ' + rounded.toFixed(precision) + '%' : '');
      const change = fixed && !tiny ? Math.abs(rounded).toFixed(precision) : magnitude;
      return (zh ? (value > 0 ? '增长 ' : '下降 ') : (value > 0 ? 'up ' : 'down ')) + change + '%';
    }
  }
}

export interface MetricToken {
  key: string;
  mode: MetricDisplay;
}

export function metricTokens(pattern: string): MetricToken[] {
  const tokens: MetricToken[] = [];
  const rest = pattern.replace(/\{\{([A-Za-z][A-Za-z0-9_]{0,47})(?:\|([a-z]+))?\}\}/g, (_match, key: string, mode: MetricDisplay = MetricDisplay.Plain) => {
    if (!validMetricKey(key) || !Object.values(MetricDisplay).includes(mode)) throw new Error('Unsupported metric format.');
    tokens.push({ key, mode });
    return '';
  });
  if (rest.includes('{{') || rest.includes('}}')) throw new Error('Malformed metric token.');
  return tokens;
}

export function formatMetrics(pattern: string, catalog: MetricCatalog, values: MetricValues, language: MetricLanguage): string {
  const tokens = metricTokens(pattern);
  let index = 0;
  return pattern.replace(/\{\{[^{}]+\}\}/g, () => {
    const { key, mode } = tokens[index++];
    if (!values.has(key)) throw new Error('Unknown metric: ' + key);
    return displayMetric(values.get(key)!, catalog[key], mode, language, { catalog, values });
  });
}

export function directMetric(pattern: string, allowFixed = false): string | undefined {
  const match = /^\{\{([A-Za-z][A-Za-z0-9_]{0,47})(?:\|(fixed))?\}\}$/.exec(pattern);
  return match && (!match[2] || allowFixed) ? match[1] : undefined;
}
