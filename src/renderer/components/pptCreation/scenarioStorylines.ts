import { Audience, scenarios } from '../../../shared/pptCreation/scenarios';
import type { LanguageType } from '../../services/i18n';

export interface Storyline {
  title: Record<LanguageType, string>;
  steps: Record<LanguageType, readonly string[]>;
}

const line = (title: Record<LanguageType, string>, zh: string[], en: string[]): Storyline => ({ title, steps: { zh, en } });
const scene = (role: Audience, en: string, zh: string[], enSteps: string[]) =>
  line({ zh: scenarios[role].example, en }, zh, enSteps);

export const autoStoryline = line(
  { zh: '按资料匹配结构', en: 'Built from your brief' },
  ['读懂资料', '判断受众', '选定结构', '匹配版式'],
  ['Read materials', 'Identify audience', 'Pick a structure', 'Match the layout'],
);

export const scenarioStorylines: Record<Audience, Storyline> = {
  [Audience.Management]: scene(Audience.Management, 'Monthly ops review',
    ['经营判断', '同口径对比', '观察与推断', '拍板资源'],
    ['The verdict', 'Like-for-like data', 'Evidence vs. inference', 'Decision ask']),
  [Audience.Product]: scene(Audience.Product, 'Launch review',
    ['用户问题', '证据', '方案取舍', '上线验证'],
    ['User problem', 'Evidence', 'Trade-offs', 'Post-launch check']),
  [Audience.Sales]: scene(Audience.Sales, 'Partnership proposal',
    ['现场体验', '案例与价值', '范围与费用', '下一步'],
    ['Hands-on demo', 'Proven value', 'Scope & cost', 'Next steps']),
  [Audience.Engineering]: scene(Audience.Engineering, 'Migration review',
    ['约束与瓶颈', '架构对比', '实测数据', '风险与回退'],
    ['Constraints', 'Architecture options', 'Benchmarks', 'Risk & rollback']),
  [Audience.Finance]: scene(Audience.Finance, 'Budget vs. actual',
    ['统一口径', '预算对实际', '差异来源', '情景与风险'],
    ['Aligned periods', 'Budget vs. actual', 'Variance drivers', 'Scenarios & risk']),
  [Audience.Teaching]: scene(Audience.Teaching, 'Classroom inquiry',
    ['学习目标', '概念讲解', '例题练习', '反馈检验'],
    ['Learning goals', 'Core concepts', 'Worked examples', 'Check & feedback']),
  [Audience.Training]: scene(Audience.Training, 'New-hire onboarding',
    ['状态与动作', '动手练习', '答案页', '易错点'],
    ['States & actions', 'Practice', 'Answer slide', 'Common mistakes']),
  [Audience.Research]: scene(Audience.Research, 'Thesis defense',
    ['研究问题', '文献缺口', '方法与结果', '限制与展望'],
    ['Research question', 'Literature gap', 'Methods & results', 'Limits & next steps']),
  [Audience.Conference]: scene(Audience.Conference, 'Conference keynote',
    ['核心主张', '现场演示', '可核对记录', '结论'],
    ['The claim', 'Live demo', 'Checkable record', 'Conclusion']),
  [Audience.Marketing]: scene(Audience.Marketing, 'Brand campaign plan',
    ['受众洞察', '创意主张', '传播节奏', '效果验证'],
    ['Audience insight', 'Big idea', 'Channel plan', 'Measurement']),
  [Audience.Public]: scene(Audience.Public, 'Program report',
    ['政策依据', '阶段进展', '问题与风险', '责任分工'],
    ['Policy basis', 'Progress', 'Open issues', 'Responsibilities']),
  [Audience.Personal]: scene(Audience.Personal, 'Annual review',
    ['个人贡献', '前后对比', '案例复盘', '下阶段目标'],
    ['My contribution', 'Before & after', 'Case review', 'Next goals']),
};
