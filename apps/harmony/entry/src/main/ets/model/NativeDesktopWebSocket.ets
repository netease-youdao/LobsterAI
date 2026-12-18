import { url } from '@kit.ArkTS';
import * as nativeSocket from 'libdesktop_websocket.so';

export interface NativeDesktopEvents {
  onOpen: () => void;
  onMessage: (text: string) => void;
  onClose: (code: number) => void;
  onError: (httpStatus?: number) => void;
}

export class NativeDesktopWebSocket {
  private handle: number = 0;
  private finished: boolean = false;

  private events: NativeDesktopEvents;

  constructor(events: NativeDesktopEvents) { this.events = events; }

  async connect(target: string, expectedHttpsOrigin: string): Promise<boolean> {
    if (this.handle || this.finished || target.length > 8192 || /[\x00-\x20\x7f\\]/.test(target)) return false;
    const endpoint = new url.URL(target);
    const origin = new url.URL(expectedHttpsOrigin);
    if (endpoint.protocol !== 'wss:' || origin.protocol !== 'https:' || endpoint.hostname !== origin.hostname ||
      (endpoint.port || '443') !== (origin.port || '443') || endpoint.username || endpoint.password || endpoint.hash ||
      endpoint.pathname !== '/api/remote/v1/ws' || !/^\?ticket=[^&#\s]+$/.test(endpoint.search)) return false;
    this.handle = nativeSocket.start(target, (kind: number, code: number, text: string) => {
      if (this.finished) return;
      if (kind === 1) this.events.onOpen();
      else if (kind === 2) this.events.onMessage(text);
      else {
        this.finished = true;
        this.handle = 0;
        if (kind === 3) this.events.onClose(code);
        else this.events.onError(code || undefined);
      }
    });
    return this.handle > 0;
  }

  async send(text: string): Promise<boolean> {
    return !this.finished && this.handle > 0 && nativeSocket.send(this.handle, text);
  }

  async close(): Promise<void> {
    this.finished = true;
    if (this.handle) nativeSocket.close(this.handle);
    this.handle = 0;
  }
}
