import { createSelector } from '@reduxjs/toolkit';

import { withPortraitImageDefault } from '../../shared/desktopCompanion/portraitModel';
import { CompanionPortrait } from '../../shared/desktopCompanion/portraits';
import type { RootState } from '../store';

export const selectCompanionDraftMedia = createSelector([
  (state: RootState, key: string) => state.cowork.mediaSelection[key],
  (state: RootState, key: string) => (state.cowork.draftKitIds[key] ?? state.kit.activeKitIds).includes(CompanionPortrait.KitId),
  (state: RootState) => state.kit.marketplaceKits.find(kit => kit.id === CompanionPortrait.KitId)?.preferredImageModelId,
  (state: RootState) => state.auth.ownerAccountKey && state.auth.ownerAccountKey === state.cowork.mediaModelsOwnerAccountKey
    ? state.cowork.mediaModels.image : undefined,
], (base, active, preferred, models) => active && preferred
  ? withPortraitImageDefault(base, models?.find(model => model.modelId === preferred)) : base);
