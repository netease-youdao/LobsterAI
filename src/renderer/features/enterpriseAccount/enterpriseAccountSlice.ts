import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

import type { TeamInstall } from '../../../shared/enterpriseAccount/skillPolicy';
import type { EnterpriseAccountContext } from '../../../shared/enterpriseAccount/types';
import { setLoggedOut } from '../../store/slices/authSlice';

interface EnterpriseAccountState {
  context: EnterpriseAccountContext | null;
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
      state.context = action.payload;
      state.teamInstalls = action.payload?.teamInstalls ?? [];
    },
  },
  extraReducers: builder => {
    builder.addCase(setLoggedOut, state => {
      state.context = null;
      state.teamInstalls = [];
    });
  },
});

export const { setEnterpriseAccountContext } = enterpriseAccountSlice.actions;
export default enterpriseAccountSlice.reducer;
