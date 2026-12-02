import { join } from 'node:path';

import { app } from 'electron';

import type { CliConnectorId } from '../../shared/mcp/cliConnector';

export const cliMarketplaceProviders = {
  'connector-wecom': { pkg: '@wecom/cli@1.3.4', domains: ['work.weixin.qq.com'] },
  'connector-feishu': { pkg: '@larksuite/cli@1.0.100', domains: ['feishu.cn', 'larksuite.com'] },
  'connector-dingtalk': { pkg: 'dingtalk-workspace-cli@1.0.70', domains: ['login.dingtalk.com'] },
} satisfies Record<Exclude<CliConnectorId, 'baidu-drive'>, { pkg: string; domains: string[] }>;

export function windowsConnectorPreloadPath(): string {
  const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources');
  return join(resources, 'connector-cli', 'windows-hide.cjs');
}
