import { describe, expect, test, vi } from 'vitest';

import { PortraitAsset } from '../../shared/desktopCompanion/portraitAnimation';
import { withPortraitImageDefault } from '../../shared/desktopCompanion/portraitModel';
import { MediaPreferenceMode, MediaSelectionMode, MediaSelectionSource } from '../../shared/media/defaultPolicy';
import { SkinWorkflowKind } from '../../shared/skin/constants';
import { t } from '../i18n';
import type { SkinWorkflowSessionState } from '../skins/skinWorkflowRegistry';
import { preferredCompanionImageModel } from './companionPortraitKit';
import { askCompanionConceptReview, ConceptDecision, preparePortraitImage } from './companionPortraitReview';

const native = { parameterSpec: { background: { values: ['auto', 'transparent'] }, output_format: { values: ['png'] } } };
const state = (): SkinWorkflowSessionState => ({ workflowKind: SkinWorkflowKind.CompanionPortrait, designId: 'design' });

describe('companion designer', () => {
  test('only a reviewed concept unlocks sheets, and the approved file is used for intro', () => {
    const workflow = state();
    expect(() => preparePortraitImage(workflow, PortraitAsset.Intro, native, {})).toThrow(/approval/);
    const options = { background: 'white' };
    expect(preparePortraitImage(workflow, PortraitAsset.Concept, native, options)).toMatch(/genuinely transparent/);
    expect(options).toMatchObject({ background: 'transparent', output_format: 'png', n: 1 });
    workflow.approvedConcept = '/generated/new-concept.png';
    const intro = { images: ['wrong.png'], background: 'transparent', output_format: 'png' };
    expect(preparePortraitImage(workflow, PortraitAsset.Intro, { parameterSpec: {} }, intro)).toMatch(/solid magenta/);
    expect(intro).toEqual({ images: [workflow.approvedConcept], n: 1, count: 1 });
    expect(() => preparePortraitImage(workflow, PortraitAsset.Concept, native, {})).toThrow();
  });

  test('accepts feedback in the preview card and distinguishes dismissal from an explicit stop', async () => {
    const question = t('desktopCompanionConceptQuestion');
    for (const [answer, expected] of [
      ['  Q版一些  ', { decision: ConceptDecision.Revise, feedback: 'Q版一些' }],
      [t('desktopCompanionConceptRevise'), { decision: ConceptDecision.Revise }],
      [t('desktopCompanionConceptApprove'), { decision: ConceptDecision.Approve }],
      [t('desktopCompanionConceptStop'), { decision: ConceptDecision.Stop }],
      ['', { decision: ConceptDecision.Deferred }],
    ] as const) {
      const ask = vi.fn().mockResolvedValue({ behavior: 'allow', answers: { [question]: answer } });
      expect(await askCompanionConceptReview('chat', 'preview', ask)).toEqual(expected);
      expect(ask).toHaveBeenCalledWith([expect.objectContaining({ previewImage: 'preview', isOther: true })], expect.any(Number), { sessionKey: 'chat', localOnly: true });
    }
  });

  test('applies only a valid catalog recommendation to inherited model preferences', () => {
    const selected = { mode: MediaSelectionMode.Image, modelId: 'chosen', imagePreference: MediaPreferenceMode.Selected };
    const disabled = { ...selected, imagePreference: MediaPreferenceMode.Off };
    const model = { modelId: 'future-image-model', displayName: 'New model' };
    for (const selection of [selected, disabled]) expect(withPortraitImageDefault(selection, model)).toBe(selection);
    const inherited = { ...selected, imagePreference: MediaPreferenceMode.Inherit, videoModelId: 'video' };
    expect(withPortraitImageDefault(inherited)).toBe(inherited);
    expect(withPortraitImageDefault(inherited, model)).toMatchObject({ imageModelId: model.modelId, videoModelId: 'video', imageSource: MediaSelectionSource.Default });
    for (const value of [undefined, 7, [], {}, { preferredImageModelId: ' invalid / id ' }]) expect(preferredCompanionImageModel(value)).toBeUndefined();
    expect(preferredCompanionImageModel({ preferredImageModelId: model.modelId })).toBe(model.modelId);
  });
});
