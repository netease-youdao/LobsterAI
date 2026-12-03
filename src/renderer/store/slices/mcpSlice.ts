import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';

import { type CliConnectorId, cliConnectorIds, WECOM_CONNECTOR_ID, type WecomRecoveryState } from '../../../shared/mcp/cliConnector';
import { McpIpcChannel } from '../../../shared/mcp/constants';
import { readOptionalMcpStatus } from '../../services/mcpStatus';
import { McpServerConfig } from '../../types/mcp';
import { resetAccountSessionData } from '../accountSessionBoundary';
import { setSkills } from './skillSlice';

interface CliConnectionCheck {
  connected?: boolean;
  checkedAt?: number;
  failed?: boolean;
  requestId?: string;
}

interface McpState {
  servers: McpServerConfig[];
  wecomRecovery?: WecomRecoveryState;
  wecomRecoveryRequestId?: string;
  wecomRecoveryReadFailed?: boolean;
  cliChecks: Partial<Record<CliConnectorId, CliConnectionCheck>>;
}

const initialState: McpState = {
  servers: [],
  cliChecks: {},
};

const CLI_STATUS_TTL_MS = 30_000;

export const readWecomRecovery = createAsyncThunk<WecomRecoveryState>(
  'mcp/readWecomRecovery', async () => {
    const snapshot = await readOptionalMcpStatus(McpIpcChannel.WecomRecovery, () => window.electron.mcp.getWecomRecovery?.());
    if (!snapshot) throw new Error('WeCom recovery status is unavailable in this client');
    return snapshot;
  },
);

export const checkCliConnection = createAsyncThunk<
  { connected: boolean; checkedAt: number }, { id: CliConnectorId; force?: boolean }, { state: { mcp: McpState } }
>('mcp/checkCliConnection', async ({ id }) => ({
  connected: await window.electron.mcp.cliAccountConnected(id),
  checkedAt: Date.now(),
}), {
  condition: ({ id, force }, { getState }) => {
    if (force) return true;
    const cached = getState().mcp.cliChecks[id];
    return !cached?.requestId && (!cached?.checkedAt || Date.now() - cached.checkedAt >= CLI_STATUS_TTL_MS);
  },
});

const mcpSlice = createSlice({
  name: 'mcp',
  initialState,
  reducers: {
    cliLoginVerified: (state, action: PayloadAction<{ id: CliConnectorId; checkedAt: number }>) => {
      state.cliChecks[action.payload.id] = { connected: true, checkedAt: action.payload.checkedAt };
    },
    setMcpServers: (state, action: PayloadAction<McpServerConfig[]>) => {
      state.servers = action.payload;
    },
    toggleMcpServer: (state, action: PayloadAction<string>) => {
      const server = state.servers.find(s => s.id === action.payload);
      if (server) {
        server.enabled = !server.enabled;
      }
    },
  },
  extraReducers: builder => {
    builder.addCase(readWecomRecovery.pending, (state, { meta }) => {
      state.wecomRecoveryRequestId = meta.requestId;
    }).addCase(readWecomRecovery.fulfilled, (state, { meta, payload }) => {
      if (state.wecomRecoveryRequestId !== meta.requestId) return;
      state.wecomRecovery = payload;
      state.wecomRecoveryReadFailed = false;
      delete state.wecomRecoveryRequestId;
    }).addCase(readWecomRecovery.rejected, (state, { meta }) => {
      if (state.wecomRecoveryRequestId !== meta.requestId) return;
      if (!meta.aborted) state.wecomRecoveryReadFailed = true;
      delete state.wecomRecoveryRequestId;
    }).addCase(checkCliConnection.pending, (state, { meta }) => {
      state.cliChecks[meta.arg.id] = { ...state.cliChecks[meta.arg.id], failed: false, requestId: meta.requestId };
    }).addCase(checkCliConnection.fulfilled, (state, { meta, payload }) => {
      if (state.cliChecks[meta.arg.id]?.requestId === meta.requestId) state.cliChecks[meta.arg.id] = payload;
    }).addCase(checkCliConnection.rejected, (state, { meta }) => {
      if (state.cliChecks[meta.arg.id]?.requestId === meta.requestId) {
        state.cliChecks[meta.arg.id] = meta.arg.id === WECOM_CONNECTOR_ID ? { failed: true } : { connected: false };
      }
    }).addCase(setSkills, (state, { payload }) => {
      for (const id of cliConnectorIds) {
        if (!payload.some(skill => skill.id === id && skill.enabled)) delete state.cliChecks[id];
      }
    }).addCase(resetAccountSessionData, state => {
      state.cliChecks = {};
      delete state.wecomRecovery;
      delete state.wecomRecoveryRequestId;
      delete state.wecomRecoveryReadFailed;
    });
  },
});

export const {
  cliLoginVerified,
  setMcpServers,
  toggleMcpServer,
} = mcpSlice.actions;

export default mcpSlice.reducer;
