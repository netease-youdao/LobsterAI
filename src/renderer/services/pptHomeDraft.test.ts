import { afterEach, describe, expect, test, vi } from 'vitest';

import { pptCatalogFixture } from '../../../tests/fixtures/pptCreation';
import { getBuiltinShowcaseExamples } from '../../shared/homeShowcase/catalogs';
import { HomeShowcaseCategoryId } from '../../shared/homeShowcase/constants';
import {
  TemplateAction,
  type TemplateRevision,
  TemplateScope,
} from '../../shared/pptCreation/library';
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
