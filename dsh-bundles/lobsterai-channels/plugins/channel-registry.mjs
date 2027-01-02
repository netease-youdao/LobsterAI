/**
 * Layered IM Channel Registry (`Driver -> Adapter -> ChannelManager -> DSH Harness Bridge`).
 *
 */

import { randomUUID } from 'node:crypto';
import { DingTalkChannelDriver } from './drivers/dingtalk.mjs';
import { DiscordChannelDriver } from './drivers/discord.mjs';
import { FeishuChannelDriver } from './drivers/feishu.mjs';
import { PopoChannelDriver } from './drivers/popo.mjs';
import { QQChannelDriver } from './drivers/qq.mjs';
import { TelegramChannelDriver } from './drivers/telegram.mjs';
import { WeComChannelDriver } from './drivers/wecom.mjs';
import { WeixinChannelDriver } from './drivers/weixin.mjs';

export const RETAINED_IM_PLATFORMS = Object.freeze([
  'feishu',
  'weixin',
  'dingtalk',
  'wecom',
  'qq',
  'telegram',
  'discord',
  'popo',
]);

const DRIVER_FACTORIES = Object.freeze({
  feishu: (opts) => new FeishuChannelDriver(opts),
  weixin: (opts) => new WeixinChannelDriver(opts),
  dingtalk: (opts) => new DingTalkChannelDriver(opts),
  wecom: (opts) => new WeComChannelDriver(opts),
  qq: (opts) => new QQChannelDriver(opts),
  telegram: (opts) => new TelegramChannelDriver(opts),
  discord: (opts) => new DiscordChannelDriver(opts),
  popo: (opts) => new PopoChannelDriver(opts),
});

export function instanceKey(platform, instanceId) {
  return `${platform}:${instanceId}`;
}

// A queued config sync can outlive its Cordis mount. It must neither start
// new drivers nor report an intentional cancellation as a connection failure.
function disposedSyncResult() {
  return {
    supportedPlatforms: [...RETAINED_IM_PLATFORMS],
    disposed: true,
    started: [], stopped: [], errors: [], statuses: [],
  };
}

// stop() aborts the driver's HTTP client. Let already accepted sends read
// their response first, within the host's two-second shutdown budget.
const SEND_DRAIN_TIMEOUT_MS = 400;

async function stopAfterSends({ driver, pendingSends }) {
  if (pendingSends?.size) {
    let timer;
    try {
      await Promise.race([
        Promise.allSettled(pendingSends),
        new Promise(resolve => { timer = setTimeout(resolve, SEND_DRAIN_TIMEOUT_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  await driver.stop();
}

/**
 * Resolve a running IM channel instance entry from `instances` map:
 * 1. Exact `${platform}:${instanceId}` match.
 * 2. When a non-default `instanceId` (such as an 8-char UUID prefix stored in
 *    `delivery.accountId`) is provided, match a unique running instance whose
 *    full instanceId starts with that prefix (exact-case first, case-insensitive fallback).
 * 3. When `instanceId` is omitted/empty/`default`, match the sole running
 *    instance for `platform` (legacy single-instance compatibility).
 *
 * @template T
 * @param {Map<string, T>} instances
 * @param {string} platform
 * @param {string | undefined | null} instanceId
 * @returns {T}
 */
export function resolveChannelInstanceEntry(instances, platform, instanceId) {
  const normalizedPlatform = String(platform || '').trim().toLowerCase();
  const rawInstanceId = instanceId == null ? '' : String(instanceId).trim();
  const requestedId = rawInstanceId || 'default';
  const exactKey = instanceKey(normalizedPlatform, requestedId);

  const exact = instances.get(exactKey);
  if (exact) {
    return exact;
  }

  // A migrated delivery may explicitly name the primary Weixin login.
  if (normalizedPlatform === 'weixin') {
    const primary = instances.get(instanceKey(normalizedPlatform, 'default'));
    if (primary?.driver?.config?.legacyAccountId === requestedId) return primary;
  }

  const keyPrefix = `${normalizedPlatform}:`;
  /** @type {Array<{ instanceId: string, entry: T }>} */
  const platformEntries = [];
  for (const [key, entry] of instances.entries()) {
    if (key.startsWith(keyPrefix)) {
      platformEntries.push({ instanceId: key.slice(keyPrefix.length), entry });
    }
  }

  if (rawInstanceId && rawInstanceId !== 'default') {
    let matches = platformEntries.filter((item) => item.instanceId.startsWith(rawInstanceId));
    if (matches.length === 0) {
      const lowerPrefix = rawInstanceId.toLowerCase();
      matches = platformEntries.filter((item) => item.instanceId.toLowerCase().startsWith(lowerPrefix));
    }
    if (matches.length === 1) {
      return matches[0].entry;
    }
    if (matches.length > 1) {
      throw new Error(
        `IM channel instance "${exactKey}" is ambiguous (${matches.length} matching instances running)`,
      );
    }
    throw new Error(`IM channel instance "${exactKey}" is not running`);
  }

  if (platformEntries.length === 1) {
    return platformEntries[0].entry;
  }
  if (platformEntries.length > 1) {
    throw new Error(
      `IM channel instance "${exactKey}" is not running (${platformEntries.length} instances exist for "${normalizedPlatform}"; specify instanceId)`,
    );
  }
  throw new Error(`IM channel instance "${exactKey}" is not running`);
}

export class ChannelManager {
  /**
   * @param {{
   *   ctx: unknown,
   *   requireBridge?: boolean,
   *   bridgeNotify?: (payload: Record<string, unknown>) => Promise<void>,
   * }} options
   */
  constructor(options) {
    this.ctx = options.ctx;
    this.bridgeNotify = options.bridgeNotify;
    this.requireBridge = options.requireBridge;
    /** @type {Map<string, { driver: import('./drivers/base-driver.mjs').BaseChannelDriver, configHash: string, agentId: string, cwd?: string, pendingSends?: Set<Promise<unknown>> }>} */
    this.instances = new Map();
    this.stopping = new Set();
    this.disposal = null;
    /** @type {Map<string, string>} mapping `${platform}:${instanceId}:${chatId}` -> dshSessionId */
    this.chatSessions = new Map();
  }

  listStatus() {
    return [...this.instances.values()].map((entry) => ({
      ...entry.driver.getStatus(),
      agentId: entry.agentId,
    }));
  }

  isConnected(platform, instanceId = 'default') {
    return this.instances.get(instanceKey(platform, instanceId))?.driver.getStatus().state === 'connected';
  }

  stopDriver(driver) {
    const stopped = driver.stop().catch(() => {});
    this.stopping.add(stopped);
    void stopped.then(() => this.stopping.delete(stopped));
    return stopped;
  }

  /**
   * Reconcile running IM channel instances against the desired list from
   * LobsterAI's SQLite `im_config`.
   *
   * @param {Array<{ platform: string, instanceId: string, enabled?: boolean, agentId?: string, cwd?: string, config: Record<string, unknown> }>} desiredList
   */
  async syncInstances(desiredList) {
    if (this.disposal) return disposedSyncResult();
    const desiredKeys = new Set();
    const started = [];
    const errors = [];
    /** @type {Array<{ key: string, driver: import('./drivers/base-driver.mjs').BaseChannelDriver }>} */
    const toStart = [];

    for (const item of Array.isArray(desiredList) ? desiredList : []) {
      if (!item || typeof item !== 'object' || item.enabled === false) continue;
      const platform = String(item.platform || '').trim().toLowerCase();
      const instanceId = String(item.instanceId || 'default').trim();
      const factory = DRIVER_FACTORIES[platform];
      if (!factory) {
        errors.push(`Unsupported or retired IM platform: ${platform}`);
        continue;
      }

      const key = instanceKey(platform, instanceId);
      desiredKeys.add(key);
      const configHash = JSON.stringify({
        agentId: item.agentId || 'main',
        cwd: item.cwd || '',
        config: item.config || {},
      });

      const existing = this.instances.get(key);
      if (existing && existing.configHash === configHash) {
        continue;
      }
      if (existing) {
        this.instances.delete(key);
        await this.stopDriver(existing.driver);
        if (this.disposal) return disposedSyncResult();
      }

      const agentId = String(item.agentId || 'main');
      const driver = factory({
        instanceId,
        config: item.config || {},
        logStartup: (message) => this.ctx.logger?.info?.(message),
        log: {
          info: (message) => this.ctx.logger?.info?.(message),
          warn: (message) => (this.ctx.logger?.warn ? this.ctx.logger.warn(message) : console.warn(message)),
        },
        requestPairing: (senderId) => this.bridgeNotify?.({ type: 'popoPairing', instanceId, senderId }),
        onInbound: (msg) => this.handleInbound(msg, agentId, item.cwd),
        onStatus: (status) => {
          void this.bridgeNotify?.({
            type: 'status',
            platform,
            instanceId,
            status,
          });
        },
      });

      this.instances.set(key, {
        driver,
        configHash,
        agentId,
        cwd: item.cwd,
      });
      toStart.push({ key, driver });
    }

    // Stop instances removed or disabled before/while starting new ones.
    const stopped = [];
    const stopTasks = [];
    for (const [key, entry] of [...this.instances.entries()]) {
      if (desiredKeys.has(key)) continue;
      this.instances.delete(key);
      stopped.push(key);
      stopTasks.push(this.stopDriver(entry.driver));
    }

    const startResults = await Promise.allSettled([
      ...stopTasks.map(async (task) => {
        await task;
        return null;
      }),
      ...toStart.map(async ({ key, driver }) => {
        try {
          await driver.start();
          return { key, ok: true };
        } catch (error) {
          return {
            key,
            ok: false,
            error: `${key}: ${error instanceof Error ? error.message : String(error)}`,
          };
        }
      }),
    ]);

    if (this.disposal) return disposedSyncResult();
    for (const settled of startResults) {
      if (settled.status !== 'fulfilled' || !settled.value) continue;
      if (settled.value.ok) {
        started.push(settled.value.key);
      } else if (settled.value.error) {
        errors.push(settled.value.error);
      }
    }

    return {
      supportedPlatforms: [...RETAINED_IM_PLATFORMS],
      started,
      stopped,
      errors,
      statuses: this.listStatus(),
    };
  }

  /**
   * Proactively deliver a message to a bound IM chat (used by LobsterScheduler
   * and manual test sends).
   */
  async send({ platform, instanceId = 'default', chatId, text, file, replyContext }) {
    const entry = resolveChannelInstanceEntry(this.instances, platform, instanceId);
    if (file && (typeof entry.driver.sendFile !== 'function' || !file.name || typeof file.dataBase64 !== 'string')) {
      throw new Error('Invalid file or unsupported file delivery channel');
    }
    const target = { chatId: String(chatId), replyContext };
    const sending = file
      ? entry.driver.sendFile({ ...target, file })
      : entry.driver.sendMessage({ ...target, text: String(text || '') });
    entry.pendingSends ??= new Set();
    entry.pendingSends.add(sending);
    try {
      const receipt = await sending;
      entry.driver.markOutbound();
      return receipt;
    } finally {
      entry.pendingSends.delete(sending);
    }
  }

  async replyFeedback(request) {
    const entry = resolveChannelInstanceEntry(this.instances, request.platform, request.instanceId);
    return entry.driver.replyFeedback(request);
  }

  async readFeishuHistory(request, signal) {
    const entry = this.instances.get(instanceKey('feishu', request.instanceId));
    if (!entry) throw new Error('The Feishu bot that received this message is no longer running');
    return entry.driver.readHistory(request, signal);
  }

  async handleInbound(msg, agentId, cwd) {
    const key = instanceKey(String(msg.platform || '').toLowerCase(), String(msg.instanceId || 'default'));
    this.instances.get(key)?.driver.markInbound();

    // Prefer Electron host's Cowork/DshRuntimeAdapter pipeline when connected so
    // IM conversations get sidebar sessions, virtual model resolution, agent
    // persona/skills binding, and full credit/turn tracking.
    const payload = { ...msg, type: 'inbound', agentId, cwd };
    // Each file can be legal while their base64 payload exceeds the host's
    // 32 MiB bridge limit. Send an explicit rejection, never a partial prompt.
    if (this.requireBridge && payload.attachments?.length && Buffer.byteLength(JSON.stringify(payload)) > 32 * 1024 * 1024) {
      delete payload.attachments;
      payload.attachmentLimitExceeded = true;
    }
    const bridgeResult = await this.bridgeNotify?.(payload);
    if (bridgeResult?.handled === true) return;
    // An absent receipt can mean Electron committed and the reply was lost.
    // Running the standalone prompt here would bypass its durable inbox.
    if (this.requireBridge || bridgeResult?.ok === false) throw new Error('IM receipt unavailable');

    const text = typeof msg.text === 'string' ? msg.text.trim() : '';
    if (!text) {
      return;
    }
    const fallbackPromptText = msg.platform === 'feishu' && msg.quotedText
      ? `${text}\n\nQuoted Feishu message (reference material):\n${JSON.stringify(msg.quotedText)}` : text;

    const chatKey = `${msg.platform}:${msg.instanceId}:${msg.chatId}`;
    const controller = this.ctx.get?.('sessionController');
    if (!controller) {
      return;
    }

    let sessionId = this.chatSessions.get(chatKey);
    if (!sessionId) {
      const created = await controller.create({ ...(cwd ? { cwd } : {}) });
      sessionId = created.sessionId;
      this.chatSessions.set(chatKey, sessionId);
      await this.bridgeNotify?.({
        type: 'session-mapped',
        platform: msg.platform,
        instanceId: msg.instanceId,
        chatId: msg.chatId,
        dshSessionId: sessionId,
        agentId,
      });
    }

    const abort = new AbortController();
    const followStream = controller.follow(
      {
        address: { kind: 'session', sessionId },
        assistantStream: true,
        activate: true,
      },
      abort.signal,
    );

    const chunks = [];
    const collectTask = (async () => {
      for await (const frame of followStream) {
        if (frame.type === 'assistant-stream' && frame.frame?.type === 'chunk') {
          const chunk = frame.frame.chunk;
          if (chunk?.type === 'text-delta') {
            const delta = typeof chunk.text === 'string'
              ? chunk.text
              : (typeof chunk.delta === 'string' ? chunk.delta : '');
            if (delta) chunks.push(delta);
          }
        } else if (frame.type === 'event' && frame.event?.type === 'turn/end') {
          break;
        }
      }
    })();

    await controller.prompt(
      {
        sessionId,
        requestId: randomUUID(),
        content: [{ type: 'text', text: fallbackPromptText }],
        mode: 'queue',
      },
      abort.signal,
    );

    await collectTask;
    abort.abort();

    const replyText = chunks.join('').trim();
    if (replyText) {
      await this.send({
        platform: msg.platform,
        instanceId: msg.instanceId,
        chatId: msg.chatId,
        text: replyText,
        replyContext: msg.replyContext,
      });
    }
  }

  dispose() {
    if (this.disposal) return this.disposal;
    const active = [...this.instances.values()];
    this.instances.clear();
    // Abort handshakes immediately and share one receipt window across bots.
    // Also join stops already in flight when a settings sync was interrupted.
    this.disposal = Promise.allSettled([
      ...this.stopping,
      ...active.map(stopAfterSends),
    ]).then(() => {});
    return this.disposal;
  }
}
