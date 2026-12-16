import { afterEach, describe, expect, test, vi } from 'vitest';

import { pptCatalogFixture } from '../../../tests/fixtures/pptCreation';
import { getBuiltinShowcaseExamples } from '../../shared/homeShowcase/catalogs';
import { HomeShowcaseCategoryId, ShowcasePreviewKind } from '../../shared/homeShowcase/constants';
import { PptWorkflow } from '../../shared/pptCreation/constants';
import {
  TemplateAction,
  type TemplateRevision,
  TemplateScope,
} from '../../shared/pptCreation/library';
import { builtinDirection, exampleDirection } from '../../shared/pptCreation/templateDirection';
import {
  activeLibraryTemplates,
  buildPptStarterPrompt,
  composePptHomePrompt,
  type PptHomeDraft,
  PptHomeDraftSource,
  preparePptHomeSubmission,
} from './pptHomeDraft';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pptHomeDraft', () => {
  test('both localized entry points use the selected style, including built-in fallback demos', () => {
    const entries = getBuiltinShowcaseExamples(HomeShowcaseCategoryId.Pptx);
    const directions = new Set<string>();
    for (const example of entries) {
      if (example.preview.kind !== ShowcasePreviewKind.SlidesTemplate) throw new Error('Expected slide template');
      const guide = builtinDirection[example.preview.theme];
      directions.add(guide.zh);
      for (const locale of ['en', 'zh'] as const) {
        const prompt = composePptHomePrompt('Test topic', {
          source: PptHomeDraftSource.Builtin, id: example.id, label: example.title[locale],
          builtinExample: example, confirmOutline: false,
        }, locale);
        expect(prompt).toContain('Test topic');
        expect(prompt.split(guide[locale])).toHaveLength(2);
        expect(example.demoPrompt[locale]).toContain(guide[locale]);
        expect(prompt).not.toContain('{{input}}');
      }
    }
    expect(directions.size).toBe(entries.length);
  });

  test.each([
    ['product-launch', '对应型号', 'exact model'],
    ['water-cycle', '学生判断', 'answers in notes'],
    ['quarterly-review', '百分点', 'percentage points'],
    ['ai-office', '人工核对', 'human review'],
    ['thesis-proposal', '研究路径图', 'study and schedule'],
    ['career-plan', '不搜索个人信息', 'Never search'],
    ['industry-brief', '原始报告', 'original reports'],
  ])('the online %s card passes its own guidance without injecting demo facts', (id, zh, en) => {
    const example = { ...pptCatalogFixture().examples[0], id };
    const draft = { source: PptHomeDraftSource.Remote, id, label: 'Renamed', remoteExample: example, confirmOutline: true };
    for (const locale of ['zh', 'en'] as const) {
      const text = composePptHomePrompt('6 slides', draft, locale);
      expect(text).toContain(locale === 'zh' ? zh : en);
      expect(text).not.toContain(example.prompt[locale]);
      expect(text).toContain('<proposed_plan>');
    }
    expect(exampleDirection('unknown-' + id, 'zh')).toBe('');
  });

  test('a strict homepage edit retains page scope even if outline confirmation is toggled', () => {
    const example = { ...pptCatalogFixture().examples[0], id: 'deck-refresh', defaultWorkflow: PptWorkflow.Strict };
    const draft = { source: PptHomeDraftSource.Remote, id: example.id, label: '', remoteExample: example, confirmOutline: false };
    expect(buildPptStarterPrompt(draft, 'zh').text).toContain('页码与修改要求');
    const text = composePptHomePrompt('只改第 4 页', draft, 'zh');
    expect(text).toContain('只修改我指定的内容');
    expect(text).toContain('未经要求不换图');
    expect(text).not.toContain('目标页数：10');
    expect(text).not.toContain('同型号');
    const outline = composePptHomePrompt('Only slide 4', { ...draft, confirmOutline: true }, 'en');
    expect(outline).toContain('<proposed_plan>');
    expect(outline).not.toContain('Target slide count：');
  });

  test('builds fill-in-the-blank starter prompt highlighting the topic token', () => {
    const builtin = buildPptStarterPrompt(
      { source: PptHomeDraftSource.Builtin, id: 'ppt-tpl-mckinsey', label: '极简咨询风' },
      'zh',
    );
    expect(builtin.text.slice(builtin.selectStart, builtin.selectEnd)).toBe('【主题】');

    const makeover = buildPptStarterPrompt(
      { source: PptHomeDraftSource.Builtin, id: 'ppt-tpl-makeover', label: '旧稿美化' },
      'en',
    );
    expect(makeover.text.slice(makeover.selectStart, makeover.selectEnd)).toBe('[what to improve]');

    const rev: TemplateRevision = {
      scope: TemplateScope.Personal,
      id: 'a'.repeat(64),
      version: 3,
      name: '公司季度汇报',
      pages: 10,
      active: true,
      digest: 'b'.repeat(64),
    };
    const lib = buildPptStarterPrompt(
      { source: PptHomeDraftSource.Library, id: rev.id, label: '公司季度汇报 v3', libraryRevision: rev },
      'zh',
    );
    expect(lib.text).toContain('公司季度汇报');
    expect(lib.text.slice(lib.selectStart, lib.selectEnd)).toBe('【主题】');
  });

  test('composes builtin prompt respecting explicit user slide count and outline mode', () => {
    const example = getBuiltinShowcaseExamples(HomeShowcaseCategoryId.Pptx)[0];
    const draft: PptHomeDraft = {
      source: PptHomeDraftSource.Builtin,
      id: example.id,
      label: example.title.zh,
      builtinExample: example,
      slideCount: 14,
      confirmOutline: true,
    };

    const result = composePptHomePrompt('做 6 页 Q4 华东区经营复盘', draft, 'zh');
    expect(result).toContain('极简咨询风');
    expect(result).toContain('目标页数：6 页');
    expect(result).toContain('<proposed_plan>');
  });

  test('selects active revisions per group and sorts pinned folder default first', () => {
    const revisions: TemplateRevision[] = [
      { scope: TemplateScope.Personal, id: '1', version: 1, name: '年报', pages: 10, active: false, digest: 'd1' },
      { scope: TemplateScope.Personal, id: '2', version: 2, name: '年报', pages: 12, active: true, digest: 'd2' },
      { scope: TemplateScope.Team, id: '3', version: 1, name: '品牌发布', pages: 8, active: true, digest: 'd3' },
    ];

    const list = activeLibraryTemplates(revisions, '3');
    expect(list.map(item => item.id)).toEqual(['3', '2']);
  });

  test('re-reads library template on submission, stages file, records usage, and blocks missing templates', async () => {
    const rev: TemplateRevision = {
      scope: TemplateScope.Personal,
      id: '7'.repeat(64),
      version: 2,
      name: '大会模板',
      pages: 8,
      active: true,
      digest: 'a'.repeat(64),
    };
    const library = vi.fn(async ({ action }: { action: string }) => ({
      revisions: [rev],
      team: false,
      canPublish: false,
      file: action === TemplateAction.Read
        ? { name: '大会模板-v2.pptx', mimeType: 'application/octet-stream', base64Data: 'dGVzdA==' }
        : undefined,
    }));
    const saveInlineFile = vi.fn(async () => ({ success: true, path: '/work/大会模板-v2.pptx' }));
    vi.stubGlobal('window', {
      electron: {
        pptCreation: { library },
        dialog: { saveInlineFile },
      },
    });

    const draft: PptHomeDraft = {
      source: PptHomeDraftSource.Library,
      id: rev.id,
      label: '大会模板 v2',
      libraryRevision: rev,
      libraryProject: '/work',
      slideCount: 8,
      confirmOutline: false,
    };

    const prepared = await preparePptHomeSubmission({
      prompt: '做一份社区阅读日汇报',
      draft,
      language: 'zh',
      fileLabel: '附件',
      ownerAccountKey: 'user-1',
      cwd: '/work',
    });

    expect(library).toHaveBeenCalledWith(expect.objectContaining({ action: TemplateAction.Read, id: rev.id }));
    expect(library).toHaveBeenCalledWith(expect.objectContaining({ action: TemplateAction.Use, id: rev.id }));
    expect(saveInlineFile).toHaveBeenCalledWith(expect.objectContaining({ fileName: '大会模板-v2.pptx', cwd: '/work' }));
    expect(prepared.prompt).toContain('大会模板-v2.pptx');
    expect(prepared.prompt).toContain('附件: /work/大会模板-v2.pptx');
    expect(prepared.localInput?.attachments).toEqual([
      { path: '/work/大会模板-v2.pptx', name: '大会模板-v2.pptx', intent: 'file' },
    ]);

    library.mockResolvedValueOnce({ revisions: [], team: false, canPublish: false, file: undefined });
    await expect(
      preparePptHomeSubmission({
        prompt: '做一份社区阅读日汇报',
        draft,
        language: 'zh',
        fileLabel: '附件',
        ownerAccountKey: 'user-1',
        cwd: '/work',
      }),
    ).rejects.toThrow('pptPinMissing');
  });

  test('composes remote example prompt with slide count override', () => {
    const catalog = pptCatalogFixture();
    const example = catalog.examples[0];
    const draft: PptHomeDraft = {
      source: PptHomeDraftSource.Remote,
      id: example.id,
      label: example.title.zh,
      remoteCatalog: catalog,
      remoteExample: example,
      slideCount: 6,
      confirmOutline: false,
    };
    const prompt = composePptHomePrompt('华东区月度复盘', draft, 'zh');
    expect(prompt).toContain('华东区月度复盘');
    expect(prompt).toContain('目标页数：6');
  });
});
