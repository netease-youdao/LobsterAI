/* eslint-disable @typescript-eslint/no-wrapper-object-types -- ArkTS Object also accepts primitive JSON values. */
import type { LocalConversation } from './Conversation';
import type { Desktop } from './DesktopCatalog';
import type { CommandRequest } from './RemoteStop';

interface RemoteFeatures { artifactDownload?:boolean; sessionControl?:boolean; textInput?:boolean }
export interface DeletionCapabilities { features?:RemoteFeatures; projectionVersions?:number[]; capabilities?:string[]; sessionDeletion?:DeletionAvailability; limits?:RemoteLimits }
interface RemoteLimits { reconcileIntervalSeconds?:number }
interface DeletionAvailability { available:boolean }
interface Operation {
  sessionId:string; deviceId:string; operationId:string; deletionVersion:string; action:string;
  stateVersion:string; state:string; retryAfterMs?:number
}
interface DeletionError { message?:string; code?:number; httpStatus?:number }
const deletionMismatch = '服务返回的删除任务不匹配，请刷新后重试。';
const deletionFailed = '删除任务失败，请稍后重试。';

// The shared transport may return a protocol reason in place of the API's display message.
function deletionFailure(error:DeletionError):string {
  const message = error?.message?.trim() || '';
  if (error?.code === 47009) return '远控环境版本未就绪，请更新服务端和桌面端后重试';
  if (error?.code === 47039) return '服务数据已更新，正在重新连接。';
  if (/服务数据身份|数据身份尚未就绪|service data identity/i.test(message) || message === 'DEVICE_NOT_READY') {
    return '服务尚未就绪，请稍后重试。';
  }
  if (message === 'TIMEOUT' || error?.code === 2300028) return '请求超时，请稍后重试。';
  if (message === 'CONNECTION_NOT_READY') return '正在连接服务，暂时无法删除。';
  if (error?.code && error.code >= 2300000 && error.code < 2400000) return '网络请求失败，请稍后重试。';
  // A single API code may carry different explanations, e.g. an earlier pending deletion.
  if (message && !/^[A-Z0-9_]+$/.test(message)) return message.slice(0,160);
  switch (error?.code) {
    case 47010: return '任务已删除';
    case 47011: return '请求过于频繁，请稍后重试。';
    case 47014: return '任务正在同步，请稍后重试';
    case 47017: return '此电脑暂不支持手机删除任务';
    case 47130: return '删除状态已变化，请刷新后重试';
    case 47131: return '任务已有新的活动，请刷新后重新确认';
    case 47132: return '请确认任务的新状态后删除';
    case 47133: return '任务已开始删除，正在核对结果';
  }
  if (error?.httpStatus === 429) return '请求过于频繁，请稍后重试。';
  if (error?.httpStatus === 401) return '登录状态已失效，请重新登录';
  return deletionFailed;
}

async function deletionRequest(request:CommandRequest,path:string,body?:string):Promise<Object> {
  let raw:string;
  try { raw = await request(path,body); }
  catch (error) { throw new Error(deletionFailure(error as DeletionError)); }
  try {
    const data = JSON.parse(raw) as Object;
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* Never show JSON parsing errors in a deletion toast. */ }
  throw new Error(deletionMismatch);
}

export function deletionUnavailable(row:LocalConversation,device:Desktop|undefined,caps:DeletionCapabilities|undefined,
  online:boolean):string {
  if (!online) return '网络不可用，联网后可删除。';
  if (!caps) return '正在连接服务，暂时无法删除。';
  if (!Array.isArray(caps.capabilities) || !caps.capabilities.includes('session_delete_v1')) return '当前服务暂不支持从手机删除任务。';
  if (caps.sessionDeletion?.available !== true) return '服务暂未开放任务删除。';
  if (!device || device.deviceId !== row.deviceId) return '电脑信息暂不可用，无法确认删除权限。';
  if (!Array.isArray(device.capabilities) || !device.capabilities.includes('session_delete_v1')) return '当前电脑暂不支持从手机删除任务。';
  if (device.grant?.status !== 'active' || !Array.isArray(device.grant.permissions) || !device.grant.permissions.includes('sessions:control'))
    return '没有这台电脑的任务控制权限，无法删除。';
  const guard = row.deletionGuard;
  if (typeof guard?.version !== 'string' || !guard.version.trim() || (guard.runId != null && typeof guard.runId !== 'string'))
    return '任务的删除校验信息尚未同步，暂时无法删除。';
  if (typeof row.controlVersion !== 'string' || !row.controlVersion.trim()) return '任务的控制信息尚未同步，暂时无法删除。';
  return '';
}
export function deleteAllowed(row:LocalConversation,device?:Desktop,caps?:DeletionCapabilities):boolean {
  return !deletionUnavailable(row,device,caps,true);
}
export function deletionStopsRun(row:LocalConversation):boolean {
  return ['queued','running','cancelling'].includes(row.runStatus || '');
}
export async function deleteRemoteSession(request:CommandRequest,row:LocalConversation,device:Desktop,requestId:string,
  wait:(ms:number)=>Promise<void>):Promise<void> {
  const caps = await deletionRequest(request,'/api/remote/v1/capabilities') as DeletionCapabilities;
  const reason = deletionUnavailable(row,device,caps,true);
  if (reason) throw new Error(reason);
  if (!requestId.trim()) throw new Error(deletionFailed);
  const body = JSON.stringify({requestId,deviceId:row.deviceId,expectedControlVersion:row.controlVersion,
    expectedDeletionGuard:row.deletionGuard!.version,expectedRunId:row.deletionGuard!.runId ?? null,
    action:deletionStopsRun(row) ? 'stop_and_delete' : 'delete'});
  function operation(data:Object):Operation {
    const result = data as Operation;
    if (result.sessionId !== row.id || result.deviceId !== row.deviceId || typeof result.operationId !== 'string' ||
      !result.operationId.trim() || typeof result.state !== 'string' || !result.state.trim() ||
      typeof result.deletionVersion !== 'string' || !result.deletionVersion.trim() ||
      typeof result.action !== 'string' || !result.action.trim() ||
      typeof result.stateVersion !== 'string' || !/^\d+$/.test(result.stateVersion)) {
      throw new Error(deletionMismatch);
    }
    return result;
  }
  let current = operation(await deletionRequest(request,'/api/remote/v1/sessions/'+encodeURIComponent(row.id)+'/deletions',body));
  while (true) {
    switch (current.state) {
      case 'completed': return;
      case 'cancelled': throw new Error('删除已取消，任务已保留。');
      case 'blocked': throw new Error('删除暂时受阻，尚未完成。');
      case 'needs_confirmation': throw new Error('任务状态已变化，删除尚未完成。');
    }
    const delay = current.retryAfterMs ?? 5000;
    await wait(Number.isFinite(delay) && delay <= 2147483647 ? Math.max(1000,delay) : 5000);
    const next = operation(await deletionRequest(request,'/api/remote/v1/session-deletions/'+encodeURIComponent(current.operationId)));
    if (next.operationId !== current.operationId) throw new Error(deletionMismatch);
    const prior = current.stateVersion.replace(/^0+/,'');
    const version = next.stateVersion.replace(/^0+/,'');
    if (version.length > prior.length || (version.length === prior.length && version >= prior)) current = next;
  }
}
