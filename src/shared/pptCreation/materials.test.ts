import { expect, test } from 'vitest';

import { PptWorkflow as Workflow } from './constants';
import { defaultMaterialRole, materialInstructions, MaterialRole as Role, rolesForFile, validMaterialUses } from './materials';

test('automatic roles preserve the default prompt and constrain choices by file type', () => {
  expect(materialInstructions([{ name: 'example.pptx', role: Role.Auto }], {}, 'zh', Workflow.Generate)).toBe('');
  expect(rolesForFile('cases.XLSX')).toEqual([Role.Auto, Role.Content]);
  expect(rolesForFile('poster.PNG')).toContain(Role.Illustration);
  expect(rolesForFile('poster.PNG')).not.toContain(Role.Cover);
  expect(rolesForFile('report.pptx')).toContain(Role.Both);
});

test('distinguishes a template, an approved cover and three reviewed versions, rejecting ambiguous attachments', () => {
  const template = { name: 'style.pptx', role: Role.Template };
  const original = { name: 'source.pptx', role: Role.Original };
  const baseline = { name: 'baseline.pptx', role: Role.Baseline };
  const current = { name: 'current.pptx', role: Role.Current };
  const proposed = { name: 'new.pptx', role: Role.Incoming };
  expect(validMaterialUses([template, original], Workflow.Generate, false, false)).toBe(false);
  expect(validMaterialUses([template], Workflow.Generate, false, false, true)).toBe(true);
  expect(validMaterialUses([template], Workflow.Generate, true, false)).toBe(false);
  expect(validMaterialUses([{ name: 'a.pptx', role: Role.Style }], Workflow.Generate, false, false, true)).toBe(false);
  expect(validMaterialUses([original], Workflow.Generate, false, true)).toBe(false);
  expect(validMaterialUses([original], Workflow.Generate, true, false)).toBe(false);
  expect(validMaterialUses([template], Workflow.Strict, false, false)).toBe(false);
  expect(validMaterialUses([template, { name: 'STYLE.PPTX' }], Workflow.Generate, false, false)).toBe(false);
  expect(validMaterialUses([baseline], Workflow.Generate, false, false)).toBe(false);
  expect(validMaterialUses([baseline, current, proposed], Workflow.Generate, false, false)).toBe(true);
  const prompt = materialInstructions([baseline, current, proposed], { web: true }, 'zh', Workflow.Outline);
  expect(prompt).toContain('上期生成');
  expect(prompt).toContain('用户手改');
  expect(prompt).toContain('本轮只给大纲');
  expect(prompt).toContain('离线查看');
});

test('preserves requested content coverage and static outputs in both languages, quoting file labels', () => {
  for (const locale of ['zh', 'en'] as const) {
    const name = 'file".pptx';
    const prompt = materialInstructions([{ name, role: Role.Both }],
      { decision: 'Decision A', required: 'Evidence B', flexible: true, pdf: true }, locale, Workflow.Generate);
    for (const expected of [JSON.stringify(name), 'Decision A', 'Evidence B', 'PDF']) expect(prompt).toContain(expected);
  }
});

test('keeps a single reusable style separate from editable originals, templates and reference documents', () => {
  const saved = { name: '配色.pptstyle.json' };
  expect(defaultMaterialRole(saved.name)).toBe(Role.SavedStyle);
  expect(rolesForFile(saved.name)).toEqual([Role.SavedStyle]);
  expect(rolesForFile('deck.pptx')).not.toContain(Role.SavedStyle);
  expect(validMaterialUses([saved], Workflow.Generate, false, false)).toBe(true);
  expect(validMaterialUses([saved, { name: 'other.pptstyle.json' }], Workflow.Generate, false, false)).toBe(false);
  expect(validMaterialUses([saved], Workflow.Strict, false, false)).toBe(false);
  expect(validMaterialUses([saved], Workflow.Generate, true, false)).toBe(false);
  expect(validMaterialUses([saved, { name: 'file.pptx', role: Role.Template }], Workflow.Generate, false, false)).toBe(false);
  for (const lang of ['zh', 'en'] as const) {
    expect(materialInstructions([saved], {}, lang, Workflow.Generate)).toContain('--style');
    expect(materialInstructions([], { saveStyle: true }, lang, Workflow.Generate)).toContain('.pptstyle.json');
    expect(materialInstructions([], { saveStyle: true }, lang, Workflow.Strict)).toBe('');
  }
});
