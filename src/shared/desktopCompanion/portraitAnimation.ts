import { DEFAULT_PET_ACTION_SPECS, PetAction, PetAtlasVersion, type RawPetManifest } from './petAtlas';
import { CompanionPortrait } from './portraits';

export const PortraitSheet = { Intro: 'intro', Travel: 'travel', Reactions: 'reactions' } as const;
export type PortraitSheet = typeof PortraitSheet[keyof typeof PortraitSheet];
export const PortraitAsset = { Concept: 'concept', ...PortraitSheet } as const;
export type PortraitAsset = typeof PortraitAsset[keyof typeof PortraitAsset];

export const PORTRAIT_FRAMES = 4;
// Four distinct key poses per action: leave time to read a gesture at orb size.
const portraitFps: Record<PetAction, number> = {
  [PetAction.Idle]: 3, [PetAction.RunningRight]: 5, [PetAction.RunningLeft]: 5,
  [PetAction.Waving]: 6, [PetAction.Jumping]: 6, [PetAction.Failed]: 3,
  [PetAction.Waiting]: 4, [PetAction.Working]: 4, [PetAction.Review]: 4,
};
export const PORTRAIT_SHEETS = {
  [PortraitSheet.Intro]: [PetAction.Idle, PetAction.Waving, PetAction.Jumping],
  [PortraitSheet.Travel]: [PetAction.RunningRight, PetAction.RunningLeft, PetAction.Working],
  [PortraitSheet.Reactions]: [PetAction.Waiting, PetAction.Review, PetAction.Failed],
} as const;

export function portraitManifest(id: string): RawPetManifest {
  return { id, spriteVersionNumber: PetAtlasVersion.V1, spritesheetPath: CompanionPortrait.Atlas,
    actions: Object.fromEntries(Object.values(PetAction).map(action => [action, {
      row: DEFAULT_PET_ACTION_SPECS[action].row, frames: PORTRAIT_FRAMES, fps: portraitFps[action],
    }])),
  };
}
