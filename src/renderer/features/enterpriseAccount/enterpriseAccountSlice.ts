import { createSlice, type PayloadAction } from '@reduxjs/toolkit';

import type { TeamConnector } from '../../../shared/enterpriseAccount/mcpPolicy';
import type { TeamInstall } from '../../../shared/enterpriseAccount/skillPolicy';
import type { EnterpriseAccountContext } from '../../../shared/enterpriseAccount/types';
import { setLoggedOut } from '../../store/slices/authSlice';
import { sameConnection, type TeamMcpInstall, updateTeamMcpInstall } from './teamMcp';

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
    // Window-only selections. Team entries must never become global personal MCP servers.
    setTeamMcpInstall(state, { payload }: PayloadAction<{ connector: TeamConnector; enabled: boolean | null }>) {
      const item = state.context?.mcpPolicy?.teamConnectors.find(c => c.id === payload.connector.id);
      if (payload.enabled !== null && (!item || !sameConnection(item, payload.connector))) return;
      state.mcpInstalls = updateTeamMcpInstall(state.mcpInstalls, item ?? payload.connector, payload.enabled);
    },
    setEnterpriseAccountContext(
      state,
      action: PayloadAction<EnterpriseAccountContext | null>,
    ) {
      const next = action.payload;
      if (!next?.mcpPolicy || next.enterpriseId !== state.context?.enterpriseId || next.memberId !== state.context.memberId) {
        state.mcpInstalls = [];
      } else {
        const visible = new Map(next.mcpPolicy.teamConnectors.map(item => [item.id, item]));
        for (const install of state.mcpInstalls) {
          const current = visible.get(install.connector.id);
          if (!current || !sameConnection(current, install.connector)) install.enabled = false;
        }
      }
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

export const { setEnterpriseAccountContext, setTeamMcpInstall } = enterpriseAccountSlice.actions;
export default enterpriseAccountSlice.reducer;
