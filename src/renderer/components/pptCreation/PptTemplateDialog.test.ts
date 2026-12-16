// @vitest-environment happy-dom
import { configureStore } from '@reduxjs/toolkit';
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Provider } from 'react-redux';
import { afterEach, expect, test, vi } from 'vitest';

import { pptCatalogFixture } from '../../../../tests/fixtures/pptCreation';
import { PptDelivery } from '../../../shared/pptCreation/authoring';
import { PptExampleMode, PptWorkflow } from '../../../shared/pptCreation/constants';
import { TemplateAction as A, type TemplateRequest, TemplateScope as S } from '../../../shared/pptCreation/library';
import { MaterialRole } from '../../../shared/pptCreation/materials';
import { Audience, VisualStyle } from '../../../shared/pptCreation/scenarios';
import { i18nService } from '../../services/i18n';
import { TemplateSelection as T } from '../../services/pptTemplateSelection';
import PptExampleDialog from './PptExampleDialog';

vi.mock('./TemplatePreview', () => ({ default: () => createElement('div', { 'data-preview': true }) }));
let root: Root;
const id = '7'.repeat(64);
const revision = { scope: S.Personal, id, version: 1, name: '大会', pages: 8, active: true, digest: 'a'.repeat(64) };
const secondId = '9'.repeat(64);
const peer = { ...revision, id: secondId, version: 2, digest: 'd'.repeat(64), active: false };
const file = { name: '大会-v1.pptx', base64Data: 'dGVzdA==', mimeType: 'application/octet-stream' };
const state = {
  auth: { ownerAccountKey: 'signed-in', accountGeneration: 1 },
  cowork: { draftAttachments: {}, config: { workingDirectory: '/home' } },
  agent: { agents: [{ id: 'a', workingDirectory: '/conference' }], currentAgentId: 'a' },
};
afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllGlobals();
});

async function mount(selectSaved: boolean, topic = '大会演示') {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const library = vi.fn(async ({ action, id: requested }: TemplateRequest) => ({
    revisions: [revision, peer], team: false, canPublish: false,
    file: action !== A.Read ? undefined : requested === secondId ? { ...file, name: '大会-v2.pptx', base64Data: 'dGVzdDI=' } : file,
  }));
  Object.defineProperty(window, 'electron', { value: { pptCreation: { library } }, configurable: true });
  const store = configureStore({ reducer: (s = state) => s });
  const catalog = pptCatalogFixture();
  const example = { ...catalog.examples[0], id: T.Entry, previews: [], materials: [] };
  const onUse = vi.fn(async () => true);
  const onClose = vi.fn();
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Provider, {
    store, children: createElement(PptExampleDialog, {
      catalog, example, onUse, onClose,
      initialState: {
        mode: PptExampleMode.Guided, prompt: '试用', topic, audience: '现场', slideCount: 8, slide: 0,
        delivery: PptDelivery.Auto, workflow: PptWorkflow.Generate, useDemo: false,
        templateId: selectSaved ? T.Library + id : '', files: [], choice: { role: Audience.Conference, style: VisualStyle.Creative },
      },
    }),
  } as React.ComponentProps<typeof Provider>)));
  const submit = [...document.querySelectorAll('button')].find(b => b.textContent === i18nService.t('pptPrepareDraft'))!;
  expect(submit?.disabled).toBe(false);
  return { library, onUse, onClose, submit };
}

test('selects a local file, rechecks it on submit and uses the conference brief without its preset colors', async () => {
  const { library, onUse, submit } = await mount(true);
  expect(library).toHaveBeenCalledWith(expect.objectContaining({ action: A.Read, owner: 'signed-in', project: '/conference', id }));
  await act(async () => submit.click());
  expect(library).toHaveBeenCalledWith(expect.objectContaining({ action: A.Use, id }));
  expect(library.mock.calls.filter(([r]) => r.action === A.Read)).toHaveLength(2);
  expect(onUse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    useDemo: false, files: [{ ...file, role: MaterialRole.Template }], prompt: expect.not.stringContaining('design='),
  }));
});

test('submits the project and explicit slide count with the reviewed template', async () => {
  const { submit, onUse } = await mount(true, '制作五页，现场演示');
  await act(async () => submit.click());
  expect(onUse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    project: '/conference', prompt: expect.stringMatching(/(?:目标页数|Target slide count)：5/),
    files: [{ ...file, role: MaterialRole.Template }],
  }));
});

test('previews another version without changing the submitted revision or attaching two files', async () => {
  const { submit, onUse, library } = await mount(true);
  const comparison = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === secondId))!;
  await act(async () => {
    comparison.value = secondId;
    comparison.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(library).toHaveBeenCalledWith(expect.objectContaining({ action: A.Read, id: secondId }));
  expect(document.body.textContent).toContain(i18nService.t('pptComparisonOnly'));
  await act(async () => submit.click());
  expect(onUse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ files: [{ ...file, role: MaterialRole.Template }] }));
});

test('shows an original design and uses the selected scenario without attaching an example', async () => {
  const { submit, onUse } = await mount(false);
  expect(document.querySelector('svg[role="img"] ellipse')).toBeTruthy();
  await act(async () => submit.click());
  expect(onUse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    useDemo: false, files: [], prompt: expect.stringContaining('conference.creative'),
  }));
});

test('a removed team file or revoked permission blocks submission of the cached bytes', async () => {
  const { library, onUse, onClose, submit } = await mount(true);
  library.mockRejectedValueOnce(new Error('removed'));
  await act(async () => submit.click());
  expect(onUse).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain(i18nService.t('pptPinMissing'));
});

test('switches from template tab to smart design, updates live preview via scenario and style cards, and submits design id', async () => {
  const { onUse, submit } = await mount(true);
  const designTab = [...document.querySelectorAll('button')].find(b => b.textContent?.includes(i18nService.t('pptStageDesignTab')))!;
  await act(async () => designTab.click());
  const financePill = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('财务与投资') || b.textContent?.includes('Finance'))!;
  await act(async () => financePill.click());
  const minimalCard = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('极简留白') || b.textContent?.includes('Minimal'))!;
  await act(async () => minimalCard.click());
  expect(document.querySelector('svg[role="img"]')).toBeTruthy();
  await act(async () => submit.click());
  expect(onUse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    files: [],
    prompt: expect.stringContaining('finance.minimal'),
  }));
});

test('picking a scenario keeps the style on auto instead of forcing one', async () => {
  const { onUse, submit } = await mount(false);
  const buttons = () => [...document.querySelectorAll('button')];
  const autoStyleCard = buttons().find(b => b.textContent === i18nService.t('pptStyleAuto'))!;
  await act(async () => autoStyleCard.click());
  expect(autoStyleCard.getAttribute('aria-pressed')).toBe('true');
  const financePill = buttons().find(b => b.textContent?.includes('财务与投资') || b.textContent?.includes('Finance'))!;
  await act(async () => financePill.click());
  expect(document.body.textContent).toContain(i18nService.t('pptStyleAutoBadge'));
  await act(async () => submit.click());
  const prompt = (onUse.mock.calls[0] as unknown[])[1] as { prompt: string };
  expect(prompt.prompt).not.toContain('design=');
});

test('picking a style keeps the scenario on auto and lets the model choose it', async () => {
  const { onUse, submit } = await mount(false);
  const autoPill = [...document.querySelectorAll('button')]
    .find(b => b.getAttribute('aria-pressed') !== null && b.textContent === i18nService.t('pptScenarioAuto'))!;
  await act(async () => autoPill.click());
  await act(async () => submit.click());
  expect(onUse).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
    prompt: expect.stringMatching(/design="<(?:场景|scenario)>\.creative"/),
  }));
});

test('shows source deck refinement stage in strict workflow and toggles custom slide count without duplicate preset input', async () => {
  await mount(false);
  expect(document.querySelector('input[type="number"]')).toBeNull();
  const customBtn = [...document.querySelectorAll('button')].find(b => b.textContent === i18nService.t('pptSlideCountCustom'))!;
  await act(async () => customBtn.click());
  expect(document.querySelector('input[type="number"]')).toBeTruthy();

  const strictBtn = [...document.querySelectorAll('button')].find(b => b.textContent === i18nService.t('pptWorkflowStrictShort'))!;
  await act(async () => strictBtn.click());
  expect(document.body.textContent).toContain(i18nService.t('pptStrictModeTitle'));
});
