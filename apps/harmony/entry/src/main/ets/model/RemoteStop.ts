import type { Desktop } from './DesktopCatalog';

export interface StopTarget { permissionPreset?:string; session:string; device:string; run:string; version?:string; inputVersion?:string; modelRef?:string; modelVersion?:string; modelSource?:string; modelName?:string; modelThinking?:string; status:string;
  runErrorMessage?:string; runLabel?:string; syncStatus?:string }
interface StopCaps { capabilities:string[]; serverTime:string }
interface CommandError { message?:string }
export interface StopReceipt { commandId:string; sessionId?:string; runId?:string; status:string; statusVersion:string; error?:CommandError }
export type CommandRequest = (path:string,body?:string) => Promise<string>;

export function canStop(target:StopTarget,device?:Desktop,expiredQuestionRun?:string):boolean {
  const expired = target.status === 'waiting_local' && target.run === expiredQuestionRun;
  return !!target.run && (expired || ['queued','running','reconciling'].includes(target.status)) &&
    device?.deviceId === target.device && device.connectionStatus === 'online' && !device.connectionBlockReason &&
    device.remoteEnabled && device.capabilities.includes('run.cancel') && device.grant?.status === 'active' &&
    device.grant.permissions.includes('sessions:control');
}
export class UnknownStopRun extends Error {}

export function stopReceipt(raw:string,target:StopTarget,commandId:string):StopReceipt {
    const row = JSON.parse(raw) as StopReceipt;
    if (row.commandId !== commandId || !row.statusVersion || !row.status || (row.sessionId && row.sessionId !== target.session) ||
      (row.runId && row.runId !== target.run)) { throw new Error('停止请求回执不匹配'); }
    return row;
}

export async function stopRun(request:CommandRequest,target:StopTarget,commandId:string,current:() => boolean,
  clock:() => number,wait:(ms:number) => Promise<void>):Promise<StopReceipt> {
  const check = ():void => { if (!current()) { throw new Error('会话状态已更新'); } };
  check();
  const caps = JSON.parse(await request('/api/remote/v1/capabilities')) as StopCaps;
  const time = Date.parse(caps.serverTime);
  if (!Number.isFinite(time)) { throw new Error('服务器时间尚未同步，请稍后重试'); }
  const expiresAt = new Date(time+30000).toISOString();
  const version = caps.capabilities?.includes('history_independent_cancel_v1') && target.version;
  const path = version ? '/api/remote/v4/sessions/'+encodeURIComponent(target.session)+'/run-cancellations' : '/api/remote/v1/commands';
  const body = version ? JSON.stringify({commandId,deviceId:target.device,runId:target.run,expectedControlVersion:version,expiresAt}) :
    JSON.stringify({commandId,type:'cancel_run',deviceId:target.device,sessionId:target.session,expiresAt,payload:{runId:target.run}});
  const start = clock();
  let failure:Error = new Error('当前任务未能停止，请稍后重试');
  for (let attempt=0;attempt<=12 && clock()-start < 25000;attempt++) {
    check();
    try { return stopReceipt(await request(path,body),target,commandId); }
    catch (e) {
      failure = e as Error;
      const delay = Math.min(2000,500*2**attempt);
      if (!(e instanceof UnknownStopRun) || attempt === 12 || clock()-start+delay >= 25000) { break; }
      await wait(delay);
    }
  }
  for (let attempt=0;attempt<3;attempt++) {
    await wait(500); check();
    try { return stopReceipt(await request('/api/remote/v1/commands/'+encodeURIComponent(commandId)),target,commandId); }
    catch { /* Another replica may not have the command yet. */ }
  }
  throw failure;
}
