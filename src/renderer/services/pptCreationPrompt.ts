import { NATIVE_SLIDE_LIMIT, PptDelivery } from '../../shared/pptCreation/authoring';
import { type PptExample, PptWorkflow } from '../../shared/pptCreation/constants';
import { exampleDirection, layoutDirection, sourceDeckDirection } from '../../shared/pptCreation/templateDirection';
import type { LanguageType } from './i18n';
import { requestedSlideCount } from './pptSlideCount';

export interface PptPromptOptions {
  language: LanguageType; useDemo: boolean; topic: string; audience: string; slideCount: number;
  workflow: PptWorkflow; templateName?: string; sourceDeck?: boolean; delivery?: PptDelivery;
  templateId?: string; explicitScenario?: boolean;
}

export function buildCoverContinuationPrompt(prompt: string, fileName: string, language: LanguageType): string {
  return `${prompt}\n\n${language === 'zh'
    ? `已确认的封面：附件「${fileName}」是用户刚确认的单页封面。以这一页作为最终 PPT 的第 1 页，保留原生文字、插画和版式，不重新生成或重画封面，不调用生图工具。目标页数包含这一页，其余页面继承暖米白、深青与低饱和绿橙的风格。封面只有视觉与主题参考作用，正文内容以本次输入为准。在副本中追加正文，保留原始封面文件，交付前检查第 1 页与原封面一致。`
    : `Confirmed cover: the attached "${fileName}" is the user's approved one-slide cover. Keep it as slide 1, preserving its native text, illustration and layout. Do not regenerate or redraw it or invoke image generation. The target slide count includes it. Use matching warm ivory, deep teal and muted sage/coral styling for the remaining slides. The cover supplies theme and style only; use this request for the body content. Append body slides in a copy, preserve the source cover, and verify slide 1 against it before delivery.`}`;
}

function deliveryHint(language: LanguageType, delivery?: PptDelivery): string | undefined {
  if (!delivery || delivery === PptDelivery.Auto) return;
  const talk = delivery === PptDelivery.Talk;
  if (language === 'zh') {
    const purpose = talk ? '现场讲解，用大字突出判断，补充说明放在讲稿里' : '会后阅读，保留必要的明细、口径与出处';
    return `这份新稿用于${purpose}。制作时优先使用 PPT 技能的原生创作试用流程，使用可编辑图表和表格，将同一指标的标题、数值、合计与讲稿关联起来。只使用已授权图片，交付前检查成品并说明未能核对的项目。`;
  }
  const purpose = talk ? 'live delivery with prominent conclusions and details in speaker notes' : 'reading after the meeting with details, definitions and sources';
  return `Design this new deck for ${purpose}. Use the PPT skill’s native creation pilot where supported. Keep charts and tables editable, link figures across titles, totals and notes, use authorized images only, and check the final file. Disclose any unchecked items.`;
}

export function buildPptDirectPrompt(prompt: string, language: LanguageType, templateName?: string, delivery?: PptDelivery, example?: PptExample): string {
  const zh = language === 'zh';
  const lines = [prompt.trim()];
  const guide = example && exampleDirection(example.id, language);
  if (guide) lines.push(guide);
  const hint = !templateName && deliveryHint(language, delivery);
  if (hint) lines.push(hint);
  if (templateName) lines.push(zh
    ? `使用附件模板「${templateName}」的原生布局与配色；模板文字和数值只是占位，不作为本次事实。保留模板并另存成品。`
    : `Use the native layouts and colors of the attached template "${templateName}". Its text and figures are placeholders, not facts for this task. Preserve the template and save a new deck.`);
  if (templateName) lines.push(layoutDirection(example?.templateId, language));
  lines.push(zh
    ? '本次选择直接制作：即使示例文字提到先确认大纲，也请在资料齐全后直接完成 PPTX，不另行等待大纲确认。'
    : 'For this attempt, create the PPTX directly once the supplied materials are sufficient, even if the example mentions an outline step. Do not wait for separate outline approval.');
  return lines.join('\n\n');
}

export function buildPptCreationPrompt(example: PptExample, options: PptPromptOptions): string {
  const zh = options.language === 'zh';
  const original = options.sourceDeck || options.workflow === PptWorkflow.Strict;
  const useExample = !options.explicitScenario && original === (example.defaultWorkflow === PptWorkflow.Strict);
  const lines: string[] = [];
  if (options.useDemo) lines.push(example.prompt[options.language]);
  else if (useExample) lines.push(example.customPrompt[options.language]);
  const guide = original ? sourceDeckDirection[options.language]
    : useExample && exampleDirection(example.id, options.language);
  if (guide) lines.push(guide);
  lines.push(zh
    ? '以下是本次实际设置，优先于示例的默认内容、受众、页数和修改范围；目标页数包含封面。'
    : 'The settings below take precedence over the example defaults for content, audience, slide count and editing scope. The target slide count includes the cover.');
  if (options.topic.trim()) lines.push(`${zh ? '本次主题与内容' : 'Topic and content'}：${options.topic.trim()}`);
  if (options.audience.trim()) lines.push(`${zh ? '受众' : 'Audience'}：${options.audience.trim()}`);
  const count = original ? null : requestedSlideCount(options.topic);
  if (count !== null) lines.push(`${zh ? '目标页数' : 'Target slide count'}：${count ?? options.slideCount}`);
  if (options.templateName) {
    lines.push(original ? (zh
      ? '原稿：沿用上传的 PPTX，内容、数字、图表数据与备注均作为原稿保留；仅按明确要求修改。另存副本，保留原始文件。'
      : 'Source deck: preserve the uploaded PPTX content, figures, chart data and notes. Change only what was explicitly requested, save a copy and keep the original file.') : (zh
      ? `模板：使用附件中的「${options.templateName}」，先检查原生布局、配色和占位符；模板中的示例文字与数值不作为本次事实材料。另存新文件，保留原始模板。`
      : `Template: inspect the native layouts, colors and placeholders in the attached "${options.templateName}". Do not treat its example text or figures as facts for this task. Save a new file and preserve the original.`));
    if (!original) lines.push(layoutDirection(options.templateId, options.language));
  }
  lines.push(zh
    ? '交付可编辑的 PPTX；文字、表格及关键图表使用原生对象。检查每页的溢出、遮挡与字号，提供最终文件链接。保留原始资料，不编造来源、履历或经营事实；演示数据明确标注。已有信息足够时不重复追问。'
    : 'Deliver an editable PPTX with native text, tables and key charts. Check every slide for overflow, overlap and readable font sizes; link the final file. Preserve source files. Do not invent sources, career history or business facts. Label demonstration data. Do not repeat questions already answered.');
  const hint = !options.templateName && !options.sourceDeck && options.workflow !== PptWorkflow.Strict
    && count !== null && (count ?? options.slideCount) <= NATIVE_SLIDE_LIMIT && deliveryHint(options.language, options.delivery);
  if (hint) lines.push(hint);
  if (options.workflow === PptWorkflow.Outline) lines.push(zh
    ? '本轮先整理逐页大纲：每页标题、主要内容、证据或素材、图表和模板布局。放在一个 <proposed_plan> 中，等待我确认后再制作 PPTX。'
    : 'First prepare a slide-by-slide outline with titles, key content, evidence/materials, charts and template layouts. Put it in one <proposed_plan> block and wait for confirmation before creating the PPTX.');
  else if (options.workflow === PptWorkflow.Strict) lines.push(zh
    ? '严格执行：沿用原稿事实和结构，只修改我指定的内容或页面；没有明确要求的页面不改动。缺少关键原稿才询问，不增加无关的大纲确认。'
    : 'Follow the source deck strictly: preserve its facts and structure, modifying only requested content or slides. Ask only if essential source material is missing; do not add another outline confirmation.');
  else lines.push(zh ? '资料和要求齐全后直接开始制作，无须再次确认大纲。' : 'When the provided materials are sufficient, start creating without another outline confirmation.');
  return lines.join('\n\n');
}
