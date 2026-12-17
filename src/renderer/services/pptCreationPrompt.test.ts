import { expect, test } from 'vitest';

import { pptCatalogFixture } from '../../../tests/fixtures/pptCreation';
import { containsPlanModePrompt } from '../../shared/cowork/planMode';
import { NATIVE_SLIDE_LIMIT, PptDelivery } from '../../shared/pptCreation/authoring';
import { PptCreation, PptWorkflow } from '../../shared/pptCreation/constants';
import { buildPptOutlineSystemPrompt, shouldUsePptOutlinePrompt } from '../../shared/pptCreation/outline';
import { buildCoverContinuationPrompt, buildPptCreationPrompt, buildPptDirectPrompt } from './pptCreationPrompt';

test('custom work does not inherit fictional example content and includes the selected template', () => {
  const prompt = buildPptCreationPrompt(pptCatalogFixture().examples[0], { language: 'zh', useDemo: false,
    topic: '本季度留存分析', audience: '产品团队', slideCount: 8, workflow: PptWorkflow.Outline, templateName: 'business.pptx' });
  expect(prompt).not.toContain('使用演示数据制作');
  expect(prompt).toContain('本季度留存分析'); expect(prompt).toContain('business.pptx');
  expect(prompt).toContain('<proposed_plan>'); expect(prompt).toContain('等待我确认');
  expect(prompt).toContain('优先于示例的默认内容、受众、页数和修改范围');
});

test('an uploaded source deck keeps its facts instead of treating them as template placeholders', () => {
  const options = { useDemo: false, topic: 'Only revise slide 6', audience: '', slideCount: 10,
    workflow: PptWorkflow.Strict, templateName: 'original.pptx', sourceDeck: true };
  const zh = buildPptCreationPrompt(pptCatalogFixture().examples[0], { ...options, language: 'zh' });
  const en = buildPptCreationPrompt(pptCatalogFixture().examples[0], { ...options, language: 'en' });
  expect(zh).toContain('内容、数字、图表数据与备注均作为原稿保留');
  expect(zh).not.toContain('不作为本次事实材料');
  expect(en).toContain('preserve the uploaded PPTX content, figures, chart data and notes');
  expect(en).not.toContain('Do not treat its example text');
});
test('strict editing preserves scope without requesting another outline', () => {
  const prompt = buildPptCreationPrompt(pptCatalogFixture().examples[0], { language: 'en', useDemo: true,
    topic: 'Only revise slide 3', audience: '', slideCount: 10, workflow: PptWorkflow.Strict });
  expect(prompt).toContain('Only revise slide 3'); expect(prompt).toContain('modifying only requested');
  expect(prompt).not.toContain('<proposed_plan>');
});

test('template geometry, explicit scenarios and source edits take precedence over example suggestions', () => {
  const example = { ...pptCatalogFixture().examples[0], id: 'product-launch' };
  const opts = { language: 'zh' as const, useDemo: false, topic: '介绍产品', audience: '', slideCount: 6, workflow: PptWorkflow.Generate };
  for (const [id, clue] of [['business', '表头注明单位'], ['learning', '图注紧邻对象'], ['academic', '保留出处与局限']]) {
    const locked = buildPptCreationPrompt(example, { ...opts, templateName: 'template.pptx', templateId: id });
    expect(locked).toContain(clue);
    expect(locked).toContain('只在允许替换的图位');
  }
  const override = buildPptCreationPrompt(example, { ...opts, explicitScenario: true });
  expect(override).not.toContain('对应型号');
  expect(override).not.toContain(example.customPrompt.zh);
  const edit = buildPptCreationPrompt(example, { ...opts, sourceDeck: true });
  expect(edit).not.toContain('对应型号');
  expect(edit).not.toContain(example.customPrompt.zh);
  expect(edit).toContain('未经要求不换图');
  expect(edit).not.toContain('目标页数：6');
  expect(buildPptDirectPrompt('Demo', 'en', undefined, undefined, example)).toContain('official images');
  expect(buildPptDirectPrompt('Demo', 'zh', undefined, undefined, { ...example, id: 'deck-refresh' })).toContain('未经要求不换图');
});

test('continuing from an approved cover preserves editable slide 1 without another image charge', () => {
  const zh = buildCoverContinuationPrompt('新正文主题：植物的一生', 'cover.pptx', 'zh');
  expect(zh).toContain('新正文主题：植物的一生');
  expect(zh).toContain('附件「cover.pptx」');
  expect(zh).toContain('保留原生文字、插画和版式');
  expect(zh).toContain('不调用生图工具');
  expect(zh).toContain('目标页数包含这一页');
  const en = buildCoverContinuationPrompt('New topic', 'cover.pptx', 'en');
  expect(en).toContain('preserving its native text, illustration and layout');
  expect(en).toContain('preserve the source cover');
});

test('switching an outline example to direct creation retains edits and overrides its approval step', () => {
  const edited = 'Create 12 slides about our new topic. First present an outline for approval.';
  const prompt = buildPptDirectPrompt(edited, 'en', 'business.pptx');
  expect(prompt.startsWith(edited)).toBe(true);
  expect(prompt).toContain('business.pptx');
  expect(prompt).toContain('placeholders, not facts');
  expect(prompt.endsWith('Do not wait for separate outline approval.')).toBe(true);
});
test('presentation planning retains the runtime gate without asking for a software implementation plan', () => {
  const prompt = buildPptOutlineSystemPrompt();
  expect(containsPlanModePrompt(prompt)).toBe(true);
  expect(prompt).toContain('本轮为只读模式');
  expect(prompt).toContain('按页编号的逐页大纲');
  expect(prompt).toContain('对大纲提出调整意见不代表批准生成');
  expect(prompt).not.toContain('核心改动、验证方式');
});

test('PPT expert outline adjustments remain presentations after transient skill selection is cleared', () => {
  expect(shouldUsePptOutlinePrompt([], [PptCreation.ActionId], 'Base agent instructions')).toBe(true);
  expect(shouldUsePptOutlinePrompt([PptCreation.ActionId], [], '')).toBe(true);
  expect(shouldUsePptOutlinePrompt([], [], buildPptOutlineSystemPrompt())).toBe(true);
  expect(shouldUsePptOutlinePrompt([], [], 'Base agent instructions')).toBe(false);
});

test('native creation is opt-in and retains outline approval, originals, templates and the supported page limit', () => {
  const example = pptCatalogFixture().examples[0];
  const base = { language: 'zh' as const, useDemo: false, topic: '订单复盘', audience: '门店', slideCount: 8,
    workflow: PptWorkflow.Outline, delivery: PptDelivery.Talk };
  const prompt = buildPptCreationPrompt(example, base);
  expect(prompt).toContain('现场讲解');
  expect(prompt).toContain('原生创作试用');
  expect(prompt).toContain('等待我确认');
  expect(buildPptCreationPrompt(example, { ...base, delivery: PptDelivery.Read, language: 'en' })).toContain('reading after the meeting');
  for (const change of [{ delivery: PptDelivery.Auto }, { sourceDeck: true }, { templateName: 'template.pptx' },
    { workflow: PptWorkflow.Strict }, { slideCount: NATIVE_SLIDE_LIMIT + 1 }]) {
    expect(buildPptCreationPrompt(example, { ...base, ...change })).not.toContain('原生创作试用');
  }
  expect(buildPptDirectPrompt('新建', 'zh', undefined, PptDelivery.Read)).toContain('会后阅读');
  expect(buildPptDirectPrompt('新建', 'zh', 'theme.pptx', PptDelivery.Read)).not.toContain('原生创作试用');
});
