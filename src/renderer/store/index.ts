import { configureStore } from '@reduxjs/toolkit';

import enterpriseAccountReducer from '../features/enterpriseAccount/enterpriseAccountSlice';
import { accountSessionBoundary } from './accountSessionBoundary';
import { libraryArtifactListener } from './libraryArtifactListener';
import agentReducer from './slices/agentSlice';
import artifactReducer from './slices/artifactSlice';
import asrQuotaReducer from './slices/asrQuotaSlice';
import authReducer from './slices/authSlice';
import coworkReducer from './slices/coworkSlice';
import followUpsReducer from './slices/followUpSlice';
import imageEditorReducer from './slices/imageEditorSlice';
import imReducer from './slices/imSlice';
import kitReducer from './slices/kitSlice';
import mcpReducer from './slices/mcpSlice';
import modelReducer from './slices/modelSlice';
import quickActionReducer from './slices/quickActionSlice';
import scheduledTaskReducer from './slices/scheduledTaskSlice';
import sideChatReducer from './slices/sideChatSlice';
import skillReducer from './slices/skillSlice';

export const store = configureStore({
  reducer: {
    model: modelReducer,
    cowork: coworkReducer,
    followUps: followUpsReducer,
    skill: skillReducer,
    mcp: mcpReducer,
    im: imReducer,
    imageEditor: imageEditorReducer,
    quickAction: quickActionReducer,
    scheduledTask: scheduledTaskReducer,
    agent: agentReducer,
    asrQuota: asrQuotaReducer,
    auth: authReducer,
    enterpriseAccount: enterpriseAccountReducer,
    artifact: artifactReducer,
    kit: kitReducer,
    sideChat: sideChatReducer,
  },
  middleware: getDefaultMiddleware => (
    getDefaultMiddleware().prepend(accountSessionBoundary, libraryArtifactListener.middleware)
  ),
});

export type RootState = ReturnType<typeof store.getState>;
export type AppDispatch = typeof store.dispatch; 
