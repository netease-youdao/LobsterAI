import timers from 'node:timers/promises';

// Chromium can still report the pre-sleep connection for several seconds after wake.
const WAKE_GRACE_MS = 6_000;
const NETWORK_SETTLE_MS = 1_000;
const MAX_WAIT_MS = 15_000;
const POLL_MS = 250;

/** No HTTP request was sent. Keep this distinct from Chromium's socket timeouts. */
export class ModelNetworkRecoveryTimeout extends Error {
  readonly code = 'network_recovery_timeout';

  constructor() {
    super('Local network did not recover before model request dispatch');
  }
}

/** Only gates requests before dispatch. The model runtime owns retries. */
export class ModelNetworkRecovery {
  private suspended = false;
  private wasOffline = false;
  private readyAfter = 0;

  constructor(private readonly isOnline: () => boolean) {}

  suspend(): void {
    this.suspended = true;
  }

  resume(): void {
    this.suspended = false;
    this.readyAfter = Date.now() + WAKE_GRACE_MS;
  }

  observeError(code: string | undefined): void {
    if (code === 'ERR_NETWORK_IO_SUSPENDED') {
      this.readyAfter = Date.now() + WAKE_GRACE_MS;
    } else if (code === 'ERR_NETWORK_CHANGED' || code === 'ERR_INTERNET_DISCONNECTED') {
      this.readyAfter = Math.max(this.readyAfter, Date.now() + NETWORK_SETTLE_MS);
    }
  }

  async waitUntilReady(signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + MAX_WAIT_MS;
    for (;;) {
      signal.throwIfAborted();
      const now = Date.now();
      const online = !this.suspended && this.isOnline();
      // A suspended event loop may run its next timer long after the deadline.
      if (now >= deadline) throw new ModelNetworkRecoveryTimeout();
      if (online && this.wasOffline) {
        this.readyAfter = Math.max(this.readyAfter, now + NETWORK_SETTLE_MS);
      }
      this.wasOffline = !online;
      if (online && now >= this.readyAfter) return;
      await timers.setTimeout(Math.min(POLL_MS, deadline - now), undefined, { signal });
    }
  }
}
