import { randomUUID } from 'crypto';

import {
  REMOTE_PROTOCOL_VERSION,
  RemoteCapability,
  type RemoteOwner,
} from '../../shared/remote/constants';
import { sameOwner, stableJson } from './canonical';
import { remoteResponseJson } from './remoteNetworkTransport';
import { REMOTE_SYNC_REQUEST_ID_HEADER } from './remoteSyncLog';

export const OwnershipClaimCapabilityState = {
  Supported: 'supported',
  Unsupported: 'unsupported',
  Unknown: 'unknown',
} as const;
export type OwnershipClaimCapabilityState =
  typeof OwnershipClaimCapabilityState[keyof typeof OwnershipClaimCapabilityState];

export interface OwnershipClaimCapabilitySnapshot {
  state: OwnershipClaimCapabilityState;
  fresh: boolean;
}

export interface RemoteOwnershipClaimProbeDeps {
  getOwner(): RemoteOwner | null;
  getApiBaseUrl(): string;
  getRouteEpoch?(): number;
  getBridgeCapability?(ttlMs: number): OwnershipClaimCapabilitySnapshot | null;
  request(owner: RemoteOwner, pathname: string, init: RequestInit): Promise<Response>;
  now?(): number;
  timeoutMs?: number;
  ttlMs?: number;
}

export const OWNERSHIP_CLAIM_PROBE_TTL_MS = 45_000;
const OWNERSHIP_CLAIM_PROBE_TIMEOUT_MS = 5_000;
const MAX_CAPABILITIES_RESPONSE_BYTES = 2 * 1024 * 1024;

interface CachedProbeResult {
  owner: RemoteOwner;
  route: string;
  routeEpoch: number;
  checkedAt: number;
  state: Exclude<OwnershipClaimCapabilityState, typeof OwnershipClaimCapabilityState.Unknown>;
}

/**
 * Parses a GET /api/remote/v1/capabilities response strictly for `agent_ownership_claim_v1`.
 * Returns `Unknown` for transport/HTTP/protocol unavailability so transient errors are never
 * mistaken for an older server lacking custom-Agent claim support.
 */
export function parseOwnershipClaimCapabilityResponse(
  response: Response,
  text: string,
): OwnershipClaimCapabilityState {
  if (Buffer.byteLength(text) > MAX_CAPABILITIES_RESPONSE_BYTES) {
    return OwnershipClaimCapabilityState.Unknown;
  }
  let parsed: { code?: unknown; data?: Record<string, unknown> };
  try {
    parsed = remoteResponseJson(response, text) as { code?: unknown; data?: Record<string, unknown> };
  } catch {
    return OwnershipClaimCapabilityState.Unknown;
  }
  if (!response.ok || parsed.code !== 0) {
    return OwnershipClaimCapabilityState.Unknown;
  }
  const support = parsed.data;
  if (
    !support
    || support.enabled !== true
    || !Array.isArray(support.protocolVersions)
    || !support.protocolVersions.includes(REMOTE_PROTOCOL_VERSION)
  ) {
    return OwnershipClaimCapabilityState.Unknown;
  }
  const capabilities = Array.isArray(support.capabilities) ? support.capabilities : [];
  return capabilities.includes(RemoteCapability.SessionAgent)
    && capabilities.includes(RemoteCapability.AgentOwnershipClaim)
    ? OwnershipClaimCapabilityState.Supported
    : OwnershipClaimCapabilityState.Unsupported;
}

/**
 * Lightweight, read-only server capability probe for batch custom-Agent ownership claims.
 * Works both before RemoteBridge is instantiated/enabled and while cloud sync is turning on,
 * without registering a device, opening a WebSocket, or mutating connection state.
 */
export class RemoteOwnershipClaimProbe {
  private cache: CachedProbeResult | null = null;
  private pending: { key: string; promise: Promise<OwnershipClaimCapabilityState> } | null = null;

  constructor(private readonly deps: RemoteOwnershipClaimProbeDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private ttlMs(): number {
    return this.deps.ttlMs ?? OWNERSHIP_CLAIM_PROBE_TTL_MS;
  }

  private timeoutMs(): number {
    return this.deps.timeoutMs ?? OWNERSHIP_CLAIM_PROBE_TIMEOUT_MS;
  }

  getCachedState(): OwnershipClaimCapabilityState {
    const owner = this.deps.getOwner();
    if (!owner) return OwnershipClaimCapabilityState.Unknown;
    const route = this.deps.getApiBaseUrl();
    const routeEpoch = this.deps.getRouteEpoch?.() ?? 0;
    const ttlMs = this.ttlMs();

    const bridge = this.deps.getBridgeCapability?.(ttlMs);
    if (bridge && bridge.fresh && bridge.state !== OwnershipClaimCapabilityState.Unknown) {
      return bridge.state;
    }

    const cached = this.cache;
    if (
      cached
      && sameOwner(cached.owner, owner)
      && cached.route === route
      && cached.routeEpoch === routeEpoch
      && this.now() - cached.checkedAt <= ttlMs
    ) {
      return cached.state;
    }

    if (bridge && bridge.state !== OwnershipClaimCapabilityState.Unknown) {
      return bridge.state;
    }

    return OwnershipClaimCapabilityState.Unknown;
  }

  isSupportedSync(): boolean {
    return this.getCachedState() !== OwnershipClaimCapabilityState.Unsupported;
  }

  async probe(): Promise<OwnershipClaimCapabilityState> {
    const owner = this.deps.getOwner();
    if (!owner) return OwnershipClaimCapabilityState.Unknown;
    const route = this.deps.getApiBaseUrl();
    const routeEpoch = this.deps.getRouteEpoch?.() ?? 0;
    const ttlMs = this.ttlMs();

    const bridge = this.deps.getBridgeCapability?.(ttlMs);
    if (bridge && bridge.fresh && bridge.state !== OwnershipClaimCapabilityState.Unknown) {
      return bridge.state;
    }

    const cached = this.cache;
    if (
      cached
      && sameOwner(cached.owner, owner)
      && cached.route === route
      && cached.routeEpoch === routeEpoch
      && this.now() - cached.checkedAt <= ttlMs
    ) {
      return cached.state;
    }

    const key = stableJson([owner.userId, owner.scopeKey, route, routeEpoch]);
    if (this.pending?.key === key) {
      return this.pending.promise;
    }

    const stillCurrent = (): boolean => (
      sameOwner(owner, this.deps.getOwner())
      && route === this.deps.getApiBaseUrl()
      && routeEpoch === (this.deps.getRouteEpoch?.() ?? 0)
    );

    const promise = (async (): Promise<OwnershipClaimCapabilityState> => {
      try {
        const response = await this.deps.request(owner, '/api/remote/v1/capabilities', {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            [REMOTE_SYNC_REQUEST_ID_HEADER]: randomUUID(),
          },
          signal: AbortSignal.timeout(this.timeoutMs()),
        });
        if (!stillCurrent()) return OwnershipClaimCapabilityState.Unknown;
        const text = await response.text();
        if (!stillCurrent()) return OwnershipClaimCapabilityState.Unknown;
        const state = parseOwnershipClaimCapabilityResponse(response, text);
        if (state !== OwnershipClaimCapabilityState.Unknown) {
          this.cache = {
            owner: { ...owner },
            route,
            routeEpoch,
            checkedAt: this.now(),
            state,
          };
          return state;
        }
        return this.getCachedState();
      } catch {
        return stillCurrent()
          ? this.getCachedState()
          : OwnershipClaimCapabilityState.Unknown;
      } finally {
        if (this.pending?.promise === promise) {
          this.pending = null;
        }
      }
    })();

    this.pending = { key, promise };
    return promise;
  }

  async probeSupported(): Promise<boolean> {
    return (await this.probe()) !== OwnershipClaimCapabilityState.Unsupported;
  }

  reset(): void {
    this.cache = null;
    this.pending = null;
  }
}
