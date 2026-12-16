import { systemDateTime } from '@kit.BasicServicesKit';
import { desktopConnection,settingsRequest } from './AgentSettingsRequest';
import { InputConnection } from './RemoteInputFile';

interface Command { id:string; session:string; run:string; rejected:boolean }
interface Result { effect?:string; revision?:string }
interface Change {
  commandId:string; sessionId:string; runId?:string; source:string; type:string;
  operationId:string; section:string; status:string; statusVersion:string; updatedAt:string; result?:Result;
}
interface Page { items:Change[]; nextCursor?:string }
interface Receipt {
  id:string; command:string; section:string; status:string; version:string; updated:number; fraction:string; revision:string;
}
type Listener = (device:string,agent:string,values:Map<string,string>)=>void;
function now():number { return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP); }
function valid(value?:string):boolean { return typeof value === 'string' && !!value.trim(); }
function atLeast(a:string,b:string):boolean {
  const left = a.replace(/^0+/,'');
  const right = b.replace(/^0+/,'');
  return left.length === right.length ? left >= right : left.length > right.length;
}
function parseReceipt(item:Change,command:Command):Receipt {
  // Keep sub-millisecond ordering for different operations applied in one turn.
  const timestamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/.exec(item.updatedAt);
  if (!timestamp) throw new Error('INVALID_SETTINGS_TIME');
  const updated = Date.parse(timestamp[1]+timestamp[3]);
  const fraction = (timestamp[2] || '').padEnd(9,'0');
  if (item.commandId !== command.id || item.sessionId !== command.session || (command.run && item.runId !== command.run) ||
      item.source !== 'conversation' || item.type !== 'conversation_update' ||
      !valid(item.operationId) || !['identity','memory','userProfile'].includes(item.section) ||
      typeof item.statusVersion !== 'string' || !/^\d+$/.test(item.statusVersion) || !valid(item.status) ||
      !Number.isFinite(updated)) throw new Error('INVALID_SETTINGS_RECEIPT');
  let revision = '';
  if (item.status === 'applied') {
    if (item.result?.effect !== 'future_safe_boundary' || !valid(item.result?.revision)) throw new Error('INVALID_SETTINGS_EFFECT');
    revision = item.result!.revision!;
  }
  return {id:item.operationId,command:command.id,section:item.section,status:item.status,version:item.statusVersion,updated,fraction,revision};
}

// Track only commands submitted after the relevant settings were opened.
// Neither message text nor settings content is retained by this tracker.
export class AgentSettingsConversation {
  private connection?:InputConnection;
  private device = '';
  private agent = '';
  private session = '';
  private foreground = true;
  private generation = 0;
  private timer = -1;
  private commands = new Map<string,Command>();
  private receipts = new Map<string,Receipt>();
  private ended = new Set<string>();
  private revisions = new Map<string,string>();
  private listeners = new Set<Listener>();

  subscribe(listener:Listener):void {
    this.listeners.add(listener);
    if (this.current() && this.revisions.size) listener(this.device,this.agent,this.revisions);
  }
  unsubscribe(listener:Listener):void { this.listeners.delete(listener); }
  private current():boolean {
    return !!this.connection && this.connection === desktopConnection();
  }
  private cancel():void { this.generation++; clearTimeout(this.timer); this.timer = -1; }
  clear():void {
    this.cancel();
    this.connection = undefined;
    this.agent = ''; this.device = ''; this.session = '';
    this.commands.clear(); this.receipts.clear(); this.ended.clear(); this.revisions = new Map();
  }
  begin(device:string,agent:string,session?:string):void {
    if (this.current() && device === this.device && agent === this.agent && (!session || session === this.session)) return;
    this.clear();
    this.connection = desktopConnection();
    this.device = device; this.agent = agent; this.session = session || '';
  }
  navigate(device:string,agent:string,session?:string):void {
    if (this.connection && (!this.current() || this.device !== device || this.agent !== agent ||
        (this.session && this.session !== (session || '')))) this.clear();
  }
  setForeground(value:boolean):void {
    this.foreground = value;
    if (value) this.refresh(); else this.cancel();
  }
  submitted(device:string,agent:string,session:string,id:string):void {
    this.navigate(device,agent,session);
    if (!this.current() || !valid(id) || this.commands.has(id)) return;
    this.session = session;
    this.commands.set(id,{id,session,run:'',rejected:false});
    this.refresh();
  }
  observe(id:string,session?:string,run?:string,status?:string,executionAgent?:string):void {
    const previous = this.commands.get(id);
    if (!previous || !this.current() || (executionAgent !== undefined && executionAgent !== this.agent) || (this.session && session && this.session !== session)) return;
    const next:Command = {id,session:session || previous.session,run:run || previous.run,
      rejected:status === 'rejected' || status === 'expired'};
    if (previous.session === next.session && previous.run === next.run && previous.rejected === next.rejected) return;
    this.session = next.session;
    this.commands.set(id,next);
    this.refresh();
  }
  observeRun(device:string,session:string,run?:string,status?:string,agentId?:string):void {
    if (!this.current() || this.device !== device || this.agent !== (agentId || 'main') || this.session !== session || !run || this.ended.has(run) ||
        !['succeeded','failed','cancelled','interrupted'].includes(status || '')) return;
    this.ended.add(run); this.refresh();
  }
  refresh():void {
    this.cancel();
    if (!this.current() || !this.foreground || !this.commands.size) return;
    const generation = this.generation, deadline = now()+60000;
    this.timer = setTimeout(() => this.poll(generation,deadline),0);
  }
  private async poll(generation:number,deadline:number):Promise<void> {
    const current = ():boolean => generation === this.generation && now()<deadline && this.current();
    if (!current() || !this.connection) return;
    const base = '/api/remote/v1/devices/'+encodeURIComponent(this.device)+'/agents/'+encodeURIComponent(this.agent)+'/conversation-changes';
    const commands = Array.from(this.commands.values());
    const pending = new Map(this.receipts);
    try {
      for (const command of commands) {
        if (command.rejected || !command.session) continue;
        const cursors = new Set<string>();
        let cursor = '';
        do {
          const until = Math.min(deadline,now()+30000);
          const request = settingsRequest(this.connection,() => current() && now()<until);
          const path = base+'?commandId='+encodeURIComponent(command.id)+'&limit=20'+(cursor ? '&cursor='+encodeURIComponent(cursor) : '');
          const raw = await request(path);
          if (!current() || now()>=until) return;
          const page = JSON.parse(raw) as Page;
          if (!Array.isArray(page.items)) return;
          const seen = new Set<string>();
          for (const item of page.items) {
            const receipt = parseReceipt(item,command);
            const old = pending.get(receipt.id);
            if (seen.has(receipt.id) || (old && old.command !== command.id)) return;
            seen.add(receipt.id);
            if (!old || atLeast(receipt.version,old.version)) pending.set(receipt.id,receipt);
          }
          if (page.nextCursor == null) break;
          cursor = page.nextCursor;
          if (!valid(cursor) || cursor.length>4096 || cursors.size>=9 || cursors.has(cursor)) return;
          cursors.add(cursor);
        } while (cursor);
      }
      if (!current()) return;
      this.receipts = pending;
      this.publish();
      const complete = commands.every(c => c.rejected || this.ended.has(c.run)) &&
        Array.from(pending.values()).every(r => ['applied','rejected','expired','conflict','failed'].includes(r.status));
      if (!complete && current() && now()+3000<deadline) this.timer = setTimeout(() => this.poll(generation,deadline),3000);
    } catch (_) { /* A later foreground, command or settings read can retry. */ }
  }
  private publish():void {
    const latest = new Map<string,Receipt>();
    this.receipts.forEach(row => {
      const previous = latest.get(row.section);
      if (row.revision && (!previous || row.updated > previous.updated ||
          row.updated === previous.updated && row.fraction > previous.fraction)) latest.set(row.section,row);
    });
    const values = new Map<string,string>();
    latest.forEach(row => values.set(row.section,row.revision));
    if (values.size === this.revisions.size && Array.from(values.keys()).every(key => values.get(key) === this.revisions.get(key))) return;
    this.revisions = values;
    this.listeners.forEach(listener => listener(this.device,this.agent,values));
  }
}

export const settingsConversation = new AgentSettingsConversation();
