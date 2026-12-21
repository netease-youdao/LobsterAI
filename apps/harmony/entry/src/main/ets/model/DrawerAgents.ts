import type { AgentDirectory,CatalogAgent } from './AgentCatalog';
import { agentLabel,canSelectAgent,usableAgent } from './AgentCatalog.ts';
import type { LocalConversation } from './Conversation';
import type { Desktop } from './DesktopCatalog';
import { canCreate } from './RemoteContinue.ts';
import type { DeletionCapabilities } from './SessionDeletion';

export interface DrawerAgent { id:string; name:string; icon:string; main:boolean; history:boolean; reason:string; badge?:string }

interface AgentActivity { failed:boolean; attention:boolean; unread:boolean; running:boolean; time:number }

export function supportsAgentHistory(device?:Desktop,server?:DeletionCapabilities,catalog?:AgentDirectory):boolean {
  return !!catalog || !!device && canCreate(device) && !!server?.features?.sessionControl && !!server.features.textInput &&
    canSelectAgent(device.capabilities) && canSelectAgent(server.capabilities || []);
}

export function drawerAgentId(row:LocalConversation,catalog?:AgentDirectory,multi:boolean = false):string {
  return row.agentId?.trim() || (catalog || multi ? '' : 'main');
}

// A newer revision may intentionally clear its icon. Equal versions prefer
// the catalog. An absent legacy version can be upgraded, a malformed one cannot.
function newerAvatar(next?:string,previous?:string):boolean {
  if (next == null || !/^\d+$/.test(next)) return false;
  if (previous == null) return true;
  if (!/^\d+$/.test(previous)) return false;
  const a = String(next).replace(/^0+(?=\d)/,''), b = String(previous).replace(/^0+(?=\d)/,'');
  return a.length === b.length ? a > b : a.length > b.length;
}

class AvatarChoice {
  private version?:string;
  private selected:boolean;
  icon:string;
  constructor(item?:CatalogAgent) {
    this.version = item?.version;
    this.icon = item?.icon || '';
    this.selected = !!item;
  }
  consider(row:LocalConversation):void {
    if (this.selected && !newerAvatar(row.agentVersion,this.version)) return;
    this.version = row.agentVersion;
    this.icon = row.agentIcon || '';
    this.selected = true;
  }
}

export function agentDisplayIcon(device:string,id:string,catalog:AgentDirectory|undefined,sessions:LocalConversation[],multi:boolean = false):string {
  const choice = new AvatarChoice(catalog?.items.find(a => a.agentId===id));
  for (const row of sessions) {
    if (row.deviceId===device && drawerAgentId(row,catalog,multi)===id) choice.consider(row);
  }
  return choice.icon;
}

export interface ComposerAgent { label:string; icon:string; main:boolean }

// Keep the switcher visible while the catalog is pending. History may supply
// a name and icon, but cannot supply a version or enable a submission.
export function composerAgent(device:Desktop|undefined,server:DeletionCapabilities|undefined,selected:string,
    catalog:AgentDirectory|undefined,sessions:LocalConversation[],mainLabel:string):ComposerAgent {
  const hidden:ComposerAgent = {label:'',icon:'',main:true};
  if (!device || !canSelectAgent(device.capabilities) || !canSelectAgent(server?.capabilities || [])) return hidden;
  const defaultId = catalog?.defaultAgentId || 'main';
  const id = selected.trim() || defaultId;
  const item = catalog?.items.find(a => a.agentId===id);
  const main = id==='main' || id===defaultId || item?.kind==='default';
  const multi = supportsAgentHistory(device,server,catalog);
  const ids = new Set<string>(catalog?.items.map(a => a.agentId) || []);
  const choice = new AvatarChoice(item);
  let name = item?.name || '';
  for (const row of sessions) {
    if (row.deviceId!==device.deviceId) continue;
    const owner = drawerAgentId(row,catalog,multi);
    if (owner) ids.add(owner);
    if (owner===id) {
      if (!name && row.agentName) name = row.agentName;
      choice.consider(row);
    }
  }
  if (main && ids.size < 2) return hidden;
  return {label:agentLabel(id,name,main,mainLabel),icon:choice.icon,main};
}

export interface HeaderAvatar { icon:string; main:boolean }
export function conversationAvatar(row:LocalConversation,catalog?:AgentDirectory):HeaderAvatar {
  const defaultId = catalog?.defaultAgentId || 'main';
  const id = row.agentId || defaultId;
  const main = id===defaultId || id==='main' || catalog?.items.find(a => a.agentId===id)?.kind==='default';
  const icon = (!row.agentId && row.agentIcon != null) || !row.deviceId ? row.agentIcon || '' :
    agentDisplayIcon(row.deviceId,id,catalog,[row]);
  return {main,icon};
}

export function drawerAgents(device:string,sessions:LocalConversation[],catalog?:AgentDirectory,
  pins:string[] = [],unreadDone:string[] = [],unreadFailed:string[] = [],now:number = Date.now(),multi:boolean = false):DrawerAgent[] {
  const agents = new Map<string,DrawerAgent>();
  const avatars = new Map<string,AvatarChoice>();
  for (const item of catalog?.items || []) {
    const main = item.agentId==='main' || item.kind==='default' || item.agentId===catalog?.defaultAgentId;
    let reason = '';
    if (catalog?.syncStatus==='ready') {
      if (!item.enabled || item.unavailableReason==='AGENT_DISABLED') reason = 'Agent 已停用';
      else if (!item.workspaceAvailable || item.unavailableReason==='WORKSPACE_UNAVAILABLE') reason = '默认工作区不可用';
      else if (!item.defaultWorkspaceId) reason = '未设置默认工作区';
    }
    avatars.set(item.agentId,new AvatarChoice(item));
    agents.set(item.agentId,{id:item.agentId,name:item.name,main,icon:item.icon || '',history:false,reason});
  }
  const latest = new Map<string,LocalConversation>();
  for (const row of sessions) {
    if (row.deviceId!==device) continue;
    const id = drawerAgentId(row,catalog,multi);
    if (!id) continue;
    let avatar = avatars.get(id);
    if (!avatar) { avatar = new AvatarChoice(); avatars.set(id,avatar); }
    avatar.consider(row);
    const previous = latest.get(id);
    if (!previous || /^\d+$/.test(row.agentVersion || '') && (!/^\d+$/.test(previous.agentVersion || '') ||
        BigInt(row.agentVersion!)>BigInt(previous.agentVersion!))) latest.set(id,row);
    if (agents.has(id)) continue;
    agents.set(id,{id,name:row.agentName || id,main:id==='main',icon:row.agentIcon || '',history:true,
      reason:catalog?.syncStatus==='ready' ? '未同步 · 历史记录' : ''});
  }
  if (catalog?.syncStatus==='ready') {
    agents.forEach(a => {
      if (!a.history) return;
      const row = latest.get(a.id);
      if (row?.agentState==='deleted') a.reason = '已删除 · 历史记录';
      else if (row?.agentKind==='anonymous') a.reason = '仅电脑本机 · 历史记录';
    });
  }
  const done = new Set(unreadDone), failed = new Set(unreadFailed);
  const activity = new Map<string,AgentActivity>();
  for (const row of sessions) {
    if (row.deviceId!==device) continue;
    const id = drawerAgentId(row,catalog,multi);
    if (!id) continue;
    const state:AgentActivity = activity.get(id) || {failed:false,attention:false,unread:false,running:false,time:-Infinity};
    updateActivity(state,row,done.has(row.id),failed.has(row.id),now);
    activity.set(id,state);
  }
  const ranks = new Map<string,number>();
  pins.forEach((id,index) => ranks.set(id,index));
  const ordered = Array.from(agents.values());
  for (const a of ordered) {
    a.icon = avatars.get(a.id)?.icon || '';
    const state = activity.get(a.id);
    a.badge = state?.failed ? 'failed' : state?.attention ? 'attention' : state?.unread ? 'unread' : '';
  }
  return ordered.sort((a,b) => {
    const x = activity.get(a.id), y = activity.get(b.id);
    return (ranks.get(a.id) ?? Infinity)-(ranks.get(b.id) ?? Infinity) ||
      Number(b.main)-Number(a.main) || Number(!!y?.failed)-Number(!!x?.failed) ||
      Number(!!y?.attention)-Number(!!x?.attention) || Number(!!y?.unread)-Number(!!x?.unread) ||
      Number(!!y?.running)-Number(!!x?.running) || (y?.time ?? -Infinity)-(x?.time ?? -Infinity) || 0;
  });
}

function updateActivity(state:AgentActivity,row:LocalConversation,done:boolean,failed:boolean,now:number):void {
    const time = Date.parse(row.updatedAt || '');
    const age = now-time;
    const active = !!row.runId && /^\d+$/.test(row.runStatusVersion || '') && !row.runFinishedAt &&
      ['starting','queued','running','cancelling','reconciling'].includes(row.runStatus || '');
    const loading = (active || row.id.startsWith('pending:')) && age>=-60000 && age<600000;
    const waiting = ['waiting_user','waiting_approval','waiting_local','waiting_input'].includes(row.runStatus || '');
    state.running ||= loading;
    state.attention ||= waiting;
    if (!loading && !waiting) {
      state.failed ||= failed;
      state.unread ||= done;
    }
    if (Number.isFinite(time)) state.time = Math.max(state.time,time);
}

export function otherAgentBadge(rows:DrawerAgent[],selected:string,unassigned:LocalConversation[],
  done:string[],failed:string[],cloudAttention:boolean,now:number):string {
  if (!selected) return '';
  const state:AgentActivity = {failed:false,attention:cloudAttention,unread:false,running:false,time:-Infinity};
  for (const row of unassigned) updateActivity(state,row,done.includes(row.id),failed.includes(row.id),now);
  const other = rows.filter(a => a.id!==selected);
  if (state.failed || other.some(a => a.badge==='failed')) return 'failed';
  if (state.attention || other.some(a => a.badge==='attention')) return 'attention';
  return state.unread || other.some(a => a.badge==='unread') ? 'unread' : '';
}

// The home header remains visible for a selected agent even if the device is
// offline or a server capability temporarily hides the composer selector.
export function customHomeAgent(device:string,selected:string,catalog:AgentDirectory|undefined,
    sessions:LocalConversation[]):ComposerAgent|undefined {
  const fallback = catalog?.defaultAgentId || 'main';
  const id = selected.trim() || fallback;
  if (!device || id === 'main' || id === fallback) return undefined;
  const item = catalog?.items.find(a => a.agentId === id);
  if (item?.kind === 'default') return undefined;
  const name = item?.name || sessions.find(row => row.deviceId === device && row.agentId === id && !!row.agentName)?.agentName || '';
  return {main:false,label:agentLabel(id,name,false),icon:agentDisplayIcon(device,id,catalog,sessions,true)};
}

export function homeAgentRestriction(device:string,selected:string,catalog:AgentDirectory|undefined,
    sessions:LocalConversation[]):string {
  if (!device || catalog?.syncStatus !== 'ready') return '';
  const id = selected.trim() || catalog.defaultAgentId || 'main';
  const item = catalog.items.find(a => a.agentId === id);
  if (item) {
    if (usableAgent(item)) return '';
    if (!item.enabled || item.unavailableReason === 'AGENT_DISABLED') return '当前 Agent 已在电脑端停用，请在电脑端启用后创建新任务';
    if (!item.workspaceAvailable || item.unavailableReason === 'WORKSPACE_UNAVAILABLE') return '默认工作区不可用，请在电脑端检查目录后重试';
    return '尚未配置默认工作区，请在电脑端设置后重试';
  }
  let latest:LocalConversation|undefined;
  for (const row of sessions) {
    if (row.deviceId !== device || row.agentId !== id) continue;
    if (!latest || newerAvatar(row.agentVersion,latest.agentVersion)) latest = row;
  }
  if (latest?.agentState === 'deleted') return '该 Agent 已在电脑端删除，仅可查看历史任务';
  if (latest?.agentKind === 'anonymous') return '该 Agent 仅保存在电脑本机，请在电脑端「设置 → 数据与隐私 → 同步历史」中同步后新建任务';
  return latest ? '该 Agent 尚未同步到云端，请在电脑端「设置 → 数据与隐私 → 同步历史」中同步后重试' :
    id !== 'main' && id !== catalog.defaultAgentId ? '当前 Agent 暂不可创建新任务' : '';
}
