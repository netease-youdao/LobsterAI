import type { Desktop } from './DesktopCatalog';
import { readable, syncOnly } from './DesktopCatalog.ts';
import { canCreate } from './RemoteContinue.ts';

export interface HomeDesktopState { kind:string; title:string; placeholder:string }
const desktopStates:Record<string,HomeDesktopState> = {
  ready:{kind:'ready',title:'',placeholder:''},loading:{kind:'loading',title:'',placeholder:''},
  network:{kind:'network',title:'网络未连接',placeholder:'网络未连接，暂无法发起任务'},
  missing:{kind:'missing',title:'尚未连接电脑',placeholder:'请先连接电脑或切换至云端运行'},
  disabled:{kind:'disabled',title:'电脑端远控已关闭',placeholder:'电脑已关闭远控，暂无法发起任务'},
  offline:{kind:'offline',title:'电脑设备已离线',placeholder:'电脑已离线，暂无法发起任务'},
  syncOnly:{kind:'syncOnly',title:'未开启手机远程控制',placeholder:'未开启远程控制，暂无法发起任务'},
  unavailable:{kind:'unavailable',title:'当前电脑暂不可用',placeholder:'当前电脑暂不可发起任务'}
};
export function homeDesktopState(device:Desktop|undefined,online:boolean,loading:boolean,failed:boolean,canSendText:boolean):HomeDesktopState {
  if (!online) return desktopStates.network;
  if (loading) return desktopStates.loading;
  if (!device || !readable(device)) return failed ? desktopStates.unavailable : desktopStates.missing;
  if (!device.remoteEnabled || device.connectionBlockReason === 'REMOTE_DISABLED') return desktopStates.disabled;
  if (device.connectionBlockReason) return desktopStates.unavailable;
  if (device.connectionStatus === 'offline') return desktopStates.offline;
  if (device.connectionStatus !== 'online') return desktopStates.unavailable;
  if (syncOnly(device)) return desktopStates.syncOnly;
  return canSendText && canCreate(device) ? desktopStates.ready : desktopStates.unavailable;
}
export function homeDesktopSubtitle(kind:string,cloud:boolean,other:boolean):string {
  switch (kind) {
    case 'network':return '请检查手机网络，当前可看缓存历史';
    case 'missing':return cloud ? '连接电脑，或切换到“云端运行”使用' : '请在电脑端登录同账号并开启连接';
    case 'syncOnly':return cloud ? '仅同步历史，可切至“云端运行”' : other ? '仅同步历史，可切至其他在线电脑' : '仅同步历史，请在电脑端开启远控';
    case 'disabled':return cloud ? '请在电脑端开启，或切至“云端运行”' : '仍可查看历史，请在电脑端开启远控';
    case 'offline':return cloud ? (other ? '可切换到“云端运行”或其他在线电脑' : '可切换到“云端运行”使用') :
      (other ? '可切换到其他在线电脑使用' : '仍可查看历史任务，上线后可发任务');
    default:return cloud ? '仍可查看历史，或切至云端运行' : other ? '仍可查看历史，或切至其他在线电脑' : '仍可查看历史任务，请稍后重试';
  }
}
interface CaseSelection { draft:string; warning:string }
export function chooseCasePrompt(state:HomeDesktopState|undefined,cloudAvailable:boolean,draft:string,prompt:string):CaseSelection {
  if (!state || state.kind === 'ready') return {draft:prompt,warning:''};
  const warning = cloudAvailable ? '当前电脑暂不可发任务，可先切换至云端运行' : '当前电脑暂不可发任务，请等待上线后重试';
  return {draft,warning};
}
export function desktopConversationLock(device:Desktop|undefined,online:boolean):string {
  if (!online) return '网络未连接，无法继续对话';
  if (device?.connectionStatus === 'offline') return '设备离线，无法继续对话';
  if (device && (!device.remoteEnabled || device.connectionBlockReason === 'REMOTE_DISABLED')) return '电脑端已关闭远控，无法继续对话';
  return device && syncOnly(device) ? '未开启远程控制，无法继续对话' : '';
}
