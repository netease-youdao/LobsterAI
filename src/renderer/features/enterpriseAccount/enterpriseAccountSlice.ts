import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

import type { EnterpriseAccountContext } from '../../../shared/enterpriseAccount/types';
import { setLoggedOut } from '../../store/slices/authSlice';
import type { TeamInstall } from './teamSkills';

interface EnterpriseAccountState {
  context: EnterpriseAccountContext | null;
  // Isolated UI state. Do not install a private package into the global skill directory.
  teamInstalls: TeamInstall[];
}

const initialState: EnterpriseAccountState = {
  context: null,
  teamInstalls: [],
};

const enterpriseAccountSlice = createSlice({
  name: 'enterpriseAccount',
  initialState,
  reducers: {
    setEnterpriseAccountContext(
      state,
      action: PayloadAction<EnterpriseAccountContext | null>,
    ) {
      if (state.context?.enterpriseId !== action.payload?.enterpriseId
        || state.context?.memberId !== action.payload?.memberId) state.teamInstalls = [];
      state.context = action.payload;
    },
    changeTeamInstall(state, action: PayloadAction<{ id: string; enabled?: boolean; upgrade?: boolean }>) {
      const { id, enabled, upgrade } = action.payload;
      const current = state.context?.skillPolicy?.teamSkills.find(item => item.id === id);
      const existing = state.teamInstalls.find(item => item.skill.id === id);
      if (enabled === undefined && !upgrade) {
        state.teamInstalls = state.teamInstalls.filter(item => item.skill.id !== id);
      } else if (current) {
        if (!existing) state.teamInstalls.unshift({ skill: current, enabled: true });
        else if (upgrade) existing.skill = current;
        else if (enabled !== undefined) existing.enabled = enabled;
      }
    },
  },
  extraReducers: builder => {
    builder.addCase(setLoggedOut, state => {
      state.context = null;
      state.teamInstalls = [];
    });
  },
});

export const { setEnterpriseAccountContext, changeTeamInstall } = enterpriseAccountSlice.actions;
export default enterpriseAccountSlice.reducer;
