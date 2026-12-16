import type { HistoryGet } from './RemoteHistory';
interface DefaultInput { thinkingLevel?:string; modelRef?:string; modelVersion?:string }
export interface CatalogAgent {
  defaultInput?:DefaultInput;
  agentId:string; name:string; kind?:string; icon?:string; version:string; enabled?:boolean;
  workspaceAvailable?:boolean; defaultWorkspaceId?:string; unavailableReason?:string; defaultModelLabel?:string
}
export interface AgentDirectory { defaultAgentId:string; syncStatus:string; items:CatalogAgent[]; readOrder?:number }
let directoryReadOrder = 0;
interface ServerCapabilities { capabilities:string[] }
const required = ['session_agent_v1','agent_catalog_v1','agent_selection_v1'];
export function canSelectAgent(caps:string[]):boolean { return required.every(c => caps.includes(c)); }
export function usableAgent(agent:CatalogAgent):boolean {
  return agent.enabled === true && agent.workspaceAvailable === true && !!agent.defaultWorkspaceId?.trim();
}
export function agentLabel(id:string,name:string,main:boolean,mainLabel:string = '主 Agent'):string {
  const trimmed = name.trim();
  const aliases = ['','main','lobster','lobsterai','lobster ai','主 agent','主agent','主助手','main agent','primary agent','default agent'];
  return main && aliases.includes(trimmed.toLowerCase()) ? mainLabel : trimmed || id;
}
export function catalogLabel(a:CatalogAgent,mainLabel:string = '主 Agent'):string { return agentLabel(a.agentId,a.name,a.kind === 'default' || a.agentId === 'main',mainLabel); }
export function matchingAgents(catalog:AgentDirectory,query:string,locale:string = 'zh-Hans',mainLabel:string = '主 Agent'):CatalogAgent[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(w => !!w);
  const collator = new Intl.Collator(locale,{sensitivity:'accent'});
  return catalog.items.filter(a => words.every(w => [catalogLabel(a,mainLabel),a.name,a.agentId].some(s => s.toLowerCase().includes(w))))
    .sort((a,b) => Number(b.agentId === catalog.defaultAgentId)-Number(a.agentId === catalog.defaultAgentId) ||
      collator.compare(catalogLabel(a,mainLabel),catalogLabel(b,mainLabel)) ||
      (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0));
}
export function agentReason(agent:CatalogAgent):string {
  if (agent.unavailableReason === 'AGENT_DISABLED') { return 'Agent 已停用'; }
  if (agent.unavailableReason === 'WORKSPACE_UNAVAILABLE') { return '默认工作区不可用'; }
  return '当前不可用';
}
export async function loadAgentDirectory(get:HistoryGet,device:string):Promise<AgentDirectory | undefined> {
  const caps = JSON.parse(await get('/api/remote/v1/capabilities')) as ServerCapabilities;
  if (!Array.isArray(caps.capabilities) || !canSelectAgent(caps.capabilities)) { return undefined; }
  return readAgentDirectory(get,device);
}
export async function readAgentDirectory(get:HistoryGet,device:string):Promise<AgentDirectory> {
  const readOrder = ++directoryReadOrder;
  const data = JSON.parse(await get('/api/remote/v1/devices/'+encodeURIComponent(device)+'/agents')) as AgentDirectory;
  const keys = new Set<string>();
  if (!Array.isArray(data.items) || data.items.some(a => {
    if (!a?.agentId || !a.version || keys.has(a.agentId)) { return true; }
    keys.add(a.agentId); return false;
  })) { throw new Error('Agent 目录无效'); }
  data.items.forEach(a => { if (!a.name?.trim()) { a.name = '未命名 Agent'; } });
  return {items:data.items,defaultAgentId:data.defaultAgentId || 'main',syncStatus:data.syncStatus || 'pending',readOrder};
}
