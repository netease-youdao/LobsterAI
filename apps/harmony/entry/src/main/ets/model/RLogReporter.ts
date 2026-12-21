import type { RLogEvent, RLogInstallation } from './RLogEvent';
import { rlogUrl, validRLogChannel, validRLogEvent, validRLogUuid } from './RLogEvent.ts';

export interface RLogResponse { status:number; retryAfterMillis?:number }
export interface RLogTransport {
  send(url:string,permitted:()=>boolean):Promise<RLogResponse>;
  cancel():void;
}
interface Pending {
  event:RLogEvent;
  url?:string;
  attempts:number;
  due:number;
}

function backoff(attempt:number):number {
  return (attempt === 1 ? 2000 : 10000) + Math.floor(Math.random()*501);
}

// Only the head may be in flight or awaiting retry. No storage or transport I/O in track.
export class RLogReporter {
  private readonly queue:Pending[] = [];
  private readonly transport:RLogTransport;
  private readonly installation:()=>Promise<RLogInstallation>;
  private readonly channel:string;
  private readonly diagnostic:(reason:string)=>void;
  private readonly clock:()=>number;
  private readonly retryDelay:(attempt:number)=>number;
  private readonly lastDiagnostic = new Map<string,number>();
  private identity?:RLogInstallation;
  private enabled = false;
  private foreground = false;
  private revision = 0;
  private wake?:number;
  private wakeGeneration = 0;
  private inFlight?:Pending;
  private closed = false;

  constructor(transport:RLogTransport,installation:()=>Promise<RLogInstallation>,channel:string,
    diagnostic:(reason:string)=>void = () => {},clock:()=>number = Date.now,retryDelay:(attempt:number)=>number = backoff) {
    this.transport = transport;
    this.installation = installation;
    this.channel = channel;
    this.diagnostic = diagnostic;
    this.clock = clock;
    this.retryDelay = retryDelay;
  }

  configure(allowed:boolean,foreground:boolean,revision:number):void {
    if (this.closed) return;
    const invalidate = this.revision !== revision || !allowed;
    this.enabled = allowed;
    this.foreground = foreground;
    this.revision = revision;
    this.wakeGeneration++;
    if (this.wake !== undefined) clearTimeout(this.wake);
    this.wake = undefined;
    if (invalidate) {
      this.queue.length = 0;
      // A late failure must stay invalid even if the caller re-enables the same revision.
      this.inFlight = undefined;
    }
    if (invalidate || !foreground) {
      try { this.transport.cancel(); } catch { /* Best effort only. */ }
    }
    this.schedule();
  }

  pendingCount():number { return this.queue.length + (this.running ? 1 : 0); }
  private running = false;

  track(event:RLogEvent):void {
    if (this.closed || !this.enabled || event.revision !== this.revision || !validRLogEvent(event)) return;
    if (this.pendingCount() >= 500) { this.queue.shift(); this.log('overflow'); }
    const snapshot:RLogEvent = {action:event.action,fields:Object.assign({},event.fields),
      context:Object.assign({},event.context),revision:event.revision,id:event.id,createdAt:event.createdAt};
    this.queue.push({event:snapshot,attempts:0,due:0});
    this.schedule();
  }

  private schedule():void {
    if (this.closed || !this.enabled || !this.foreground || this.running || this.wake !== undefined || !this.queue.length) return;
    const generation = ++this.wakeGeneration;
    this.wake = setTimeout(() => {
      if (generation !== this.wakeGeneration) return;
      this.wake = undefined;
      this.drain();
    },Math.max(0,this.queue[0].due-this.clock()));
  }

  private fresh(item:Pending):boolean {
    const age = this.clock()-item.event.createdAt;
    return age >= 0 && age <= 86400000;
  }

  private async drain():Promise<void> {
    const item = this.queue.shift();
    if (!item) return;
    if (!this.fresh(item)) { this.log('expired'); this.schedule(); return; }
    this.running = true;
    this.inFlight = item;
    const permitted = ():boolean => this.inFlight === item && this.foreground && this.fresh(item);
    let response:RLogResponse|undefined;
    try {
      if (!this.identity) {
        try {
          const stored = await this.installation();
          if (!validRLogUuid(stored.uuid) || !validRLogChannel(stored.firstChannel)) throw new Error('invalid installation');
          this.identity = {uuid:stored.uuid,firstChannel:stored.firstChannel};
        } catch {
          this.close();
          this.log('storage_unavailable');
          return;
        }
      }
      if (this.inFlight !== item) return;
      if (!item.url) item.url = rlogUrl(item.event,this.identity,this.channel);
      if (item.url && permitted()) {
        item.attempts++;
        response = await this.transport.send(item.url,permitted);
      }
    } catch { /* Transport exceptions use the same retry budget as transient HTTP errors. */ }
    finally {
      const current = this.inFlight === item;
      this.inFlight = undefined;
      this.running = false;
      if (current && item.url) this.finish(item,response);
      this.schedule();
    }
  }

  private finish(item:Pending,response:RLogResponse|undefined):void {
    const status = response?.status;
    if (status !== undefined && status >= 200 && status < 300) return;
    const retryable = status === undefined || status === 408 || status === 429 || (status >= 500 && status <= 599);
    if (!retryable || item.attempts >= 3 || !this.fresh(item)) { this.log('dropped'); return; }
    const serverDelay = Math.min(300000,Math.max(0,response?.retryAfterMillis || 0));
    item.due = this.clock() + Math.max(item.attempts ? this.retryDelay(item.attempts) : 0,serverDelay);
    this.queue.unshift(item);
    if (item.attempts) this.log('retry');
  }

  private log(reason:string):void {
    const now = this.clock();
    const previous = this.lastDiagnostic.get(reason);
    if (previous !== undefined && now-previous < 60000) return;
    this.lastDiagnostic.set(reason,now);
    try { this.diagnostic(reason); } catch { /* Best effort only. */ }
  }

  close():void {
    if (this.closed) return;
    this.configure(false,false,this.revision);
    this.closed = true;
  }
}
