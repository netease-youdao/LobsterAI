// IPC + tool wiring for System One decision models. Provider requests and
// credentials stay in main; DSH reaches the model through the host tool bridge.

import { ipcMain, session } from 'electron';

import {
  DECISION_MODEL_CONFIG_STORE_KEY,
  DecisionModelIpcChannel,
} from '../../../shared/decisionModel/constants';
import { canSaveDecisionModelEndpoint } from '../../../shared/decisionModel/endpoint';
import { t } from '../../i18n';
import { type DecisionFetch, testDecisionModelConnection } from '../../libs/decisionModelClient';
import {
  applyDecisionModelConfigUpdate,
  type DecisionModelConfig,
  isDecisionModelActive,
  normalizeDecisionModelConfig,
  toDecisionModelConfigView,
} from '../../libs/decisionModelConfig';
import { discoverDecisionModels } from '../../libs/decisionModelDiscovery';
import { handleDecisionToolRequest } from '../../libs/decisionModelTool';
import type { DecisionToolHandler } from '../../libs/hostBridgeTypes';

export interface DecisionModelStoreLike {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown): void;
}

export interface DecisionModelHandlerDeps {
  getStore: () => DecisionModelStoreLike;
  setDecisionToolHandler?: (handler: DecisionToolHandler) => void;
  syncOpenClawConfig: (options: { reason: string; restartGatewayIfRunning?: boolean }) => Promise<unknown>;
}

export function readDecisionModelConfig(store: DecisionModelStoreLike): DecisionModelConfig {
  return normalizeDecisionModelConfig(store.get(DECISION_MODEL_CONFIG_STORE_KEY));
}

export function isDecisionModelFeatureActive(store: DecisionModelStoreLike): boolean {
  return isDecisionModelActive(readDecisionModelConfig(store));
}

// Chromium's network stack applies the app's proxy settings, which most
// users need to reach TypeSafe or OpenRouter.
const sessionFetch: DecisionFetch = (url, init) => session.defaultSession.fetch(url, init);

export function registerDecisionModelHandlers(deps: DecisionModelHandlerDeps): void {
  deps.setDecisionToolHandler?.((request, signal) => handleDecisionToolRequest(request, {
    getConfig: () => readDecisionModelConfig(deps.getStore()),
    fetch: sessionFetch,
  }, signal));

  ipcMain.handle(DecisionModelIpcChannel.GetConfig, () => (
    toDecisionModelConfigView(readDecisionModelConfig(deps.getStore()))
  ));

  ipcMain.handle(DecisionModelIpcChannel.SaveConfig, async (_event, update: unknown) => {
    const store = deps.getStore();
    const previous = readDecisionModelConfig(store);
    const next = applyDecisionModelConfigUpdate(previous, update);
    if (!canSaveDecisionModelEndpoint(next, previous.endpoint)) {
      throw new Error(t('decisionModelErrorInvalidEndpoint'));
    }
    if (next.enabled && !next.model) {
      throw new Error(t('decisionModelErrorMissingModel'));
    }
    store.set(DECISION_MODEL_CONFIG_STORE_KEY, next);

    // The key and provider are read on every call, so only switching the
    // tool on or off needs a live dynamic host-tool sync (no DSH restart).
    const active = isDecisionModelActive(next);
    if (isDecisionModelActive(previous) !== active) {
      console.log(`[DecisionModel] decision_evaluate ${active ? 'enabled' : 'disabled'}, syncing dynamic host tools`);
      try {
        await deps.syncOpenClawConfig({ reason: 'decision-model-toggle', restartGatewayIfRunning: false });
      } catch (error) {
        console.error('[DecisionModel] failed to sync dynamic host tools after toggle:', error);
      }
    }
    return toDecisionModelConfigView(next);
  });

  ipcMain.handle(DecisionModelIpcChannel.TestConnection, async (_event, draft: unknown) => {
    const candidate = applyDecisionModelConfigUpdate(readDecisionModelConfig(deps.getStore()), draft);
    return testDecisionModelConnection(candidate, { fetch: sessionFetch });
  });

  ipcMain.handle(DecisionModelIpcChannel.DiscoverModels, async (_event, draft: unknown) => {
    const candidate = applyDecisionModelConfigUpdate(readDecisionModelConfig(deps.getStore()), draft);
    const result = await discoverDecisionModels(candidate, {
      fetch: (url, init) => session.defaultSession.fetch(url, init),
    });
    if (result.ok === true) {
      console.log(
        `[DecisionModel] discovered ${result.models.length} model(s) via ${candidate.provider}`,
      );
    } else if ('code' in result) {
      const detailSuffix = result.detail ? ` — ${result.detail}` : '';
      console.warn(
        `[DecisionModel] model discovery failed via ${candidate.provider}: [${result.code}] ${result.message}${detailSuffix}`,
      );
    }
    return result;
  });
}
