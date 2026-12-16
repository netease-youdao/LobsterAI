import { Audience, designId, Theme, VisualStyle } from './designIds';

export { Audience, designId, VisualStyle };

function scene(zh: string, en: string, story: string, guide: string, accent: string, example: string) {
  return { title: { zh, en }, guide: { zh: story, en: guide }, accent, example };
}

export const scenarios = {
  [Audience.Management]: scene('经营与管理', 'Executive review', '先给经营判断。并排展示同口径数据、单位和差额。区分观察与推断，再列验证方法、成本与需要拍板的资源。用趋势图定位转折，再用差异表追到来源。', 'Compare like periods, units and differences. Separate evidence from hypotheses. Ask for a decision with a test and its resource cost. Trace the inflection in a trend chart, then reconcile it in a variance table.', '006756', '月度经营复盘'),
  [Audience.Product]: scene('产品规划', 'Product planning', '从用户问题讲到证据、方案取舍、优先级与上线后的验证方式。让真实界面或流程对照说明用户遇到的问题，用取舍表说明选择。', 'Show the user problem, evidence, options, priority and validation after launch. Use approved screen comparisons or a workflow to demonstrate friction, then a trade-off table.', '25469A', '新功能上线评审'),
  [Audience.Sales]: scene('销售与客户', 'Client pitch', '先给客户一次能亲自参与的体验，再用有出处的案例解释价值。区分已确认与拟议的范围、费用和下一步。用一组获准的场景和产品细节图展示使用前后，标明案例条件。', 'Demonstrate the experience, then show verified value. Separate confirmed and proposed scope, costs and actions. Pair authorized context and product details to show the change, with case conditions.', '783978', '客户合作提案'),
  [Audience.Engineering]: scene('技术架构', 'Engineering', '从约束和瓶颈讲到架构对比、实测、故障风险与回退方案。用可编辑节点和连线标出数据流、瓶颈和回退路径。', 'Outline constraints, bottlenecks, architecture alternatives, measurements, risks and rollback. Use editable nodes and connectors for data flows, bottlenecks and rollback.', '185276', '系统迁移评审'),
  [Audience.Finance]: scene('财务与投资', 'Finance', '统一期间和单位，核对预算与实际、差异来源、情景假设和风险。用原生差异表或增减图解释总额变化，注明正负方向与分母。', 'Align periods and units. Reconcile budget, actuals, variance, assumptions and risk. Reconcile totals with an editable variance table or bridge. Label signs and denominators.', '294B3D', '预算执行分析'),
  [Audience.Teaching]: scene('教育教学', 'Classroom', '从学习目标和常见误解切入，讲清概念，用例题、练习和反馈检验理解。用可核实的现象图引导观察，再用可编辑过程图解释因果。', 'Teach from learning goals and misconceptions through worked examples, practice and feedback. Prompt observation with a verified image, then explain causation with an editable process diagram.', '7A411D', '课堂探究活动'),
  [Audience.Training]: scene('企业培训', 'Onboarding', '逐个对象展示状态和处理动作，再给练习和独立答案页。翻页后按相同顺序讲原因和易错点。核对数量，不自行增加制度或考核。用授权截图或带标注的步骤图展示关键动作。', 'Show individual states and actions. Reveal the answers on a separate slide in the same order. Explain likely mistakes. Check counts without inventing policies. Demonstrate key actions with approved screenshots or annotated steps.', '3A478F', '新人上岗培训'),
  [Audience.Research]: scene('科研与答辩', 'Research', '按研究问题、文献缺口、方法、结果、限制与后续研究组织，逐项核对引文。画出变量与研究方法的对应关系，开题阶段只展示计划和已有证据。', 'Use research questions, gaps, methods, results, limitations and further work. Verify citations. Map variables to methods. In proposals show only plans and existing evidence.', '614483', '研究课题答辩'),
  [Audience.Conference]: scene('大会与发布', 'Conference', '保留主办方封面、署名原位、赞助信息与结尾。用一个主张串起演示步骤、可核对的记录和结论。只采用已给时长，不带旧备注。在可用区域交替呈现主画面、局部特写和短结论，舞台上能看清。', 'Keep the opening, original credit positions, sponsors and ending. Show the claim, live steps, a checkable record and conclusion. Never assume timing or reuse old notes. Alternate clear hero visuals, details and concise takeaways for distant viewers in the space available.', '8E3241', '大会主题演讲'),
  [Audience.Marketing]: scene('市场营销', 'Marketing', '用受众洞察、创意主张、传播节奏、预算与效果验证串起整稿。用真实触点展示传播创意，用可编辑时间轴和图表交代渠道节奏与投入。', 'Connect audience insight, creative proposition, channels, budget and measurement. Show the concept at real touchpoints, then use an editable timeline and chart for channels and spend.', '8C3A1B', '品牌活动策划'),
  [Audience.Public]: scene('政务与正式汇报', 'Public sector', '交代政策依据、执行范围、阶段进展、问题和责任分工，注明文件出处与有效期。用进度表对应节点、责任主体和依据，保留文件编号。', 'Cite the basis and dates, scope, progress, open issues and responsibilities. Align milestones, owners and evidence in a progress table. Retain document identifiers.', '852937', '专项工作汇报'),
  [Audience.Personal]: scene('述职与职业发展', 'Career review', '区分个人贡献与团队成果，用前后对比、案例、复盘和下一阶段目标说明成长。优先本人授权的作品、项目截图和里程碑，不用图库人物替代本人。', 'Separate personal contributions from team results. Show outcomes, a case, learning and next goals. Use authorized portfolio items, project screens and milestones. Avoid stock portraits.', '005D78', '年度述职'),
} as const;

export const scenarioThemes: Record<Audience, Theme> = {
  [Audience.Management]: Theme.Brief,
  [Audience.Product]: Theme.Brief,
  [Audience.Sales]: Theme.Story,
  [Audience.Engineering]: Theme.Brief,
  [Audience.Finance]: Theme.Brief,
  [Audience.Teaching]: Theme.Lesson,
  [Audience.Training]: Theme.Lesson,
  [Audience.Research]: Theme.Brief,
  [Audience.Conference]: Theme.Story,
  [Audience.Marketing]: Theme.Story,
  [Audience.Public]: Theme.Brief,
  [Audience.Personal]: Theme.Brief,
};

export const scenarioDefaultStyle: Record<Audience, VisualStyle> = {
  [Audience.Management]: VisualStyle.Professional,
  [Audience.Product]: VisualStyle.Minimal,
  [Audience.Sales]: VisualStyle.Creative,
  [Audience.Engineering]: VisualStyle.Professional,
  [Audience.Finance]: VisualStyle.Professional,
  [Audience.Teaching]: VisualStyle.Playful,
  [Audience.Training]: VisualStyle.Playful,
  [Audience.Research]: VisualStyle.Professional,
  [Audience.Conference]: VisualStyle.Creative,
  [Audience.Marketing]: VisualStyle.Creative,
  [Audience.Public]: VisualStyle.Professional,
  [Audience.Personal]: VisualStyle.Professional,
};

export const visualStyles: Record<VisualStyle, { zh: string; en: string; guide: { zh: string; en: string } }> = {
  [VisualStyle.Professional]: {
    zh: '专业稳重', en: 'Professional',
    guide: {
      zh: '深色稳重封面配浅色正页，层次清晰、克制严谨，突出核心结论与数据图表。',
      en: 'Authoritative dark cover with crisp light slides, disciplined hierarchy, and clear data takeaways.',
    },
  },
  [VisualStyle.Creative]: {
    zh: '创意表现', en: 'Creative',
    guide: {
      zh: '强对比舞台感与暖调高表现力配色，每页聚焦单一视觉焦点，善用大图与版面节奏。',
      en: 'Bold high-contrast stage presence, warm editorial palette, expressive imagery, and one focal point per slide.',
    },
  },
  [VisualStyle.Minimal]: {
    zh: '极简留白', en: 'Minimal',
    guide: {
      zh: '纯白浅底、大量留白与克制单强调色，少装饰、重排版呼吸感，精简每页文字。',
      en: 'Crisp white canvas, generous whitespace, restrained single-accent palette, minimal ornament, and concise copy.',
    },
  },
  [VisualStyle.Playful]: {
    zh: '活泼亲和', en: 'Playful',
    guide: {
      zh: '明快轻盈的浅色调与多彩点缀，亲和易读、结构直观，适合互动演示与轻松分享。',
      en: 'Bright, approachable light palette with lively multi-tone accents and easy-to-scan visual cues.',
    },
  },
};

const blend = (color: string, base: string, amount: number) => [0, 2, 4].map(i =>
  Math.round(parseInt(color.slice(i, i + 2), 16) * amount + parseInt(base.slice(i, i + 2), 16) * (1 - amount))
    .toString(16).padStart(2, '0')).join('').toUpperCase();

function styleAppearance(accent: string, style: VisualStyle) {
  if (style === VisualStyle.Professional) {
    return {
      ink: blend(accent, '0B1829', 0.16),
      muted: '475569',
      accent,
      highlight: 'E8C46A',
      paper: blend(accent, 'FFFFFF', 0.02),
      tint: blend(accent, 'EEF2F6', 0.10),
      darkOpeners: true,
      darkPhotos: false,
      series: [accent, '2B608A', '8F5B14'],
    };
  }
  if (style === VisualStyle.Creative) {
    return {
      ink: blend(accent, '1E0E1F', 0.62),
      muted: '574842',
      accent,
      highlight: 'FFCB5B',
      paper: 'FFF8EE',
      tint: 'F6E4C8',
      darkOpeners: true,
      darkPhotos: true,
      series: [accent, 'C04A2B', '5E4994'],
    };
  }
  if (style === VisualStyle.Minimal) {
    return {
      ink: blend(accent, '111827', 0.06),
      muted: '525B68',
      accent,
      highlight: 'E2C26B',
      paper: 'FFFFFF',
      tint: 'F1F5F9',
      darkOpeners: false,
      darkPhotos: false,
      series: [accent, '475569', '7B6542'],
    };
  }
  return {
    ink: blend(accent, '1E1B4B', 0.28),
    muted: '4B5563',
    accent,
    highlight: 'F6C945',
    paper: 'FFFDF7',
    tint: 'FDEFD2',
    darkOpeners: false,
    darkPhotos: false,
    series: [accent, '0F766E', 'C2590A'],
  };
}

export const designs = Object.values(Audience).flatMap(role => Object.values(VisualStyle).map(style => ({
  id: designId(role, style),
  role,
  style,
  theme: scenarioThemes[role],
  appearance: styleAppearance(scenarios[role].accent, style),
})));

export type DesignPreset = typeof designs[number];

const legacyThemeStyle: Record<Theme, VisualStyle> = {
  [Theme.Brief]: VisualStyle.Professional,
  [Theme.Story]: VisualStyle.Creative,
  [Theme.Lesson]: VisualStyle.Playful,
};

const legacyDesigns: DesignPreset[] = Object.values(Audience).flatMap(role => Object.values(Theme).map(theme => {
  const style = legacyThemeStyle[theme];
  return {
    id: designId(role, theme),
    role,
    style,
    theme,
    appearance: styleAppearance(scenarios[role].accent, style),
  };
}));

const designsById = new Map<string, DesignPreset>([...designs, ...legacyDesigns].map(item => [item.id, item]));

export function findDesign(id: string | undefined): DesignPreset | undefined {
  return id ? designsById.get(id) : undefined;
}

export function scenarioInstructions(role: Audience | undefined, style: VisualStyle | undefined, constrained: boolean, locale: 'zh' | 'en') {
  if (!role) {
    if (!style || constrained) return '';
    const roles = Object.values(Audience).join(', ');
    const spec = visualStyles[style];
    return locale === 'zh'
      ? '采用「' + spec.zh + '」风格（' + spec.guide.zh + '），原生计划使用 design="<场景>.' + style + '"，<场景> 按本次材料从 ' + roles + ' 中选择。根据本次材料选页，不引入示例事实。'
      : 'Use the ' + spec.en + ' style (' + spec.guide.en + ') with design="<scenario>.' + style + '" in the native plan, choosing the scenario from ' + roles + ' that fits this brief. Select slides from this brief only.';
  }
  const s = scenarios[role];
  const lines = [s.guide[locale]];
  if (constrained) lines.push(locale === 'zh'
    ? '只在允许编辑的内容区组织表达，保留本次模板的固定对象、母版、页序和必要署名。无法兼容时说明冲突。'
    : 'Use editable regions only. Keep required artwork, masters, order and credits. Explain conflicts.');
  else if (style) {
    const id = designId(role, style);
    const spec = visualStyles[style];
    lines.push(locale === 'zh'
      ? '采用「' + s.title.zh + ' · ' + spec.zh + '」风格（' + spec.guide.zh + '），原生计划使用 design="' + id + '"。根据本次材料选页，不引入示例事实。'
      : 'Use ' + s.title.en + ' · ' + spec.en + ' (' + spec.guide.en + ') with design="' + id + '" in the native plan. Select slides from this brief only.');
  }
  return lines.join('\n');
}
