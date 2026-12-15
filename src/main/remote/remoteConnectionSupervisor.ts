import { randomUUID } from 'crypto';

import { type RemoteSocket, RemoteSocketCloseReason } from './remoteNetworkProtocol';

const WATCH_INTERVAL_MS = 10_000;
const MISSED_TICK_GRACE_MS = 2_000;
const PROBE_TIMEOUT_MS = 8_000;
// Keep both waits inside the shortest negotiated heartbeat interval (10s).
const REPLY_WAIT_MS = 4_000;
const REPLY_SPREAD_MS = 1_000;
const CONFIRM_WAIT_MS = 5_000;
const CONFIRM_COOLDOWN_MS = 5 * 60_000;

export const RemoteRecoveryTrigger = {
  Network: 'NETWORK_RESTORED',
  Resume: 'SYSTEM_RESUMED',
  MissedTick: 'MISSED_TICK',
} as const;
export type RemoteRecoveryTrigger = typeof RemoteRecoveryTrigger[keyof typeof RemoteRecoveryTrigger];

interface SupervisorDependencies {
  /** No settings reads or network work on the normal watchdog path. */
  nextTick(): number | null;
  canRecover(): boolean;
  wake(trigger: RemoteRecoveryTrigger): void;
}

interface LiveConnection {
  socket: RemoteSocket;
  intervalMs: number;
  expired(): boolean;
  canConfirm(): boolean;
  fail(reason: typeof RemoteSocketCloseReason.HeartbeatFailed | typeof RemoteSocketCloseReason.HeartbeatTimeout
    | typeof RemoteSocketCloseReason.HeartbeatUnanswered): void;
}

interface PendingPing {
  id: string;
  explicit: boolean;
  confirmationId?: string;
  timer?: ReturnType<typeof setTimeout>;
}

/** Owns liveness timers only. Tickets, account fencing and command admission stay in the serial bridge loop. */
export class RemoteConnectionSupervisor {
  private watch?: ReturnType<typeof setInterval>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private probe?: PendingPing;
  // Shared across socket generations so a widespread outage cannot multiply probes.
  private nextConfirmationAt = 0;
  private live?: LiveConnection;
  private lastOnlineAt = -Infinity;

  constructor(private readonly deps: SupervisorDependencies) {}

  start(resuming: boolean): void {
    if (this.watch) {
      // A platform can deliver resume without a matching suspend.
      if (resuming && !this.probe) this.recover(RemoteRecoveryTrigger.Resume);
      return;
    }
    this.watch = setInterval(() => {
      if (this.live?.expired()) this.live.fail(RemoteSocketCloseReason.HeartbeatTimeout);
      const due = this.deps.nextTick();
      if (due !== null && Date.now() - due >= MISSED_TICK_GRACE_MS) this.recover(RemoteRecoveryTrigger.MissedTick);
    }, WATCH_INTERVAL_MS);
    this.watch.unref?.();
    if (resuming) this.recover(RemoteRecoveryTrigger.Resume);
  }

  stop(): void {
    clearInterval(this.watch);
    this.watch = undefined;
    this.lastOnlineAt = -Infinity;
    this.disconnect();
  }

  networkRestored(): void {
    if (!this.watch || this.probe || performance.now() - this.lastOnlineAt < PROBE_TIMEOUT_MS) return;
    this.lastOnlineAt = performance.now();
    this.recover(RemoteRecoveryTrigger.Network);
  }

  private recover(trigger: RemoteRecoveryTrigger): void {
    try {
      if (!this.deps.canRecover()) return;
      const live = this.live;
      if (!live || trigger === RemoteRecoveryTrigger.MissedTick) {
        this.deps.wake(trigger);
        return;
      }
      // A network transition can leave an OPEN socket with a dead route. Give it one
      // chance to prove liveness before relinquishing its generation.
      this.armHeartbeat(live);
      this.check(live, true);
    } catch {
      // An unavailable owner/settings snapshot cannot authorize a new connection.
      // The next scheduled tick will check again.
    }
  }

  connected(live: LiveConnection): void {
    this.disconnect();
    this.live = live;
    this.armHeartbeat(live);
  }

  private armHeartbeat(live: LiveConnection): void {
    clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => this.check(live, false), live.intervalMs);
    this.heartbeat.unref?.();
  }

  private check(live: LiveConnection, explicit: boolean): void {
    if (this.live !== live) return;
    if (live.expired()) return live.fail(RemoteSocketCloseReason.HeartbeatTimeout);
    if (this.probe) return;
    const id = randomUUID();
    if (!explicit && (performance.now() < this.nextConfirmationAt || !live.canConfirm())) {
      return this.ping(live, id);
    }
    const pending: PendingPing = { id, explicit };
    this.probe = pending;
    pending.timer = setTimeout(() => {
      if (this.live !== live || this.probe !== pending) return;
      if (explicit) return live.fail(RemoteSocketCloseReason.HeartbeatTimeout);
      if (!live.canConfirm()) return this.clearProbe();
      // Only a quiet socket gets one additional frame. A delayed reply to either
      // ping is sufficient. Never extend the server's lease on a business frame.
      this.nextConfirmationAt = performance.now() + CONFIRM_COOLDOWN_MS;
      pending.confirmationId = randomUUID();
      pending.timer = setTimeout(() => {
        if (this.live !== live || this.probe !== pending) return;
        this.clearProbe();
        if (live.canConfirm()) live.fail(RemoteSocketCloseReason.HeartbeatUnanswered);
      }, CONFIRM_WAIT_MS);
      pending.timer.unref?.();
      this.ping(live, pending.confirmationId);
    }, explicit ? PROBE_TIMEOUT_MS : REPLY_WAIT_MS + Math.floor(Math.random() * REPLY_SPREAD_MS));
    pending.timer.unref?.();
    this.ping(live, id);
  }

  private ping(live: LiveConnection, id: string): void {
    if (this.live !== live) return;
    if (live.expired()) return live.fail(RemoteSocketCloseReason.HeartbeatTimeout);
    if (live.socket.readyState !== WebSocket.OPEN) return live.fail(RemoteSocketCloseReason.HeartbeatFailed);
    try { live.socket.send(JSON.stringify({ type: 'ping', id })); }
    catch { live.fail(RemoteSocketCloseReason.HeartbeatFailed); }
  }

  pong(id?: unknown): boolean {
    // Earlier servers may omit the echo.
    if (this.probe && id !== undefined && id !== this.probe.id && id !== this.probe.confirmationId) return false;
    this.clearProbe();
    return true;
  }

  inbound(): void {
    if (this.probe && !this.probe.explicit) this.clearProbe();
  }

  private clearProbe(): void {
    clearTimeout(this.probe?.timer);
    this.probe = undefined;
  }

  disconnect(): void {
    this.live = undefined;
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.clearProbe();
  }
}
