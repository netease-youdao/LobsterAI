import type { SlidesTemplatePreviewData } from '../homeShowcase/constants';
import type { PptText } from './constants';

const direction = (zh: string, en: string): PptText => ({ zh, en });

export const sourceDeckDirection = direction(
  '先对照原稿定位指定页，只在授权范围内调整层次和间距。保留原图、数字、可编辑对象和未指定页，另存后核对改动清单。未经要求不换图、不补外部资料。',
  'Locate requested slides in the original. Refine hierarchy and spacing only in scope. Preserve pictures, values, editable objects and untouched slides. Check the change list against a new copy. Do not replace images or add outside material unless requested.',
);

// The server supplies the brief and examples. Key the advice by the stable ID
// so translated titles, topics and content from attachments never pick a style.
const examples = new Map<string, PptText>([
  ['product-launch', direction(
    '先让人看到产品和使用场景，再放大关键细节，用同一尺度对照不同版本。允许联网时主动找对应型号的官网原图，嵌入封面与相关内页，按页在备注标出处。虚构产品用标明示意的原生图形。渠道节奏用时间轴，预算用可编辑图表，缺失数字不补造。',
    'Introduce the product in use, then show close-ups and compare variants at a consistent scale. When online research is allowed, embed official images of the exact model on the cover and relevant slides. Credit each in notes. For fictional products use labelled editable diagrams. Show channels on a timeline and supplied budgets in editable charts.'),
  ],
  ['water-cycle', direction(
    '从学生能观察到的现象提问。允许联网时主动找与现象吻合的真实照片或机构原图，嵌入并在备注标出处。单一知识点有一两张足以观察的图就开始排版。用可编辑分步图和箭头解释原因，少字大图。最后换个情境让学生判断，用简图提问，无需另找装饰图，答案写入讲者备注。',
    'Start with a phenomenon students can observe. Where permitted, find and embed real photos or institutional images with credits in notes. Start composing as soon as one or two images show the concept. Explain with large editable diagrams and arrows. Test a new situation with a simple diagram instead of searching for decorative photos. Put questions on screen and answers in notes.'),
  ],
  ['quarterly-review', direction(
    '开场给管理层一句判断和依据。用原生趋势图看变化，用差异表拆原因，结尾给出待决策事项。保留可编辑的数据和单位，标注来自哪张表或哪段输入。对齐期间、分母和目标，区分百分点与百分比。用数据承担画面，跳过装饰照片，不把内部材料拿去搜索。',
    'Lead with a decision and its evidence. Use a native trend chart, a variance table and a closing decision. Keep the data editable, with units and source rows or supplied inputs. Align periods, targets and denominators. Distinguish percentage points from percentages. Skip decorative photos and keep internal figures out of searches.'),
  ],
  ['deck-refresh', sourceDeckDirection],
  ['ai-office', direction(
    '围绕一个具体岗位任务，演示输入、操作、产出和人工核对。把改前与改后并排标注差异。仅用获准的同版本截图，缺图用可编辑步骤图。给出可现场完成的练习和验收标准，示例隐去个人信息。',
    'Walk through one real work task from input to action, output and human review. Annotate before/after differences. Use authorized current screenshots or editable steps. End with a hands-on exercise and success criteria. Remove personal details from examples.'),
  ],
  ['career-plan', direction(
    '以目标岗位为起点，用作品或项目证据对应能力要求。分清个人行动和团队成果，用时间轴交代成长与下一步。只用本人提供且允许展示的材料，不搜索个人信息，不用图库人物代替本人。',
    'Map role requirements to supplied work samples and projects. Separate personal contributions from team outcomes. Show progress and next steps on a timeline. Use only authorized personal materials. Never search for the person or substitute a stock portrait.'),
  ],
  ['thesis-proposal', direction(
    '让研究问题贯穿文献缺口、方法、变量和分析计划。用可编辑研究路径图与进度图，图表注明出处。按研究阶段标注计划与已完成工作，未取得结果时不画结果图。预留答辩追问到讲者备注。',
    'Connect the question to the literature gap, methods, variables and analysis plan. Use editable study and schedule diagrams with sources. Separate plans from completed work. Never chart unobserved results. Put likely defense questions in notes.'),
  ],
  ['industry-brief', direction(
    '先限定市场边界和时间，再用同口径趋势、细分对照与案例说明机会和限制。优先原始报告，用可编辑数据图，标清年份、单位、来源和预测区间。实物案例可配可追溯的现场图。用一条证据支持每个结论。',
    'Define the market and time period. Compare consistent trends and segments, then use a case to show opportunities and limits. Prefer original reports and editable charts with years, units, sources and forecast ranges. Use sourced field photos for relevant cases. Tie each conclusion to evidence.'),
  ],
]);

export const builtinDirection: Record<SlidesTemplatePreviewData['theme'], PptText> = {
  mckinsey: direction('结论做标题，一侧用有出处的原生图表呈现证据，另一侧解释影响。比较页统一量纲，最后交代选择和代价。',
    'Use a claim as the title. Pair a sourced native chart with implications. Align units in comparisons and close with choices and costs.'),
  'emerald-kpi': direction('用一项关键偏差开场，再用趋势图、预算差异表和行动清单展开。数字保留单位与基期，颜色只编码状态，省去装饰照片。',
    'Open with the key variance, then show trends, budget gaps and actions. Preserve units and baselines. Reserve color for status and skip decorative photos.'),
  'dark-keynote': direction('允许联网时为真实产品查找并嵌入同型号官方主图、特写和使用场景，备注署名。大图与短标题、关键数字、版本对照交替，给主体留白。虚构产品用标明示意的原生图形。',
    'When permitted, source and embed exact-model official hero shots, details and usage scenes, credited in notes. Alternate images, short headlines, key numbers and comparisons. Use labelled diagrams for fictional products.'),
  'warm-editorial': direction('用具体场景开篇，在宽幅照片、细节图注、时间轴和留白短句间切换。公开主题可联网取原图并署名，私人故事只用授权作品与照片。',
    'Open on a scene. Alternate panoramic shots, captioned details, a timeline and quiet statements. Source credited public images where permitted. Use only approved work and photos for personal stories.'),
  academic: direction('用研究问题串联方法图、证据表和局限。按页标注文献和图源，区分已验证结果与研究计划，不填装饰图。',
    'Connect the question to a method diagram, evidence table and limitations. Cite literature and figures per slide. Separate findings from plans. Avoid decoration.'),
  'playful-edu': direction('用生活现象激发猜想，允许时联网找实物照片并标出处，用可编辑分步图解释，再给一道新情境练习。先让学生回答再揭示答案。',
    'Invite predictions from an everyday observation. Where permitted, find and credit a real photo. Explain with editable stages. Let learners attempt a new case before revealing the answer.'),
  'pitch-bold': direction('先展示目标用户和痛点，用获准的产品实图或流程展示方案。用原生对照表讲清差异、资源与里程碑，把验证中的假设单列。',
    'Open with the customer problem. Demonstrate the solution using approved product images or a workflow. Compare differentiation, resources and milestones in native tables. Label untested assumptions.'),
  makeover: direction('按指定范围保留原图、来源和可编辑对象。先理顺阅读顺序，再处理图文错位与拥挤，另存后核对未指定页。不得自行搜索或替换原图。',
    'Keep original images, sources and editable objects in scope. Clarify reading order, alignment and spacing. Check untouched slides in a copy. Do not source or replace pictures unasked.'),
};

export function exampleDirection(id: string, locale: keyof PptText): string {
  return examples.get(id)?.[locale] ?? '';
}

const layouts = new Map<string, PptText>([
  ['business', direction('商务版优先把可比指标、差异和建议分栏，表头注明单位。', 'Group comparable metrics, gaps and decisions in columns with units in headers.')],
  ['learning', direction('教学版按观察、解释、练习组织内容，图注紧邻对象。', 'Group observations, explanations and exercises. Keep labels next to their subjects.')],
  ['academic', direction('答辩版用研究路径和证据表支撑论点，保留出处与局限。', 'Support claims with methods and evidence tables. Retain sources and limitations.')],
]);

export function layoutDirection(id: string | undefined, locale: keyof PptText): string {
  const guide = id && layouts.get(id)?.[locale];
  const fixed = locale === 'zh'
    ? '保留模板的母版、固定对象和署名。只在允许替换的图位嵌入匹配的授权图，没有图位就沿用原布局组织证据。'
    : 'Keep masters, fixed objects and credits. Place authorized images only in replaceable slots. Otherwise present evidence within the existing layout.';
  return [guide, fixed].filter(Boolean).join(' ');
}
