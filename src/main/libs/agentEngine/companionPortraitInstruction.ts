import { CompanionPortrait } from '../../../shared/desktopCompanion/portraits';
import { MediaPreferenceMode, MediaSelectionMode, MediaType } from '../../../shared/media/defaultPolicy';
import { SkinToolAction, SkinToolName } from '../../../shared/skin/constants';
import { MediaGenerationTool } from '../../mediaGenerationPolicy';
import type { CoworkMediaAttachmentRef, CoworkMediaSelection } from './types';

export function buildCompanionPortraitInstruction(selection?: CoworkMediaSelection, refs?: CoworkMediaAttachmentRef[]): string {
  if (!selection || selection.imagePreference === MediaPreferenceMode.Off
    || (selection.mode !== MediaSelectionMode.Image && selection.mode !== MediaSelectionMode.Auto)) {
    return 'The desktop companion designer needs an enabled LobsterAI image model. Explain how to enable image generation and wait.';
  }
  const references = refs?.filter(ref => ref.mediaType === MediaType.Image).map(ref => ref.token) ?? [];
  const model = selection.imageModelId ?? selection.imageDefault?.modelId ?? (selection.mode === MediaSelectionMode.Image ? selection.modelId : undefined);
  return [
    'Make an animated desktop companion from the user’s description. Use three separate image generation orders, n=1 each, with ' + MediaGenerationTool.Image + (model ? ' and model ' + JSON.stringify(model) : '') + '.',
    'Each output is one unlabelled 4-column × 3-row game animation contact sheet, 4:3 landscape. Request aspectRatio=4:3 where supported. Draw exactly one identical full-body character in each of 12 equal cells. Fixed camera, scale, centered horizontal positions, consistent baseline, generous empty gutters, no typography, frames, scenery, cast shadows or detached effects. Readable silhouettes at 48px. Every row is the four different sequential poses of one seamless action, never four copies of one pose.',
    'Generate intro first. Row 1: quiet breathing and blink; row 2: raise hand/flipper, wave out and back; row 3: crouch, launch, apex, land. Then use the exact saved intro file as the image reference for BOTH following orders (image parameter). Match face, outfit, palette and proportions. Travel rows: run toward viewer’s right; run left; concentrate on a task using a character-specific prop. Reactions rows: look up/wait for user; celebrate/review a completed task; a frustrated or dejected recovery. Give each a distinctive readable gesture.',
    model === CompanionPortrait.NativeAlphaModel
      ? 'For EVERY sheet send background=transparent and outputFormat=png as tool arguments. Keep all empty space fully transparent.'
      : 'This connector does not guarantee native alpha. Specify a perfectly flat solid #FF00FF chroma-key background in every cell and gutter, no magenta in the subject. If magenta is part of the character, use flat #00FF00 with no green in the subject. The app locally mattes this color and its antialiased edge.',
    references.length ? 'Use the user’s image reference(s) for the intro: ' + JSON.stringify(references) : '',
    'For each pending task poll the SAME taskId with waitForResult=true until the desktop reports a saved local image. Reuse the three exact paths. The save tool itself validates alpha, cuts out the background and checks all 36 cells. Do not run shell commands, request filesystem approvals, or use external scripts to inspect or transform the sheets. If an order times out, fails or is cancelled, report its task ID and ask before ordering a replacement. Never spend extra images on cleaning or redrawing without the user’s approval. If local validation fails, report which sheet and why, keep the completed files, and ask before any paid repair. An explicitly approved repair can use Seedream 5.5 imageOperation=matting with the failed sheet as its single reference; keep the other two saved paths.',
    'Call ' + SkinToolName.Manage + ' action="' + SkinToolAction.SaveCompanionPortrait + '" with name and actionSheets={intro,travel,reactions} using the three saved files. Set apply=true only when requested. Confirm only after the save succeeds. A single sourcePath is only for an explicitly requested static sticker; in that case order one centered isolated character instead of sheets. The library is under Settings > Desktop Companion.',
  ].filter(Boolean).join('\n');
}
