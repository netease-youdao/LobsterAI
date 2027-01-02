import { DshChannelState } from '../../shared/dshEngine/hostConstants';
import type { DshChannelInstanceConfig } from './dshChannelsBridge';
import type { DshImInboundHandler } from './dshImInboundHandler';

// Channel connect and runtime startup can finish in either order. Status also
// fires for individual sends, so scan the inbox only on transition to connected.
export class ImInboundRecovery {
  private readonly connected = new Set<string>();
  private agents?: Map<string, string>;

  constructor(private readonly ready: () => boolean,
    private readonly configured: () => DshChannelInstanceConfig[],
    private readonly bind: () => void,
    private readonly handler: () => DshImInboundHandler | undefined) {}

  reset(): void {
    this.connected.clear();
    this.agents = undefined;
  }

  status(platform: unknown, instance: unknown, status: unknown): void {
    if (typeof platform !== 'string' || typeof instance !== 'string') return;
    const key = JSON.stringify([platform, instance]);
    if ((status as { state?: unknown } | null)?.state !== DshChannelState.Connected) {
      this.connected.delete(key);
    } else if (!this.connected.has(key)) {
      this.connected.add(key);
      this.resume(platform, instance);
    }
  }

  canResume(platform: string, instance: string, agentId?: string): boolean {
    const key = JSON.stringify([platform, instance]);
    return this.ready() && this.connected.has(key) && this.isConfigured(platform, instance, agentId);
  }

  isConfigured(platform: string, instance: string, agentId?: string): boolean {
    const key = JSON.stringify([platform, instance]);
    // A scan is synchronous. Derive agent identities once per scan, without
    // retaining instance credentials or caching access across async work.
    if (!this.agents) {
      const agents = new Map<string, string>();
      for (const item of this.configured()) {
        if (item.enabled) agents.set(JSON.stringify([item.platform, item.instanceId]), item.agentId || 'main');
      }
      this.agents = agents;
      queueMicrotask(() => { if (this.agents === agents) this.agents = undefined; });
    }
    return this.agents.get(key) === (agentId || 'main');
  }

  resume(platform?: string, instance?: string): void {
    const handler = this.handler();
    if (!handler || !this.ready() || !this.connected.size) return;
    try {
      this.bind();
      this.agents = undefined;
      handler.resumePending(platform, instance);
    } catch (error) {
      console.error('[DshImInbound] Failed to recover pending deliveries', error);
    }
  }
}
