// Pure translator mapping LobsterAI's SQLite IMGatewayConfig into the
// retained channel instance configs consumed by `@lobsterai/dsh-channels`.
// Retired platforms (`nim`, `netease-bee`, `email`) are excluded.

import path from 'node:path';

import { RetainedImPlatform } from '../../../shared/dshEngine/hostConstants';
import { DEFAULT_IM_INSTANCE_ID, resolveImAgentBinding } from '../../../shared/im/agentBinding';
import { legacyWeixinAccountId, type WeixinAccountConfig, WeixinPlugin } from '../../../shared/im/weixin';
import type { DshChannelInstanceConfig } from '../../im/dshChannelsBridge';
import { wecomDuplicateOwners } from '../../im/wecomConnections';

const MULTI_INSTANCE_PLATFORMS: readonly RetainedImPlatform[] = [
  RetainedImPlatform.Feishu,
  RetainedImPlatform.DingTalk,
  RetainedImPlatform.WeCom,
  RetainedImPlatform.QQ,
  RetainedImPlatform.Telegram,
  RetainedImPlatform.Discord,
  RetainedImPlatform.Popo,
];

export function buildDshImChannelInstances(options: {
  imConfig: Record<string, unknown>;
  userDataDir?: string;
  getDefaultCwd?: (agentId?: string) => string;
}): DshChannelInstanceConfig[] {
  const { imConfig, getDefaultCwd } = options;
  const settings = (imConfig.settings && typeof imConfig.settings === 'object'
    ? imConfig.settings
    : {}) as { platformAgentBindings?: Record<string, string> };
  const bindings = settings.platformAgentBindings;
  const result: DshChannelInstanceConfig[] = [];

  for (const platform of MULTI_INSTANCE_PLATFORMS) {
    const section = imConfig[platform];
    if (!section || typeof section !== 'object') continue;
    const instances = (section as { instances?: unknown[] }).instances;
    if (!Array.isArray(instances)) continue;
    const duplicateOwners = platform === RetainedImPlatform.WeCom ? wecomDuplicateOwners(instances) : undefined;
    for (const raw of instances) {
      if (!raw || typeof raw !== 'object') continue;
      const inst = raw as Record<string, unknown>;
      const instanceId = typeof inst.instanceId === 'string' && inst.instanceId.trim()
        ? inst.instanceId.trim()
        : DEFAULT_IM_INSTANCE_ID;
      const agentId = resolveImAgentBinding(bindings, platform, instanceId);
      result.push({
        platform,
        instanceId,
        enabled: inst.enabled === true && !duplicateOwners?.has(instanceId),
        agentId,
        cwd: getDefaultCwd?.(agentId),
        config: { ...inst },
      });
    }
  }

  // Weixin (single-instance or accounts-based)
  const weixin = imConfig[RetainedImPlatform.Weixin];
  if (weixin && typeof weixin === 'object') {
    const { accounts = [], ...primary } = weixin as WeixinAccountConfig & Record<string, unknown>;
    const seen = new Set<string>();
    for (const account of [primary, ...(Array.isArray(accounts) ? accounts : [])]) {
      if (!account || (account !== primary && typeof account.accountId !== 'string')) continue;
      const id = legacyWeixinAccountId(account.accountId || '');
      if (seen.has(id) || (!id && account !== primary)) continue;
      seen.add(id);
      const instanceId = account === primary ? DEFAULT_IM_INSTANCE_ID : id;
      const agentId = resolveImAgentBinding(bindings, RetainedImPlatform.Weixin, instanceId);
      const legacyContextFile = options.userDataDir && id
        ? path.join(options.userDataDir, 'openclaw', 'state', WeixinPlugin.Id, 'accounts', id + '.context-tokens.json')
        : undefined;
      const allowed = primary.allowFrom;
      const allowFrom = account !== primary && account.userId && Array.isArray(allowed) && allowed.length && !allowed.includes('*')
        ? [...new Set([...allowed.filter(peer => peer !== primary.userId), account.userId])]
        : allowed;
      result.push({
        platform: RetainedImPlatform.Weixin, instanceId, enabled: primary.enabled === true, agentId,
        cwd: getDefaultCwd?.(agentId),
        config: {
          ...primary, accountId: account.accountId, legacyAccountId: id, botToken: account.botToken,
          baseUrl: account.baseUrl, userId: account.userId, allowFrom, legacyContextFile,
        },
      });
    }
  }

  return result;
}
