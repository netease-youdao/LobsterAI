import type { SettingsRequest } from './AgentSettings';
import type { Desktop, DesktopConnection } from './DesktopCatalog';

interface Quota { onlineSlotsUsed?:number; maxOnlineDesktops?:number }
interface DevicePage { items:Desktop[]; quota?:Quota; nextCursor?:string }
export interface DesktopSnapshot { items:Desktop[]; used?:number; maximum?:number; presenceAvailable?:boolean }
export interface DesktopApproval { requestId:string; status:string }
interface Capabilities { capabilities?:string[]; deviceConnectionPolicy?:ConnectionPolicy }
interface ConnectionPolicy { version:number }
interface ConnectionSnapshot { quota:Quota; presenceAvailable:boolean; observedAt:string; connections:DesktopConnection[] }

export async function requestAccess(request:SettingsRequest,id:string,requestId:string):Promise<DesktopApproval> {
  const result = JSON.parse(await request('/api/remote/v1/devices/'+encodeURIComponent(id)+'/access-requests',
    JSON.stringify({requestId:requestId,permissions:['sessions:read','sessions:control']}))) as DesktopApproval;
  if (!result?.requestId || !result.status) throw new Error('连接申请失败，请稍后重试');
  return result;
}

async function loadDesktopPages(request:SettingsRequest):Promise<DesktopSnapshot> {
  const items:Desktop[] = [];
  const seen = new Set<string>();
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const body = JSON.parse(await request('/api/remote/v1/devices?kind=desktop&limit=100' +
      (cursor ? '&cursor='+encodeURIComponent(cursor) : ''))) as DevicePage;
    if (!Array.isArray(body?.items)) throw new Error('电脑列表响应缺少 items');
    for (const device of body.items) {
      if (!device?.deviceId) throw new Error('电脑列表响应缺少 deviceId');
      if (!Array.isArray(device.capabilities)) device.capabilities = [];
      if (device.grant && !Array.isArray(device.grant.permissions)) device.grant.permissions = [];
      items.push(device);
    }
    cursor = body.nextCursor?.trim() ?? '';
    if (!cursor) return {items:items,used:body.quota?.onlineSlotsUsed,maximum:body.quota?.maxOnlineDesktops};
    if (seen.has(cursor)) throw new Error('电脑列表分页游标重复');
    seen.add(cursor);
  }
  throw new Error('电脑列表分页过多，请稍后重试');
}

export async function readDesktopCatalog(request:SettingsRequest,requestId:(id:string)=>string,
  suppress:(id:string)=>boolean,readCapabilities:(path:string)=>Promise<string> = request):Promise<DesktopSnapshot> {
  let result = await loadDesktopPages(request);
  let caps:Capabilities;
  try { caps = JSON.parse(await readCapabilities('/api/remote/v1/capabilities')) as Capabilities; }
  catch { return result; }
  if (caps?.capabilities?.includes('same_account_access')) {
    let approved = false;
    for (const d of result.items) {
      if (d.grant?.status === 'active' || !d.remoteEnabled || !d.capabilities.includes('same_account_access') || suppress(d.deviceId)) continue;
      try {
        const reply = await requestAccess(request,d.deviceId,requestId(d.deviceId));
        if (reply.status === 'approved') approved = true;
      } catch { /* Other devices remain usable when an individual request fails. */ }
    }
    if (approved) result = await loadDesktopPages(request);
  }
  if (caps?.deviceConnectionPolicy?.version === 2) {
    try {
      const snapshot = JSON.parse(await request('/api/remote/v2/device-connections')) as ConnectionSnapshot;
      if (!snapshot?.observedAt || !snapshot.quota || !Array.isArray(snapshot.connections)) return result;
      for (const d of result.items) {
        d.connection = snapshot.connections.find(c => c?.deviceId === d.deviceId);
        if (d.connection?.connectionState === 'removed' && !d.connectionBlockReason) d.connectionBlockReason = 'DEVICE_CONNECTION_REMOVED';
      }
      result.presenceAvailable = snapshot.presenceAvailable;
      if (snapshot.presenceAvailable) result.used = snapshot.quota.onlineSlotsUsed;
      result.maximum = snapshot.quota.maxOnlineDesktops ?? result.maximum;
    } catch { /* The device directory is available on its own. */ }
  }
  return result;
}
