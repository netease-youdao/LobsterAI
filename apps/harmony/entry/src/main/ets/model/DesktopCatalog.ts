export interface DesktopGrant { status: string; permissions: string[] }
export interface DesktopConnection {
  deviceId:string;
  connectionState:string;
  releaseState?:string;
  resumeRequiresUpgrade?:boolean;
}
export interface Desktop {
  connection?:DesktopConnection;
  deviceId: string;
  name: string;
  hostName?: string;
  instanceLabel?: string;
  protocolVersion?:number;
  platform?: string;
  appVersion?: string;
  connectionStatus: string;
  lastSeenAt?: string;
  connectionBlockReason?: string;
  remoteEnabled: boolean;
  grant?: DesktopGrant;
  capabilities: string[];
  syncStatus?: string;
}

const commands: string[] = ['session.create','session.continue','run.cancel','approval.respond','question_response_v1','session.permission_preset'];

export function syncOnly(d: Desktop): boolean {
  return d.remoteEnabled && d.capabilities.includes('session.read') && !d.capabilities.some(c => commands.includes(c));
}

export function readable(d: Desktop): boolean {
  return d.grant?.status === 'active' && d.grant.permissions.includes('sessions:read');
}

export function openable(d: Desktop): boolean {
  return d.remoteEnabled && !d.connectionBlockReason && d.connectionStatus === 'online' && readable(d);
}

export function lastSeenLabel(timestamp:string | undefined, language:string, now:number = Date.now(), calendarUnits:boolean = false):string {
  if (!timestamp || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/i.test(timestamp)) return '';
  const elapsed = now - Date.parse(timestamp);
  if (!Number.isFinite(elapsed) || elapsed < 0) return '';
  const minutes = Math.floor(elapsed / 60000);
  const english = language === 'en';
  if (minutes === 0) return english ? 'just now' : '刚刚';
  if (minutes < 60) return minutes + (english ? 'm ago' : '分钟前');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + (english ? 'h ago' : '小时前');
  const days = Math.floor(hours / 24);
  if (!calendarUnits) return days + (english ? 'd ago' : '天前');
  const count = Math.floor(days / (days >= 365 ? 365 : days >= 30 ? 30 : days >= 7 ? 7 : 1));
  if (!english) return count + (days >= 365 ? '年前' : days >= 30 ? '个月前' : days >= 7 ? '周前' : '天前');
  const unit = days >= 365 ? 'year' : days >= 30 ? 'month' : days >= 7 ? 'week' : 'day';
  return count + ' ' + unit + (count === 1 ? ' ago' : 's ago');
}

export function deviceStatus(d: Desktop, syncStatus = d.syncStatus, connectionStatus = d.connectionStatus): string {
  if (!d.remoteEnabled || d.connectionBlockReason === 'REMOTE_DISABLED') { return '远控已关闭'; }
  if (d.connectionBlockReason === 'ONLINE_DESKTOP_LIMIT') { return '远控在线数量已达上限'; }
  if (d.connectionBlockReason) { return '当前不可连接'; }
  if (connectionStatus === 'offline') { return readable(d) ? '电脑离线 · 已授权' : '电脑离线'; }
  if (connectionStatus !== 'online') { return '状态未知'; }
  if (!readable(d)) { return '在线 · 待授权连接'; }
  if (syncOnly(d)) { return '在线 · 仅云端同步（未开远控）'; }
  switch (syncStatus) {
    case 'syncing': return '在线 · 同步中…';
    case 'stale': return '在线 · 同步延迟';
    case 'error': return '在线 · 同步异常';
    default: return '在线可用';
  }
}

export function drawerDeviceStatus(devices: Desktop[], translate: (label: string) => string): string {
  if (!devices.length) { return translate('未连接'); }
  if (devices.length === 1) {
    const device = devices[0];
    if (!device.remoteEnabled || device.connectionBlockReason === 'REMOTE_DISABLED') { return translate('远控已关闭'); }
    if (device.connectionStatus !== 'online') { return translate('离线'); }
    return translate(syncOnly(device) ? '仅同步' : '在线');
  }
  const online = devices.filter(device => device.connectionStatus === 'online').length;
  return online ? translate('%@ 台在线').replace('%@', String(online)) : translate('全部离线');
}

export function deviceName(d: Desktop): string { return d.name?.trim() ? d.name : d.hostName || '未命名电脑'; }

export function deviceMetadata(d: Desktop): string {
  let platform = (d.platform ?? '').trim();
  const key = platform.toLowerCase();
  if (['darwin','macos','osx','mac'].includes(key)) { platform = 'macOS'; }
  if (['win32','windows','win'].includes(key)) { platform = 'Windows'; }
  if (key === 'linux') { platform = 'Linux'; }
  const version = (d.appVersion ?? '').trim();
  const instance = (d.instanceLabel ?? '').trim();
  const name = deviceName(d);
  return [platform,version && !/^v/i.test(version) ? 'v' + version : version,
    d.hostName !== name ? d.hostName : '', instance !== name && !['默认配置','default','lobsterai'].includes(instance.toLowerCase()) ? instance : '']
    .filter(s => !!s?.trim()).join(' · ');
}

export interface DrawerFilter { source:'all'|'cloud'|'desktop'; deviceId:string; label:string }

export function drawerChoices(devices:Desktop[],cloud:boolean):DrawerFilter[] {
  const items = devices.filter(readable);
  const choices:DrawerFilter[] = [];
  if (cloud) {
    choices.push({source:'all',deviceId:'',label:'全部'},{source:'cloud',deviceId:'',label:'云端'});
  }
  if (items.length>1) choices.push({source:'desktop',deviceId:'',label:'全部电脑'});
  for (const device of items) {
    const name = deviceName(device).trim();
    choices.push({source:'desktop',deviceId:device.deviceId,label:items.length===1 ? '电脑' : name.replace(/\.local$/i,'').trim() || name});
  }
  return choices;
}


export interface DrawerFilterRow {
  choice:DrawerFilter;
  selected:boolean;
  online?:boolean;
  divider:boolean;
  multiple:boolean;
}

export function drawerFilterRows(devices:Desktop[],cloud:boolean,filter:DrawerFilter):DrawerFilterRow[] {
  const items = devices.filter(readable);
  const multiple = items.length > 1;
  return drawerChoices(items,cloud).map((choice:DrawerFilter):DrawerFilterRow => {
    const device = multiple && choice.deviceId ? items.find(item => item.deviceId === choice.deviceId) : undefined;
    const selected = !cloud && filter.source === 'all' ? choice.source === 'desktop' && !choice.deviceId :
      filter.source === choice.source && filter.deviceId === choice.deviceId;
    return {choice,selected,multiple,divider:!!device && device === items[0],
      online:device ? device.connectionStatus === 'online' : undefined};
  });
}
