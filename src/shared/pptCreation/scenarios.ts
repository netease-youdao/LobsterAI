import { Audience, designId, Theme } from './designIds';

export { Audience, designId };

function scene(zh: string, en: string, story: string, guide: string, accent: string, example: string) {
  return { title: { zh, en }, guide: { zh: story, en: guide }, accent, example };
}

export const scenarios = {
  [Audience.Management]: scene('经营与管理', 'Executive review', '先给经营判断。并排展示同口径数据、单位和差额。区分观察与推断，再列验证方法、成本与需要拍板的资源。', 'Compare like periods, units and differences. Separate evidence from hypotheses. Ask for a decision with a test and its resource cost.', '006756', '月度经营复盘'),
  [Audience.Product]: scene('产品规划', 'Product planning', '从用户问题讲到证据、方案取舍、优先级与上线后的验证方式。', 'Show the user problem, evidence, options, priority and validation after launch.', '25469A', '新功能上线评审'),
  [Audience.Sales]: scene('销售与客户', 'Client pitch', '先给客户一次能亲自参与的体验，再用有出处的案例解释价值。区分已确认与拟议的范围、费用和下一步。', 'Demonstrate the experience, then show verified value. Separate confirmed and proposed scope, costs and actions.', '783978', '客户合作提案'),
  [Audience.Engineering]: scene('技术架构', 'Engineering', '从约束和瓶颈讲到架构对比、实测、故障风险与回退方案。', 'Outline constraints, bottlenecks, architecture alternatives, measurements, risks and rollback.', '185276', '系统迁移评审'),
  [Audience.Finance]: scene('财务与投资', 'Finance', '统一期间和单位，核对预算与实际、差异来源、情景假设和风险。', 'Align periods and units. Reconcile budget, actuals, variance, assumptions and risk.', '294B3D', '预算执行分析'),
  [Audience.Teaching]: scene('教育教学', 'Classroom', '从学习目标和常见误解切入，讲清概念，用例题、练习和反馈检验理解。', 'Teach from learning goals and misconceptions through worked examples, practice and feedback.', '7A411D', '课堂探究活动'),
  [Audience.Training]: scene('企业培训', 'Onboarding', '逐个对象展示状态和处理动作，再给练习和独立答案页。翻页后按相同顺序讲原因和易错点。核对数量，不自行增加制度或考核。', 'Show individual states and actions. Reveal the answers on a separate slide in the same order. Explain likely mistakes. Check counts without inventing policies.', '3A478F', '新人上岗培训'),
  [Audience.Research]: scene('科研与答辩', 'Research', '按研究问题、文献缺口、方法、结果、限制与后续研究组织，逐项核对引文。', 'Use research questions, gaps, methods, results, limitations and further work. Verify citations.', '614483', '研究课题答辩'),
  [Audience.Conference]: scene('大会与发布', 'Conference', '保留主办方封面、署名原位、赞助信息与结尾。用一个主张串起演示步骤、可核对的记录和结论。只采用已给时长，不带旧备注。', 'Keep the opening, original credit positions, sponsors and ending. Show the claim, live steps, a checkable record and conclusion. Never assume timing or reuse old notes.', '8E3241', '大会主题演讲'),
  [Audience.Marketing]: scene('市场营销', 'Marketing', '用受众洞察、创意主张、传播节奏、预算与效果验证串起整稿。', 'Connect audience insight, creative proposition, channels, budget and measurement.', '8C3A1B', '品牌活动策划'),
  [Audience.Public]: scene('政务与正式汇报', 'Public sector', '交代政策依据、执行范围、阶段进展、问题和责任分工，注明文件出处与有效期。', 'Cite the basis and dates, scope, progress, open issues and responsibilities.', '852937', '专项工作汇报'),
  [Audience.Personal]: scene('述职与职业发展', 'Career review', '区分个人贡献与团队成果，用前后对比、案例、复盘和下一阶段目标说明成长。', 'Separate personal contributions from team results. Show outcomes, a case, learning and next goals.', '005D78', '年度述职'),
} as const;
export const directions = {
  [Theme.Brief]: { zh: '简明数据', en: 'Data brief' },
  [Theme.Story]: { zh: '现场叙事', en: 'Live story' },
  [Theme.Lesson]: { zh: '图解说明', en: 'Illustrated guide' },
};

const blend = (color: string, base: string, amount: number) => [0, 2, 4].map(i =>
  Math.round(parseInt(color.slice(i, i + 2), 16) * amount + parseInt(base.slice(i, i + 2), 16) * (1 - amount))
    .toString(16).padStart(2, '0')).join('').toUpperCase();

export const designs = Object.values(Audience).flatMap(role => Object.values(Theme).map(theme => ({
  id: designId(role, theme), role, theme,
  appearance: {
    ink: blend(scenarios[role].accent, theme === Theme.Story ? '1C1016' : '051523', theme === Theme.Story ? 0.57 : 0.37),
    muted: '445569', accent: scenarios[role].accent, highlight: 'EABF64',
    paper: theme === Theme.Story ? 'FFF9EE' : blend(scenarios[role].accent, 'FFFFFF', theme === Theme.Lesson ? 0.04 : 0.02),
    tint: theme === Theme.Story ? 'F6E5CC' : blend(scenarios[role].accent, 'FFFFFF', 0.11),
    darkOpeners: theme !== Theme.Lesson, darkPhotos: theme === Theme.Story,
    series: [scenarios[role].accent, '317296', '95570C'],
  },
})));

export function scenarioInstructions(role: Audience | undefined, theme: Theme | undefined, constrained: boolean, locale: 'zh' | 'en') {
  if (!role) return '';
  const s = scenarios[role];
  const lines = [s.guide[locale]];
  if (constrained) lines.push(locale === 'zh'
    ? '只在允许编辑的内容区组织表达，保留本次模板的固定对象、母版、页序和必要署名。无法兼容时说明冲突。'
    : 'Use editable regions only. Keep required artwork, masters, order and credits. Explain conflicts.');
  else if (theme) {
    const id = designId(role, theme);
    lines.push(locale === 'zh'
      ? '采用「' + s.title.zh + ' · ' + directions[theme].zh + '」设计，原生计划使用 design="' + id + '"。根据本次材料选页，不引入示例事实。'
      : 'Use ' + s.title.en + ' · ' + directions[theme].en + ' with design="' + id + '" in the native plan. Select slides from this brief only.');
  }
  return lines.join('\n');
}
