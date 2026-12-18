import { SettingsRejected, SettingsRequest } from './AgentSettings';
import { InputConnection } from './RemoteInputFile';
import { requestRemoteJson, sessionReadPath } from './RemoteJsonRequest';
import { retireChangedTarget } from './RemoteSyncTarget';

export function sessionReadPost(conn:InputConnection,current:()=>boolean):SettingsRequest {
  const active = ():boolean => !!conn.accountOwner && conn.supportsSessionReads === true && current();
  return async (path:string,body?:string):Promise<string> => {
    if (!active() || !body || !sessionReadPath(path)) throw new Error('CONNECTION_NOT_READY');
    const reply = await requestRemoteJson(conn,path,body,active);
    if (!active()) throw new Error('CONNECTION_NOT_READY');
    const status = reply.response.responseCode, envelope = reply.envelope;
    if (status !== 200 || (envelope.code ?? 0) !== 0 || !envelope.data) {
      retireChangedTarget(conn,status,envelope.code);
      throw new SettingsRejected('会话已读状态同步失败',envelope.code,status);
    }
    return JSON.stringify(envelope.data);
  };
}
