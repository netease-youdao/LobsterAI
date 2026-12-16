import type { Desktop } from './DesktopCatalog';
import { deviceName, lastSeenLabel, openable, syncOnly } from './DesktopCatalog.ts';

export interface DetailRead {
  device?:Desktop;
  name?:string;
  language:string;
  online:boolean;
  baseline:boolean;
  reading:boolean;
  partial:boolean;
  error:boolean;
  code:number;
  expected:boolean;
  content:boolean;
  earlier:boolean;
  status?:string;
  label?:string;
}
export interface DetailPlaceholder {
  kind:string;
  title:string;
  detail?:string;
  deviceLabel?:string;
}

function blockedReason(device:Desktop|undefined,code:number):string {
  if (code===47009 || code===47011) return '';
  if (device?.connectionBlockReason==='DEVICE_RETIRED') return 'retired';
  if (device && (!device.remoteEnabled || device.connectionBlockReason==='REMOTE_DISABLED')) return 'disabled';
  return device?.connectionStatus==='offline' || code===47001 ? 'offline' : '';
}

export function recoverDetail(previous:Desktop|undefined,next:Desktop|undefined,code:number):boolean {
  return !!next && openable(next) && code!==47011 && code!==47009 &&
    (code===47001 || !!previous && previous.deviceId===next.deviceId && !!blockedReason(previous,0));
}

export function emptyDetail(input:DetailRead):DetailPlaceholder|undefined {
  if (!input.online || input.content || input.expected) return undefined;
  const state = !input.reading && !input.baseline ? blockedReason(input.device,input.code) : '';
  if (state) {
    const name = input.device ? deviceName(input.device) : input.name;
    const age = state==='offline' ? lastSeenLabel(input.device?.lastSeenAt,input.language) : '';
    const label = [name,age].filter(v=>!!v).join(' · ');
    if (state==='retired') return {kind:state,deviceLabel:label,title:'电脑已移除',detail:'该电脑已从账号中移除，无法继续加载未同步的消息。'};
    if (state==='disabled') return {kind:state,deviceLabel:label,title:'电脑已关闭远程控制',detail:'该任务记录暂未同步。请在电脑端开启远程控制后重新查看。'};
    return {kind:state,deviceLabel:label,title:'电脑已离线',detail:'该任务记录暂未同步。在电脑上打开 LobsterAI 并保持联网，上线后将自动加载。'};
  }
  if (input.error || input.earlier) return undefined;
  const status = input.status || '';
  if (input.baseline && (status && status!=='succeeded' || ['执行失败','未知状态','状态待确认'].includes(input.label || ''))) return undefined;
  return input.reading || input.partial || !input.baseline ? {kind:'loading',title:'正在加载对话…'} :
    {kind:'empty',title:'暂无消息'};
}

export function detailControlNotice(device:Desktop|undefined,canContinue:boolean,status:string):string {
  if (!device || !openable(device) || canContinue || status && !['succeeded','failed','interrupted','cancelled'].includes(status)) return '';
  return syncOnly(device) ? 'syncOnly' : 'unavailable';
}
