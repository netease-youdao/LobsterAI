import { PdfQuickPromptAction } from '@shared/pdf/constants';

export interface PdfPromptBuildInput {
  action: PdfQuickPromptAction;
  fileName: string;
  filePath?: string;
  page?: number;
  language: 'zh' | 'en';
}

export function buildPdfQuickPrompt(input: PdfPromptBuildInput): string {
  const { action, fileName, filePath, page, language } = input;
  const location = filePath ? `${fileName} (${filePath})` : fileName;
  const pageTag = page && page >= 1 ? (language === 'zh' ? `第 ${page} 页` : `page ${page}`) : '';

  if (language === 'zh') {
    switch (action) {
      case PdfQuickPromptAction.PaperGuide:
        return [
          `请使用内置 PDF 工具精读《${location}》，输出一份结构化论文导读：`,
          '1. 一句话总结：它解决什么问题、凭什么值得读；',
          '2. 核心方法与架构设计；',
          '3. 实验设置、核心指标与关键表格数据（请用 pdf_search 核实关键数字，并在结论后附带可点击页码引用）；',
          '4. 主要局限与适用边界；',
          '5. 建议优先精读的 3 处原文位置及理由（调用 pdf_show 定位最关键的一处）。',
        ].join('\n');
      case PdfQuickPromptAction.AutoAnnotate:
        return [
          `请使用 pdf_inspect、pdf_read 与 pdf_search 梳理《${location}》的核心论点、关键方法与局限性，`,
          '并调用 pdf_show（开启 saveHighlight: true）在 PDF 中分色标注 3-5 处最关键的原文依据（黄色=核心贡献，绿色=方法与实验，红色=局限性），最后汇总一份带页码引用的批注清单。',
        ].join('');
      case PdfQuickPromptAction.TranslateExplain:
        return `请将上面引用的《${fileName}》${pageTag ? `${pageTag}` : ''}选段翻译为流畅的中文学术表达，并结合上下文解释其中的核心术语与逻辑。`;
      case PdfQuickPromptAction.ExplainFormula:
        return `请结合《${location}》上下文，通俗拆解上面引用的${pageTag ? `${pageTag}` : ''}公式、符号定义或图表数据含义，说明它在方法中的作用。`;
      case PdfQuickPromptAction.SummarizeSelection:
        return `请提炼上面引用的《${fileName}》${pageTag ? `${pageTag}` : ''}选段的核心要点，并用要点列表总结。`;
      default:
        return `请分析《${location}》。`;
    }
  }

  switch (action) {
    case PdfQuickPromptAction.PaperGuide:
      return [
        `Please read "${location}" using the built-in PDF tools and produce a structured paper guide:`,
        '1. One-sentence takeaway (problem & why it matters);',
        '2. Core method and architecture;',
        '3. Experimental setup, key benchmarks, and tables (verify exact numbers with pdf_search and include clickable page citations);',
        '4. Limitations and scope;',
        '5. Top 3 passages worth reading first (and call pdf_show on the single most important finding).',
      ].join('\n');
    case PdfQuickPromptAction.AutoAnnotate:
      return `Please analyze "${location}" using pdf_inspect/pdf_read/pdf_search, then call pdf_show with saveHighlight: true to highlight 3-5 key passages (yellow = core contribution, green = method/results, red = limitations) and provide a summary with clickable citations.`;
    case PdfQuickPromptAction.TranslateExplain:
      return `Please explain and paraphrase the quoted excerpt from "${fileName}"${pageTag ? ` (${pageTag})` : ''} clearly, clarifying key terminology and its role in the paper.`;
    case PdfQuickPromptAction.ExplainFormula:
      return `Please explain the quoted formula, notation, or chart/table from "${location}"${pageTag ? ` (${pageTag})` : ''} in plain terms within the context of this paper.`;
    case PdfQuickPromptAction.SummarizeSelection:
      return `Please summarize the key takeaways from the quoted excerpt of "${fileName}"${pageTag ? ` (${pageTag})` : ''} in concise bullet points.`;
    default:
      return `Please analyze "${location}".`;
  }
}
