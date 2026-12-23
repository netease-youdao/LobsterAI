import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  readOpenAICodexAuthFile: vi.fn<() => { accessToken: string; accountId?: string } | null>(() => null),
  readStoredXaiCredential: vi.fn<() => { access: string } | null>(() => null),
}));

vi.mock('./openaiCodexAuth', () => ({
  readOpenAICodexAuthFile: mocks.readOpenAICodexAuthFile,
}));

vi.mock('./openclawXaiAuthStore', () => ({
  readStoredXaiCredential: mocks.readStoredXaiCredential,
}));

vi.mock('./openclawTokenProxy', () => ({
  configureModelGateway: vi.fn(),
  consumeRecentOpenClawTokenProxyQuotaError: vi.fn(),
  dispatchModelGatewayRequest: vi.fn(),
  getOpenClawTokenProxyPort: vi.fn(),
  getOpenClawTokenProxyTraceStats: vi.fn(),
  handleModelGatewayHttpRequest: vi.fn(),
  isModelGatewayConfigured: vi.fn(() => false),
  startOpenClawTokenProxy: vi.fn(),
  stopOpenClawTokenProxy: vi.fn(),
}));

import {
  COPILOT_IDE_HEADERS,
  resolveCopilotOAuthUpstream,
  resolveDefaultOAuthProviderUpstream,
} from './modelAuthProxy';

describe('resolveDefaultOAuthProviderUpstream', () => {
  const emptyCopilotDeps = {
    getCurrentToken: vi.fn(async () => null),
    refreshToken: vi.fn(async () => { throw new Error('not signed in'); }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readOpenAICodexAuthFile.mockReturnValue(null);
    mocks.readStoredXaiCredential.mockReturnValue(null);
  });

  test('resolves GitHub Copilot upstream directly with IDE headers and single-retry refresh', async () => {
    const getCurrentToken = vi.fn(async () => ({
      copilotToken: 'copilot-1',
      baseUrl: 'https://api.individual.githubcopilot.com/',
    }));
    const refreshToken = vi.fn(async () => ({
      copilotToken: 'copilot-2',
      baseUrl: 'https://api.individual.githubcopilot.com/',
    }));

    const resolved = await resolveDefaultOAuthProviderUpstream('github-copilot', {
      getCurrentToken,
      refreshToken,
    });
    expect(resolved).toMatchObject({
      baseUrl: 'https://api.individual.githubcopilot.com',
      headers: {
        authorization: 'Bearer copilot-1',
        ...COPILOT_IDE_HEADERS,
      },
    });

    const refreshed = await resolved?.refreshOnAuthFailure?.();
    expect(refreshed).toEqual({
      baseUrl: 'https://api.individual.githubcopilot.com',
      headers: {
        authorization: 'Bearer copilot-2',
        ...COPILOT_IDE_HEADERS,
      },
    });
    expect(refreshToken).toHaveBeenCalledTimes(1);

    const aliasResolved = await resolveDefaultOAuthProviderUpstream('lobsterai-copilot', {
      getCurrentToken,
      refreshToken,
    });
    expect(aliasResolved?.baseUrl).toBe('https://api.individual.githubcopilot.com');
  });

  test('fetches a Copilot token on demand and returns null when refresh fails', async () => {
    const onDemand = await resolveCopilotOAuthUpstream({
      getCurrentToken: async () => null,
      refreshToken: async () => ({
        copilotToken: 'fresh-token',
        baseUrl: 'https://api.copilot.example.test',
      }),
    });
    expect(onDemand?.headers.authorization).toBe('Bearer fresh-token');

    const unavailable = await resolveCopilotOAuthUpstream(emptyCopilotDeps);
    expect(unavailable).toBeNull();
  });

  test('resolves OpenAI Codex OAuth upstream with account header', async () => {
    mocks.readOpenAICodexAuthFile.mockReturnValue({
      accessToken: 'codex-jwt-token',
      accountId: 'acct-123',
    });

    expect(await resolveDefaultOAuthProviderUpstream('openai-codex', emptyCopilotDeps)).toEqual({
      baseUrl: 'https://chatgpt.com/backend-api/codex',
      headers: {
        authorization: 'Bearer codex-jwt-token',
        'chatgpt-account-id': 'acct-123',
      },
    });
  });

  test('resolves xAI OAuth upstream with bearer token', async () => {
    mocks.readStoredXaiCredential.mockReturnValue({ access: 'xai-access-token' });

    expect(await resolveDefaultOAuthProviderUpstream('xai-oauth', emptyCopilotDeps)).toEqual({
      baseUrl: 'https://api.x.ai/v1',
      headers: { authorization: 'Bearer xai-access-token' },
    });
  });

  test('returns null for unknown providers or missing credentials', async () => {
    expect(await resolveDefaultOAuthProviderUpstream('minimax', emptyCopilotDeps)).toBeNull();
    expect(await resolveDefaultOAuthProviderUpstream('xai-oauth', emptyCopilotDeps)).toBeNull();
    expect(await resolveDefaultOAuthProviderUpstream('openai-codex', emptyCopilotDeps)).toBeNull();
  });
});
