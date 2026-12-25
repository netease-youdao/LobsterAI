// Bridges LobsterAI's SQLite `im_config` and `LobsterScheduler` proactive
// delivery to the `@lobsterai/dsh-channels` Cordis bundle running inside DSH.
//
// Platform support is defined by RETAINED_IM_PLATFORM_LIST.

import {
  DSH_CHANNELS_ROUTE_PATH,
  DshChannelsAction,
  DshHostPhase,
  RETAINED_IM_PLATFORM_LIST,
  RetainedImPlatform,
} from '../../shared/dshEngine/hostConstants';
import { parseFeishuReplyRoute } from '../../shared/im/feishuTopicRoute';
import type { ImReplyFeedbackRequest, ImReplyFeedbackState } from '../../shared/im/replyFeedback';
import { legacyWeixinAccountId, type WeixinQrPollStatus } from '../../shared/im/weixin';
import { PlatformRegistry } from '../../shared/platform';
import { t } from '../i18n';
import type { DshHostManager } from '../libs/dsh/dshHostManager';
import { defaultHttpRequester, type DshHttpRequester } from '../libs/dsh/dshTypertClient';
import { withImReplyFooter } from './imReplyProgress';
import { canDeliverImFiles, deliverImReplyFiles } from './outboundFile';

export interface DshChannelInstanceConfig {
  platform: RetainedImPlatform;
  instanceId: string;
  enabled: boolean;
  agentId?: string;
  cwd?: string;
  config: Record<string, unknown>;
}

export interface DshChannelStatusItem {
  platform: RetainedImPlatform;
  instanceId: string;
  state: string;
  error: string | null;
  agentId?: string;
  botInfo?: Record<string, unknown> | null;
  startedAt?: number | null;
  lastInboundAt?: number | null;
  lastOutboundAt?: number | null;
}

export interface DshWeixinQrStartResponse {
  qrcode: string;
  qrcode_img_content: string;
  qrDataUrl?: string;
}

export interface DshWeixinQrPollResponse {
  status: WeixinQrPollStatus | string;
  bot_token?: string;
  ilink_bot_id?: string;
  baseurl?: string;
  ilink_user_id?: string;
  redirect_host?: string;
}

const RETAINED_SET = new Set<string>(RETAINED_IM_PLATFORM_LIST);

export function isRetainedImPlatform(platform: string): platform is RetainedImPlatform {
  return RETAINED_SET.has(platform.trim().toLowerCase());
}

/**
 * Filter arbitrary stored `im_config` entries down to the retained platforms,
 * normalizing instance IDs and preserving `allowFrom` lists.
 */
export function filterRetainedChannelInstances(
  entries: Array<{
    platform: string;
    instanceId?: string;
    enabled?: boolean;
    agentId?: string;
    cwd?: string;
    config?: Record<string, unknown>;
  }>,
): {
  retained: DshChannelInstanceConfig[];
  skippedRetiredPlatforms: string[];
} {
  const retained: DshChannelInstanceConfig[] = [];
  const skippedRetiredPlatforms: string[] = [];

  for (const entry of entries) {
    const normalized = String(entry.platform || '').trim().toLowerCase();
    if (!isRetainedImPlatform(normalized)) {
      if (normalized && !skippedRetiredPlatforms.includes(normalized)) {
        skippedRetiredPlatforms.push(normalized);
      }
      continue;
    }
    retained.push({
      platform: normalized,
      instanceId: (entry.instanceId || 'default').trim() || 'default',
      enabled: entry.enabled !== false,
      ...(entry.agentId ? { agentId: entry.agentId } : {}),
      ...(entry.cwd ? { cwd: entry.cwd } : {}),
      config: entry.config ?? {},
    });
  }

  return { retained, skippedRetiredPlatforms };
}

const DEFAULT_READY_WAIT_TIMEOUT_MS = 10_000;
const READY_EVENTS = ['phaseChange', 'connectionChange'] as const;

type DshChannelsHostManagerPort = Pick<DshHostManager, 'isReady' | 'getClient' | 'getStatus'> &
  Partial<Pick<DshHostManager, 'hasLiveHost' | 'isStopping'>> & {
  on?: (event: typeof READY_EVENTS[number], listener: () => void) => unknown;
  off?: (event: typeof READY_EVENTS[number], listener: () => void) => unknown;
};

export class DshChannelsBridge {
  private readonly hostManager: DshChannelsHostManagerPort;
  private readonly requester: DshHttpRequester;
  private readonly hasCustomRequester: boolean;
  private readonly readyWaitTimeoutMs: number;

  constructor(options: {
    hostManager: DshChannelsHostManagerPort;
    requester?: DshHttpRequester;
    readyWaitTimeoutMs?: number;
  }) {
    this.hostManager = options.hostManager;
    this.requester = options.requester ?? defaultHttpRequester;
    this.hasCustomRequester = Boolean(options.requester);
    this.readyWaitTimeoutMs = options.readyWaitTimeoutMs ?? DEFAULT_READY_WAIT_TIMEOUT_MS;
  }

  isReady(): boolean {
    return this.hostManager.isReady() && !this.hostManager.getStatus?.()?.channelsUnavailable;
  }

  private canWaitForHost(): boolean {
    if (this.hostManager.isStopping?.()) return false;
    const phase = this.hostManager.getStatus?.()?.phase;
    // A 401 renews the peer and reopens the mux without changing the host phase.
    return phase === DshHostPhase.Starting || phase === DshHostPhase.Restarting
      || (phase === DshHostPhase.Ready && this.hostManager.hasLiveHost?.() !== false);
  }

  private async waitUntilReady(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || !this.canWaitForHost() || !this.hostManager.on || !this.hostManager.off) return;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        for (const event of READY_EVENTS) this.hostManager.off?.(event, onChange);
        signal?.removeEventListener('abort', finish);
        resolve();
      };
      const onChange = () => {
        if (this.hostManager.isReady() || !this.canWaitForHost()) finish();
      };
      const timer = setTimeout(finish, this.readyWaitTimeoutMs);
      timer.unref?.();
      for (const event of READY_EVENTS) this.hostManager.on?.(event, onChange);
      signal?.addEventListener('abort', finish, { once: true });
      onChange();
    });
  }

  async callChannels<TResult = Record<string, unknown>>(
    action: string,
    payload?: unknown,
    signal?: AbortSignal,
  ): Promise<TResult> {
    if (action !== DshChannelsAction.Shutdown && !this.hostManager.isReady()) {
      await this.waitUntilReady(signal);
    }
    signal?.throwIfAborted();
    if (!this.hostManager.isReady()) {
      throw new Error('DSH host is not ready for IM channels operation');
    }
    if (this.hostManager.getStatus?.()?.channelsUnavailable) throw new Error(t('dshChannelsUnavailable'));
    const client = this.hostManager.getClient();
    const body = JSON.stringify({ action, payload });
    const res = !this.hasCustomRequester && typeof client.postAuthenticatedRoute === 'function'
      ? await client.postAuthenticatedRoute(DSH_CHANNELS_ROUTE_PATH, body, signal)
      : await this.requester(`${client.getOrigin()}${DSH_CHANNELS_ROUTE_PATH}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
            ...((client as unknown as { cookieHeader?: string }).cookieHeader
              ? { cookie: (client as unknown as { cookieHeader?: string }).cookieHeader as string }
              : {}),
          },
          body,
          signal,
        });
    let parsed: { ok?: boolean; result?: TResult; error?: string } | null = null;
    try {
      parsed = JSON.parse(res.body) as { ok?: boolean; result?: TResult; error?: string };
    } catch {
      parsed = null;
    }
    if (res.status < 200 || res.status >= 300 || parsed?.ok !== true) {
      throw new Error(parsed?.error || `DSH channels "${action}" failed with HTTP ${res.status}`);
    }
    return parsed.result as TResult;
  }

  async shutdown(timeoutMs = 2_000): Promise<void> {
    if (!this.hostManager.isReady()) return;
    await this.callChannels(DshChannelsAction.Shutdown, undefined, AbortSignal.timeout(timeoutMs));
  }

  async listStatus(): Promise<{ supportedPlatforms: RetainedImPlatform[]; statuses: DshChannelStatusItem[] }> {
    return this.callChannels(DshChannelsAction.ListStatus);
  }

  async syncInstances(
    entries: Array<{
      platform: string;
      instanceId?: string;
      enabled?: boolean;
      agentId?: string;
      cwd?: string;
      config?: Record<string, unknown>;
    }>,
  ): Promise<{
    started: string[];
    stopped: string[];
    errors: string[];
    skippedRetiredPlatforms: string[];
    statuses: DshChannelStatusItem[];
  }> {
    const { retained, skippedRetiredPlatforms } = filterRetainedChannelInstances(entries);
    const res = await this.callChannels<{
      started: string[];
      stopped: string[];
      errors: string[];
      statuses: DshChannelStatusItem[];
    }>(DshChannelsAction.SyncInstances, { instances: retained });
    return { ...res, skippedRetiredPlatforms };
  }

  async sendProactiveMessage(params: {
    platform: string;
    instanceId?: string;
    chatId: string;
    text: string;
    replyContext?: Record<string, unknown>;
    workspaceRoot?: string;
    replyFooter?: string;
    finishText?: (text: string) => Promise<boolean>;
  }): Promise<Record<string, unknown>> {
    const rawPlatform = params.platform.trim().toLowerCase();
    const resolvedPlatform = PlatformRegistry.platformOfChannel(rawPlatform) ?? rawPlatform;
    if (!isRetainedImPlatform(resolvedPlatform)) {
      throw new Error(`Platform "${params.platform}" is retired and no longer supported`);
    }
    const route = resolvedPlatform === RetainedImPlatform.Feishu ? parseFeishuReplyRoute(params.chatId) : null;
    if (route && !route.replyToMessageId) {
      throw new Error('Feishu topic delivery needs a message from the target topic');
    }
    const { workspaceRoot, finishText, replyFooter, ...message } = params;
    const payload = {
      ...message,
      platform: resolvedPlatform,
      ...(resolvedPlatform === RetainedImPlatform.Weixin && params.instanceId
        ? { instanceId: legacyWeixinAccountId(params.instanceId) } : {}),
      ...(route ? {
        chatId: route.chatId,
        replyContext: {
          ...params.replyContext,
          replyToMessageId: route.replyToMessageId,
          replyInThread: Boolean(route.threadId),
        },
      } : {}),
    };
    if (workspaceRoot && canDeliverImFiles(resolvedPlatform)) {
      const reply = await deliverImReplyFiles(message.text, workspaceRoot, async file => {
        const receipt = await this.callChannels<Record<string, unknown>>(DshChannelsAction.Send, { ...payload, text: '', file });
        console.log(`[DshChannelsBridge] File send acknowledged platform=${resolvedPlatform} bytes=${Buffer.byteLength(file.dataBase64, 'base64')}`);
        return receipt;
      }, resolvedPlatform === RetainedImPlatform.Feishu || resolvedPlatform === RetainedImPlatform.DingTalk);
      if (reply.receipt && !reply.text && !params.replyContext?.popoAtUids) {
        await finishText?.(withImReplyFooter(t('imReplyFilesSent'), replyFooter));
        return reply.receipt;
      }
      if (await finishText?.(withImReplyFooter(reply.text, replyFooter))) return reply.receipt ?? { delivered: true };
      payload.text = reply.text;
    }
    payload.text = withImReplyFooter(payload.text, replyFooter);
    return this.callChannels(DshChannelsAction.Send, payload);
  }

  replyFeedback(request: ImReplyFeedbackRequest): Promise<ImReplyFeedbackState> {
    return this.callChannels(DshChannelsAction.ReplyFeedback, request);
  }

  async weixinQrStart(params?: {
    baseUrl?: string;
    botType?: string;
    localTokenList?: string[];
  }): Promise<DshWeixinQrStartResponse> {
    return this.callChannels<DshWeixinQrStartResponse>(DshChannelsAction.WeixinQrStart, params ?? {});
  }

  async weixinQrPoll(
    params: {
      qrcode: string;
      baseUrl?: string;
      timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<DshWeixinQrPollResponse> {
    return this.callChannels<DshWeixinQrPollResponse>(DshChannelsAction.WeixinQrPoll, params, signal);
  }
}
