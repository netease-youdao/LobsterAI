import { BusinessError } from '@kit.BasicServicesKit';
import { BusinessReadUnauthorized } from '../model/RemoteHistoryRequest';

export const usageExpired = '登录已失效，请重新登录。';

export function usageFailure(error:Error):string {
  if (error instanceof BusinessReadUnauthorized || error.message === 'login') return usageExpired;
  const code = Number((error as BusinessError).code);
  if (code === 2300028) return '请求超时，请稍后重试。';
  if (code >= 2300000 && code < 2301000) return '网络不可用，请检查网络连接。';
  return '加载失败，请稍后重试。';
}
