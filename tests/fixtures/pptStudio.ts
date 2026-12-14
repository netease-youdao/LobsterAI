import { Claim } from '../../scripts/pptx/evidence';
import { ChartType, Kind, Mode, Theme } from '../../scripts/pptx/plan';
import { digest } from '../../scripts/pptx/templateInventory';
import { MetricOp } from '../../src/shared/pptCreation/metrics';

export const quotes = Buffer.from('项目,甲,乙,单位\n现场支持,14000,3000,元\n基础设备,84000,77000,元\n培训与迁移,11000,26000,元');
const term = '现场支持按年度报价，均含两次上门。';
const unknown = '两家均未约定额外服务的单价。';
export const minutes = Buffer.from(['阅览室自助借还设备询价记录', term, unknown].join('\n'));

/** A fixed six-page decision with an optional item that becomes mandatory in the next version. */
export function purchasePlan(required: boolean, mode: Mode = Mode.Talk) {
  const unit = '万元';
  const origin = (row: string, column: string) => ({ label: column + row, unit, source: { table: 'offers', row, column, convertFrom: '元' } });
  const totals = (k: string, name: string) => ({
    label: name + '年度支出', unit, op: MetricOp.Sum, inputs: [k + '1', k + '2', ...(required ? [k + '3'] : [])],
  });
  const cited = (line: number, excerpt: string) => ({ document: 'terms', title: '询价记录', line, excerpt, sha256: digest(minutes) });
  const scope = required ? '含两次上门服务' : '不含选配的上门服务';
  const reading = mode === Mode.Read;
  return {
    title: '阅览室设备比选', theme: Theme.Brief, mode,
    brief: { audience: '图书馆采购组', minutes: 10, decision: '确认现场支持范围', required: ['coverage', 'risk'] },
    evidence: { visits: cited(2, term), extra: cited(3, unknown) },
    pagination: { allowSplit: false, exactPages: 6 },
    tables: { offers: { key: '项目', unitColumn: '单位' } },
    metrics: {
      ax1: origin('基础设备', '甲'), ax2: origin('培训与迁移', '甲'), ax3: origin('现场支持', '甲'),
      bx1: origin('基础设备', '乙'), bx2: origin('培训与迁移', '乙'), bx3: origin('现场支持', '乙'),
      cap: { label: '年度预算上限', value: 10.8, unit },
      totalA: totals('ax', '甲'), totalB: totals('bx', '乙'),
      gapA: { label: '甲方案预算差额', unit, op: MetricOp.Difference, inputs: ['totalA', 'cap'] },
      gapB: { label: '乙方案预算差额', unit, op: MetricOp.Difference, inputs: ['totalB', 'cap'] },
    },
    pages: [
      { id: 'question', kind: Kind.Cover, title: '上门服务要列入采购吗？', kicker: '图书馆  /  阅览室自助借还设备',
        body: '在 {{cap|quantity}} 的年度预算内比较两份报价。\n本次测算' + scope + '。', source: '模拟询价  /  内部讨论',
        notes: '请先决定是否需要现场支持，再按同一范围比较设备报价。' },
      { id: 'gap', kind: Kind.Chart, title: '甲方案{{gapA|budget}}', body: '年度支出与预算上限，单位为万元',
        chart: { type: ChartType.Bar, labels: ['甲方案', '乙方案'],
          series: [{ name: '年度支出', values: ['{{totalA}}', '{{totalB}}'] }, { name: '预算上限', values: ['{{cap}}', '{{cap}}'] }] },
        focus: '{{totalB}}', caption: '乙方案年度支出（万元）\n{{gapB|budget}}', source: '模拟报价单  /  ' + scope,
        notes: '甲方案 {{totalA|quantity}}，{{gapA|budget}}。乙方案 {{totalB|quantity}}，{{gapB|budget}}。' },
      { id: 'details', kind: Kind.Table, title: '两份报价包含哪些服务？', body: '金额单位为万元。' + (reading ? '源表以元计，原值除以一万后加总。' : ''),
        rows: [['项目', '甲方案', '乙方案'], ['基础设备', '{{ax1}}', '{{bx1}}'], ['培训与迁移', '{{ax2}}', '{{bx2}}'],
          [required ? '现场支持（必选）' : '现场支持（未计入）', '{{ax3}}', '{{bx3}}'],
          ['年度支出', '{{totalA|fixed}}', '{{totalB|fixed}}'], ['年度预算上限', '{{cap}}', '{{cap}}']],
        source: '模拟报价单  /  ' + scope, notes: '各项报价由元换算为万元，单列的现场支持' + (required ? '计入' : '未计入') + '年度支出。' },
      { id: 'limits', kind: Kind.Compare, title: '上门次数有约定，超出后如何收费？',
        items: [{ title: '报价覆盖范围', body: term }, { title: '未决费用', body: unknown }],
        claims: [{ id: 'coverage', kind: Claim.Fact, text: term, refs: ['visits'] },
          { id: 'risk', kind: Claim.Fact, text: unknown, refs: ['extra'] }],
        notes: '请确认第三次上门的计费方式，不能把未报价的项目算作免费。' },
      { id: 'plan', kind: Kind.Timeline, title: '先核对服务边界，再安排试用', items: [
        { title: '询价确认', body: '补齐上门响应时间和额外服务单价。' },
        { title: '设备试用', body: '由值班员分别演示借书、归还和异常处理。' },
        { title: '采购复核', body: '按相同服务范围重算总额并核对年度预算。' },
      ], source: '建议流程  /  待讨论', notes: '询价阶段尚未作出采购承诺。演示失败的情况也要记录。' },
      { id: 'decision', kind: Kind.Closing, title: '请确认采购范围和试用安排', kicker: '采购组待决定',
        body: '本次' + scope + '。甲方案{{gapA|budget}}，乙方案{{gapB|budget}}。两家都需补报额外服务单价。',
        notes: '会上确认范围。报价同口径且完成试用后再定供应方。' },
    ],
  };
}

export function lessonPlan() {
  const source = '课堂练习  /  模拟借阅记录';
  return {
    title: '从借阅记录到统计表', theme: Theme.Lesson,
    metrics: {
      open: { label: '期初在借', value: 24, unit: '册' }, out: { label: '新借', value: 8, unit: '册' },
      back: { label: '归还', value: 5, unit: '册' },
      running: { label: '归还前在借', op: MetricOp.Sum, inputs: ['open', 'out'], unit: '册' },
      closing: { label: '期末在借', op: MetricOp.Difference, inputs: ['running', 'back'], unit: '册' },
    },
    pages: [
      { kind: Kind.Cover, title: '闭馆时，还有几本书在外？', kicker: '图书馆  /  新值班员第一课',
        body: '从一天的借还记录开始，学会核对期末在借量。', source, notes: '先请学员说说今天借出的书和现在借在外面的书有什么不同。' },
      { kind: Kind.Table, title: '先读一天的借还记录', rows: [['记录', '数量（册）', '时间范围'],
        ['期初在借', '{{open}}', '开馆时'], ['新借', '{{out}}', '当天'], ['归还', '{{back}}', '当天']],
        source, notes: '请先独立计算，停顿十秒再翻页。期末在借 {{closing|quantity}}。' },
      { kind: Kind.Decision, title: '期末在借等于期初加新借、减归还', focus: '{{closing}}', caption: '闭馆时仍在外的图书（册）',
        body: '{{open}} + {{out}} − {{back}} = {{closing}}。当天新借 {{out|quantity}}，期间新借量与期末在借量不同。',
        source, notes: '先解释期初在借，再解释期间的两种变化。' },
      { kind: Kind.Structure, title: '核对一条借阅记录要看三项', items: [
        { title: '图书编号', body: '同名书可能有多册，用册号区分。' }, { title: '事件时间', body: '以办理时间判断是否属于本次统计。' },
        { title: '办理状态', body: '核对借出或归还是否完成，撤销记录另行核查。' },
      ], source, notes: '让学员举一个同名书不能按书名去重的例子。' },
      { kind: Kind.Process, title: '出现差异，沿原始记录回查', items: ['读取记录', '核对册号', '检查状态', '更正原记录'].map(title => ({ title })),
        connections: [{ from: 1, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 4, when: '发现差异' }, { from: 4, to: 1, when: '再次核对' }],
        source: '若没有差异，在检查状态后完成统计', notes: '按顺时针走一遍。仅在确认有误并获得许可后才更正。' },
      { kind: Kind.Closing, title: '换你来完成闭馆核对', body: '列出期初在借、新借和归还。遇到差异时，说明你会先核对哪一条记录。', source,
        notes: '让学员演示一次复核，并说明如何记录无法确认的情况。' },
    ],
  };
}
