import { ChartType, Kind, Mode, Theme } from '../../scripts/pptx/plan';
import { MetricLanguage, MetricOp } from '../../src/shared/pptCreation/metrics';

export const reviewFixtures = [
  { area: '东区', stores: 128, months: [8, 9, 10, 11], actual: [82, 94, 100, 128], goals: [90, 100, 100, 120], corrected: 112 },
  { area: '北区', stores: 76, months: [3, 4, 5, 6], actual: [64, 81, 72, 70], goals: [70, 75, 75, 80], corrected: 80 },
  { area: '南区', stores: 92, months: [5, 6, 7, 8], actual: [86, 90, 95, 110], goals: [80, 85, 90, 108], corrected: 105 },
];

export function reviewPlan(scenario = 0) {
  const { area, stores, months, actual, goals } = reviewFixtures[scenario];
  const labels = months.map(m => m + ' 月');
  const last = labels[3], range = months[0] + ' 至 ' + last;
  const metrics: Record<string, unknown> = {};
  const unit = '万单';
  const source = '模拟数据  /  ' + area + '门店订单台账，' + range;
  for (const [i, month] of labels.entries()) {
    metrics['actual' + i] = { label: month + '实际订单', value: actual[i], unit };
    metrics['goal' + i] = { label: month + '订单目标', value: goals[i], unit };
    metrics['gap' + i] = { label: month + '差额', op: MetricOp.Difference, inputs: ['actual' + i, 'goal' + i], unit };
  }
  Object.assign(metrics, {
    allActual: { label: '累计实际', op: MetricOp.Sum, inputs: labels.map((_, i) => 'actual' + i), unit },
    allGoals: { label: '累计目标', op: MetricOp.Sum, inputs: labels.map((_, i) => 'goal' + i), unit },
    gap: { label: '累计差额', op: MetricOp.Difference, inputs: ['allActual', 'allGoals'], unit },
    growth: { label: last + '环比', op: MetricOp.Growth, inputs: ['actual3', 'actual2'] },
  });
  const targets = labels.map((_, i) => '{{goal' + i + '}}');
  const points = labels.map((_, i) => '{{actual' + i + '}}');
  return {
    title: area + '门店订单复盘', language: MetricLanguage.Chinese, theme: Theme.Brief, mode: scenario === 1 ? Mode.Read : Mode.Talk,
    metrics, pages: [
      { kind: Kind.Cover, title: area + '门店订单复盘', kicker: range + '   /   区域经营例会', body: '对照月度目标，决定下一轮需要核查的数据。', source: '模拟案例  ·  仅供试用',
        notes: '今日讨论两件事。订单是否达到目标，以及下一轮复盘需要补充哪些证据。' },
      { kind: Kind.Decision, title: last + '{{gap3|target}}', focus: '{{allActual}}', caption: range + '累计订单量（万单）',
        body: '四个月累计目标 {{allGoals|quantity}}，实际{{gap|target}}。', source,
        notes: last + '实际 {{actual3|quantity}}，目标 {{goal3|quantity}}，{{gap3|target}}。四个月累计 {{allActual|quantity}}，{{gap|target}}。' },
      { kind: Kind.Chart, title: last + '实际 {{actual3|quantity}}，目标 {{goal3|quantity}}', body: '各月已支付订单与目标对比，单位为万单',
        chart: { type: ChartType.Bar, labels, series: [{ name: '目标', values: targets }, { name: '实际', values: points }] },
        focus: '{{gap3|signed}}', caption: last + '差额（万单）', source, notes: '当月实际减目标为 {{gap3|signed}} 万单。' },
      { kind: Kind.Chart, title: last + '订单环比{{growth|trend}}', body: '各月实际订单，单位为万单',
        chart: { type: ChartType.Line, labels, series: [{ name: '实际', values: points }] },
        focus: '{{growth|percent}}', caption: '上月 {{actual2|quantity}}', source,
        notes: '从上月的 {{actual2|quantity}} 变为本月的 {{actual3|quantity}}，环比{{growth|trend}}。目前没有渠道拆分数据。' },
      { kind: Kind.Table, title: range + '累计{{gap|target}}', body: '差额按实际减目标计算，单位为万单',
        rows: [['月份', '目标', '实际', '差额'], ...labels.map((m, i) => [m, targets[i], points[i], '{{gap' + i + '|signed}}']),
          ['合计', '{{allGoals}}', '{{allActual}}', '{{gap|signed}}']], source,
        notes: '累计实际 {{allActual|quantity}}，目标 {{allGoals|quantity}}，差额 {{gap|signed}} 万单。' },
      { kind: Kind.Decision, title: '门店范围一致，渠道贡献仍待核实', focus: String(stores), caption: '家持续营业的门店',
        body: '只计入已支付且未取消的订单。现有台账没有分渠道数据，无法判断各渠道的贡献。', source,
        notes: '统计范围固定为 ' + stores + ' 家门店。排除期间新开门店与取消订单。' },
      { kind: Kind.Compare, title: '下一轮先查哪些数据？', items: [
        { title: '核查渠道构成', body: '补齐各渠道的支付与取消记录，核对每月订单变化来自哪里。' },
        { title: '核查门店差异', body: '按门店拆分实际和目标，判断差异集中在少数门店还是分布较广。' },
      ], source: '供讨论的核查建议', notes: '建议先确定数据负责人和可取得的明细，再安排核查顺序。' },
      { kind: Kind.Closing, title: '请确定核查顺序与负责人', kicker: '本次决议',
        body: range + '共完成 {{allActual|quantity}}，累计{{gap|target}}。建议优先补齐渠道明细，再复核门店差异。', source,
        notes: '请负责人确认优先事项和下次核查日期。累计{{gap|target}}，当前未对原因作判断。' },
    ],
  };
}

export const proposalFixtures = [
  { title: '沿河书展', date: '5 月 16 日至 17 日', venue: '河岸旧仓', audience: '让孩子来选绘本', invitation: '邀请家长和孩子在河岸旧仓一起选书，一起读完一个故事。', activity: '亲子共读', section: '绘本' },
  { title: '山城书集', date: '9 月 12 日至 13 日', venue: '山城会堂', audience: '和作者聊老街', invitation: '在山城会堂翻开地方志，请本地作者带读者重访一条老街。', activity: '作者对谈', section: '地方志' },
  { title: '夜间书市', date: '10 月 3 日至 4 日', venue: '南街长廊', audience: '下班后来读短篇', invitation: '在南街长廊留一张夜读桌，让年轻读者分享喜欢的段落。', activity: '夜读交流', section: '短篇小说' },
];

export function proposalPlan(scenario = 0) {
  const { title, date, venue, audience, invitation, activity, section } = proposalFixtures[scenario];
  const source = '虚构提案  /  场景插画仅作示意';
  return {
    title: title + '合作提案', theme: Theme.Story, mode: Mode.Talk, pages: [
      { kind: Kind.Cover, title, kicker: '阅读活动合作提案', body: invitation, source,
        image: { asset: 'venue', alt: '书展入口与露天书摊的概念插画' }, notes: date + '，拟在' + venue + '举办。请主办方确认合作位置与权益范围。' },
      { kind: Kind.Photo, title: audience, kicker: '读者体验', body: '支持一张' + section + '选书台，让读者从翻阅一本书开始，再参加' + activity + '。', source,
        image: { asset: 'readers', alt: '读者与一本打开的书' }, caption: '拟议活动  /  ' + activity, notes: '这是拟触达的观众。没有已确认的客流或转化数据。' },
      { kind: Kind.Process, title: '从选一本书到参加一场交流', kicker: '拟议现场动线', items: [
        { title: '入口领地图', body: '在导览台取一张地图，找到' + section + '选书区。' },
        { title: '书桌翻读', body: '读一段选文，挑出想要分享的一句话。' },
        { title: '阅读区交流', body: '参加' + activity + '，把选文讲给同桌的人听。' },
      ], source: venue + '  /  动线以现场踏勘为准', notes: '请主办方核对可用通道、现场容量与无障碍路线。' },
      { kind: Kind.Case, title: '选书台旁设立牌', kicker: '现场合作位置', body: '立牌标明支持方，放在不挡书名的一侧。读者拿起书，也能看到是谁支持了这张书桌。', source,
        image: { asset: 'stand', alt: '选书台与合作立牌的概念插画' }, caption: '立牌位置与尺寸待主办方确认', notes: '桌面只保留一个合作标识，确保读者能看到书名。' },
      { kind: Kind.Table, title: '三项拟交付权益', body: '主办方确认版面后，再约定制作与验收日期。', weights: [2, 4, 3],
        rows: [['位置', '合作内容', '交付凭证'], ['入口', '导览图列出支持方', '定稿文件'], ['书桌', '设置一块合作立牌', '现场照片'], ['活动', '开场致谢', '主持稿与流程单']],
        source: '虚构提案  /  待双方确认', notes: '凭证是约定的交付物，不代表已经完成。' },
      { kind: Kind.Closing, title: '先确认场地与合作范围', kicker: date + '   /   ' + venue,
        body: '请确认可用点位、活动时段和权益清单。客流与转化尚无依据，报价待范围确定后提供。', source: '虚构提案  /  供合作讨论',
        notes: '请主办方指定现场对接人，并约定踏勘时间。' },
    ],
  };
}
