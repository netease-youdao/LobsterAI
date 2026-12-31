/**
 * @lobsterai/dsh-channels — Cordis Channels Service Plugin
 *
 * Mounts `ChannelManager` onto DSH and exposes the owner-only authenticated
 * Fetch route `POST /api/lobsterai/channels` via `ctx.connection.fetch.register`.
 */

import http from 'node:http';

import { ChannelManager, RETAINED_IM_PLATFORMS } from './channel-registry.mjs';
import { WeixinChannelDriver } from './drivers/weixin.mjs';

export const name = 'lobster-channels-service';
export const inject = ['connection'];

const CHANNELS_ROUTE_PATH = '/api/lobsterai/channels';
const HOST_IPC_HOSTNAME = 'lobsterai.ipc';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function postJsonOverIpcSocket(socketPath, pathname, payload, secret, signal) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const req = http.request({
      socketPath,
      method: 'POST',
      path: pathname,
      headers: {
        host: HOST_IPC_HOSTNAME,
        'content-type': 'application/json',
        'content-length': String(body.byteLength),
        ...(secret ? { authorization: `Bearer ${secret}` } : {}),
      },
      signal,
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        if ((res.statusCode ?? 500) < 200 || (res.statusCode ?? 500) >= 300) {
          resolve(null);
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          resolve({ ok: true });
        }
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function notifyElectronBridge(payload, signal) {
  if (!signal && payload.type === 'inbound') signal = AbortSignal.timeout(15_000);
  const hostIpcSocket = (process.env.LOBSTERAI_HOST_IPC_SOCKET || '').trim();
  const bridgeSecret = process.env.LOBSTERAI_HOST_IPC_SECRET || process.env.LOBSTERAI_DSH_BRIDGE_SECRET || '';
  if (hostIpcSocket) {
    try {
      return await postJsonOverIpcSocket(hostIpcSocket, '/dsh-bridge/channel-event', payload, bridgeSecret, signal);
    } catch {
      return null;
    }
  }
  const bridgeUrl = (process.env.LOBSTERAI_DSH_BRIDGE_URL || '').replace(/\/+$/, '');
  if (!bridgeUrl) return null;
  try {
    const res = await fetch(`${bridgeUrl}/dsh-bridge/channel-event`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(bridgeSecret ? { authorization: `Bearer ${bridgeSecret}` } : {}),
      },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) return null;
    return await res.json().catch(() => ({ ok: true }));
  } catch {
    // Best-effort telemetry/event bridge; never fail IM receive loop.
    return null;
  }
}

export function apply(ctx) {
  const manager = new ChannelManager({
    ctx,
    bridgeNotify: notifyElectronBridge,
    requireBridge: Boolean(process.env.LOBSTERAI_HOST_IPC_SOCKET?.trim() || process.env.LOBSTERAI_DSH_BRIDGE_URL?.trim()),
  });

  // Cordis can remount this service without restarting the host. Ask Electron for
  // its current enabled instances again, including ownership and auth filtering.
  let superseded = false;
  let pending = Promise.resolve();
  const shutdown = () => {
    superseded = true;
    // An in-flight sync can itself be waiting for a driver that needs aborting.
    return manager.dispose();
  };
  const ready = notifyElectronBridge({ type: 'channelsReady' }, AbortSignal.timeout(5000)).then(response => {
    if (!superseded && Array.isArray(response?.instances)) {
      pending = manager.syncInstances(response.instances);
      return pending;
    }
  }).catch(error => {
    ctx.logger?.warn?.('[LobsterAI:Channels] Initial instance restore failed:', error);
  });

  ctx.connection.fetch.register({
    path: CHANNELS_ROUTE_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: 'Request body must be valid JSON' }, 400);
      }

      const action = body && typeof body === 'object' ? body.action : undefined;
      const payload = body && typeof body === 'object' ? body.payload : undefined;

      try {
        switch (action) {
          case 'listStatus':
            // Startup only probes the route. Ordinary status requests still
            // wait for the initial snapshot so they don't report missing bots.
            if (!superseded && payload?.waitForRestore !== false) await ready;
            return jsonResponse({
              ok: true,
              result: {
                supportedPlatforms: [...RETAINED_IM_PLATFORMS],
                statuses: manager.listStatus(),
              },
            });

          case 'syncInstances': {
            superseded = true;
            const list = payload && typeof payload === 'object' && Array.isArray(payload.instances)
              ? payload.instances
              : [];
            pending = pending.catch(() => {}).then(() => manager.syncInstances(list));
            const result = await pending;
            return jsonResponse({ ok: true, result });
          }

          case 'shutdown': {
            await shutdown();
            return jsonResponse({ ok: true, result: { disposed: true } });
          }

          case 'feishuReplyFeedback': {
            if (!superseded) await ready;
            const result = await manager.replyFeedback({ ...payload, platform: 'feishu', legacyInlineCard: true,
              messageId: payload.cardMessageId });
            return jsonResponse({ ok: true, result: { cardMessageId: result.messageId, reactionId: result.reactionId } });
          }

          case 'readFeishuHistory':
            if (!superseded) await ready;
            return jsonResponse({ ok: true, result: await manager.readFeishuHistory(payload, request.signal) });

          case 'replyFeedback':
            if (!superseded) await ready;
            return jsonResponse({ ok: true, result: await manager.replyFeedback(payload) });

          case 'send': {
            const p = payload && typeof payload === 'object' ? payload : {};
            // An online bot can receive commands while another is still connecting.
            if (!superseded && !manager.isConnected(p.platform, p.instanceId)) await ready;
            const result = await manager.send({
              platform: p.platform,
              instanceId: p.instanceId,
              chatId: p.chatId,
              text: p.text,
              file: p.file,
              replyContext: p.replyContext,
            });
            return jsonResponse({ ok: true, result });
          }

          case 'weixinQrStart': {
            const p = payload && typeof payload === 'object' ? payload : {};
            const result = await WeixinChannelDriver.startQrLogin({
              baseUrl: p.baseUrl,
              botType: p.botType,
              localTokenList: p.localTokenList,
              timeoutMs: p.timeoutMs,
              signal: request.signal,
            });
            return jsonResponse({ ok: true, result });
          }

          case 'weixinQrPoll': {
            const p = payload && typeof payload === 'object' ? payload : {};
            const result = await WeixinChannelDriver.pollQrLogin(p.qrcode, {
              baseUrl: p.baseUrl,
              timeoutMs: p.timeoutMs,
              verifyCode: p.verifyCode,
              signal: request.signal,
            });
            return jsonResponse({ ok: true, result });
          }

          default:
            return jsonResponse({ ok: false, error: `Unknown channels action: ${String(action)}` }, 400);
        }
      } catch (error) {
        ctx.logger?.warn?.(
          `[LobsterAI:Channels] action "${String(action)}" failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        const message = error instanceof Error ? error.message : 'Channels request failed';
        return jsonResponse({ ok: false, error: message }, 500);
      }
    },
  });

  ctx.effect(() => shutdown, 'lobster-channels-service cleanup');
}
