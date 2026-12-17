import { expect, test } from 'vitest';

import { PptWorkflow as W } from '../../shared/pptCreation/constants';
import { MaterialRole as R, validMaterialUses } from '../../shared/pptCreation/materials';
import { Audience, scenarioInstructions, VisualStyle } from '../../shared/pptCreation/scenarios';
import { oneTimeUpload, resolveTemplate, TemplateSelection as T } from './pptTemplateSelection';

const library = { pinned: 'v1', revisions: [], team: false, canPublish: false };
const name = '季度报告.pptx';

test('explicit choices override folder defaults while editing and source roles bypass the defaults', () => {
  expect(resolveTemplate(undefined, library, W.Generate, [], 'official')).toBe(T.Library + 'v1');
  expect(resolveTemplate('', library, W.Generate, [], 'official')).toBe('');
  expect(resolveTemplate(T.Upload, library, W.Generate, [], 'official')).toBe(T.Upload);
  expect(resolveTemplate(T.Upload, library, W.Strict, [], 'official')).toBe('');
  for (const role of [R.Original, R.Template, R.Current, R.Cover]) {
    expect(resolveTemplate(undefined, library, W.Generate, [{ name, role }], 'official')).toBe('');
  }
});

test('one-off template use never turns an original or content file into a template', () => {
  const plan = oneTimeUpload([{ name }, { name: '事实表.xlsx' }]);
  expect(plan?.[0].role).toBe(R.Template);
  expect(validMaterialUses(plan!, W.Generate, false, false, true)).toBe(true);
  expect(validMaterialUses(plan!, W.Strict, false, false)).toBe(false);
  expect(oneTimeUpload([{ name, role: R.Original }])).toBeUndefined();
  expect(oneTimeUpload([{ name }, { name: '另一稿.pptx' }])).toBeUndefined();
  expect(oneTimeUpload([{ name, role: R.Content }])).toBeUndefined();
});

test('a conference template locks its own design while retaining the speaking brief', () => {
  const guided = scenarioInstructions(Audience.Conference, VisualStyle.Creative, true, 'zh');
  expect(guided).toContain('署名');
  expect(guided).not.toContain('design=');
  expect(scenarioInstructions(Audience.Training, VisualStyle.Playful, false, 'en')).toContain('training.playful');
});

test('a style without a scenario lets the model pick a valid scenario for that style', () => {
  const zh = scenarioInstructions(undefined, VisualStyle.Minimal, false, 'zh');
  expect(zh).toContain('design="<场景>.minimal"');
  expect(zh).toContain(Audience.Engineering);
  expect(scenarioInstructions(undefined, VisualStyle.Creative, false, 'en')).toContain('design="<scenario>.creative"');
  expect(scenarioInstructions(undefined, VisualStyle.Creative, true, 'zh')).toBe('');
  expect(scenarioInstructions(undefined, undefined, false, 'zh')).toBe('');
});
