import { retireChangedTarget } from './RemoteSyncTarget';
import { ArtifactHttpError } from './ThumbnailQueue';
import { BusinessError } from '@kit.BasicServicesKit';
import { UnknownStopRun } from './RemoteStop';
import { requestRemoteJson } from './RemoteJsonRequest';
import { InputConnection } from './RemoteInputFile';
import { SettingsRequest, SettingsRejected } from './AgentSettings';
import { localPreview } from '../auth/LocalPreview';

export function desktopConnection():InputConnection | undefined {
  if (localPreview && AppStorage.get<boolean>('desktopCatalogSample')) {
    return {origin:'http://127.0.0.1:18742',owner:'local-desktop-test',headers:{}};
  }
  return AppStorage.get<InputConnection>('remoteInputConnection');
}
export function settingsRequest(conn:InputConnection,current:() => boolean,projection?:string):SettingsRequest {
  return async (path:string,body?:string):Promise<string> => {
    try {
      const reply = await requestRemoteJson(conn,path,body,current,projection);
      const response = reply.response, envelope = reply.envelope;
      if (response.responseCode === 408 || response.responseCode === 504) throw new Error('TIMEOUT');
      if (response.responseCode < 200 || response.responseCode >= 300 || (envelope.code ?? 0) !== 0 || !envelope.data) {
        if (response.responseCode === 400 && envelope.code === 47019 && envelope.message === 'Unknown run') { throw new UnknownStopRun('暂未能停止任务，正在刷新状态，请稍后重试。'); }
        retireChangedTarget(conn,response.responseCode,envelope.code);
        const reason = envelope.reason || envelope.error?.reason || envelope.message || 'UNKNOWN';
        if (response.responseCode >= 400 && response.responseCode < 500 && response.responseCode !== 408) { throw new SettingsRejected(reason,envelope.code,response.responseCode); }
        if (response.responseCode >= 500 && path.includes('/artifacts/')) throw new ArtifactHttpError(response.responseCode,reason);
        throw new Error(reason);
      }
      return JSON.stringify(envelope.data);
    } catch (error) {
      if ((error as BusinessError).code === 2300028) throw new Error('TIMEOUT');
      throw error as Error;
    }
  };
}
