import type { Desktop } from './DesktopCatalog';
import type { CommandRequest, StopReceipt, StopTarget } from './RemoteStop';

export const permissionValues:string[] = ['read-only','workspace-write','danger-full-access'];
export const permissionNames:string[] = ['仅可查看','工作区内修改','完全权限'];
export function desktopPermissionDefault(capabilities:string[]):string {
  const prefix = 'permission.default.';
  const markers = capabilities.filter((value:string) => value.startsWith(prefix));
  const preset = markers.length === 1 ? markers[0].slice(prefix.length) : '';
  return permissionValues.includes(preset) ? preset : '';
}

interface PermissionFeatures { sessionControl?:boolean }
interface PermissionServer { capabilities?:string[]; features?:PermissionFeatures; serverTime?:string }

export function permissionAvailable(target:StopTarget,device?:Desktop,server?:PermissionServer):boolean {
  return permissionValues.includes(target.permissionPreset || '') && /^[0-9]+$/.test(target.version || '') &&
    server?.features?.sessionControl === true && server.capabilities?.includes('session.permission_preset') === true &&
    device?.deviceId === target.device && device.protocolVersion === 1 && device.connectionStatus === 'online' &&
    !device.connectionBlockReason && device.remoteEnabled && device.capabilities.includes('session.permission_preset') &&
    device.grant?.status === 'active' && device.grant.permissions.includes('sessions:control');
}

export function reflectsPermissionChange(current:StopTarget|undefined,target:StopTarget,preset:string):boolean {
  if (!current || current.session !== target.session || current.device !== target.device ||
      current.permissionPreset !== preset || !current.version || !target.version ||
      !/^\d+$/.test(current.version) || !/^\d+$/.test(target.version)) return false;
  const before = target.version.replace(/^0+/, '');
  const after = current.version.replace(/^0+/, '');
  return after.length > before.length || (after.length === before.length && after > before);
}

export async function changePermission(request:CommandRequest,target:StopTarget,device:Desktop,preset:string,
  commandId:string,current:()=>boolean,wait:(ms:number)=>Promise<void>,expired?:()=>void):Promise<boolean> {
  const server = JSON.parse(await request('/api/remote/v1/capabilities')) as PermissionServer;
  const now = Date.parse(server.serverTime || '');
  if (!current() || !permissionAvailable(target,device,server) || !Number.isFinite(now) ||
    !permissionValues.includes(preset) || target.permissionPreset === preset) return false;
  const path = '/api/remote/v1/commands';
  const body = JSON.stringify({commandId,type:'set_permission_preset',sessionId:target.session,deviceId:target.device,
    expectedControlVersion:target.version,expiresAt:new Date(now+30000).toISOString(),payload:{permissionPreset:preset}});
  let result = JSON.parse(await request(path,body)) as StopReceipt;
  for (let i=0;i<=30 && current();i++) {
    if (result.commandId !== commandId || result.sessionId !== target.session || result.runId) return false;
    if (result.status === 'applied') return true;
    if (result.status === 'rejected') return false;
    if (i === 30 || result.status === 'expired') { expired?.(); return false; }
    await wait(1000);
    if (!current()) return false;
    result = JSON.parse(await request(path+'/'+commandId)) as StopReceipt;
  }
  return false;
}
