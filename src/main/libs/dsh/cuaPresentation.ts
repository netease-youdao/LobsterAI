import { createRequire } from 'node:module';
import path from 'node:path';

import type { SharedTexture, WebFrameMain } from 'electron';

import type { AdapterProbe } from './cuaWindowsAdapter';

export const FrameReply = { Delivered: 1, Failed: 2, Released: 3, Invalidated: 4 } as const;
export const CuaControl = { Connect: 'connect', Streams: 'streams', Adapter: 'adapter-luid' } as const;
export const NativeEvent = { Frame: 'frame', Error: 'error' } as const;
const MAX_IN_FLIGHT = 32;

interface IncomingFrame {
  type: typeof NativeEvent.Frame;
  handle: Buffer;
  requestId: number;
  width: number;
  height: number;
  pixelFormat: Electron.SharedTextureImportTextureInfo['pixelFormat'];
  metadata: string;
}

export interface Ingress {
  open(pid: number, received: (frame: IncomingFrame | { type: typeof NativeEvent.Error }) => void): {
    native: object;
    endpoint: string;
  };
  reply(native: object, id: number, kind: number, noReference: boolean, error: string): void;
  release(handle: Buffer): void;
  adapterLuid?(handle: Buffer): string | null;
  close(native: object): Promise<void>;
}

interface Stream { id: string; rx?: string }
interface Viewer { sessionId: string; streams: Stream[] }
interface Connection { native: object; endpoint: string; pending: number }

const validId = (id: unknown): id is string => typeof id === 'string' && !!id && id.length <= 256;

// Only authenticated Host snapshots can associate GPU channels with a task.
// A web page may adjust the viewport but cannot register a window or a channel.
export class CuaPresentation {
  private readonly viewers = new Map<string, Viewer>();
  private pid?: number;
  private connection?: Connection;
  private readonly ingress: Ingress;
  private adapter?: { abort: AbortController; result: Promise<{ luid: string | null }> };
  private target?: (sessionId: string, rx: string, connectionId?: number) => WebFrameMain | undefined;

  constructor(
    private readonly directory: string,
    private readonly textures: Pick<SharedTexture, 'importSharedTexture' | 'sendSharedTexture'>,
    private readonly gpuEnabled: () => boolean,
    ingress?: Ingress,
    private readonly probeAdapter?: AdapterProbe,
  ) {
    this.ingress = ingress ?? createRequire(__filename)(path.join(directory, 'shared-texture-ingress.node'));
  }

  bind(target: (sessionId: string, rx: string, connectionId?: number) => WebFrameMain | undefined) {
    this.target = target;
    return () => { if (this.target === target) this.target = undefined; };
  }

  owns(sessionId: string, rx?: unknown, id?: unknown) {
    if (!sessionId || (rx === undefined && id === undefined)
      || (rx !== undefined && !validId(rx)) || (id !== undefined && !validId(id))) return false;
    return [...this.viewers.values()].some(viewer => viewer.sessionId === sessionId
      && viewer.streams.some(stream => (rx === undefined || stream.rx === rx) && (id === undefined || stream.id === id)));
  }

  control(pid: number | undefined, message: Record<string, unknown>) {
    if (!pid || pid !== message.pid) throw new Error('[DshCua] Unknown Host');
    if (message.op === CuaControl.Connect) {
      if (this.pid !== pid) this.close(this.pid);
      this.pid = pid;
      const supported = this.gpuEnabled() && typeof this.textures?.sendSharedTexture === 'function'
        && typeof this.textures.importSharedTexture === 'function'
        && (!this.probeAdapter || typeof this.ingress.adapterLuid === 'function');
      if (!supported) this.disconnect();
      if (supported && !this.connection) {
        const channel = this.ingress.open(pid, event => {
          if (event.type === NativeEvent.Error) {
            if (this.connection === connection) this.disconnect();
            return;
          }
          void this.present(connection, event).catch(() => {
            if (this.connection === connection) this.disconnect();
            console.warn('[DshCua] Native texture cleanup failed');
          });
        });
        const connection = { ...channel, pending: 0 };
        this.connection = connection;
      }
      return {
        supported,
        endpoint: supported ? this.connection?.endpoint : undefined,
        receiver: path.join(this.directory, 'frame-forwarding.node'),
        hop: path.join(this.directory, 'shared-texture-hop.node'),
      };
    }
    if (message.op === CuaControl.Adapter) {
      if (pid !== this.pid || !this.connection || !this.probeAdapter || !this.ingress.adapterLuid) {
        return { luid: null as string | null };
      }
      if (this.adapter) return this.adapter.result;
      const abort = new AbortController();
      const deadline = typeof message.timeoutMs === 'number' && Number.isFinite(message.timeoutMs)
        ? Math.max(1, Math.min(4_500, message.timeoutMs)) : 4_500;
      const timeout = setTimeout(() => abort.abort(), deadline);
      const result = this.probeAdapter(handle => this.ingress.adapterLuid!(handle), abort.signal)
        .then(luid => ({ luid: !abort.signal.aborted && luid && /^[0-9a-f]{1,8}:[0-9a-f]{1,8}$/.test(luid) ? luid : null }))
        .finally(() => {
          clearTimeout(timeout);
          if (this.adapter?.abort === abort) this.adapter = undefined;
        });
      this.adapter = { abort, result };
      return result;
    }
    const { sessionId, viewer, streams } = message;
    if (message.op !== CuaControl.Streams || this.pid !== pid || !validId(viewer) || !validId(sessionId)
      || !Array.isArray(streams) || streams.length > 32 || !streams.every(s => validId(s?.id)
        && (s.rx === undefined || validId(s.rx)))) throw new Error('[DshCua] Invalid stream registration');
    if (!streams.length) this.viewers.delete(viewer);
    else this.viewers.set(viewer, { sessionId, streams });
    return { ok: true };
  }

  close(pid: number | undefined) {
    if (!pid || this.pid !== pid) return;
    this.pid = undefined;
    this.viewers.clear();
    this.disconnect();
  }

  // The Host can reconnect after a hop failure without restarting AppCast
  // subscriptions. Only a Host exit invalidates those viewer registrations.
  private disconnect() {
    this.adapter?.abort.abort();
    this.adapter = undefined;
    if (!this.connection) return;
    const { native } = this.connection;
    this.connection = undefined;
    void this.ingress.close(native).catch(() => console.warn('[DshCua] Ingress close failed'));
  }

  private async present(connection: Connection, event: IncomingFrame) {
    const { handle, requestId, width, height, pixelFormat } = event;
    const reply = (kind: number, reason = '', noReference = false) => {
      if (this.connection !== connection) return;
      try {
        this.ingress.reply(connection.native, requestId, kind, noReference, reason);
      } catch {
        this.disconnect();
      }
    };
    let settlement: number | undefined;
    let released = false;
    // Electron may report the last reference before sendSharedTexture settles.
    // The native sink requires a delivery reply before any settlement.
    const settle = () => {
      if (released) return;
      released = true;
      connection.pending--;
      try {
        this.ingress.release(handle);
      } finally {
        if (settlement !== undefined) reply(settlement);
      }
    };
    let imported: Electron.SharedTextureImported;
    let target: WebFrameMain | undefined;
    let metadata: { rx: string; connectionId?: number };
    connection.pending++;
    try {
      metadata = JSON.parse(event.metadata);
      const owner = validId(metadata?.rx) && [...this.viewers.values()]
        .find(v => v.streams.some(s => s.rx === metadata.rx));
      if (owner && this.connection === connection) target = this.target?.(owner.sessionId, metadata.rx, metadata.connectionId);
      if (!target || connection.pending > MAX_IN_FLIGHT) throw new Error('Inactive presentation');
      imported = this.textures.importSharedTexture({
        textureInfo: {
          handle: this.probeAdapter ? { ntHandle: handle } : { ioSurface: handle },
          pixelFormat, codedSize: { width, height },
          colorSpace: { primaries: 'bt709', transfer: 'srgb', matrix: 'rgb', range: 'full' },
        },
        allReferencesReleased: settle,
      });
    } catch {
      settle();
      reply(FrameReply.Failed, 'Presentation unavailable', true);
      return;
    }
    try {
      await this.textures.sendSharedTexture({ frame: target, importedSharedTexture: imported }, metadata);
      reply(FrameReply.Delivered);
      settlement = FrameReply.Released;
    } catch {
      reply(FrameReply.Failed, 'Texture transfer failed');
      settlement = FrameReply.Invalidated;
    } finally {
      if (released && settlement !== undefined) reply(settlement);
      imported.release();
    }
  }
}
