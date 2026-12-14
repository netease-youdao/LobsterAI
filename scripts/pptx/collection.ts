import { z } from 'zod';

import { Audience, designs, directions, scenarios } from '../../src/shared/pptCreation/scenarios';
import { Arrangement, ChartType, Kind, type Page, Theme } from './plan';

export const CollectionRecipe = 'collection' as const;

// Sample copy belongs only to the explicit template catalogue. A normal plan with
// a design id never expands these examples or carries their figures into the deck.
const examples = {
  [Audience.Management]: ['周末客流集中在下午', '把一班人力移到午后', '接待完成率', '全天加人', '调班试行', '门店', '排班表', '工时超出预算', '记录客流', '调整班次', '复核工时'],
  [Audience.Product]: ['用户在设置页中途离开', '先提供可撤销的默认值', '配置完成率', '新增向导', '精简必填项', '产品组', '交互原型', '用户误改原设置', '访谈用户', '测试原型', '小流量上线'],
  [Audience.Sales]: ['客户反复核对多份报价', '先为一个区域统一报价', '报价确认率', '全面替换', '单区试用', '项目组', '范围确认单', '临时需求超出报价', '核对需求', '确认报价', '签收样单'],
  [Audience.Engineering]: ['高峰查询等待时间变长', '先迁移只读流量', '缓存命中率', '整体切换', '分批切流', '平台组', '回退清单', '新旧结果不一致', '记录基线', '双读校验', '逐级放量'],
  [Audience.Finance]: ['采购支出集中在季末', '按验收节点调整预算', '预算执行率', '均摊预算', '按期分配', '财务部', '预算明细', '验收日期跨期', '统一口径', '核对差异', '滚动预测'],
  [Audience.Teaching]: ['同样的份数未必一样大', '先让学生找出同一个整体', '课堂答对率', '直接数份', '先核对整体', '学习小组', '分数图示', '把不等分看成等分', '画出整体', '等分标记', '互相解释'],
  [Audience.Training]: ['工单交接时容易遗漏状态', '交接前逐单确认负责人', '交接正确率', '按总数交接', '逐单确认', '带教组', '交接记录', '已办工单重复派发', '查看状态', '指定接手人', '复述确认'],
  [Audience.Research]: ['窗边座位是否更受欢迎', '比较同一时段两区的使用率', '座位使用率', '问卷回忆', '定点观察', '课题组', '观察记录', '区域容量存在差异', '确定样本', '同步计数', '分析偏差'],
  [Audience.Conference]: ['现场观众看不清操作细节', '现场演示一次完整操作', '演示完成率', '连续讲解', '分步演示', '会务组', '彩排记录', '会场网络中断', '介绍问题', '放大演示', '邀请提问'],
  [Audience.Marketing]: ['新访客对活动规则有疑问', '在报名页展示参与示例', '报名完成率', '追加曝光', '简化报名', '市场组', '活动简报', '渠道样本重叠', '识别受众', '测试文案', '跟踪报名'],
  [Audience.Public]: ['社区申请材料需要反复补交', '提前公布一次性告知清单', '一次办结率', '增设窗口', '提前告知', '服务中心', '事项清单', '政策依据过期', '复核依据', '公示流程', '回访居民'],
  [Audience.Personal]: ['跨组评审多次延期', '我发起了评审前的材料预读', '按期评审率', '会上逐项阅读', '会前预读', '协作小组', '评审纪要', '个人与团队贡献混淆', '明确分工', '整理争议', '复盘协作'],
} as const;

export function collectionPlan(input: unknown) {
  const { design } = z.strictObject({ recipe: z.literal(CollectionRecipe), design: z.string() }).parse(input);
  const match = designs.find(d => d.id === design);
  if (!match) throw new Error('Unknown template design.');
  const { role, theme } = match;
  const scene = scenarios[role];
  const [problem, action, measure, a, b, owner, output, risk, first, second, third] = examples[role];
  const stack = theme === Theme.Brief ? Arrangement.Side : Arrangement.Stack;
  const body = scene.title.zh + '  /  ' + directions[theme].zh + '  ·  演示样稿';
  const source = '示例数据，使用前请替换';
  const headline: Page = { kind: Kind.Decision, title: problem, focus: b, caption: action, arrangement: stack };
  const choice: Page = { kind: Kind.Compare, title: '两种做法如何取舍', items: [
    { title: a, body: '先核对现有条件和可用资源' }, { title: b, body: action },
  ], arrangement: stack };
  const trend: Page = { kind: Kind.Chart, title: measure + '的变化', source, focus: '第四期', caption: '与第一期采用同一口径',
    arrangement: theme === Theme.Story ? Arrangement.Wide : Arrangement.Side,
    chart: { type: ChartType.Line, unit: '%', labels: ['第一期', '第二期', '第三期', '第四期'], series: [{ name: measure, values: [62, 68, 66, 75] }] } };
  const detail: Page = { kind: Kind.Table, title: '两组记录采用相同的核对步骤', source,
    arrangement: theme === Theme.Lesson ? Arrangement.Wide : stack,
    rows: [['组别', '核对项目', '记录', '状态'], ['甲组', first, output, '已核对'], ['乙组', first, output, '待核对']] };
  const stages = [first, second, third];
  const path: Page = { kind: Kind.Process, title: action, items: stages.map(title => ({ title })), arrangement: stack };
  const study: Page[] = role === Audience.Training ? [
    { kind: Kind.Section, title: '交接练习', body: '共 5 单，已办结 2 单，另外 3 单仍在处理。要移交几单？', notes: '先请学员写下每一单的状态。' },
    { kind: Kind.Decision, title: '仅移交仍在处理的工单', focus: '3 单', caption: '5 单减去已办结的 2 单，剩下 3 单要逐一确认接手人。', notes: '已办结 2 单无需重复派发。移交 3 单。' },
  ] : role === Audience.Teaching ? [
    { kind: Kind.Section, title: '哪一块更大？', body: '两张一样大的纸，甲取二分之一，乙取四分之一。' },
    { kind: Kind.Decision, title: '先比较相同的整体', focus: '甲更大', caption: '二分之一等于两个四分之一。' },
  ] : [
    { kind: Kind.Section, title: risk, body: '这种情况出现时，哪些判断需要重新验证？' },
    { kind: Kind.Decision, title: '回到原始记录核实', focus: output, caption: owner + '负责逐项核对差异并记录处理结果。', arrangement: stack },
  ];
  const opening = theme === Theme.Brief ? [headline, trend, detail, choice] : theme === Theme.Story
    ? [headline, choice, trend, detail] : [choice, headline, detail, trend];
  const pages: Page[] = [
    { kind: Kind.Cover, title: scene.example, body, notes: scene.guide.zh },
    ...opening,
    { kind: Kind.Section, title: '从' + first + '开始', body: '需要核对的指标是' + measure + '。' },
    path,
    { kind: Kind.Structure, title: '复核时需要三项信息', items: [{ title: '负责方', body: owner }, { title: '核对依据', body: output }, { title: '关注风险', body: risk }] },
    { kind: Kind.Chart, title: '两组的' + measure, source, focus: '同一时期', caption: '先核对样本范围，再解释差异。',
      arrangement: theme === Theme.Brief ? Arrangement.Wide : Arrangement.Side,
      chart: { type: ChartType.Bar, unit: '%', labels: ['甲组', '乙组'], series: [{ name: measure, values: [70, 80] }] } },
    ...study,
    { kind: Kind.Flow, title: '核对结果决定下一步', nodes: [{ row: 1, col: 1, title: first }, { row: 1, col: 2, title: '核对记录', emphasis: true },
      { row: 1, col: 3, title: second }, { row: 2, col: 2, title: '补充依据' }],
      connections: [{ from: 1, to: 2 }, { from: 2, to: 3, when: '一致' }, { from: 2, to: 4, when: '有差异' }] },
    { kind: Kind.Timeline, title: '从准备到复核', items: stages.map((step, i) => ({ title: ['准备期', '实施期', '复核期'][i], body: step })) },
    { kind: Kind.Table, title: owner + '的行动清单', rows: [['事项', '负责人', '完成时点'], ...stages.map((step, i) => [step, owner, ['开始前', '执行中', '结束后'][i]])] },
    { kind: Kind.Closing, title: action, body: '下一步由' + owner + '确认' + output + '。' },
  ];
  return { title: scene.example, design, pages };
}
