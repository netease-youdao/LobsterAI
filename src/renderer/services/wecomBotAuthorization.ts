import { type BotInfo, WecomAIBotSDK } from '@wecom/wecom-aibot-sdk';

import { i18nService } from './i18n';

// WeCom's authorization page stops polling when its QR code expires.
const QR_CODE_LIFETIME_MS = 5 * 60 * 1000;

export async function authorizeWecomBot(): Promise<BotInfo> {
  const sdk = new WecomAIBotSDK();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const authorization = sdk.openBotInfoAuthWindow({ source: 'lobster-ai' });
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(i18nService.t('imWecomQuickSetupTimeout')));
      }, QR_CODE_LIFETIME_MS);
    });
    return await Promise.race([authorization, timeout]);
  } finally {
    clearTimeout(timer);
    sdk.destroy();
  }
}
