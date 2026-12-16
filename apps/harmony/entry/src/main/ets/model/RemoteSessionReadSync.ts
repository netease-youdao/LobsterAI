import type { SettingsRequest } from './AgentSettings';
import { SettingsRejected } from './AgentSettings.ts';
import type { ReadReceiptData } from './RemoteRealtime';
import { readReceipt as parseReceipt, validReadId } from './RemoteRealtime.ts';
import type { ReadEntry, RemoteReadReceipt } from './SessionUnread';
import { readReceipt, sameReadReceipt } from './SessionUnread.ts';

interface ReadResult { accepted?:boolean; retryable?:boolean; items?:ReadReceiptData[] }

function terminal(error:unknown):boolean {
  return error instanceof SettingsRejected &&
    (error.httpStatus === 403 || error.httpStatus === 410 || error.code === 47002);
}

function key(r:RemoteReadReceipt):string { return JSON.stringify([r.deviceId,r.sessionId,r.runId]); }

// One registration owns the timers and network callbacks. Only the cache owns pending reads.
export class RemoteSessionReadSync {
  private post:SettingsRequest;
  private entries:()=>Map<string,ReadEntry>;
  private entry:(id:string)=>ReadEntry|undefined;
  private apply:(receipts:RemoteReadReceipt[])=>void;
  private delays:number[];
  private stopped = false;
  private generation = 0;
  private uploads = new Set<string>();
  private tail:Promise<void> = Promise.resolve();
  private deferred = new Map<string,number>();
  private checks = new Map<string,RemoteReadReceipt>();
  private checkAll = false;
  private checking = false;
  private wake?:()=>void;

  constructor(post:SettingsRequest,entries:()=>Map<string,ReadEntry>,entry:(id:string)=>ReadEntry|undefined,
    apply:(receipts:RemoteReadReceipt[])=>void,delays:number[] = [2000,8000,30000]) {
    this.post = post; this.entries = entries; this.entry = entry; this.apply = apply; this.delays = delays;
  }

  private clearRetries():void {
    this.deferred.forEach(timer => clearTimeout(timer));
    this.deferred.clear();
  }

  cancel():void {
    this.stopped = true;
    this.clearRetries();
    this.checks.clear();
    this.wake?.();
  }

  flush():void {
    if (this.stopped) return;
    this.generation++;
    this.clearRetries();
    this.entries().forEach(entry => {
      const receipt = entry.pendingRead ? readReceipt(entry) : undefined;
      if (receipt) this.upload(receipt);
    });
  }

  private pending(receipt:RemoteReadReceipt):boolean {
    if (this.stopped) return false;
    const entry = this.entry(receipt.sessionId);
    return !!entry?.pendingRead && sameReadReceipt(readReceipt(entry),receipt);
  }

  upload(receipt:RemoteReadReceipt,attempt:number = 0):void {
    const id = key(receipt);
    if (this.stopped || this.uploads.has(id) || this.deferred.has(id)) return;
    this.uploads.add(id);
    const started = this.generation;
    this.tail = this.tail.then(async ():Promise<void> => {
      try {
        if (!this.pending(receipt)) return;
        let done = false;
        try {
          const raw = await this.post('/api/remote/v1/sessions/'+encodeURIComponent(receipt.sessionId)+'/read',
            JSON.stringify({runId:receipt.runId}));
          const result = JSON.parse(raw) as ReadResult;
          done = result.accepted === true || (result.accepted === false && result.retryable === false);
        } catch (error) { done = terminal(error); }
        if (!this.pending(receipt)) return;
        const retry = this.generation === started ? attempt : 0;
        if (done) this.apply([receipt]);
        else if (retry < this.delays.length) {
          // Waiting must never hold up a different session's read.
          this.deferred.set(id,setTimeout(() => {
            this.deferred.delete(id);
            this.upload(receipt,retry+1);
          },this.delays[retry]));
        }
      } finally { this.uploads.delete(id); }
    }).catch(() => { /* A cache failure leaves the durable read queued for the next flush. */ });
  }

  reconcile(receipts?:RemoteReadReceipt[]):void {
    if (this.stopped) return;
    if (!receipts) this.checkAll = true;
    else receipts.forEach(r => this.checks.set(key(r),r));
    if (this.checking) return;
    this.checking = true;
    this.drain().catch(() => { /* Keep local badges if storage is unavailable. */ });
  }

  private async drain():Promise<void> {
    try {
      while (!this.stopped && (this.checkAll || this.checks.size)) {
        const groups = new Map<string,RemoteReadReceipt[]>();
        const add = (r:RemoteReadReceipt):void => {
          if (!validReadId(r.deviceId) || !validReadId(r.sessionId)) return;
          const group = groups.get(r.deviceId) ?? [];
          group.push(r); groups.set(r.deviceId,group);
        };
        if (this.checkAll) {
          this.entries().forEach(entry => {
            const r = entry.unread ? readReceipt(entry) : undefined;
            if (r) add(r);
          });
        } else this.checks.forEach(add);
        this.checkAll = false;
        this.checks.clear();
        for (const group of groups.values()) {
          for (let i=0;i<group.length;i+=100) {
            if (this.stopped) return;
            const batch = group.slice(i,i+100);
            let matches = await this.query(batch);
            if (!this.stopped && !matches) {
              await new Promise<void>(resolve => {
                const timer = setTimeout(() => resolve(),this.delays[0] ?? 0);
                this.wake = () => { clearTimeout(timer); resolve(); };
              });
              this.wake = undefined;
              if (this.stopped) return;
              matches = await this.query(batch);
            }
            if (!this.stopped && matches?.length) this.apply(matches);
          }
        }
      }
    } finally { this.checking = false; }
  }

  private async query(batch:RemoteReadReceipt[]):Promise<RemoteReadReceipt[]|undefined> {
    const deviceId = batch[0].deviceId;
    const wanted = batch.filter(r => {
      const entry = this.entry(r.sessionId);
      return !!entry?.unread && sameReadReceipt(readReceipt(entry),r);
    });
    if (!wanted.length) return [];
    try {
      const raw = await this.post('/api/remote/v1/session-reads/query',
        JSON.stringify({deviceId,sessionIds:wanted.map(r => r.sessionId)}));
      const result = JSON.parse(raw) as ReadResult;
      if (!Array.isArray(result.items)) return undefined;
      const requested = new Set(wanted.map(key));
      const found:RemoteReadReceipt[] = [];
      for (const item of result.items) {
        if (!item || (item.deviceId !== undefined && item.deviceId !== deviceId)) continue;
        const r = parseReceipt(item,deviceId);
        if (r && requested.delete(key(r))) found.push(r);
      }
      return found;
    } catch (error) { return terminal(error) ? [] : undefined; }
  }
}
