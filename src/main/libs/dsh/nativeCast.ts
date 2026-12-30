import type { WebFrameMain } from 'electron';

import { CastStatus, type CastViewport, type CastWindow } from '../../../shared/computerUse/constants';
import type { CuaPresentation } from './cuaPresentation';
import type { DshTypertClient } from './dshTypertClient';
import { PreviewRpc } from './previewPolicy';

const Endpoint = { Casts: 'appCast/events', Frames: 'frameForwarding/events' } as const;
const Channel = { Snapshot: 'snapshot', State: 'state', Connected: 'connected', Closed: 'closed' } as const;
interface Snapshot {
  rx: string;
  channel: { state: string; connectionId?: number; viewportVersion?: number };
}
type FrameEvent = { kind: 'snapshot'; channels: Snapshot[] } | ({ kind: 'state' } & Snapshot)
  | { kind: 'error'; rx: string };
type ViewportResult = { applied: true; connectionId: number }
  | { applied: false; reason: string; currentVersion?: number };
type Presentation = Pick<CuaPresentation, 'bind' | 'owns'>;
type Client = Pick<DshTypertClient, 'call' | 'openStream'>;

export function validViewport(input: CastViewport) {
  return input && Number.isInteger(input.width) && input.width > 0 && input.width <= 4096
    && Number.isInteger(input.height) && input.height > 0 && input.height <= 4096
    && Number.isFinite(input.deviceScaleFactor) && input.deviceScaleFactor > 0 && input.deviceScaleFactor <= 8
    && typeof input.visible === 'boolean';
}

// A single foreground turn owns both streams. DSH replaces the previous frame
// subscriber, and AppCast only observes operations submitted after it subscribes.
export class NativeCast {
  private readonly abort = new AbortController();
  private readonly detach: () => void;
  private windows: CastWindow[] = [];
  private readonly versions = new Map<string, number>();
  private readonly channels = new Map<string, Snapshot['channel']>();
  private readonly updates = new Map<string, Promise<number | null>>();

  constructor(
    readonly sessionId: string,
    private readonly client: Client,
    private readonly presentation: Presentation,
    private readonly current: () => WebFrameMain | undefined,
    private readonly publish: (windows: CastWindow[]) => void,
  ) {
    this.detach = presentation.bind((id, rx, connectionId) => {
      const channel = this.channels.get(rx);
      if (id !== sessionId || !this.owns(rx) || channel?.state === Channel.Closed) return;
      if (channel?.connectionId !== undefined && connectionId !== channel.connectionId) return;
      return this.current();
    });
  }

  private owns(rx: string) {
    return !this.abort.signal.aborted && !!rx && this.windows.some(w =>
      w.media?.rx === rx && this.presentation.owns(this.sessionId, rx, w.id));
  }

  async run() {
    try {
      await Promise.race([this.observeCasts(), this.observeFrames()]);
    } finally {
      this.close();
    }
  }

  private async observeCasts() {
    for await (const windows of this.client.openStream<CastWindow[]>(
      Endpoint.Casts, { sessionId: this.sessionId }, this.abort.signal,
    )) {
      if (this.abort.signal.aborted || !this.current()) return;
      this.windows = windows.filter(w => this.presentation.owns(this.sessionId, w.media?.rx, w.id));
      for (const rx of this.versions.keys()) if (!this.owns(rx)) this.versions.delete(rx);
      this.publish(this.windows);
    }
  }

  private async observeFrames() {
    for await (const event of this.client.openStream<FrameEvent>(Endpoint.Frames, {}, this.abort.signal)) {
      if (this.abort.signal.aborted) return;
      if (event.kind === Channel.Snapshot) this.channels.clear();
      const states = event.kind === Channel.Snapshot ? event.channels : event.kind === Channel.State ? [event] : [];
      for (const { rx, channel } of states) {
        if (channel.state === Channel.Closed && !this.owns(rx)) this.channels.delete(rx);
        else this.channels.set(rx, channel);
      }
    }
  }

  viewport(rx: string, view: CastViewport): Promise<number | null> {
    if (!validViewport(view) || !this.owns(rx) || !this.current()) return Promise.resolve(null);
    // Serialize resizes. A skipped or late acknowledgement must never make a
    // hidden surface visible again, including after a reconnect.
    const update = Promise.resolve(this.updates.get(rx)).then(async () => {
      if (!this.owns(rx) || !this.current()) return null;
      const { width, height, deviceScaleFactor, visible } = view;
      let version = Math.max(this.channels.get(rx)?.viewportVersion ?? 0, this.versions.get(rx) ?? 0) + 1;
      for (let i = 0; i < 2; i++) {
        this.versions.set(rx, version);
        const result = await this.client.call<ViewportResult>(PreviewRpc.Viewport,
          { rx, viewport: { width, height, deviceScaleFactor, visible, version } },
          AbortSignal.any([this.abort.signal, AbortSignal.timeout(5000)]));
        if (!this.owns(rx) || !this.current()) return null;
        // With no producer the forwarder still stores this viewport for the next connection.
        if (!('reason' in result) || result.reason === 'no-producer') return version;
        if (result.currentVersion === undefined || !Number.isSafeInteger(result.currentVersion)) return null;
        version = result.currentVersion + 1;
      }
      return null;
    }).catch((): null => null);
    this.updates.set(rx, update);
    void update.then(() => { if (this.updates.get(rx) === update) this.updates.delete(rx); });
    return update;
  }

  async retry(id: string) {
    if (this.abort.signal.aborted || !this.current() || !this.presentation.owns(this.sessionId, undefined, id)
      || !this.windows.some(w => w.id === id && w.status === CastStatus.Failed)) return false;
    try {
      await this.client.call(PreviewRpc.RetryCast, { id }, AbortSignal.any([this.abort.signal, AbortSignal.timeout(5000)]));
      return !this.abort.signal.aborted && !!this.current();
    } catch { return false; }
  }

  close() {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    this.detach();
    this.windows = [];
    this.channels.clear();
    this.versions.clear();
    this.updates.clear();
  }
}
