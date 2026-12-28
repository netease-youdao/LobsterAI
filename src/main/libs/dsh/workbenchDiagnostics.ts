// Local, process-scoped counts. Never retain a navigation, URL, session,
// customer identifier, renderer-supplied error, or a copy of the conversation.
export const WorkbenchOutcome = {
  Mounted: 'mounted',
  Superseded: 'superseded',
  Dismissed: 'dismissed',
  Timeout: 'timeout',
  Rejected: 'rejected',
  AccessChanged: 'access-changed',
  NoBinding: 'no-binding',
  HostUnavailable: 'host-unavailable',
  Navigation: 'navigation',
  LoadFailed: 'load-failed',
  RendererGone: 'renderer-gone',
  Destroyed: 'destroyed',
  OpenFailed: 'open-failed',
} as const;
export type WorkbenchOutcome = typeof WorkbenchOutcome[keyof typeof WorkbenchOutcome];

const SAMPLE_LIMIT = 64;

function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { n: sorted.length, p50: percentile(0.5), p95: percentile(0.95) };
}

export class WorkbenchDiagnostics {
  private readonly counts: Partial<Record<WorkbenchOutcome, number>> = {};
  private readonly initial: number[] = [];
  private readonly switches: number[] = [];
  private viewStarted?: number;
  private readyMs?: number;
  private mounted = false;
  private recovering = false;
  private recovered = 0;
  private stale = 0;

  startView() {
    this.viewStarted = performance.now();
    this.readyMs = undefined;
    this.mounted = false;
  }

  ready() {
    if (this.viewStarted === undefined || this.readyMs !== undefined) return;
    this.readyMs = Math.round(performance.now() - this.viewStarted);
    console.debug('[DshWorkbench] Client ready in %d ms', this.readyMs);
  }

  staleReply() {
    this.stale++;
    console.debug('[DshWorkbench] Ignored stale reply');
  }

  snapshot() {
    return {
      readyMs: this.readyMs, firstMs: distribution(this.initial), switchMs: distribution(this.switches),
      counts: { ...this.counts }, stale: this.stale, recovered: this.recovered,
    };
  }

  // Measure the native navigation from open() to the matched view. End-to-end
  // first readable text and composer focus are measured separately in Electron.
  record(outcome: WorkbenchOutcome, started?: number) {
    const count = (this.counts[outcome] ?? 0) + 1;
    this.counts[outcome] = count;
    const ms = started === undefined ? undefined : Math.max(0, Math.round(performance.now() - started));
    if (outcome === WorkbenchOutcome.Mounted) {
      const samples = this.mounted ? this.switches : this.initial;
      if (ms !== undefined) samples.push(ms);
      if (samples.length > SAMPLE_LIMIT) samples.shift();
      if (this.recovering) this.recovered++;
      if (!this.mounted || this.recovering || count % 32 === 0) {
        console.log('[DshWorkbench] Mounted ' + JSON.stringify(this.snapshot()));
      } else {
        console.debug('[DshWorkbench] Switched in %d ms', ms);
      }
      this.mounted = true;
      this.recovering = false;
      return;
    }
    if (outcome === WorkbenchOutcome.Superseded || outcome === WorkbenchOutcome.Dismissed
      || outcome === WorkbenchOutcome.NoBinding) {
      console.debug('[DshWorkbench] Navigation %s', outcome);
      return;
    }
    this.recovering = true;
    console.warn('[DshWorkbench] Fallback ' + JSON.stringify({ reason: outcome, ms, ...this.snapshot() }));
  }
}
