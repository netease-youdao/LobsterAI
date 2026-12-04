import { DEFAULT_PET_ACTION_SPECS, PetAction, PetAtlasVersion, type RawPetManifest } from './petAtlas';
import { CompanionPortrait } from './portraits';

export const PortraitSheet = { Intro: 'intro', Travel: 'travel', Reactions: 'reactions' } as const;
export type PortraitSheet = typeof PortraitSheet[keyof typeof PortraitSheet];
export const PortraitAsset = { Concept: 'concept', ...PortraitSheet } as const;

export const PORTRAIT_FRAMES = 4;
export const PORTRAIT_SHEETS = {
  [PortraitSheet.Intro]: [PetAction.Idle, PetAction.Waving, PetAction.Jumping],
  [PortraitSheet.Travel]: [PetAction.RunningRight, PetAction.RunningLeft, PetAction.Working],
  [PortraitSheet.Reactions]: [PetAction.Waiting, PetAction.Review, PetAction.Failed],
} as const;

export function portraitManifest(id: string): RawPetManifest {
  return { id, spriteVersionNumber: PetAtlasVersion.V1, spritesheetPath: CompanionPortrait.Atlas,
    actions: Object.fromEntries(Object.entries(DEFAULT_PET_ACTION_SPECS).map(([action, spec]) => [action, {
      row: spec.row, frames: PORTRAIT_FRAMES, fps: Math.round(PORTRAIT_FRAMES * spec.fps / spec.frames),
    }])),
  };
}
