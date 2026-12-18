import { describe, expect, test } from 'vitest';

import { DecisionModelProvider } from './constants';
import {
  isActiveDecisionEndpointValid,
  resolveDecisionModelDiscoveryBaseUrl,
  resolveDecisionModelEndpoint,
} from './endpoint';

describe('decision model endpoints', () => {
  test.each([
    ['https://developer.amd.com.cn/radeon/api/v1/systemone', 'https://developer.amd.com.cn/radeon/api/v1'],
    ['https://relay.example/typesafe/v1/systemone/?region=cn#fragment', 'https://relay.example/typesafe/v1'],
    ['http://127.0.0.1:9191/v1/decisions', 'http://127.0.0.1:9191/v1'],
  ])('keeps the API path prefix when deriving models from %s', (endpoint, expected) => {
    const config = { provider: DecisionModelProvider.Compatible, endpoint };
    expect(resolveDecisionModelEndpoint(config)).toBe(endpoint);
    expect(resolveDecisionModelDiscoveryBaseUrl(config)).toBe(expected);
  });

  test('uses the provider model catalog instead of OpenRouter alpha decisions', () => {
    expect(resolveDecisionModelDiscoveryBaseUrl({ provider: DecisionModelProvider.OpenRouter, endpoint: '' }))
      .toBe('https://openrouter.ai/api/v1');
    expect(resolveDecisionModelDiscoveryBaseUrl({ provider: DecisionModelProvider.TypeSafe, endpoint: '' }))
      .toBe('https://api.typesafe.ai/v1');
  });

  test('validates the active endpoint only when the compatible provider is selected', () => {
    expect(isActiveDecisionEndpointValid({ provider: DecisionModelProvider.TypeSafe, endpoint: 'not-a-url' })).toBe(true);
    expect(isActiveDecisionEndpointValid({ provider: DecisionModelProvider.OpenRouter, endpoint: '' })).toBe(true);
    expect(isActiveDecisionEndpointValid({ provider: DecisionModelProvider.Compatible, endpoint: '' })).toBe(false);
    expect(isActiveDecisionEndpointValid({
      provider: DecisionModelProvider.Compatible,
      endpoint: 'https://developer.amd.com.cn/radeon/api/v1/systemone',
    })).toBe(true);
  });
});
