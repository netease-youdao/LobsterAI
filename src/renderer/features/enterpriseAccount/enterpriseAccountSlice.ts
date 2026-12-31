import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

import type { TeamMcpInstall } from '../../../shared/enterpriseAccount/mcpPolicy';
import type { TeamInstall } from '../../../shared/enterpriseAccount/skillPolicy';
import type { EnterpriseAccountContext } from '../../../shared/enterpriseAccount/types';
import { setLoggedOut } from '../../store/slices/authSlice';

interface EnterpriseAccountState {
  context: EnterpriseAccountContext | null;
  teamInstalls: TeamInstall[];
  mcpInstalls: TeamMcpInstall[];
}

const initialState: EnterpriseAccountState = {
  context: null,
  teamInstalls: [],
  mcpInstalls: [],
};

const enterpriseAccountSlice = createSlice({
  name: 'enterpriseAccount',
  initialState,
  reducers: {
    setEnterpriseAccountContext(
      state,
      action: PayloadAction<EnterpriseAccountContext | null>,
    ) {
      const next = action.payload;
      state.mcpInstalls = next?.mcpInstalls ?? [];
      state.context = next;
      state.teamInstalls = action.payload?.teamInstalls ?? [];
    },
  },
  extraReducers: builder => {
    builder.addCase(setLoggedOut, state => {
      state.context = null;
      state.mcpInstalls = [];
      state.teamInstalls = [];
    });
  },
});

export const { setEnterpriseAccountContext } = enterpriseAccountSlice.actions;
export default enterpriseAccountSlice.reducer;
