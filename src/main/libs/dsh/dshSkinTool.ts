import {
  SKIN_ASSET_SLOTS,
  SkinBackdropVisibility,
  SkinParticleDensity,
  SkinPresentationMode,
  SkinToolAction,
  SkinToolName,
} from '../../../shared/skin/constants';
import type { SkinPresentationPalette } from '../../../shared/skin/presentation';
import type { DshHostToolDescriptor } from './dshHostManager';

const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const palette = {
  canvas: color, panel: color, panelRaised: color, accent: color, accentForeground: color,
  accentAlt: color, foreground: color, muted: color, border: color,
} satisfies Record<keyof SkinPresentationPalette, typeof color>;
const focus = { type: 'number', minimum: 0, maximum: 1 };

export const dshSkinTool: DshHostToolDescriptor = {
  name: SkinToolName.Manage,
  description: 'Manage the current AI Skin Designer kit draft. Create it with a name and accessible palette, register the backdrop (generated local image or attached image token) and optional emblem, check status, and apply the ready skin. In the companion portrait designer, save its generated character to the desktop companion collection. On a user follow-up about a saved companion with a colored rectangle, bad background or cutout, call repair_companion_portrait in the original conversation. This revalidates the previous source sheets and replaces that character locally without image orders.',
  inputSchema: {
    type: 'object',
    required: ['action'],
    properties: {
      action: { type: 'string', enum: Object.values(SkinToolAction) },
      name: { type: 'string', description: 'User-visible name for the skin draft or companion portrait.' },
      apply: { type: 'boolean', description: 'For save or repair, select the character when the user requests application.' },
      skinId: { type: 'string', description: 'ID returned by create_draft for this workflow.' },
      slot: { type: 'string', enum: SKIN_ASSET_SLOTS },
      sourcePath: {
        type: 'string',
        description: 'For review_companion_concept or a static companion, provide the exact local file path of the generated concept. Animated companions use actionSheets. For register_asset an attached image reference token is also supported.',
      },
      actionSheets: {
        type: 'object', required: ['intro', 'travel', 'reactions'], additionalProperties: false,
        description: 'For an animated companion, the exact three generated local image paths in this conversation. Each is a 4-column by 3-row contact sheet.',
        properties: { intro: { type: 'string' }, travel: { type: 'string' }, reactions: { type: 'string' } },
      },
      presentation: {
        type: 'object', required: ['mode', 'palette'], additionalProperties: false,
        properties: {
          mode: { type: 'string', enum: [SkinPresentationMode.ImmersiveShell] },
          palette: { type: 'object', properties: palette, required: Object.keys(palette), additionalProperties: false },
          art: { type: 'object', properties: { focusX: focus, focusY: focus }, required: ['focusX', 'focusY'], additionalProperties: false },
          effects: { type: 'object', properties: { particleDensity: { type: 'string', enum: Object.values(SkinParticleDensity) } }, required: ['particleDensity'], additionalProperties: false },
          backdropVisibility: {
            type: 'string',
            enum: Object.values(SkinBackdropVisibility),
            description: 'Host-controlled backdrop clarity preset: subtle, balanced (default), or vivid.',
          },
        },
      },
    },
  },
};
