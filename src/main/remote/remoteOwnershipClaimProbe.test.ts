import { describe, expect, test, vi } from 'vitest';

import {
  REMOTE_PROTOCOL_VERSION,
  RemoteCapability,
  type RemoteOwner,
} from '../../shared/remote/constants';
import {
  OWNERSHIP_CLAIM_PROBE_TTL_MS,
  type OwnershipClaimCapabilitySnapshot,
  OwnershipClaimCapabilityState,
  parseOwnershipClaimCapabilityResponse,
  RemoteOwnershipClaimProbe,
} from './remoteOwnershipClaimProbe';

const alice: RemoteOwner = { userId: 'u-alice', scopeKey: 'personal' };
const bob: RemoteOwner = { userId: 'u-bob', scopeKey: 'personal' };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function capabilitiesOk(capabilities: string[], extra: Record<string, unknown> = {}): Response {
  return jsonResponse({
    code: 0,
    data: {
      enabled: true,
      protocolVersions: [REMOTE_PROTOCOL_VERSION],
      capabilities,
      ...extra,
    },
  });
}

describe('parseOwnershipClaimCapabilityResponse', () => {
  test('returns Supported when both session_agent_v1 and agent_ownership_claim_v1 are advertised', async () => {
    const response = capabilitiesOk([
      RemoteCapability.SameAccountAccess,
      RemoteCapability.SessionAgent,
      RemoteCapability.AgentOwnershipClaim,
    ]);
    const text = await response.text();
    expect(parseOwnershipClaimCapabilityResponse(response, text)).toBe(
      OwnershipClaimCapabilityState.Supported,
    );
  });

  test('returns Unsupported when a valid capabilities response omits agent_ownership_claim_v1 or session_agent_v1', async () => {
    const missingClaim = capabilitiesOk([
      RemoteCapability.SameAccountAccess,
      RemoteCapability.SessionAgent,
    ]);
    expect(parseOwnershipClaimCapabilityResponse(missingClaim, await missingClaim.text())).toBe(
      OwnershipClaimCapabilityState.Unsupported,
    );

    const missingSessionAgent = capabilitiesOk([
      RemoteCapability.SameAccountAccess,
      RemoteCapability.AgentOwnershipClaim,
    ]);
    expect(
      parseOwnershipClaimCapabilityResponse(missingSessionAgent, await missingSessionAgent.text()),
    ).toBe(OwnershipClaimCapabilityState.Unsupported);
  });

  test('returns Unknown for HTTP failures, non-zero business codes, disabled service, or invalid payloads', async () => {
    const serverError = jsonResponse({ code: 500, message: 'down' }, 503);
    expect(parseOwnershipClaimCapabilityResponse(serverError, await serverError.text())).toBe(
      OwnershipClaimCapabilityState.Unknown,
    );

    const businessError = jsonResponse({ code: 47000, message: 'unavailable' }, 200);
    expect(parseOwnershipClaimCapabilityResponse(businessError, await businessError.text())).toBe(
      OwnershipClaimCapabilityState.Unknown,
    );

    const disabledService = capabilitiesOk(
      [RemoteCapability.SessionAgent, RemoteCapability.AgentOwnershipClaim],
      { enabled: false },
    );
    expect(parseOwnershipClaimCapabilityResponse(disabledService, await disabledService.text())).toBe(
      OwnershipClaimCapabilityState.Unknown,
    );

    const wrongProtocol = capabilitiesOk(
      [RemoteCapability.SessionAgent, RemoteCapability.AgentOwnershipClaim],
      { protocolVersions: [999] },
    );
    expect(parseOwnershipClaimCapabilityResponse(wrongProtocol, await wrongProtocol.text())).toBe(
      OwnershipClaimCapabilityState.Unknown,
    );

    const invalidJson = new Response('not-json', { status: 200 });
    expect(parseOwnershipClaimCapabilityResponse(invalidJson, await invalidJson.text())).toBe(
      OwnershipClaimCapabilityState.Unknown,
    );
  });
});

describe('RemoteOwnershipClaimProbe', () => {
  test('probes /api/remote/v1/capabilities when RemoteBridge is not instantiated and caches within TTL', async () => {
    let now = 10_000;
    const request = vi.fn(async () =>
      capabilitiesOk([RemoteCapability.SessionAgent, RemoteCapability.AgentOwnershipClaim]),
    );
    const probe = new RemoteOwnershipClaimProbe({
      getOwner: () => alice,
      getApiBaseUrl: () => 'https://api.example.com',
      getRouteEpoch: () => 1,
      getBridgeCapability: () => null,
      request,
      now: () => now,
    });

    // Before probing, sync check is optimistic (Unknown -> do not falsely degrade).
    expect(probe.getCachedState()).toBe(OwnershipClaimCapabilityState.Unknown);
    expect(probe.isSupportedSync()).toBe(true);

    // First probe hits network and caches Supported.
    expect(await probe.probe()).toBe(OwnershipClaimCapabilityState.Supported);
    expect(await probe.probeSupported()).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1]).toBe('/api/remote/v1/capabilities');
    expect(probe.getCachedState()).toBe(OwnershipClaimCapabilityState.Supported);

    // Still cached within TTL.
    now += OWNERSHIP_CLAIM_PROBE_TTL_MS - 1;
    expect(await probe.probe()).toBe(OwnershipClaimCapabilityState.Supported);
    expect(request).toHaveBeenCalledTimes(1);

    // Expires past TTL and re-probes.
    now += 2;
    request.mockResolvedValueOnce(capabilitiesOk([RemoteCapability.SessionAgent]));
    expect(await probe.probe()).toBe(OwnershipClaimCapabilityState.Unsupported);
    expect(probe.isSupportedSync()).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test('uses fresh RemoteBridge capability without hitting the network and re-probes when bridge snapshot is stale', async () => {
    let now = 50_000;
    let bridgeSnapshot: OwnershipClaimCapabilitySnapshot = {
      state: OwnershipClaimCapabilityState.Supported,
      fresh: true,
    };
    const request = vi.fn(async () =>
      capabilitiesOk([RemoteCapability.SessionAgent, RemoteCapability.AgentOwnershipClaim]),
    );
    const probe = new RemoteOwnershipClaimProbe({
      getOwner: () => alice,
      getApiBaseUrl: () => 'https://api.example.com',
      getRouteEpoch: () => 1,
      getBridgeCapability: () => bridgeSnapshot,
      request,
      now: () => now,
    });

    expect(await probe.probe()).toBe(OwnershipClaimCapabilityState.Supported);
    expect(request).not.toHaveBeenCalled();

    // When bridge capability is stale (e.g. cloud sync turned off long ago on an older server),
    // probe re-checks the server and fresh probe result overrides stale bridge state.
    bridgeSnapshot = { state: OwnershipClaimCapabilityState.Unsupported, fresh: false };
    expect(await probe.probe()).toBe(OwnershipClaimCapabilityState.Supported);
    expect(request).toHaveBeenCalledTimes(1);
    expect(probe.getCachedState()).toBe(OwnershipClaimCapabilityState.Supported);
    expect(probe.isSupportedSync()).toBe(true);

    // Once the probe cache expires and a retry fails, fall back to the bridge snapshot.
    now += OWNERSHIP_CLAIM_PROBE_TTL_MS + 1;
    request.mockRejectedValueOnce(new Error('network down'));
    expect(await probe.probe()).toBe(OwnershipClaimCapabilityState.Unsupported);
    expect(probe.isSupportedSync()).toBe(false);
  });

  test('deduplicates concurrent probes for the same owner and route', async () => {
    let resolveResponse!: (res: Response) => void;
    const request = vi.fn(
      () => new Promise<Response>(resolve => { resolveResponse = resolve; }),
    );
    const probe = new RemoteOwnershipClaimProbe({
      getOwner: () => alice,
      getApiBaseUrl: () => 'https://api.example.com',
      getRouteEpoch: () => 1,
      getBridgeCapability: () => null,
      request,
    });

    const p1 = probe.probe();
    const p2 = probe.probe();
    expect(request).toHaveBeenCalledTimes(1);
    resolveResponse(
      capabilitiesOk([RemoteCapability.SessionAgent, RemoteCapability.AgentOwnershipClaim]),
    );
    expect(await Promise.all([p1, p2])).toEqual([
      OwnershipClaimCapabilityState.Supported,
      OwnershipClaimCapabilityState.Supported,
    ]);
  });

  test('returns Unknown (probeSupported=true) on network error when no verified capability exists', async () => {
    const request = vi.fn(async () => {
      throw new Error('offline');
    });
    const probe = new RemoteOwnershipClaimProbe({
      getOwner: () => alice,
      getApiBaseUrl: () => 'https://api.example.com',
      getRouteEpoch: () => 1,
      getBridgeCapability: () => null,
      request,
    });

    expect(await probe.probe()).toBe(OwnershipClaimCapabilityState.Unknown);
    expect(await probe.probeSupported()).toBe(true);
  });

  test('discards in-flight response if account, route, or routeEpoch changes mid-probe', async () => {
    let currentOwner: RemoteOwner | null = alice;
    let route = 'https://api-a.example.com';
    let routeEpoch = 1;
    let resolveResponse!: (res: Response) => void;
    const request = vi.fn(
      () => new Promise<Response>(resolve => { resolveResponse = resolve; }),
    );
    const probe = new RemoteOwnershipClaimProbe({
      getOwner: () => currentOwner,
      getApiBaseUrl: () => route,
      getRouteEpoch: () => routeEpoch,
      getBridgeCapability: () => null,
      request,
    });

    const pending = probe.probe();
    currentOwner = bob;
    resolveResponse(capabilitiesOk([RemoteCapability.SessionAgent]));
    expect(await pending).toBe(OwnershipClaimCapabilityState.Unknown);
    expect(probe.getCachedState()).toBe(OwnershipClaimCapabilityState.Unknown);

    // Caching is also scoped per routeEpoch and reset clears cache cleanly.
    request.mockResolvedValueOnce(capabilitiesOk([RemoteCapability.SessionAgent]));
    expect(await probe.probe()).toBe(OwnershipClaimCapabilityState.Unsupported);
    routeEpoch = 2;
    expect(probe.getCachedState()).toBe(OwnershipClaimCapabilityState.Unknown);
    route = 'https://api-b.example.com';
    probe.reset();
    expect(probe.getCachedState()).toBe(OwnershipClaimCapabilityState.Unknown);
  });
});
