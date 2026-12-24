import { compareRevision } from './ArtifactHistory.ts';
import type { ConversationMessage, DeletionGuard, LocalConversation } from './Conversation';
import { terminalRunStatuses } from './DesktopRunPresentation.ts';
import type { ReadViewVersion } from './ReadViewVersion';
import { readViewVersion } from './ReadViewVersion.ts';
import type { StopTarget } from './RemoteStop';
import type { SessionFact, SessionReadProof } from './SessionUnread';
import { partialReadProof } from './SessionUnread.ts';
import type { ToolState } from './ToolCalls';

interface SessionModel { modelRef:string; version:string; displayName?:string; source?:string; thinkingLevel?:string }
interface SessionSummary extends SessionFact {
  syncStatus?:string;
  deletionGuard?:DeletionGuard;
  inputModel?:SessionModel;
  permissionPreset?:string; controlVersion?:string; inputVersion?:string;
  sessionId:string; deviceId:string; title?:string; deviceName?:string; deviceHostName?:string;
  preview?:string; localStatus?:string; updatedAt?:string; agent?:Agent; run?:Run | null;
}
interface Agent { version?:string|number; kind?:string; state?:string; icon?:string; agentId?:string; name?:string }
interface RunError { message?:string }
interface Run { finishedAt?:string; statusVersion?:string; runId?:string; status?:string; error?:RunError }
interface Catalog { serverTime?:string; items:SessionSummary[]; nextCursor?:string }
interface MessagePage { items:ConversationMessage[]; beforeCursor?:string; tools?:ToolState[] }
interface Snapshot { serverTime?:string; session:SessionSummary; snapshotSeq:string; messages:MessagePage; tools?:ToolState[] }
interface SessionReadView extends ReadViewVersion {
  viewVersion:string; identity:SessionSummary; session?:SessionSummary; sessionState:string; displayState:string;
  control:{state:string;retryAfterMs?:number}; decisions:{state:string}; messages:MessagePage; tools:{items:ToolState[]}; serverTime:string;
}
export interface PartialHistory { version:string; retryMs:number }
export interface HistoryPage { verifiedDisplay?:SessionReadProof; route?:string; viewVersion?:string; partial?:PartialHistory; fact?:SessionFact; serverTime?:string; control?:StopTarget; messages:ConversationMessage[]; tools:ToolState[]; before:string; sequence?:string }

// A startup failure may have no persisted message. In that case the failure
// itself is the first authoritative result for a newly created session.
export function createdSnapshotReady(page:HistoryPage):boolean {
  const target = page.control;
  return page.messages.length>0 || !!target && (['failed','timed_out','interrupted'].includes(target.status) ||
    !target.run && !target.status && target.runLabel==='执行失败');
}

export type HistoryGet = (path:string) => Promise<string>;

export function statusLabel(item:SessionFact):string | undefined {
  if (item.run === undefined) { return undefined; }
  if (item.run === null) {
    switch (item.localStatus) {
      case 'completed': return '已完成';
      case 'error': return '执行失败';
      case 'idle': return '空闲';
      case 'running': return '状态待确认';
      default: return '未知状态';
    }
  }
  switch (item.run.status) {
    case 'queued': return '等待执行';
    case 'starting': return '正在启动';
    case 'running': return '执行中';
    case 'waiting_approval': case 'waiting_local': return '待确认';
    case 'cancelling': return '正在停止';
    case 'reconciling': return '等待电脑确认';
    case 'succeeded': return '已完成';
    case 'failed': case 'timed_out': return '执行失败';
    case 'cancelled': return '已停止';
    case 'interrupted': return '已中断';
    default: return '未知状态';
  }
}

function summary(item:SessionSummary): LocalConversation {
  if (!item?.sessionId || !item.deviceId) { throw new Error('会话列表缺少身份信息'); }
  const wireTitle = item.title || '';
  const isForked = wireTitle.startsWith('⑂·');
  const title = isForked || wireTitle.startsWith('⑂=') ? wireTitle.slice(2) : wireTitle;
  return {isForked,id:item.sessionId,deviceId:item.deviceId,controlVersion:item.controlVersion,deletionGuard:item.deletionGuard,title:title.trim() ? title : '未命名会话',
    preview:item.preview ?? '',deviceHostName:item.deviceHostName,statusLabel:statusLabel(item),
    deviceName:item.deviceName || item.deviceHostName || '未命名电脑',updatedAt:item.updatedAt,
    agentIcon:item.agent?.icon,agentVersion:item.agent?.version==null ? undefined : String(item.agent.version),agentKind:item.agent?.kind,agentState:item.agent?.state,runId:item.run?.runId,runFinishedAt:item.run?.finishedAt,runStatusVersion:item.run?.statusVersion,agentId:item.agent?.agentId,agentName:item.agent?.name,runStatus:item.run?.status,messages:[]};
}

export function missingFromCatalogWindow(previous:LocalConversation[],page:LocalConversation[],complete:boolean):LocalConversation[] {
  const ids = new Set<string>(page.map(row => row.id));
  let oldest = Infinity;
  for (const row of page) {
    const time = Date.parse(row.updatedAt || '');
    if (Number.isFinite(time)) oldest = Math.min(oldest,time);
  }
  return previous.filter(row => !ids.has(row.id) && (complete || Date.parse(row.updatedAt || '') > oldest));
}

export class SessionCatalogRead {
  readonly device:string;
  readonly agent:string;
  constructor(device:string = '',agent:string = '') {
    this.device = device;
    this.agent = device ? agent : '';
  }
  matches(row:LocalConversation):boolean {
    return (!this.device || row.deviceId === this.device) && (!this.agent || row.agentId === this.agent);
  }
  private sessions:Map<string,LocalConversation> = new Map();
  private seen:Set<string> = new Set();
  private cursor:string = '';
  private pendingFacts:SessionFact[] = [];
  complete:boolean = false;
  facts:SessionFact[] = [];
  lastPage:LocalConversation[] = [];
  get firstPage():boolean { return !this.cursor && !this.complete; }
  serverTime?:string;

  async advance(get:HistoryGet):Promise<LocalConversation[]> {
    if (this.complete) { return Array.from(this.sessions.values()); }
    const data = JSON.parse(await get('/api/remote/v1/sessions?limit=50' +
      (this.device ? '&deviceId=' + encodeURIComponent(this.device) : '') +
      (this.agent ? '&agentId=' + encodeURIComponent(this.agent) : '') +
      (this.cursor ? '&cursor=' + encodeURIComponent(this.cursor) : ''))) as Catalog;
    if (!Array.isArray(data?.items)) { throw new Error('会话列表响应缺少 items'); }
    const next = data.nextCursor ?? '';
    if (typeof next !== 'string' || (next && this.seen.has(next))) { throw new Error('会话列表游标无效'); }
    const page = data.items.map(summary);
    if (page.some(item => this.device && item.deviceId !== this.device)) throw new Error('会话列表设备不匹配');
    this.lastPage = page;
    this.facts = data.items; this.serverTime = data.serverTime;
    page.forEach(row => this.sessions.set(row.id,row));
    this.cursor = next;
    if (next) { this.seen.add(next); } else { this.complete = true; }
    return Array.from(this.sessions.values());
  }

  // A refreshed timeline must cover the already expanded range before it replaces
  // the previous one. A single tap advances at least once, even with short pages.
  async visibleWindow(get:HistoryGet,limit:number,current:()=>boolean):Promise<LocalConversation[]> {
    let rows = await this.advance(get);
    this.pendingFacts = this.pendingFacts.concat(this.facts);
    while (current() && !this.complete && rows.length < limit && this.lastPage.length > 0) {
      const count = rows.length;
      rows = await this.advance(get);
      this.pendingFacts = this.pendingFacts.concat(this.facts);
      if (rows.length === count) break;
    }
    this.facts = this.pendingFacts; this.pendingFacts = [];
    return rows;
  }
}

export async function readSessionCatalog(get:HistoryGet):Promise<LocalConversation[]> {
  const read = new SessionCatalogRead();
  let rows:LocalConversation[] = [];
  do { rows = await read.advance(get); } while (!read.complete);
  return rows;
}

export async function readSessionMessages(get:HistoryGet, session:string, device:string, before:string): Promise<HistoryPage> {
  const root = '/api/remote/v1/sessions/' + encodeURIComponent(session) + '/';
  let page:MessagePage;
  let tools:ToolState[];
  if (before) {
    page = JSON.parse(await get(root + 'messages?limit=50&beforeCursor=' + encodeURIComponent(before))) as MessagePage;
    tools = page.tools ?? [];
  } else {
    const data = JSON.parse(await get(root + 'snapshot?messageLimit=50')) as Snapshot;
    if (data.session?.sessionId !== session || data.session.deviceId !== device || typeof data.snapshotSeq !== 'string' || !/^\d+$/.test(data.snapshotSeq)) {
      throw new Error('会话快照身份不匹配');
    }
    return snapshotPage(data);
  }
  return messagePage(page,tools,before);
}

function snapshotPage(data:Snapshot):HistoryPage {
  const session = data.session.sessionId, device = data.session.deviceId;
  const sequence = data.snapshotSeq.replace(/^0+(?=\d)/,'');
  const result = messagePage(data.messages,data.tools ?? [],'');
  result.control = {session,device,run:data.session.run?.runId || '',status:data.session.run?.status || '',version:data.session.controlVersion,permissionPreset:data.session.permissionPreset,inputVersion:data.session.inputVersion,modelRef:data.session.inputModel?.modelRef,modelVersion:data.session.inputModel?.version,
    runErrorMessage:data.session.run?.error?.message,runLabel:statusLabel(data.session),syncStatus:data.session.syncStatus,
    modelSource:data.session.inputModel?.source,modelName:data.session.inputModel?.displayName,modelThinking:data.session.inputModel?.thinkingLevel};
  result.sequence = sequence;
  if (data.serverTime) { result.fact = data.session; result.serverTime = data.serverTime; }
  return result;
}

function messagePage(page:MessagePage,tools:ToolState[],before:string):HistoryPage {
  if (!Array.isArray(page?.items) || !Array.isArray(tools) || page.items.some(m => !m?.messageId ||
    (m.type === 'reference' ? !decimal(m.revision) : !m.role) ||
    (m.blocks != null && !Array.isArray(m.blocks)))) { throw new Error('会话消息格式无效'); }
  const next = page.beforeCursor ?? '';
  if (typeof next !== 'string') { throw new Error('会话消息游标无效'); }
  if (next && next === before) throw new HistoryBaselineRequired('会话消息游标无效');
  for (const message of page.items) {
    if (message.type === 'reference' && !message.role) message.role = 'unknown';
  }
  return {messages:page.items,tools,before:next};
}

function decimal(value:unknown):boolean { return typeof value === 'string' && /^\d+$/.test(value); }

interface DeletedMessage { messageId:string; revision:string }
interface ToolPage { items:ToolState[] }
interface MessageDetail { message:ConversationMessage|null; tools:ToolState[]; toolsNextCursor?:string; tombstone?:DeletedMessage }
export async function readMessageDetail(get:HistoryGet,session:string,reference:ConversationMessage):Promise<MessageDetail> {
  if (reference.type !== 'reference' || !decimal(reference.revision)) throw new Error('消息引用无效');
  const root = '/api/remote/v1/sessions/'+encodeURIComponent(session)+'/';
  const detail = JSON.parse(await get(root+'messages/'+encodeURIComponent(reference.messageId)+'?minRevision='+reference.revision)) as MessageDetail;
  const row = detail.message === null ? detail.tombstone : detail.message;
  if (row?.messageId !== reference.messageId || !decimal(row.revision) || compareRevision(row.revision!,reference.revision!) < 0 ||
      !Array.isArray(detail.tools) || detail.tools.some(t => !t?.toolCallId)) throw new Error('消息详情无效');
  const message = detail.message;
  if (message) {
    if (message.type === 'reference' || !message.role || !Array.isArray(message.blocks)) throw new Error('消息正文无效');
    if (detail.toolsNextCursor) {
      const loaded = new Set(detail.tools.map(t => t.toolCallId));
      const missing = new Set<string>();
      for (const block of message.blocks) {
        if (block.toolCallId && !loaded.has(block.toolCallId)) missing.add(block.toolCallId);
      }
      const ids = Array.from(missing);
      for (let offset=0; offset<ids.length; offset+=50) {
        const batch = ids.slice(offset,offset+50);
        const page = JSON.parse(await get(root+'tools?toolCallIds='+encodeURIComponent(batch.join(',')))) as ToolPage;
        if (!Array.isArray(page.items) || page.items.some(t => !t || !batch.includes(t.toolCallId))) throw new Error('工具详情无效');
        detail.tools.push(...page.items);
      }
    }
  }
  return detail;
}

// A smaller snapshot may replace a previously expanded message with a wire reference.
export function retainMessageDetails(page:HistoryPage,current:LocalConversation):MessagePage {
  const previous = new Map(current.messages.map(m => [m.messageId,m] as [string,ConversationMessage]));
  const needed = new Set<string>();
  const items = page.messages.map(message => {
    if (message.type !== 'reference') return message;
    const old = previous.get(message.messageId);
    if (!old || old.type === 'reference' || !decimal(old.revision) || !decimal(message.revision) ||
        compareRevision(old.revision!,message.revision!) < 0) return message;
    for (const block of old.blocks ?? []) { if (block.toolCallId) needed.add(block.toolCallId); }
    return old;
  });
  for (const fresh of page.tools) needed.delete(fresh.toolCallId);
  const tools = needed.size ? page.tools.concat((current.tools ?? []).filter(t => needed.has(t.toolCallId))) : page.tools;
  return {items,tools};
}

export class HistorySyncPending extends Error {
  retryMs:number;
  constructor(retryMs:number) {
    super('会话正在同步');
    this.retryMs = Math.max(1000,Math.min(10000,Number.isFinite(retryMs) ? retryMs : 2000));
  }
}
export class UnsupportedReadView extends Error {}
export class HistoryBaselineRequired extends Error {}

export class HistoryReadRoute {
  private enabled:boolean;
  constructor(enabled:boolean) { this.enabled = enabled; }
  async read(get:HistoryGet,session:string,device:string,before:string,previousRoute?:string):Promise<HistoryPage> {
    try { return await this.readPage(get,session,device,before,previousRoute); }
    catch (error) {
      if (!(error instanceof HistorySyncPending)) throw error as Error;
      return {messages:[],tools:[],before:'',partial:{version:'pending',retryMs:error.retryMs}};
    }
  }
  private async readPage(get:HistoryGet,session:string,device:string,before:string,previousRoute?:string):Promise<HistoryPage> {
    const route = this.enabled ? 'view' : 'legacy';
    if (before && previousRoute !== route) throw new HistoryBaselineRequired();
    if (this.enabled) {
      try {
        const path = '/api/remote/v2/sessions/'+encodeURIComponent(session)+'/read-view?messageLimit=50'+
          (before ? '&beforeCursor='+encodeURIComponent(before) : '');
        const v = JSON.parse(await get(path)) as SessionReadView;
        if (!this.enabled) throw new HistoryBaselineRequired();
        if (v.viewVersion !== '1' || v.identity?.sessionId !== session || v.identity.deviceId !== device ||
            v.session && (v.session.sessionId !== session || v.session.deviceId !== device)) throw new Error('会话快照身份不匹配');
        const version = readViewVersion(v);
        const ready = !!v.session && v.sessionState === 'complete' && v.control.state === 'ready' &&
          v.decisions.state === 'complete' && v.displayState === 'complete';
        const page = ready && !before ? snapshotPage({session:v.session!,snapshotSeq:v.readSeq,messages:v.messages,
          tools:v.tools.items,serverTime:v.serverTime}) : messagePage(v.messages,v.tools.items,before);
        page.route = route;
        page.viewVersion = version;
        if (!ready && !before && v.sessionState === 'complete') {
          page.verifiedDisplay = partialReadProof(v.session,v.readSeq,page.messages);
        }
        if (!ready) page.partial = {version:JSON.stringify([version,v.sessionState,v.control.state,v.decisions.state,v.displayState]),
          retryMs:Math.max(1000,Math.min(10000,v.control.retryAfterMs || 2000))};
        return page;
      } catch (error) {
        if (!(error instanceof UnsupportedReadView)) throw error as Error;
        this.enabled = false;
        if (before) throw new HistoryBaselineRequired();
      }
    }
    const page = await readSessionMessages(get,session,device,before);
    page.route = 'legacy';
    return page;
  }
}

export function provisionalMessages(existing:ConversationMessage[],incoming:ConversationMessage[]):ConversationMessage[] {
  const messages = new Map<string,ConversationMessage>();
  for (const item of existing) messages.set(item.messageId,item);
  for (const item of incoming) {
    const old = messages.get(item.messageId);
    const revision = compareRevision(item.revision || '0',old?.revision || '0');
    if (!old || revision > 0 || revision === 0 && (old.type === 'reference' || item.type !== 'reference')) messages.set(item.messageId,item);
  }
  return Array.from(messages.values()).sort((a,b) => compareRevision(a.displayOrdinal || a.ordinal || '0',b.displayOrdinal || b.ordinal || '0') ||
    compareRevision(a.ordinal || '0',b.ordinal || '0') || Number(a.type === 'reference' || a.role !== 'user')-Number(b.type === 'reference' || b.role !== 'user') ||
    a.messageId.localeCompare(b.messageId));
}

// A page can begin in the middle of a long tool sequence. The user message
// or a different run bounds the turn used for duration and activity totals.
export function needsActivityHistory(messages:ConversationMessage[]):boolean {
  let runId = '';
  let activity = false;
  for (const message of messages) {
    if (message.role === 'user' || message.type === 'reference' || message.contentState === 'reference') return false;
    if (message.runId) {
      if (runId && runId !== message.runId) return false;
      runId = message.runId;
    }
    if (message.blocks?.some(block => ['thinking','tool_input','tool_output'].includes(block.type))) activity = true;
  }
  return activity;
}

export function prependHistory(older:ConversationMessage[], current:ConversationMessage[]): ConversationMessage[] {
  const known = new Set(current.map(m => m.messageId));
  return older.filter(m => {
    if (known.has(m.messageId)) { return false; }
    known.add(m.messageId); return true;
  }).concat(current);
}

// Without a realtime subscription even a terminal run may still have unpublished messages.
export function detailRefreshInterval(status:string,awaitingCreation:boolean,awaitingSync:boolean = true,streaming:boolean = false):number {
  if (awaitingCreation) return 3000;
  if (['cancelling','reconciling'].includes(status)) return 15000;
  return awaitingSync || streaming || ['starting','queued','running'].includes(status) ? 6000 : 0;
}
// The catalog can learn of completion while the cached page still holds a partial reply.
export function isUnfinishedCache(session:LocalConversation,page:HistoryPage):boolean {
  return !!session.runId && session.runId === page.control?.run &&
    terminalRunStatuses.includes(session.runStatus || '') && !terminalRunStatuses.includes(page.control.status);
}

export function isNewerHistory(cached:HistoryPage,page:HistoryPage):boolean {
  return !!cached.sequence && compareRevision(cached.sequence,page.sequence || '0') > 0;
}

export function detailHasStreaming(session:LocalConversation):boolean {
  const ordinal = (row:ConversationMessage):string => row.displayOrdinal || row.ordinal || '';
  let latestUser:ConversationMessage|undefined;
  for (const row of session.messages) {
    if (row.role === 'user' && row.contentState !== 'reference' &&
        (!latestUser || compareRevision(ordinal(row),ordinal(latestUser)) > 0)) latestUser = row;
  }
  return session.messages.some(row => {
    if (row.role === 'user' || row.contentState === 'reference' || row.status !== 'streaming') return false;
    // The next reply may arrive before the run summary. Only retire the matching run.
    if (row.runId && row.runId === session.runId && terminalRunStatuses.includes(session.runStatus || '')) return false;
    return !latestUser || !!row.runId && row.runId === latestUser.runId || !ordinal(row) || !ordinal(latestUser) ||
      compareRevision(ordinal(row),ordinal(latestUser)) >= 0;
  });
}

// Current snapshots replace their full window; earlier pages keep their original cursor.
export function mergeLiveHistory(page:HistoryPage,current:LocalConversation,before:string):HistoryPage {
  const first = page.messages[0]?.messageId;
  const overlap = first ? current.messages.findIndex(m => m.messageId === first) : -1;
  if (!page.before || overlap <= 0) { return page; }
  const older = current.messages.slice(0,overlap);
  const olderCalls = new Set<string>();
  older.forEach(m => m.blocks?.forEach(b => { if (b.toolCallId) { olderCalls.add(b.toolCallId); } }));
  const tools = (current.tools ?? []).filter(t => olderCalls.has(t.toolCallId) &&
    !page.tools.some(fresh => fresh.toolCallId === t.toolCallId)).concat(page.tools);
  return {messages:prependHistory(older,page.messages),tools,before,sequence:page.sequence,control:page.control,
    fact:page.fact,serverTime:page.serverTime};
}
