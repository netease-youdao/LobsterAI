import type { CoworkLocalInput } from '../../shared/cowork/inputAttachments';
import {
  type HomeShowcaseExample,
} from '../../shared/homeShowcase/constants';
import {
  type PptCatalog,
  type PptExample,
  type PptPreparedFile,
  PptWorkflow,
} from '../../shared/pptCreation/constants';
import {
  TemplateAction,
  type TemplateRevision,
  TemplateScope,
} from '../../shared/pptCreation/library';
import { layoutDirection } from '../../shared/pptCreation/templateDirection';
import type { LanguageType } from './i18n';
import { buildPptCreationPrompt } from './pptCreationPrompt';
import { requestedSlideCount } from './pptSlideCount';

export const PptHomeDraftSource = {
  Builtin: 'builtin',
  Remote: 'remote',
  Library: 'library',
} as const;
export type PptHomeDraftSource = typeof PptHomeDraftSource[keyof typeof PptHomeDraftSource];

export const PPT_HOME_SLIDE_COUNT_PRESETS = [6, 8, 10, 14] as const;

export interface PptHomeDraft {
  source: PptHomeDraftSource;
  id: string;
  label: string;
  previewUrl?: string;
  builtinExample?: HomeShowcaseExample;
  remoteCatalog?: PptCatalog;
  remoteExample?: PptExample;
  libraryRevision?: TemplateRevision;
  libraryProject?: string;
  slideCount?: number;
  confirmOutline: boolean;
}

export interface PptStarterPrompt {
  text: string;
  selectStart: number;
  selectEnd: number;
}

export function buildPptStarterPrompt(
  draft: Pick<PptHomeDraft, 'source' | 'id' | 'label' | 'libraryRevision' | 'remoteExample'>,
  language: LanguageType,
): PptStarterPrompt {
  const zh = language === 'zh';
  let text: string;
  let token: string;

  if (draft.source === PptHomeDraftSource.Library && draft.libraryRevision) {
    token = zh ? '【主题】' : '[topic]';
    text = zh
      ? `用「${draft.libraryRevision.name}」模板做一份关于${token}的演示文稿`
      : `Create a presentation about ${token} using the "${draft.libraryRevision.name}" template`;
  } else if (draft.remoteExample?.defaultWorkflow === PptWorkflow.Strict) {
    token = zh ? '【页码与修改要求】' : '[slides and changes]';
    text = zh ? `请只修改原稿的${token}，其余页面保持不变` : `Revise only ${token} in the source deck and preserve all other slides`;
  } else if (draft.id === 'ppt-tpl-makeover') {
    token = zh ? '【需要优化的重点】' : '[what to improve]';
    text = zh
      ? `帮我美化这份 PPT，重点优化${token}`
      : `Polish and redesign this presentation, focusing on ${token}`;
  } else {
    token = zh ? '【主题】' : '[topic]';
    text = zh
      ? `帮我做一份关于${token}的演示文稿`
      : `Create a presentation about ${token}`;
  }

  const selectStart = text.indexOf(token);
  const selectEnd = selectStart >= 0 ? selectStart + token.length : text.length;
  return { text, selectStart: Math.max(0, selectStart), selectEnd };
}

export function composePptHomePrompt(
  userPrompt: string,
  draft: PptHomeDraft,
  language: LanguageType,
  stagedTemplateName?: string,
): string {
  const trimmed = userPrompt.trim();
  const zh = language === 'zh';
  const workflow = draft.confirmOutline ? PptWorkflow.Outline : PptWorkflow.Generate;

  if (draft.source === PptHomeDraftSource.Remote && draft.remoteExample) {
    const original = draft.remoteExample.defaultWorkflow === PptWorkflow.Strict;
    return buildPptCreationPrompt(draft.remoteExample, {
      language,
      useDemo: false,
      topic: trimmed,
      audience: '',
      slideCount: draft.slideCount ?? draft.remoteExample.slideCount,
      workflow: original && !draft.confirmOutline ? PptWorkflow.Strict : workflow,
      templateName: stagedTemplateName,
      templateId: draft.remoteExample.templateId,
      sourceDeck: original,
    });
  }

  const lines: string[] = [];
  if (draft.source === PptHomeDraftSource.Builtin && draft.builtinExample) {
    lines.push(
      draft.builtinExample.customPromptTemplate[language]
        .replace(/\{\{input\}\}/g, trimmed || draft.builtinExample.customSlot.demoValue[language])
        .trim(),
    );
  } else {
    lines.push(trimmed);
  }

  const explicitCount = requestedSlideCount(trimmed) ?? draft.slideCount;
  if (explicitCount) {
    lines.push(
      zh
        ? `目标页数：${explicitCount} 页（含封面与结尾）。`
        : `Target slide count: ${explicitCount} slides (including cover and closing).`,
    );
  }

  if (stagedTemplateName) {
    lines.push(
      zh
        ? `模板：使用附件中的「${stagedTemplateName}」，先检查原生布局、配色和占位符；模板中的示例文字与数值不作为本次事实材料。另存新文件，保留原始模板。`
        : `Template: inspect the native layouts, colors and placeholders in the attached "${stagedTemplateName}". Do not treat its example text or figures as facts for this task. Save a new file and preserve the original.`,
    );
    lines.push(layoutDirection(undefined, language));
  }

  lines.push(
    zh
      ? '交付可编辑的 PPTX；文字、表格及关键图表使用原生对象。检查每页的溢出、遮挡与字号，提供最终文件链接。保留原始资料，不编造事实；已有信息足够时不重复追问。'
      : 'Deliver an editable PPTX with native text, tables and key charts. Check every slide for overflow, overlap and readable font sizes; link the final file. Preserve source files, do not invent facts, and do not repeat answered questions.',
  );

  if (draft.confirmOutline) {
    lines.push(
      zh
        ? '本轮先整理逐页大纲：每页标题、主要内容、证据或素材、图表和版式。放在一个 <proposed_plan> 中，等待我确认后再制作 PPTX。'
        : 'First prepare a slide-by-slide outline with titles, key content, evidence/materials, charts and layouts. Put it in one <proposed_plan> block and wait for confirmation before creating the PPTX.',
    );
  } else {
    lines.push(
      zh
        ? '资料和要求齐全后直接开始制作，无须再次确认大纲。'
        : 'When the provided materials are sufficient, start creating without another outline confirmation.',
    );
  }

  return lines.filter(Boolean).join('\n\n');
}

export function activeLibraryTemplates(
  revisions: TemplateRevision[],
  pinnedId?: string,
): TemplateRevision[] {
  const byGroup = new Map<string, TemplateRevision>();
  for (const rev of revisions) {
    const groupKey = `${rev.scope}:${rev.name.normalize().toLowerCase()}`;
    const existing = byGroup.get(groupKey);
    if (!existing) {
      byGroup.set(groupKey, rev);
      continue;
    }
    if (rev.id === pinnedId || (existing.id !== pinnedId && rev.active && !existing.active)) {
      byGroup.set(groupKey, rev);
    } else if (
      existing.id !== pinnedId
      && rev.active === existing.active
      && rev.version > existing.version
    ) {
      byGroup.set(groupKey, rev);
    }
  }

  return [...byGroup.values()].sort((a, b) => {
    const aPinned = a.id === pinnedId ? 1 : 0;
    const bPinned = b.id === pinnedId ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;
    if (a.scope !== b.scope) return a.scope === TemplateScope.Personal ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export interface PreparePptSubmissionParams {
  prompt: string;
  draft: PptHomeDraft;
  language: LanguageType;
  fileLabel: string;
  ownerAccountKey?: string;
  cwd?: string;
  localInput?: CoworkLocalInput;
}

export interface PreparedPptSubmission {
  prompt: string;
  localInput?: CoworkLocalInput;
  titleInput: string;
}

export async function preparePptHomeSubmission(
  params: PreparePptSubmissionParams,
): Promise<PreparedPptSubmission> {
  const { prompt, draft, language, fileLabel, ownerAccountKey, cwd, localInput } = params;
  const rawTitle = localInput?.text?.trim() || prompt.trim();
  let templateFile: PptPreparedFile | undefined;

  if (draft.source === PptHomeDraftSource.Library && draft.libraryRevision) {
    if (!ownerAccountKey || !window.electron?.pptCreation?.library) {
      throw new Error('pptPinMissing');
    }
    const read = await window.electron.pptCreation.library({
      action: TemplateAction.Read,
      owner: ownerAccountKey,
      project: draft.libraryProject ?? cwd ?? '',
      scope: draft.libraryRevision.scope,
      id: draft.libraryRevision.id,
    });
    if (!read?.file) {
      throw new Error('pptPinMissing');
    }
    templateFile = read.file;
  } else if (
    draft.source === PptHomeDraftSource.Remote
    && draft.remoteCatalog
    && draft.remoteExample?.templateId
  ) {
    const template = draft.remoteCatalog.templates.find(
      item => item.id === draft.remoteExample!.templateId,
    );
    if (template) {
      templateFile = await window.electron.pptCreation.getAsset({
        version: draft.remoteCatalog.version,
        templateId: template.id,
        assetId: template.file.id,
      });
    }
  }

  let savedPath: string | undefined;
  if (templateFile) {
    const saved = await window.electron.dialog.saveInlineFile({
      dataBase64: templateFile.base64Data,
      fileName: templateFile.name,
      mimeType: templateFile.mimeType,
      cwd: draft.libraryProject || cwd || undefined,
    });
    if (!saved.success || !saved.path) {
      throw new Error('pptCreationPrepareFailed');
    }
    savedPath = saved.path;
    if (draft.source === PptHomeDraftSource.Library && draft.libraryRevision && ownerAccountKey) {
      void window.electron.pptCreation.library({
        action: TemplateAction.Use,
        owner: ownerAccountKey,
        project: draft.libraryProject ?? cwd ?? '',
        id: draft.libraryRevision.id,
      });
    }
  }

  const composed = composePptHomePrompt(prompt, draft, language, templateFile?.name);
  const finalPrompt = savedPath ? `${composed}\n\n${fileLabel}: ${savedPath}` : composed;
  const nextLocalInput: CoworkLocalInput | undefined = savedPath && templateFile
    ? {
      text: localInput?.text ?? rawTitle,
      attachments: [
        ...(localInput?.attachments ?? []),
        { path: savedPath, name: templateFile.name, intent: 'file' },
      ],
    }
    : localInput;

  return {
    prompt: finalPrompt,
    localInput: nextLocalInput,
    titleInput: rawTitle,
  };
}
