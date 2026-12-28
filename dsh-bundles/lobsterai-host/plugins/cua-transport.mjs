import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

import { callLobsterBridge, getHostState } from './shared-state.mjs';

export const name = 'lobster-cua-transport';
const route = '/dsh-bridge/cua';
const connect = 'connect';
const streams = 'streams';
const adapter = 'adapter-luid';

// Only the local Host knows which AppCast viewer owns a receive channel.
// Publish the association before the client can request its first viewport.
export function observeCasts(service, publish) {
  const events = service.events;
  const own = Object.getOwnPropertyDescriptor(service, 'events');
  async function* watch(sessionId, signal) {
    const viewer = randomUUID();
    let last = '[]';
    try {
      for await (const snapshot of events.call(this, sessionId, signal)) {
        const channels = snapshot.map(({ id, media }) => ({ id, rx: media?.rx }));
        const next = JSON.stringify(channels);
        if (next !== last) {
          await publish({ viewer, sessionId, streams: channels });
          last = next;
        }
        yield snapshot;
      }
    } finally {
      if (last !== '[]') await publish({ viewer, sessionId, streams: [] });
    }
  }
  service.events = watch;
  return () => {
    if (service.events !== watch) return;
    if (own) Object.defineProperty(service, 'events', own);
    else delete service.events;
  };
}

export async function apply(ctx) {
  const state = getHostState(ctx);
  const request = async (op, fields) => {
    const result = await callLobsterBridge(state, route, { pid: process.pid, op, ...fields }, AbortSignal.timeout(5000));
    if (!result.ok) throw new Error('[DshCua] ' + result.error);
    return result.data;
  };
  const { receiver, hop } = await request(connect);
  const addon = createRequire(import.meta.url)(hop);
  ctx.provide('desktopFrameReceiver', { path: receiver });
  let claimed = false;
  ctx.provide('sharedTexture', {
    claim() {
      if (claimed) throw new Error('[DshCua] Native sink already claimed');
      claimed = true;
      let current;
      let connecting;
      let released = false;
      const disconnect = () => {
        if (!current) return;
        const old = current;
        current = undefined;
        addon.close(old.native);
      };
      const release = () => {
        if (released) return;
        released = true;
        claimed = false;
        disconnect();
      };
      ctx.effect(() => release);
      const open = async () => {
        const { endpoint } = await request(connect);
        if (released) throw new Error('[DshCua] Sink released');
        if (!endpoint) throw new Error('[DshCua] GPU compositing unavailable');
        const channel = addon.connect(endpoint, () => { if (current === channel) disconnect(); });
        current = channel;
        return channel.sink;
      };
      return {
        release,
        async capabilities() {
          if (released) return { supported: false };
          const { supported } = await request(connect);
          return { supported: supported && !released };
        },
        async adapterLuid(timeoutMs) {
          if (released || process.platform !== 'win32') return null;
          const { luid } = await request(adapter, { timeoutMs });
          return released ? null : luid;
        },
        async nativeSink() {
          if (released) throw new Error('[DshCua] Sink released');
          if (current) return current.sink;
          return connecting ??= open().finally(() => { connecting = undefined; });
        },
      };
    },
  });
  ctx.inject(['appCast'], scope => observeCasts(scope.appCast, fields => request(streams, fields)));
}
