import { builtinDirection } from '../../pptCreation/templateDirection';
import {
  HomeShowcaseCategoryId,
  type HomeShowcaseExample,
  type HomeShowcaseFilterOption,
  ShowcaseAccent,
  type ShowcaseOptionGroup,
  ShowcasePreviewKind,
} from '../constants';

const PPT_SLIDE_COUNT_GROUP: ShowcaseOptionGroup = {
  id: 'slides',
  label: { zh: '目标页数', en: 'Length' },
  defaultChoiceId: '10',
  choices: [
    {
      id: '8',
      label: { zh: '精炼 8 页', en: '8 slides' },
      promptFragment: { zh: '目标页数控制在 8 页左右（含封面与结尾），重点高度聚焦。', en: 'Target around 8 concise slides (including cover and closing).' },
    },
    {
      id: '10',
      label: { zh: '标准 10 页', en: '10 slides' },
      promptFragment: { zh: '目标页数控制在 10 页左右（含封面、目录/框架、核心论证与总结）。', en: 'Target around 10 well-paced slides (cover, agenda, key points, closing).' },
    },
    {
      id: '14',
      label: { zh: '深度 14 页', en: '14 slides' },
      promptFragment: { zh: '目标页数控制在 14 页左右，展开更充实的数据对比与案例细节。', en: 'Target around 14 slides with deeper supporting data and breakdowns.' },
    },
  ],
};

const PPT_WORKFLOW_GROUP: ShowcaseOptionGroup = {
  id: 'workflow',
  label: { zh: '制作方式', en: 'Workflow' },
  defaultChoiceId: 'direct',
  choices: [
    {
      id: 'direct',
      label: { zh: '直接生成 PPTX', en: 'Generate directly' },
      promptFragment: {
        zh: '资料和主题明确后直接交付可编辑 `.pptx` 文件，文字与图表使用原生对象，交付前检查排版溢出与字号。',
        en: 'Generate an editable `.pptx` directly with native text/charts and verify layout spacing and readability.',
      },
    },
    {
      id: 'outline',
      label: { zh: '先确认逐页大纲', en: 'Confirm outline first' },
      promptFragment: {
        zh: '本轮先整理逐页大纲（每页标题、核心观点、数据/图表设计与版式），放在 `<proposed_plan>` 中等待我确认后再生成 PPTX。',
        en: 'First output a slide-by-slide outline inside `<proposed_plan>` for my approval before building the `.pptx`.',
      },
      usePlanMode: true,
    },
  ],
};

export const PPT_TEMPLATE_FILTERS: HomeShowcaseFilterOption[] = [
  { id: 'all', label: { zh: '全部风格', en: 'All Styles' } },
  { id: 'workplace', label: { zh: '职场汇报', en: 'Work Reports' } },
  { id: 'business', label: { zh: '商业 / 宣讲', en: 'Business & Pitch' } },
  { id: 'education', label: { zh: '教学 / 答辩', en: 'Study & Defense' } },
  { id: 'makeover', label: { zh: '旧稿美化', en: 'Makeover' } },
];

const styles: HomeShowcaseExample[] = [
  {
    id: 'ppt-tpl-mckinsey',
    categoryId: HomeShowcaseCategoryId.Pptx,
    filterTag: 'business',
    accent: ShowcaseAccent.Blue,
    title: { zh: '极简咨询风 · 麦肯锡蓝白', en: 'Consulting Blue & White' },
    subtitle: { zh: '结论标题 + 双栏逻辑图表', en: 'Action titles & crisp grids' },
    badge: { zh: '10 页风格模板', en: '10-slide style' },
    description: {
      zh: '深海蓝与纯净白配色，每页顶部一句话给出核心结论，适合行业分析、竞品研究与战略汇报。',
      en: 'Navy and crisp white consulting palette with executive action titles and clean two-column data layouts.',
    },
    skillId: 'pptx',
    acceptsUpload: true,
    uploadAccept: '.docx,.pdf,.xlsx,.csv,.txt,.md,.pptx',
    uploadHint: { zh: '可上传报告、Word、Excel 或旧稿作为内容来源', en: 'Drop a doc, spreadsheet, PDF, or draft deck' },
    customSlot: {
      label: { zh: '输入你的主题、核心结论或粘贴大纲', en: 'Your topic, key message, or outline' },
      placeholder: { zh: '例如：2026 华东区零售门店增长复盘与下半年扩店策略（给管理层看）', en: 'e.g. 2026 retail growth review and H2 expansion strategy for leadership' },
      demoValue: { zh: '2026 中国现制咖啡与茶饮市场趋势与门店经营洞察（示例演示数据）', en: '2026 Specialty Coffee & Tea Market Trends (sample executive deck)' },
      multiline: true,
    },
    optionGroups: [PPT_SLIDE_COUNT_GROUP, PPT_WORKFLOW_GROUP],
    demoPrompt: {
      zh: '请采用「极简咨询风（深海蓝 #0F2942 + 冰蓝点缀 + 纯白底）」制作一份《2026 现制咖啡与茶饮消费趋势洞察》演示 PPT（标注演示示例数据）：\n- 每页采用咨询风格“顶部一句话核心结论（Action Title）+ 清晰双栏数据/观点结构 + 底部来源注脚”\n- 涵盖市场增速、客单价分层、下沉市场机会、头部品牌对比矩阵与 3 条可落地建议。',
      en: 'Create a consulting-style deck (deep navy #0F2942 on crisp white) titled "2026 Specialty Coffee & Tea Market Insights" (labelled sample data):\n- Use executive action titles on every slide with clean two-column evidence and footer notes\n- Cover growth trends, price tiers, competitor positioning matrix, and 3 strategic recommendations.',
    },
    customPromptTemplate: {
      zh: '请套用「极简咨询风（深海蓝 #0F2942 + 纯白底 + 顶部一句话结论标题 + 结构化图表双栏排版）」风格，围绕以下内容制作一份可编辑 PPT：\n\n{{input}}',
      en: 'Build an editable presentation in a crisp Consulting Blue & White style (deep navy #0F2942, executive action titles, structured two-column charts/tables) based on:\n\n{{input}}',
    },
    preview: {
      kind: ShowcasePreviewKind.SlidesTemplate,
      theme: 'mckinsey',
      slideCount: 10,
      coverTitle: { zh: '2026 现制饮品消费趋势洞察', en: '2026 Coffee & Tea Insights' },
      coverSubtitle: { zh: '极简咨询风 · 麦肯锡蓝白模板', en: 'Consulting Blue & White Template' },
      pages: [
        { label: { zh: '封面', en: 'Cover' }, heading: { zh: '2026 现制饮品消费趋势与竞争格局', en: '2026 Specialty Beverage Trends' }, bullets: [{ zh: '行业研究与门店增长专题汇报', en: 'Executive Market Review' }], statValue: '10P', statLabel: { zh: '标准结构', en: 'Slides' } },
        { label: { zh: '核心结论', en: 'Exec Summary' }, heading: { zh: '9.9 元价格战退潮，健康与场景溢价回归', en: 'Value shifts from discounts to health & rituals' }, bullets: [{ zh: '低糖果蔬茶同比增速领跑全品类', en: 'Low-sugar functional drinks lead growth' }, { zh: '二三线城市复购频次首次反超一线', en: 'Tier 2–3 repeat frequency surpasses Tier 1' }], statValue: '+28%', statLabel: { zh: '健康品类同比', en: 'YoY Growth' } },
        { label: { zh: '数据对比', en: 'Data Matrix' }, heading: { zh: '不同价位带单店回本周期与毛利拆解', en: 'Unit Economics Across Price Tiers' }, bullets: [{ zh: '平价快取模型靠坪效与高周转胜出', en: 'Grab-and-go wins on throughput' }, { zh: '20 元档需靠烘焙套餐拉升客单价', en: 'Mid-tier relies on bakery attach rate' }], statValue: '64%', statLabel: { zh: '综合毛利率', en: 'Gross Margin' } },
        { label: { zh: '策略建议', en: 'Next Steps' }, heading: { zh: 'Q3 聚焦三大增长抓手：选品、午市与会员', en: 'Three Q3 Levers: Menu, Afternoon, Loyalty' }, bullets: [{ zh: '精简 20% 长尾 SKU 提升出杯效率', en: 'Trim 20% long-tail SKUs' }, { zh: '上线下午茶双人组合拉动非高峰订单', en: 'Launch afternoon bundles' }] },
      ],
    },
  },
  {
    id: 'ppt-tpl-emerald-kpi',
    categoryId: HomeShowcaseCategoryId.Pptx,
    filterTag: 'workplace',
    accent: ShowcaseAccent.Emerald,
    title: { zh: '清爽数据看板 · 商务翠绿', en: 'Clean KPI Dashboard' },
    subtitle: { zh: '大数字指标卡 + 复盘进度条', en: 'Big KPIs & progress trackers' },
    badge: { zh: '汇报最常用', en: 'Most popular' },
    description: {
      zh: '清爽浅灰白底配翠绿/琥珀状态色，专为季度复盘、月度述职、运营数据汇报打造，老板一眼看懂重点。',
      en: 'Crisp light canvas with emerald and amber status cues—built for quarterly reviews, OKRs, and ops reporting.',
    },
    skillId: 'pptx',
    acceptsUpload: true,
    uploadAccept: '.xlsx,.csv,.docx,.txt,.md,.pdf',
    uploadHint: { zh: '拖入你的业绩表或周月报文字，自动提炼 KPI 卡片', en: 'Drop metrics sheets or progress notes to populate KPIs' },
    customSlot: {
      label: { zh: '输入你的汇报周期、核心指标与下阶段计划', en: 'Reporting period, metrics & next-quarter goals' },
      placeholder: { zh: '例如：2026 Q3 客户成功团队复盘：续费率 91%（目标 88%）、NPS +12，下季度重点做自动化预警', en: 'e.g. Q3 Customer Success Review: 91% renewal (target 88%), NPS +12, next quarter focus on onboarding' },
      demoValue: { zh: 'Q3 运营增长季度复盘（GMV、复购率、核心项目进度与 Q4 规划示例）', en: 'Q3 Growth & Operations Review (sample KPI dashboard deck)' },
      multiline: true,
    },
    optionGroups: [PPT_SLIDE_COUNT_GROUP, PPT_WORKFLOW_GROUP],
    demoPrompt: {
      zh: '请采用「清爽数据看板风（浅白灰底 + 商务翠绿主色 + 琥珀预警点缀）」制作一份《Q3 业务复盘与 Q4 规划》PPT（标注示例数据）：\n- 重点包含 4 宫格 KPI 大数字卡片、关键里程碑红黄绿灯状态表、问题归因与 Q4 优先级路线图。',
      en: 'Create a Clean KPI Dashboard presentation (crisp light surface, emerald accents, amber risk badges) for a "Q3 Business Review & Q4 Plan" (sample data):\n- Include a 4-card KPI hero slide, RAG milestone table, root-cause takeaways, and Q4 roadmap.',
    },
    customPromptTemplate: {
      zh: '请套用「清爽数据看板风（白灰纯净底色 + 翠绿/琥珀状态色 + 大数字 KPI 卡片 + 清晰进度表）」风格，基于以下内容制作可编辑汇报 PPT：\n\n{{input}}',
      en: 'Build an editable presentation in a Clean KPI Dashboard style (light canvas, emerald/amber status cards, KPI tiles, and clear milestone tables) for:\n\n{{input}}',
    },
    preview: {
      kind: ShowcasePreviewKind.SlidesTemplate,
      theme: 'emerald-kpi',
      slideCount: 10,
      coverTitle: { zh: 'Q3 经营复盘与 Q4 增长规划', en: 'Q3 Review & Q4 Growth Plan' },
      coverSubtitle: { zh: '清爽数据看板 · 职场汇报模板', en: 'Clean KPI Dashboard Template' },
      pages: [
        { label: { zh: '封面', en: 'Cover' }, heading: { zh: 'Q3 经营成果复盘与 Q4 重点规划', en: 'Q3 Business Review & Q4 Plan' }, bullets: [{ zh: '核心指标达成与下一阶段行动方案', en: 'KPI Scorecard & Execution Plan' }], statValue: '112%', statLabel: { zh: '目标达成率', en: 'Goal Attained' } },
        { label: { zh: 'KPI 总览', en: 'KPI Hero' }, heading: { zh: '核心业绩超额达成，复购效率环比提升', en: 'Core targets beat plan with higher retention' }, bullets: [{ zh: '季度营收完成 112%，超预期 12 个百分点', en: 'Revenue reached 112% of quarterly target' }, { zh: '30 日复购率由 31% 提升至 38%', en: '30-day repeat rate rose from 31% to 38%' }], statValue: '+18.4%', statLabel: { zh: '环比增长', en: 'QoQ Lift' } },
        { label: { zh: '项目状态', en: 'Milestones' }, heading: { zh: '重点项目交付盘点与风险预警', en: 'Key Initiatives & Risk Tracker' }, bullets: [{ zh: '会员体系改版按期上线（绿灯）', en: 'Loyalty revamp shipped on time (Green)' }, { zh: '华南仓储改造延期 2 周（黄灯跟进）', en: 'South hub rollout +2 wks (Amber)' }] },
        { label: { zh: '下季规划', en: 'Q4 Plan' }, heading: { zh: 'Q4 三大优先战役与资源需求', en: 'Q4 Top 3 Priorities & Support' }, bullets: [{ zh: '主攻老客召回与大促履约稳定性', en: 'Focus on retention and peak reliability' }] },
      ],
    },
  },
  {
    id: 'ppt-tpl-dark-keynote',
    categoryId: HomeShowcaseCategoryId.Pptx,
    filterTag: 'business',
    accent: ShowcaseAccent.Indigo,
    title: { zh: '深色科技发布 · 极光黑金', en: 'Dark Keynote Launch' },
    subtitle: { zh: '发布会大片感 + 大字金句屏', en: 'Stage-ready dark hero slides' },
    badge: { zh: '高颜值宣讲', en: 'Stage impact' },
    description: {
      zh: '深邃石墨黑底搭配柔和极光渐变与高对比度数字，适合新品发布、技术宣讲、大会演讲与品牌推介。',
      en: 'Obsidian dark canvas with subtle luminous accents and bold typography for launches, demos, and keynotes.',
    },
    skillId: 'pptx',
    acceptsUpload: true,
    uploadAccept: '.docx,.pdf,.txt,.md,.pptx',
    uploadHint: { zh: '可上传产品介绍、功能列表或演讲提纲', en: 'Upload product specs or speaker notes' },
    customSlot: {
      label: { zh: '产品/演讲主题与最想打动观众的 3 个亮点', en: 'Product or keynote topic & top 3 highlights' },
      placeholder: { zh: '例如：推出全新轻量智能翻译耳机，主打 0.3 秒实时同传、42 小时续航与 199 元亲民价', en: 'e.g. Launching a lightweight AI translation earbud: 0.3s latency, 42h battery, $79' },
      demoValue: { zh: '2026 智能桌面伴侣硬件新品发布会宣讲（示例产品参数）', en: '2026 Smart AI Desk Companion Launch Keynote (sample deck)' },
      multiline: true,
    },
    optionGroups: [PPT_SLIDE_COUNT_GROUP, PPT_WORKFLOW_GROUP],
    demoPrompt: {
      zh: '请采用「深色科技发布会风（深邃石墨黑 #0D1117 + 高亮蓝紫/香槟金点缀 + 大字留白金句屏）」制作一份《2026 桌面智能助手硬件新品发布》PPT（示例产品）：\n- 节奏参考科技发布会：痛点开场 → 主角亮相 → 3 大核心技术突破（大数字冲击）→ 场景演示 → 版本定价对比表。',
      en: 'Create a Dark Keynote Launch deck (#0D1117 obsidian canvas, luminous highlights, bold hero statements) for a fictional "2026 AI Desk Companion" launch:\n- Flow: status-quo pain → product reveal → 3 signature breakthroughs → real-world scenarios → pricing table.',
    },
    customPromptTemplate: {
      zh: '请套用「深色科技发布会风（深邃黑底 + 极光渐变强调 + 大字留白与产品亮点 Bento 卡片）」风格，制作以下主题的可编辑演讲 PPT：\n\n{{input}}',
      en: 'Build an editable keynote deck in a Dark Keynote Launch style (obsidian canvas, subtle luminous accents, bold typography, bento feature grids) for:\n\n{{input}}',
    },
    preview: {
      kind: ShowcasePreviewKind.SlidesTemplate,
      theme: 'dark-keynote',
      slideCount: 12,
      coverTitle: { zh: '重新定义下一代智能工作台', en: 'Redefining the AI Workspace' },
      coverSubtitle: { zh: '深色科技发布 · 极光黑金模板', en: 'Dark Keynote Launch Template' },
      pages: [
        { label: { zh: '封面', en: 'Reveal' }, heading: { zh: '更快、更轻、全天候在线的智能伙伴', en: 'Faster. Lighter. Always Ready.' }, bullets: [{ zh: '2026 春季新品发布会演讲稿', en: '2026 Product Launch Keynote' }], statValue: '0.3s', statLabel: { zh: '极速响应', en: 'Latency' } },
        { label: { zh: '亮点屏', en: 'Bento' }, heading: { zh: '三大核心突破，把复杂流程压缩成一步', en: 'Three breakthroughs in one workflow' }, bullets: [{ zh: '端云协同隐私保护', en: 'Local-first privacy' }, { zh: '全天候低功耗运行', en: 'All-day efficiency' }], statValue: '3×', statLabel: { zh: '效率跃升', en: 'Faster' } },
        { label: { zh: '对比表', en: 'Compare' }, heading: { zh: '与传统方案的关键体验对比', en: 'Next-Gen vs Legacy Workflow' }, bullets: [{ zh: '开箱即用，无需繁琐配置', en: 'Zero setup required' }] },
        { label: { zh: '定价', en: 'Pricing' }, heading: { zh: '清晰透明的版本选择，今天即可开启', en: 'Simple Pricing, Available Today' }, bullets: [{ zh: '标准版 / 专业版双档位对比', en: 'Standard vs Pro tiers' }] },
      ],
    },
  },
  {
    id: 'ppt-tpl-warm-editorial',
    categoryId: HomeShowcaseCategoryId.Pptx,
    filterTag: 'workplace',
    accent: ShowcaseAccent.Amber,
    title: { zh: '暖调杂志叙事 · 莫兰迪米白', en: 'Warm Editorial Narrative' },
    subtitle: { zh: '高级留白 + 人文故事时间轴', en: 'Ivory tones & visual storytelling' },
    badge: { zh: '述职 / 品牌感', en: 'Editorial' },
    description: {
      zh: '暖米白纸张底色搭配深青与低饱和珊瑚橙，克制优雅有温度，特别适合个人年终述职、品牌故事与文化宣讲。',
      en: 'Warm ivory paper tones paired with deep teal and muted terracotta—ideal for annual reviews and brand stories.',
    },
    skillId: 'pptx',
    acceptsUpload: true,
    uploadAccept: '.docx,.txt,.md,.pdf',
    uploadHint: { zh: '可粘贴年度工作记录或上传述职草稿', en: 'Paste your annual highlights or upload a draft' },
    customSlot: {
      label: { zh: '输入你的故事主线、年度代表成果或品牌理念', en: 'Your narrative arc, milestones, or brand story' },
      placeholder: { zh: '例如：2026 个人晋升述职：主导 2 个核心改版、带教 3 位新人、沉淀设计规范库', en: 'e.g. Annual promotion review: led 2 core launches, mentored 3 designers, built design system' },
      demoValue: { zh: '我的 2026 年度工作述职与成长复盘（含关键项目时间轴与反思示例）', en: '2026 Annual Career Review & Growth Narrative (sample deck)' },
      multiline: true,
    },
    optionGroups: [PPT_SLIDE_COUNT_GROUP, PPT_WORKFLOW_GROUP],
    demoPrompt: {
      zh: '请采用「暖调杂志叙事风（暖米白 #FAF7F2 + 深青 #1F4E5F + 低饱和珊瑚橙点缀 + 舒展留白）」制作一份《2026 年度个人述职与成长复盘》PPT（示例案例）：\n- 结构有叙事温度：年度关键词开场 → 关键里程碑时间轴 → 2 个代表项目深挖（背景/行动/量化结果）→ 沉淀的方法论 → 明年成长目标。',
      en: 'Create a Warm Editorial Narrative deck (warm ivory #FAF7F2, deep teal #1F4E5F, muted coral accents) for a "2026 Annual Review & Growth Story" (sample):\n- Include a theme cover, milestone timeline, 2 project deep dives (context/action/impact), key lessons, and next-year goals.',
    },
    customPromptTemplate: {
      zh: '请套用「暖调杂志叙事风（暖米白底色 + 深青与低饱和暖橙配色 + 杂志感留白与时间轴布局）」风格，围绕以下内容制作可编辑 PPT：\n\n{{input}}',
      en: 'Build an editable deck in a Warm Editorial Narrative style (warm ivory canvas, deep teal & muted coral accents, editorial whitespace, timeline layouts) for:\n\n{{input}}',
    },
    preview: {
      kind: ShowcasePreviewKind.SlidesTemplate,
      theme: 'warm-editorial',
      slideCount: 8,
      coverTitle: { zh: '2026 年度述职与成长复盘', en: '2026 Year in Review' },
      coverSubtitle: { zh: '暖调杂志叙事 · 莫兰迪米白模板', en: 'Warm Editorial Template' },
      pages: [
        { label: { zh: '封面', en: 'Cover' }, heading: { zh: '从单点交付到系统构建的一年', en: 'From Solo Delivery to Systems' }, bullets: [{ zh: '2026 年度个人述职与方法沉淀', en: 'Annual Narrative & Impact' }] },
        { label: { zh: '时间轴', en: 'Timeline' }, heading: { zh: '全年四大关键节点与代表成果', en: 'Four Defining Milestones' }, bullets: [{ zh: 'Q1 流程重构 · Q2 体验改版 · Q4 体系落地', en: 'Q1 Audit · Q2 Launch · Q4 Scale' }] },
        { label: { zh: '案例深挖', en: 'Case Study' }, heading: { zh: '代表项目：把用户首周留存提升 14%', en: 'Flagship Project: +14% Week-1 Retention' }, bullets: [{ zh: '重塑新手引导路径，减少 40% 流失', en: 'Streamlined onboarding cut drop-off 40%' }], statValue: '+14%', statLabel: { zh: '首周留存', en: 'Retention' } },
        { label: { zh: '展望', en: 'Next Year' }, heading: { zh: '明年的三个关键词：深耕、复用、带队', en: 'Next Year: Depth, Leverage, Mentorship' }, bullets: [{ zh: '打造跨团队共享模板与最佳实践', en: 'Build cross-team playbooks' }] },
      ],
    },
  },
  {
    id: 'ppt-tpl-academic',
    categoryId: HomeShowcaseCategoryId.Pptx,
    filterTag: 'education',
    accent: ShowcaseAccent.Slate,
    title: { zh: '学术严谨风 · 论文开题答辩', en: 'Academic Thesis & Defense' },
    subtitle: { zh: '章节进度条 + 规范三线表', en: 'Section tracker & clean tables' },
    badge: { zh: '学生/科研刚需', en: 'Academic' },
    description: {
      zh: '沉稳学术蓝灰配色，自带顶部章节进度导航、研究方法流程图与规范实验三线表，答辩老师看着舒服。',
      en: 'Structured academic blue-slate layout with section progress bars, methodology diagrams, and three-line result tables.',
    },
    skillId: 'pptx',
    acceptsUpload: true,
    uploadAccept: '.pdf,.docx,.txt,.md',
    uploadHint: { zh: '直接上传你的论文初稿、开题报告或文献笔记', en: 'Upload your paper draft, proposal, or notes' },
    customSlot: {
      label: { zh: '论文题目、研究问题与主要结论（或直接上传论文）', en: 'Paper title, research question & key findings' },
      placeholder: { zh: '例如：基于多模态检索的轻量级学习辅导方法研究，包含动机、方法架构、对比实验与结论', en: 'e.g. Lightweight multimodal tutoring architecture: motivation, method, ablation results, conclusion' },
      demoValue: { zh: '城市慢行交通友好度评估与优化研究——毕业论文答辩示例', en: 'Evaluating Walkable Urban Street Networks — Thesis Defense Sample' },
      multiline: true,
    },
    optionGroups: [PPT_SLIDE_COUNT_GROUP, PPT_WORKFLOW_GROUP],
    demoPrompt: {
      zh: '请采用「学术严谨风（学术蓝灰 + 顶部章节导航条 + 清晰研究框架图 + 规范三线表）」制作一份《城市慢行交通友好度评估与优化研究》论文答辩 PPT（示例论文）：\n- 严格遵循答辩标准结构：研究背景与问题 → 文献综述与空白 → 研究方法与数据 → 实验结果三线表 → 创新点、局限与致谢。',
      en: 'Create an Academic Thesis Defense deck (slate-blue palette, section tracker bar, methodology diagram, three-line result tables) for a sample study "Evaluating Walkable Urban Street Networks":\n- Cover motivation, literature gap, methodology, quantitative results, limitations, and Q&A.',
    },
    customPromptTemplate: {
      zh: '请套用「学术严谨风（学术蓝灰配色 + 顶部章节进度条 + 规范三线表与方法框图）」风格，基于以下研究内容制作答辩/汇报 PPT：\n\n{{input}}',
      en: 'Build an editable presentation in a structured Academic Defense style (slate-blue palette, section tracker, methodology diagrams, clean tables) for:\n\n{{input}}',
    },
    preview: {
      kind: ShowcasePreviewKind.SlidesTemplate,
      theme: 'academic',
      slideCount: 12,
      coverTitle: { zh: '毕业论文开题与答辩汇报', en: 'Thesis Defense Presentation' },
      coverSubtitle: { zh: '学术严谨风 · 导航条与三线表', en: 'Academic Structure Template' },
      pages: [
        { label: { zh: '封面', en: 'Title' }, heading: { zh: '城市慢行交通友好度评估与优化研究', en: 'Walkable Urban Street Evaluation' }, bullets: [{ zh: '汇报人 · 指导教师 · 2026 届答辩', en: 'Candidate · Advisor · 2026 Defense' }] },
        { label: { zh: '研究框架', en: 'Method' }, heading: { zh: '数据采集 → 指标建模 → 空间仿真三步框架', en: 'Three-Stage Evaluation Pipeline' }, bullets: [{ zh: '融合街景视觉特征与步行轨迹数据', en: 'Combines street imagery & mobility data' }] },
        { label: { zh: '实验结果', en: 'Results' }, heading: { zh: '综合评估准确率较基线提升 11.6%', en: '11.6% accuracy gain over baseline' }, bullets: [{ zh: '在 3 个城区样本中均保持稳定泛化', en: 'Consistent across 3 urban districts' }], statValue: '+11.6%', statLabel: { zh: 'F1 提升', en: 'F1 Gain' } },
        { label: { zh: '结论致谢', en: 'Closing' }, heading: { zh: '三大核心贡献、研究局限与未来展望', en: 'Contributions, Limits & Future Work' }, bullets: [{ zh: '敬请各位评委老师批评指正', en: 'Thank you · Questions welcome' }] },
      ],
    },
  },
  {
    id: 'ppt-tpl-playful-edu',
    categoryId: HomeShowcaseCategoryId.Pptx,
    filterTag: 'education',
    accent: ShowcaseAccent.Teal,
    title: { zh: '清新科普风 · 教学培训课件', en: 'Fresh Education & Training' },
    subtitle: { zh: '直观图示 + 类比知识卡', en: 'Visual analogies & lesson cards' },
    badge: { zh: '通俗易懂', en: 'Clear & friendly' },
    description: {
      zh: '明快薄荷青与暖黄配色，善用生活类比、步骤流程卡与互动提问页，适合公开课、新人培训与科普分享。',
      en: 'Friendly mint-teal and warm amber palette using visual steps, everyday analogies, and interactive quiz slides.',
    },
    skillId: 'pptx',
    acceptsUpload: true,
    uploadAccept: '.docx,.pdf,.txt,.md',
    uploadHint: { zh: '可上传课程讲义、培训制度或科普文章', en: 'Upload course notes, SOPs, or reading material' },
    customSlot: {
      label: { zh: '课程/培训主题与听众基础', en: 'Lesson topic & audience level' },
      placeholder: { zh: '例如：面向零基础同事的《用 AI 工具每天省下 1 小时》内部分享课件', en: 'e.g. Beginner workshop: Saving 1 Hour a Day with Practical AI Workflows' },
      demoValue: { zh: '零基础入门：普通人如何用 AI 提升日常办公与学习效率（培训课件示例）', en: 'AI Basics for Everyone: Everyday Productivity Without Jargon (sample workshop)' },
      multiline: true,
    },
    optionGroups: [PPT_SLIDE_COUNT_GROUP, PPT_WORKFLOW_GROUP],
    demoPrompt: {
      zh: '请采用「清新科普教学风（柔和白底 + 薄荷青与暖黄卡片分块 + 步骤流程图 + 课堂小互动页）」制作一份《零基础上手 AI 提效指南》培训课件 PPT：\n- 避免堆砌术语，用生活例子解释原理，给出 4 个即学即用的办公学习场景、避坑原则与 1 页课堂互动问答。',
      en: 'Create a Fresh Education workshop deck (bright white canvas, mint-teal & amber step cards, analogy visuals, Q&A check-in) titled "Practical AI for Everyday Work":\n- Explain concepts without jargon, walk through 4 hands-on workflows, safety tips, and an interactive quiz slide.',
    },
    customPromptTemplate: {
      zh: '请套用「清新科普教学风（明快配色 + 清晰步骤卡与类比图解 + 适度互动页）」风格，围绕以下内容制作培训/教学课件 PPT：\n\n{{input}}',
      en: 'Build an editable teaching deck in a Fresh Education style (mint & amber cards, clear step diagrams, approachable explanations) for:\n\n{{input}}',
    },
    preview: {
      kind: ShowcasePreviewKind.SlidesTemplate,
      theme: 'playful-edu',
      slideCount: 10,
      coverTitle: { zh: '零基础上手 AI 提效指南', en: 'Practical AI for Everyone' },
      coverSubtitle: { zh: '清新科普风 · 教学培训模板', en: 'Fresh Education Template' },
      pages: [
        { label: { zh: '封面', en: 'Intro' }, heading: { zh: '不讲复杂术语，15 分钟学会日常提效', en: 'Zero Jargon, Practical Workflows in 15 Min' }, bullets: [{ zh: '职场新人与大众通用培训课件', en: 'Beginner-Friendly Workshop' }] },
        { label: { zh: '直观类比', en: 'Analogy' }, heading: { zh: '把大模型想象成一位读过万卷书的实习生', en: 'Think of AI as a Fast Junior Research Partner' }, bullets: [{ zh: '给清背景和标准，产出质量翻倍', en: 'Clear context doubles output quality' }] },
        { label: { zh: '4 步口诀', en: '4 Steps' }, heading: { zh: '好提示词的万能四要素：角色·背景·格式·约束', en: '4-Part Formula: Role, Context, Format, Guardrails' }, bullets: [{ zh: '附真实前后对比示例', en: 'Includes before/after prompts' }] },
        { label: { zh: '互动问答', en: 'Quiz' }, heading: { zh: '现场 2 分钟练习：挑一个手头琐事交给 AI', en: '2-Min Exercise: Automate One Daily Chore' }, bullets: [{ zh: '常见隐私与核查避坑清单', en: 'Privacy & verification checklist' }] },
      ],
    },
  },
  {
    id: 'ppt-tpl-pitch-bold',
    categoryId: HomeShowcaseCategoryId.Pptx,
    filterTag: 'business',
    accent: ShowcaseAccent.Rose,
    title: { zh: '现代几何提案 · 商业计划 BP', en: 'Modern Pitch & Proposal' },
    subtitle: { zh: '痛点 → 方案 → 商业模式闭环', en: 'Problem, solution & business model' },
    badge: { zh: '融资 / 提案', en: 'Pitch ready' },
    description: {
      zh: '高辨识度炭黑与珊瑚红几何版式，内置投资人与客户最关心的 10 页标准商业提案骨架，张力十足。',
      en: 'High-contrast charcoal and coral geometric deck built around the proven investor and client proposal narrative.',
    },
    skillId: 'pptx',
    acceptsUpload: true,
    uploadAccept: '.docx,.pdf,.xlsx,.txt,.md',
    uploadHint: { zh: '可上传项目简介、商业测算表或提案初稿', en: 'Upload your brief, financials, or proposal notes' },
    customSlot: {
      label: { zh: '你的项目/提案一句话定位与核心卖点', en: 'Your pitch one-liner & core value prop' },
      placeholder: { zh: '例如：面向社区年轻家庭的「现烤健康吐司+精品平价咖啡」连锁品牌商业计划书', en: 'e.g. Neighborhood artisan sourdough bakery & coffee subscription pitch deck' },
      demoValue: { zh: '「麦田手作」社区健康烘焙与早餐订阅品牌商业计划书（示例数据）', en: 'Wheatfield Artisan Bakery & Breakfast Subscription Pitch Deck (sample)' },
      multiline: true,
    },
    optionGroups: [PPT_SLIDE_COUNT_GROUP, PPT_WORKFLOW_GROUP],
    demoPrompt: {
      zh: '请采用「现代几何提案风（炭黑 + 珊瑚红视觉锚点 + 纯白内容区）」制作一份《社区健康烘焙品牌商业计划书（BP）》（标注示例测算数据）：\n- 涵盖市场痛点、产品解决方案、单店盈利模型测算表、竞争优势、核心团队与 12 个月里程碑。',
      en: 'Create a Modern Pitch Deck (charcoal & coral geometric accents on clean white) for a sample neighborhood artisan bakery & coffee brand:\n- Cover pain point, solution, unit economics table, competitive moat, team, and 12-month milestones.',
    },
    customPromptTemplate: {
      zh: '请套用「现代几何提案风（炭黑与珊瑚红高对比配色 + 标准商业提案叙事骨架）」风格，基于以下内容制作可编辑提案/BP PPT：\n\n{{input}}',
      en: 'Build an editable pitch/proposal deck in a Modern Geometric style (charcoal & coral accents, investor-ready narrative structure) for:\n\n{{input}}',
    },
    preview: {
      kind: ShowcasePreviewKind.SlidesTemplate,
      theme: 'pitch-bold',
      slideCount: 12,
      coverTitle: { zh: '社区健康烘焙商业计划书', en: 'Neighborhood Bakery Pitch Deck' },
      coverSubtitle: { zh: '现代几何提案 · 融资 BP 模板', en: 'Modern Geometric Pitch Template' },
      pages: [
        { label: { zh: '封面', en: 'Cover' }, heading: { zh: '让上班族 3 分钟买到低糖现烤热早餐', en: 'Fresh Low-Sugar Artisan Breakfast in 3 Min' }, bullets: [{ zh: '品牌商业计划与单店模型说明', en: 'Seed Pitch & Unit Economics' }] },
        { label: { zh: '市场机会', en: 'Market' }, heading: { zh: '千亿早餐刚需缺“健康 + 快捷”中端品牌', en: 'Underserved Healthy-Fast Breakfast Gap' }, bullets: [{ zh: '便利店品质弱，网红烘焙价格高且慢', en: 'Bridges convenience speed & bakery craft' }], statValue: '8.5 mo', statLabel: { zh: '单店回本', en: 'Payback' } },
        { label: { zh: '单店模型', en: 'Economics' }, heading: { zh: '45㎡ 档口轻资产模式，毛利率 66%', en: 'Compact 45sqm Store · 66% Margin' }, bullets: [{ zh: '预下单自提提升早高峰 2 倍人效', en: 'Pre-order pickup doubles peak throughput' }] },
        { label: { zh: '里程碑', en: 'Roadmap' }, heading: { zh: '12 个月验证 5 家直营标杆店与中央厨房', en: '12-Month Plan: 5 Flagship Stores' }, bullets: [{ zh: '融资用途：门店拓展 60% · 供应链 40%', en: 'Use of funds: 60% stores · 40% kitchen' }] },
      ],
    },
  },
  {
    id: 'ppt-tpl-makeover',
    categoryId: HomeShowcaseCategoryId.Pptx,
    filterTag: 'makeover',
    accent: ShowcaseAccent.Violet,
    title: { zh: '旧稿翻新 · 丑 PPT 一键美化', en: 'Deck Makeover & Redesign' },
    subtitle: { zh: '保留全部原事实，只升级颜值', en: 'Keep all facts, upgrade design' },
    badge: { zh: '前后对比惊艳', en: 'Before → After' },
    description: {
      zh: '手里有满屏纯文字或排版杂乱的旧 PPT？上传原稿即可统一视觉层级、提炼图表并另存为清爽新版本。',
      en: 'Upload a cluttered, text-heavy `.pptx` to unify typography, convert dense bullets into visual blocks, and keep every fact intact.',
    },
    skillId: 'pptx',
    acceptsUpload: true,
    uploadAccept: '.pptx,.pdf,.docx,.txt,.md',
    uploadHint: { zh: '请上传需要美化的旧 `.pptx` 或文字稿，原文件会完整保留并另存美化副本', en: 'Upload your `.pptx` or draft text—original facts are preserved in a new copy' },
    customSlot: {
      label: { zh: '希望升级成的风格或重点修改哪几页', en: 'Target visual style or specific slides to polish' },
      placeholder: { zh: '例如：保留所有数据和页数，把满屏文字拆成结构化卡片和图表，整体改成简洁深蓝商务风', en: 'e.g. Keep all data intact, turn dense text walls into visual cards, apply clean navy theme' },
      demoValue: { zh: '把一份 6 页堆满大段纯文字的旧版《季度项目总结》改造成结构清晰的现代商务汇报', en: 'Transform a dense 6-slide wall-of-text project update into a clean visual executive deck' },
      multiline: true,
    },
    optionGroups: [
      {
        id: 'makeover-style',
        label: { zh: '目标风格', en: 'Target Style' },
        defaultChoiceId: 'clean-biz',
        choices: [
          { id: 'clean-biz', label: { zh: '简洁商务蓝白', en: 'Clean Business' }, promptFragment: { zh: '视觉统一为简洁商务蓝白风，留白充足，重点数字放大突出。', en: 'Restyle into a clean blue-white business theme with clear visual hierarchy.' } },
          { id: 'warm-min', label: { zh: '暖调极简高级', en: 'Warm Minimal' }, promptFragment: { zh: '视觉统一为暖米白与深青极简杂志风，舒展柔和。', en: 'Restyle into a warm ivory and deep teal minimalist editorial theme.' } },
          { id: 'dark-pro', label: { zh: '深色科技宣讲', en: 'Dark Keynote' }, promptFragment: { zh: '视觉统一为深色科技宣讲风，增强对比度与舞台表现力。', en: 'Restyle into a crisp dark-mode keynote aesthetic.' } },
        ],
      },
      PPT_WORKFLOW_GROUP,
    ],
    demoPrompt: {
      zh: '请先模拟一份“排版杂乱、满屏文字”的 6 页旧稿《客户服务体验优化总结》，然后严格保留其核心事实和数据，输出一份经过专业美化重排的可编辑 `.pptx`（标注示例数据）：\n- 把大段文字拆解为清晰的 3 栏卡片、流程箭头与对比表格\n- 统一字体字号层级、页眉结论句与清爽配色，做到零文字重叠与零溢出。',
      en: 'Demonstrate a deck makeover by taking a dense, text-heavy 6-slide "Customer Support Improvement Summary" (labelled sample) and redesigning it into a clean editable `.pptx`:\n- Convert paragraphs into structured 3-column cards, process steps, and clear tables\n- Enforce consistent typography, generous whitespace, and zero overlap.',
    },
    customPromptTemplate: {
      zh: '请对我提供的 PPT 原稿/文稿进行专业视觉美化翻新：\n- 严格保留原有事实、核心数字与观点，不擅自编造内容；另存为新 `.pptx` 文件\n- 将拥挤的纯文字重构为清晰的卡片、表格、流程图与关键指标高亮\n- 补充要求：{{input}}',
      en: 'Redesign my attached presentation/draft while strictly preserving all original facts and numbers in a new `.pptx` copy:\n- Turn dense text walls into structured cards, clean tables, and KPI callouts\n- Additional notes: {{input}}',
    },
    preview: {
      kind: ShowcasePreviewKind.SlidesTemplate,
      theme: 'makeover',
      slideCount: 6,
      coverTitle: { zh: '旧稿满屏文字 → 现代精排', en: 'Cluttered Deck → Crisp Visuals' },
      coverSubtitle: { zh: '丑 PPT 一键翻新 · 保留全部原事实', en: 'Makeover · Facts 100% Preserved' },
      pages: [
        { label: { zh: '翻新对比', en: 'Redesign' }, heading: { zh: '告别大段复制粘贴，自动提炼视觉层级', en: 'Turn dense paragraphs into crisp visual blocks' }, bullets: [{ zh: '统一配色、对齐网格、消除文字拥挤', en: 'Unified palette, clean grid, zero overflow' }], statValue: '100%', statLabel: { zh: '原事实保留', en: 'Facts Kept' } },
        { label: { zh: '图表升级', en: 'Charts' }, heading: { zh: '杂乱文字数据自动重排为规范对比表', en: 'Structured tables & metric callouts' }, bullets: [{ zh: '核心增长项自动高亮，一眼直达重点', en: 'Key numbers stand out immediately' }] },
        { label: { zh: '版式多样', en: 'Variety' }, heading: { zh: '按内容逻辑自动匹配 3 栏 / 流程 / 对比版式', en: 'Smart layout per slide meaning' }, bullets: [{ zh: '每页不再千篇一律，节奏自然有呼吸感', en: 'Balanced pacing across every slide' }] },
      ],
    },
  },
];

// Keep the preview, demo and custom entry tied to the same style.
export const PPT_TEMPLATE_EXAMPLES = styles.map(example => {
  if (example.preview.kind !== ShowcasePreviewKind.SlidesTemplate) return example;
  const guide = builtinDirection[example.preview.theme];
  const withStyle = (text: HomeShowcaseExample['demoPrompt']) => ({
    zh: text.zh + '\n\n' + guide.zh,
    en: text.en + '\n\n' + guide.en,
  });
  return { ...example, demoPrompt: withStyle(example.demoPrompt), customPromptTemplate: withStyle(example.customPromptTemplate) };
});
