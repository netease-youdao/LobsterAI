import { expect, test } from 'vitest';

import { pptCatalogFixture } from '../../../tests/fixtures/pptCreation';
import { PptWorkflow } from '../../shared/pptCreation/constants';
import { buildPptCreationPrompt } from './pptCreationPrompt';
import { requestedSlideCount } from './pptSlideCount';

test.each([
  ['制作五页，再在第 3 页加一张表', 5], ['做成 ５ 页现场演讲', 5], ['共十二页', 12],
  ['做成二十三张幻灯片', 23], ['a six-slide pitch', 6], ['Make 18 slides', 18],
  ['请改第十页', undefined], ['参考 30 页 PDF', undefined], ['only revise slide 4', undefined],
  ['5 到 8 页', null], ['6–8 slides', null], ['between 6 and 9 slides', null], ['design and 9 slides', 9], ['最多 7 页', null], ['先做5页，再做8页', null],
] as const)('recognises the requested length of %s', (brief, expected) => {
  expect(requestedSlideCount(brief)).toBe(expected);
});

test('the prompt never appends a conflicting preset or a page count to a strict edit', () => {
  const input = { language: 'zh' as const, audience: '', slideCount: 10, useDemo: false,
    workflow: PptWorkflow.Generate, topic: '做成五页现场演示' };
  const example = pptCatalogFixture().examples[0];
  expect(buildPptCreationPrompt(example, input)).toContain('目标页数：5');
  for (const options of [input, { ...input, topic: '5 至 8 页' }, { ...input, topic: '改第 3 页', workflow: PptWorkflow.Strict }]) {
    expect(buildPptCreationPrompt(example, options)).not.toContain('目标页数：10');
  }
});
