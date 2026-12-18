import { describe, expect, test } from 'vitest';

import { DecisionModelProvider } from '../../shared/decisionModel/constants';
import { ModelDiscoveryErrorCode } from '../../shared/providers/modelDiscovery';
import { normalizeDecisionModelConfig } from './decisionModelConfig';
import { discoverDecisionModels } from './decisionModelDiscovery';
import type { DiscoveryFetch } from './providerModelDiscovery';

const RADEON_ENDPOINT = 'https://developer.amd.com.cn/radeon/api/v1/systemone';
const API_KEY = 'decision-test-key';

function recordingFetch(body: unknown, status = 200) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch: DiscoveryFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  };
  return { fetch, calls };
}

describe('discoverDecisionModels', () => {
  test('lists TypeSafe aliases from its models array', async () => {
    const { fetch, calls } = recordingFetch({
      models: [
        { name: 'jev-latest', description: 'Stable decision model', release_date: '2026-10-14' },
        { name: 'jev-preview', description: 'Preview decision model', release_date: '2026-10-14' },
      ],
    });
    const config = normalizeDecisionModelConfig({ apiKey: API_KEY });
    expect(await discoverDecisionModels(config, { fetch })).toEqual({
      ok: true,
      models: [{ id: 'jev-latest', name: 'jev-latest' }, { id: 'jev-preview', name: 'jev-preview' }],
    });
    expect(calls[0].url).toBe('https://api.typesafe.ai/v1/models');
    expect(calls[0].init).toMatchObject({ method: 'GET', headers: { Authorization: `Bearer ${API_KEY}` } });
  });

  test('requests OpenRouter decision models, permits keyless access, and excludes extraction-only entries', async () => {
    const { fetch, calls } = recordingFetch({
      data: [
        { id: 'cloudflare/clef-flash', name: 'Clef Flash', endpoints: ['/api/alpha/decisions'] },
        { id: 'cloudflare/clairic', name: 'Cloudflare: Clairic', endpoints: ['/api/alpha/extractions'] },
        { id: 'antdigital/lingdt-decision-fast-1.0:free', endpoints: ['/api/alpha/decisions', '/api/alpha/extractions'] },
        { id: 'other-maker/new-decision-model', name: 'New Decision Model' },
      ],
    });
    const config = normalizeDecisionModelConfig({ provider: DecisionModelProvider.OpenRouter });
    expect(await discoverDecisionModels(config, { fetch })).toMatchObject({
      ok: true,
      models: [
        { id: 'cloudflare/clef-flash' },
        { id: 'antdigital/lingdt-decision-fast-1.0:free' },
        { id: 'other-maker/new-decision-model' },
      ],
    });
    expect(calls[0].url).toBe('https://openrouter.ai/api/v1/models?output_modalities=decisions');
    expect(calls[0].init?.headers).not.toHaveProperty('Authorization');
  });

  test('uses the Radeon API prefix and accepts arbitrary case-sensitive model IDs', async () => {
    const { fetch, calls } = recordingFetch({
      data: [
        { id: 'Clef', name: 'Clef' },
        { id: 'Clef-Flash', name: 'Clef Flash' },
        { id: 'some-future-model', name: 'Future model' },
        { id: 'Clef' },
      ],
    });
    const config = normalizeDecisionModelConfig({
      provider: DecisionModelProvider.Compatible,
      endpoint: RADEON_ENDPOINT,
      apiKey: API_KEY,
    });
    expect(await discoverDecisionModels(config, { fetch })).toMatchObject({
      ok: true,
      models: [{ id: 'Clef' }, { id: 'Clef-Flash' }, { id: 'some-future-model' }],
    });
    expect(calls[0].url).toBe('https://developer.amd.com.cn/radeon/api/v1/models');
    expect(calls[0].init?.signal).toBeInstanceOf(AbortSignal);
  });

  test.each(['', 'invalid', 'ftp://example.com/v1/systemone', 'https://user:pass@example.com/v1/systemone'])(
    'rejects the invalid endpoint %s before making a request', async (endpoint) => {
      const { fetch, calls } = recordingFetch({ data: [] });
      const config = normalizeDecisionModelConfig({ provider: DecisionModelProvider.Compatible, endpoint });
      expect(await discoverDecisionModels(config, { fetch }))
        .toMatchObject({ ok: false, code: ModelDiscoveryErrorCode.InvalidBaseUrl });
      expect(calls).toHaveLength(0);
    },
  );

  test('returns catalog failures including TypeSafe object detail without leaking keys', async () => {
    const config = normalizeDecisionModelConfig({ apiKey: API_KEY });
    const unauthorized = await discoverDecisionModels(
      config,
      recordingFetch({ error: { message: `Bad key ${API_KEY}` } }, 401),
    );
    expect(unauthorized).toMatchObject({ ok: false, code: ModelDiscoveryErrorCode.AuthError, detail: 'Bad key ***' });
    expect(JSON.stringify(unauthorized)).not.toContain(API_KEY);

    const typeSafeForbidden = await discoverDecisionModels(
      config,
      recordingFetch({
        detail: { error_type: 'authentication_error', message: `Must supply an API key (${API_KEY})` },
      }, 403),
    );
    expect(typeSafeForbidden).toMatchObject({
      ok: false,
      code: ModelDiscoveryErrorCode.AuthError,
      status: 403,
      detail: 'Must supply an API key (***)',
    });

    expect(await discoverDecisionModels(config, recordingFetch({ error: 'Not Found' }, 404)))
      .toMatchObject({ ok: false, code: ModelDiscoveryErrorCode.HttpError, status: 404 });
    expect(await discoverDecisionModels(config, recordingFetch({ data: [] }))).toEqual({ ok: true, models: [] });
  });
});
