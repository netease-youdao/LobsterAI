import { accountService } from '../auth/provider';
import { InputConnection } from './RemoteInputFile';

export function retireChangedTarget(connection:InputConnection,status:number,code?:number):void {
  if (status !== 409 || code !== 47039) return;
  const current = AppStorage.get<InputConnection>('remoteInputConnection');
  // The owner binds the identity, registered device and data generation. Ignore late replies from old targets.
  if (!current || current.origin !== connection.origin || current.owner !== connection.owner) return;
  AppStorage.setOrCreate<InputConnection|null>('remoteInputConnection',null);
  AppStorage.setOrCreate('remoteConnectionError','服务数据已更新，正在重新连接。');
  accountService.syncConnections?.(true).catch(() => {});
}
