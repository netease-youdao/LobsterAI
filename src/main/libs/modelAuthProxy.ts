// Unified local model auth gateway facade for DeepSeek Harness (DSH).
// Routes LobsterAI Plan, GitHub Copilot, OpenAI Codex OAuth, and xAI OAuth
// behind `LobsterHostIpcServer` (`/llm/v1/<providerId>/*` over Named Pipe / UDS)
// and supports direct in-process dispatch for main-process one-shot calls.

import {
  LOBSTER_HOST_IPC_HOSTNAME,
  LOBSTER_HOST_IPC_LLM_BASE_URL,
} from '../../shared/dshEngine/hostConstants';
import { getActiveHostIpcEndpoint } from './hostIpcServer';
import { readOpenAICodexAuthFile } from './openaiCodexAuth';
import {
  configureModelGateway,
  consumeRecentOpenClawTokenProxyQuotaError,
  dispatchModelGatewayRequest,
  getOpenClawTokenProxyPort,
  getOpenClawTokenProxyTraceStats,
  handleModelGatewayHttpRequest,
  isModelGatewayConfigured,
  type OpenClawTokenProxyConfig,
  type ResolvedOAuthUpstreamTarget,
  startOpenClawTokenProxy,
  stopOpenClawTokenProxy,
} from './openclawTokenProxy';
import { readStoredXaiCredential } from './openclawXaiAuthStore';

export type OAuthProviderUpstream = ResolvedOAuthUpstreamTarget;

export const COPILOT_IDE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Copilot-Integration-Id': 'vscode-chat',
  'Editor-Version': 'vscode/1.96.2',
  'Editor-Plugin-Version': 'copilot-chat/0.26.7',
  'User-Agent': 'GitHubCopilotChat/0.26.7',
  'Openai-Intent': 'conversation-panel',
});

export interface CopilotTokenDeps {
  getCurrentToken: () => Promise<{ copilotToken: string; baseUrl: string } | null>;
  refreshToken: () => Promise<{ copilotToken: string; baseUrl: string }>;
}

const defaultCopilotTokenDeps: CopilotTokenDeps = {
  // Loaded lazily so pure unit tests don't pull Electron-only modules.
  getCurrentToken: async () => {
    const { getCurrentCopilotToken } = await import('./copilotTokenManager');
    return getCurrentCopilotToken();
  },
  refreshToken: async () => {
    const { refreshCopilotTokenNow } = await import('./copilotTokenManager');
    return refreshCopilotTokenNow();
  },
};

function buildCopilotUpstreamTarget(state: {
  copilotToken: string;
  baseUrl: string;
}): Omit<OAuthProviderUpstream, 'refreshOnAuthFailure'> {
  return {
    baseUrl: state.baseUrl.replace(/\/+$/, ''),
    headers: {
      authorization: `Bearer ${state.copilotToken}`,
      ...COPILOT_IDE_HEADERS,
    },
  };
}

export async function resolveCopilotOAuthUpstream(
  deps: CopilotTokenDeps = defaultCopilotTokenDeps,
): Promise<OAuthProviderUpstream | null> {
  let tokenState = await deps.getCurrentToken();
  if (!tokenState) {
    try {
      tokenState = await deps.refreshToken();
    } catch (error) {
      console.warn('[ModelAuthProxy] No Copilot token available and refresh failed:', error);
      return null;
    }
  }
  return {
    ...buildCopilotUpstreamTarget(tokenState),
    refreshOnAuthFailure: async () => {
      const refreshed = await deps.refreshToken();
      return buildCopilotUpstreamTarget(refreshed);
    },
  };
}

/**
 * Resolve upstream URL & auth headers for third-party OAuth providers when DSH
 * calls `/v1/<providerId>/*`.
 */
export async function resolveDefaultOAuthProviderUpstream(
  providerId: string,
  copilotDeps: CopilotTokenDeps = defaultCopilotTokenDeps,
): Promise<OAuthProviderUpstream | null> {
  switch (providerId) {
    case 'github-copilot':
    case 'lobsterai-copilot':
    case 'copilot':
      return resolveCopilotOAuthUpstream(copilotDeps);

    case 'openai-codex': {
      const tokens = readOpenAICodexAuthFile();
      if (!tokens?.accessToken) return null;
      return {
        baseUrl: 'https://chatgpt.com/backend-api/codex',
        headers: {
          authorization: `Bearer ${tokens.accessToken}`,
          ...(tokens.accountId ? { 'chatgpt-account-id': tokens.accountId } : {}),
        },
      };
    }

    case 'xai-oauth': {
      const cred = readStoredXaiCredential();
      if (!cred?.access) return null;
      return {
        baseUrl: 'https://api.x.ai/v1',
        headers: {
          authorization: `Bearer ${cred.access}`,
        },
      };
    }

    default:
      return null;
  }
}

export function configureModelAuthGateway(config: OpenClawTokenProxyConfig): void {
  configureModelGateway({
    ...config,
    resolveOAuthProviderUpstream:
      config.resolveOAuthProviderUpstream ?? ((providerId) => resolveDefaultOAuthProviderUpstream(providerId)),
  });
}

export function startModelAuthProxy(
  config: OpenClawTokenProxyConfig,
): Promise<{ port: number }> {
  return startOpenClawTokenProxy({
    ...config,
    resolveOAuthProviderUpstream:
      config.resolveOAuthProviderUpstream ?? ((providerId) => resolveDefaultOAuthProviderUpstream(providerId)),
  });
}

export const stopModelAuthProxy = stopOpenClawTokenProxy;
export const getModelAuthProxyPort = getOpenClawTokenProxyPort;
export const handleModelAuthGatewayRequest = handleModelGatewayHttpRequest;
export const dispatchModelAuthGatewayRequest = dispatchModelGatewayRequest;

export function isModelAuthGatewayReady(): boolean {
  return Boolean(getOpenClawTokenProxyPort()) || (isModelGatewayConfigured() && Boolean(getActiveHostIpcEndpoint()));
}

export function getModelAuthProxyUrl(): string | null {
  const port = getOpenClawTokenProxyPort();
  if (port) return `http://127.0.0.1:${port}`;
  if (isModelGatewayConfigured() && getActiveHostIpcEndpoint()) {
    return LOBSTER_HOST_IPC_LLM_BASE_URL;
  }
  return null;
}

export function isHostIpcGatewayUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' && parsed.hostname.toLowerCase() === LOBSTER_HOST_IPC_HOSTNAME;
  } catch {
    return false;
  }
}

/**
 * Wrap a fetch implementation so calls targeting `http://lobsterai.ipc/...`
 * execute directly in-process via `dispatchModelGatewayRequest` while external
 * provider calls flow through `fallbackFetch`.
 */
export function createModelGatewayFetch(fallbackFetch: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
    if (isHostIpcGatewayUrl(url)) {
      return dispatchModelGatewayRequest(url, init);
    }
    return fallbackFetch(input, init);
  };
}

export const getModelAuthProxyTraceStats = getOpenClawTokenProxyTraceStats;
export const consumeRecentModelAuthProxyQuotaError = consumeRecentOpenClawTokenProxyQuotaError;
