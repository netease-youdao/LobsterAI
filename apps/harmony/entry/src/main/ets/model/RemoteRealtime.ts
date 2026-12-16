import type { RemoteReadReceipt } from './SessionUnread';

export interface RemoteHint { type:string; sessionId?:string; deviceId?:string; resource?:string; receipt?:RemoteReadReceipt }
export interface ReadReceiptData { deviceId?:string; sessionId?:string; runId?:string }
export function validReadId(id?:string):boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}
export function readReceipt(item:ReadReceiptData,device?:string):RemoteReadReceipt|undefined {
  if (!item || (device !== undefined && item.deviceId !== undefined && device !== item.deviceId)) return undefined;
  const deviceId = device ?? item.deviceId, sessionId = item.sessionId, runId = item.runId;
  if (!deviceId || !sessionId || !runId || !validReadId(deviceId) || !validReadId(sessionId) || !validReadId(runId)) return undefined;
  return {deviceId,sessionId,runId};
}
interface EventData { eventType?:string; event?:EventBody; sessionId?:string; deviceId?:string; resource?:string }
interface EventBody { type?:string }
export interface SubscribedSession { sessionId:string; code?:number; reason?:string; details?:RetryDetails }
interface RetryDetails { retryAfterMs?:number }
export interface RemoteFrame extends EventData {
  type:string; data?:EventData; requestId?:string; id?:string; projectionVersion?:number; protocolVersion?:number;
  heartbeatIntervalSeconds?:number; heartbeatTimeoutSeconds?:number; catalog?:boolean; sessions?:SubscribedSession[];
  failedSessions?:SubscribedSession[]; retryAfterMs?:number; code?:string|number; runId?:string;
}

export function remoteHint(frame:RemoteFrame):RemoteHint|undefined {
  if (!frame || typeof frame.type !== 'string') return undefined;
  if (frame.type === 'session.read.changed') {
    // Unlike catalog events, the receipt is always on the envelope.
    const receipt = readReceipt(frame);
    return receipt ? {type:frame.type,receipt} : undefined;
  }
  const data = frame.data ?? frame;
  if (typeof data !== 'object' || Array.isArray(data)) return undefined;
  // Control frames scope invalidation at the envelope level, even when data carries extra details.
  const control = ['resync.required','access.revoked','session.deleted'].includes(frame.type);
  const sessionId = control && frame.sessionId !== undefined ? frame.sessionId : data.sessionId;
  const deviceId = control && frame.deviceId !== undefined ? frame.deviceId : data.deviceId;
  if ((sessionId !== undefined && typeof sessionId !== 'string') ||
      (deviceId !== undefined && typeof deviceId !== 'string')) return undefined;
  let type = frame.type;
  if (type === 'session.event' && (data.eventType || data.event?.type) === 'artifact.changed') type = 'artifact.changed';
  if (type === 'resync.required') {
    if (['47002','ACCESS_REVOKED'].includes(String(frame.code))) type = 'access.revoked';
    if (['47010','SESSION_DELETED'].includes(String(frame.code))) type = 'session.deleted';
  }
  if (!['session.deleted','access.revoked','resync.required','catalog.changed','device.changed','device.connection.changed',
    'access.changed','command.changed','session.event','artifact.changed','deletion.changed'].includes(type)) return undefined;
  if (type === 'session.deleted' && !sessionId?.trim()) return undefined;
  return {type,sessionId:sessionId || undefined,deviceId:deviceId || undefined,resource:data.resource};
}
