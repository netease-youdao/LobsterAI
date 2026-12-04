import { PortraitAsset, PortraitSheet } from '../../shared/desktopCompanion/portraitAnimation';
import { supportsPortraitAlpha } from '../../shared/desktopCompanion/portraitModel';
import { ConfirmationBehavior } from '../../shared/media/confirmation';
import { t } from '../i18n';
import type { McpRuntime } from '../mcp/mcpRuntime';
import type { SkinWorkflowSessionState } from '../skins/skinWorkflowRegistry';

export const ConceptDecision = { Approve: 'approve', Revise: 'revise', Stop: 'stop' } as const;
export type ConceptDecision = typeof ConceptDecision[keyof typeof ConceptDecision];

export async function askCompanionConceptReview(sessionKey: string, preview: string, ask: McpRuntime['askUserInternal']): Promise<ConceptDecision> {
  const question = t('desktopCompanionConceptQuestion');
  const approve = t('desktopCompanionConceptApprove');
  const revise = t('desktopCompanionConceptRevise');
  const response = await ask([{
    question, subtitle: t('desktopCompanionConceptDetail'), previewImage: preview, isOther: false, allowSkip: false,
    options: [{ label: approve }, { label: revise }, { label: t('desktopCompanionConceptStop') }],
  }], 10 * 60_000, { sessionKey, localOnly: true });
  const answer = response?.behavior === ConfirmationBehavior.Allow ? response.answers?.[question] : undefined;
  if (answer === approve) return ConceptDecision.Approve;
  if (answer === revise) return ConceptDecision.Revise;
  return ConceptDecision.Stop;
}

export function preparePortraitImage(state: SkinWorkflowSessionState, asset: unknown, model: Parameters<typeof supportsPortraitAlpha>[0], params: Record<string, unknown>, repair = false): string | undefined {
  if (asset !== PortraitAsset.Concept && !Object.values(PortraitSheet).some(value => value === asset)) {
    throw new Error('Set companionAsset to concept, intro, travel or reactions for this designer.');
  }
  if (asset !== PortraitAsset.Concept && !state.approvedConcept) throw new Error('Show the concept and request user approval before ordering any action sheets.');
  if (asset === PortraitAsset.Concept && state.approvedConcept) throw new Error('This concept is approved. Use it for the action sheets.');
  if (repair) return undefined;
  if (asset === PortraitSheet.Intro) params.images = [state.approvedConcept];
  delete params.outputFormat;
  const nativeAlpha = supportsPortraitAlpha(model);
  if (nativeAlpha) {
    params.background = 'transparent';
    params.output_format = 'png';
  } else {
    delete params.background;
    delete params.output_format;
  }
  params.n = 1;
  params.count = 1;
  return nativeAlpha
    ? 'Isolate the character on a genuinely transparent PNG canvas with clean alpha, including between the limbs. Do not paint a colored background, a checkerboard, shadows or lettering.'
    : 'Use one perfectly flat solid magenta background in every cell and gutter, or pure green if the character contains magenta. No gradients, shadows, lettering or texture on the background.';
}

export function reservePortraitConcept(state: SkinWorkflowSessionState, asset: unknown, turnId: string, callId: string): void {
  if (asset !== PortraitAsset.Concept) {
    if (!state.approvedConcept) throw new Error('A reviewed concept is required.');
    return;
  }
  const existing = state.conceptOrder;
  if (state.reviewing || state.approvedConcept || (existing?.turnId === turnId && existing.callId !== callId)) {
    throw new Error('One concept at a time. Poll the existing task, show its image and request a design review.');
  }
  state.conceptOrder = { turnId, callId };
}
