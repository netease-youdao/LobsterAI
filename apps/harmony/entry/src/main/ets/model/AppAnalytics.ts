// All business callers use this facade. Only the internal application can
// provide a reporter, installation identifier and consent-aware session host.
import type { RLogEvent } from './RLogEvent';

export interface AnalyticsSink {
  track(event:RLogEvent):void;
  configure(allowed:boolean,foreground:boolean,revision:number):void;
  close():void;
}
export interface AnalyticsSession {
  allowed():boolean;
  id():string;
  elapsed():number;
  fields():Record<string,string>;
  select(owner:string):void;
  refresh():void;
  invalidate():void;
  pause():void;
}
interface Snapshot {
  revision:number;
  context:Record<string,string>;
}

function failureReason(error?:Error):string {
  if (!error) return 'failed';
  if (error.name === 'AbortError' || error.name === 'CancellationError') return 'cancelled';
  if (error.name === 'TimeoutError') return 'timeout';
  if (error.name === 'NetworkError') return 'network';
  return 'failed';
}

export class AnalyticsOperation {
  private ended = false;
  private readonly client?:AppAnalytics;
  private readonly snapshot?:Snapshot;
  private readonly action:string;
  private readonly fields:Record<string,string>;
  private readonly id:string;
  private readonly started:number;
  constructor(client?:AppAnalytics,snapshot?:Snapshot,action:string = '',fields:Record<string,string> = {},
    id:string = '',started:number = 0) {
    this.client = client;
    this.snapshot = snapshot;
    this.action = action;
    this.fields = fields;
    this.id = id;
    this.started = started;
  }
  record(stage:string,outcome:string,extra:Record<string,string> = {}):void {
    this.emit(stage,outcome,extra,this.snapshot);
  }
  private emit(stage:string,outcome:string,extra:Record<string,string>,snapshot?:Snapshot):void {
    if (this.ended || !this.client || !snapshot || snapshot.revision !== this.snapshot?.revision) return;
    if (stage === 'end') this.ended = true;
    const payload:Record<string,string> = {};
    Object.assign(payload,this.fields,extra);
    payload.operation_id = this.id;
    payload.stage = stage;
    payload.outcome = outcome;
    payload.duration_ms = String(Math.max(0,Math.floor(this.client.elapsed()-this.started)));
    this.client.deliver(this.action,payload,snapshot);
  }
  finish(outcome:string,reason?:string,extra:Record<string,string> = {}):void {
    if (reason) {
      const fields:Record<string,string> = {};
      Object.assign(fields,extra);
      fields.reason_code = reason;
      this.record('end',outcome,fields);
    } else this.record('end',outcome,extra);
  }
  success(extra:Record<string,string> = {}):void { this.record('end','success',extra); }
  loginSucceeded():void { this.emit('end','success',{},this.client?.snapshot()); }
  failure(error?:Error):void {
    const reason = failureReason(error);
    this.finish(reason === 'cancelled' ? 'cancelled' : 'failed',reason);
  }
  command(status?:string,id?:string):void {
    const value = status || '';
    const rejected = ['rejected','expired','failed'].includes(value);
    const accepted = ['queued','pending','accepted','applied','running','completed'].includes(value);
    const details:Record<string,string> = {command_status:rejected || accepted ? value : 'unknown'};
    if (id) details.command_id = id;
    this.finish(rejected ? 'rejected' : accepted ? 'accepted' : 'unknown',undefined,details);
  }
}

export class AppAnalytics {
  private session?:AnalyticsSession;
  private sink?:AnalyticsSink;
  private revision = 0;
  private enabled = false;
  private foreground = false;
  private restored = false;
  private emitted = false;
  private started = 0;
  private lastPage = '';
  install(session:AnalyticsSession,sink:AnalyticsSink):void {
    this.close();
    this.session = session;
    this.sink = sink;
    this.permissionChanged(true);
  }
  private allowed():boolean {
    try { return this.session?.allowed() === true; } catch { return false; }
  }
  permissionChanged(value:boolean):void {
    const enabled = value && this.allowed();
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    this.revision++;
    this.lastPage = '';
    try {
      this.sink?.configure(enabled,this.foreground,this.revision);
      this.session?.invalidate();
      if (enabled) {
        if (this.foreground) this.started = this.elapsed();
        this.startup();
        this.refresh();
      }
    } catch { /* Collection cannot affect the privacy screen. */ }
  }
  private startup():void {
    if (this.restored && this.enabled && !this.emitted) {
      this.emitted = true;
      this.record('app_started');
    }
  }
  restoreUser(owner:string):void {
    if (!this.restored) this.selectUser(owner);
  }
  selectUser(owner:string):void {
    if (!this.session) return;
    try {
      this.session.select(owner);
      this.restored = true;
      this.startup();
      this.refresh();
    } catch { /* Do not affect login or logout. */ }
  }
  refresh():void {
    if (!this.enabled || !this.foreground || !this.allowed()) return;
    try { this.session?.refresh(); } catch { /* Analytics must not interrupt the app. */ }
  }
  active(value:boolean):void {
    if (!this.session || this.foreground === value) return;
    try {
      if (this.enabled && !this.allowed()) this.permissionChanged(false);
      if (!value && this.enabled) this.record('lifecycle',{operation:'background',duration_ms:String(Math.max(0,Math.floor(this.elapsed()-this.started)))});
      this.foreground = value;
      this.sink?.configure(this.enabled,value,this.revision);
      if (!value) this.session.pause();
      if (value) {
        this.started = this.elapsed();
        if (this.emitted) this.record('lifecycle',{operation:'foreground'});
        this.refresh();
      }
    } catch { /* Analytics must not interrupt the app. */ }
  }
  elapsed():number {
    try { return this.session?.elapsed() ?? 0; } catch { return 0; }
  }
  snapshot():Snapshot|undefined {
    if (!this.enabled || !this.session) return undefined;
    if (!this.allowed()) { this.permissionChanged(false); return undefined; }
    try { return {revision:this.revision,context:this.session.fields()}; } catch { return undefined; }
  }
  deliver(action:string,fields:Record<string,string>,snapshot:Snapshot):void {
    if (!this.enabled || !this.session || snapshot.revision !== this.revision) return;
    if (!this.allowed()) { this.permissionChanged(false); return; }
    try {
      this.sink?.track({action,fields,context:snapshot.context,revision:this.revision,
        id:this.session.id(),createdAt:Date.now()});
    } catch { /* Analytics must never interrupt a business action. */ }
  }
  record(action:string,fields:Record<string,string> = {}):void {
    const snapshot = this.snapshot();
    if (snapshot) this.deliver(action,fields,snapshot);
  }
  begin(action:string,fields:Record<string,string> = {}):AnalyticsOperation {
    try {
      const snapshot = this.snapshot();
      if (snapshot && this.session) {
        const operation = new AnalyticsOperation(this,snapshot,action,Object.assign({},fields),this.session.id(),this.elapsed());
        operation.record('start','started');
        return operation;
      }
    } catch { /* Analytics must not interrupt the app. */ }
    return new AnalyticsOperation();
  }
  setting(key:string,oldValue:string,newValue:string):void {
    if (oldValue !== newValue) this.record('setting_changed',{setting_key:key,old_value:oldValue,new_value:newValue});
  }
  page(page:string,entry?:string):void {
    if (!this.enabled || page === this.lastPage) return;
    const from = entry || this.lastPage || 'launch';
    this.lastPage = page;
    this.record('navigation',{page,entry:from});
  }
  close():void {
    const sink = this.sink;
    const session = this.session;
    this.sink = undefined;
    this.session = undefined;
    this.enabled = this.foreground = this.restored = this.emitted = false;
    this.revision++;
    this.lastPage = '';
    try { sink?.close(); } catch { /* Analytics must not interrupt the app. */ }
    try { session?.invalidate(); } catch { /* Analytics must not interrupt the app. */ }
  }
}
export const analytics = new AppAnalytics();
