export interface HomeCase {
  title: string;
  tag: string;
  prompt: string;
}

export interface HomeCapability {
  id:string;
  title: string;
  subtitle: string;
  icon: Resource;
  cases: HomeCase[];
}

export const capabilities: HomeCapability[] = [
  {
    id:'data-analysis', title: '数据分析', subtitle: '指标测算与可视化图表',
    icon: $r('app.media.home_capability_data'),
    cases: [
      { title: '上市公司财报对比分析', tag: '图表报告', prompt: '检索苹果、微软与英伟达近 4 个季度的营收、净利润和毛利率公开数据，整理对比表格，绘制趋势图表并提炼 3 条核心变化。' },
      { title: '房贷与提前还款方案测算', tag: '测算模型', prompt: '按 150 万房贷、30 年、利率 3.5% 计算等额本息与等额本金月供，对比第 3 年提前还款 30 万的两种方案，输出明细表与图表。' },
      { title: '新能源汽车销量与格局分析', tag: '趋势图表', prompt: '搜集近三年中国新能源汽车销量与主流品牌市占率公开数据，整理成明细表，绘制销量趋势与占比图表，并总结竞争格局变化。' },
    ]
  },
  {
    id:'deep-research', title: '深度调研', subtitle: '多源检索与决策对比',
    icon: $r('app.media.home_capability_research'),
    cases: [
      { title: '知识库与协作工具选型对比', tag: '对比矩阵', prompt: '深度对比 Notion、飞书文档与 Obsidian 在团队协作、知识库沉淀、AI 能力和价格上的差异，整理成表格并给出个人与小团队选型建议。' },
      { title: '轻薄笔记本横评与选购建议', tag: '选购指南', prompt: '调研当前 5000–8000 元价位主流轻薄笔记本，对比续航、屏幕、性能与便携性，整理横向对比表并按办公、编程与差旅场景给出推荐。' },
      { title: 'AI Agent 近期动态与趋势简报', tag: '行业简报', prompt: '检索近 3 个月 AI Agent 与大模型领域的重点产品更新和能力演进，提炼 5 条关键趋势判断并附来源依据，输出一页结构化简报。' },
    ]
  },
  {
    id:'create-website', title: '创建网站', subtitle: '单页网站与实用工具',
    icon: $r('app.media.home_capability_website'),
    cases: [
      { title: '番茄专注与每日待办工具', tag: '实用工具', prompt: '创建一个可直接打开使用的单文件 HTML 番茄专注与待办网页工具，支持 25 分钟倒计时、任务增删勾选、今日专注统计和本地自动保存。' },
      { title: '产品介绍与价格方案落地页', tag: '产品官网', prompt: '创建一个现代极简风格的效率产品介绍单页 HTML，包含核心卖点展示、三档价格方案（支持月付/年付切换）、常见问题折叠区与移动端适配。' },
      { title: '响应式个人主页与在线简历', tag: '在线简历', prompt: '生成一个单文件响应式个人主页与在线简历 HTML 页面，包含核心简介、经历时间轴、精选项目展示、明暗模式切换和适配打印 PDF 的样式。' },
    ]
  },
  {
    id:'image-creation', title: '图像创作', subtitle: '封面配图与海报生成',
    icon: $r('app.media.home_capability_image'),
    cases: [
      { title: '产品宣传与社媒竖版海报', tag: '宣传海报', prompt: '生成一张 3:4 竖版产品宣传图，主体为极简白色无线降噪耳机静置在原木桌面，柔和自然侧光、杂志摄影质感，顶部留出标题排版空白且不含文字。' },
      { title: '文章与公众号横版封面图', tag: '文章封面', prompt: '生成一张 16:9 横版文章封面图，主题为“AI 提升日常工作效率”，极简现代编辑插画风格，浅灰白底色配克制深蓝点缀，留白充足且不含文字。' },
      { title: 'PPT 汇报与方案配图插画', tag: '汇报配图', prompt: '生成一张 16:9 商务汇报配图，现代扁平矢量风格，用简洁几何元素呈现数据整理、分析与协作流程，低饱和灰蓝配色，适合放进 PPT 且不含文字。' },
    ]
  },
];
