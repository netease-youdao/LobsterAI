import * as nativeSocket from 'libdesktop_websocket.so';
import { util,url } from '@kit.ArkTS';
import { CloudAccess,CloudEvent,CloudRead } from './CloudTasks';

interface Ticket { wsUrl:string; protocolVersion:number; expiresAt:string }
interface Target { taskId:string; afterSeq:string; messageProjectionVersion?:number }
interface Frame extends CloudEvent { type:string; protocolVersion?:number; requestId?:string; tasks?:Target[]; heartbeatSeconds?:number }
function socketAddress(raw:string,origin:string):string {
  const t = JSON.parse(raw) as Ticket;
  // Validate the raw path too. The URL parser normalizes ../ and backslashes
  // whereas the native transport receives the original single-use URL.
  if (typeof t.wsUrl !== 'string' || t.wsUrl.length > 8192 || /[\x00-\x20\x7f\\#]/.test(t.wsUrl) ||
    !/^wss:\/\/[a-zA-Z0-9.\-:\[\]]+\/api\/cloud\/v1\/ws\?/.test(t.wsUrl)) throw new Error('云端连接票据无效');
  const u = new url.URL(t.wsUrl), base = new url.URL(origin);
  const params = u.search.slice(1).split('&');
  if (t.protocolVersion !== 1 || !(Date.parse(t.expiresAt)>Date.now()) || base.protocol !== 'https:' || u.protocol !== 'wss:' ||
    u.hostname !== base.hostname || (u.port || '443') !== (base.port || '443') || u.username || u.password || u.hash ||
    u.pathname !== '/api/cloud/v1/ws' || params.length !== 2 || !params.includes('protocolVersion=1') ||
    !params.some(p => /^ticket=[A-Za-z0-9_-]+$/.test(p))) throw new Error('云端连接票据无效');
  return t.wsUrl;
}

export class CloudTaskStream {
  private handle:number = 0;
  private timer:number = -1;
  private closed:boolean = false;
  private started:boolean = false;
  close():void {
    this.closed = true; clearTimeout(this.timer);
    if (this.handle) nativeSocket.close(this.handle);
    this.handle = 0;
  }
  start(read:CloudRead,access:CloudAccess,origin:string,id:string,after:string,current:()=>boolean,
    event:(e:CloudEvent)=>void,ready:()=>void,end:(refresh:boolean)=>void):Promise<void> {
    const target:Target = {taskId:id,afterSeq:after};
    if (access.projection) target.messageProjectionVersion = 2;
    return this.open(read,access,origin,current,event,ready,end,target);
  }
  startActivity(read:CloudRead,access:CloudAccess,origin:string,current:()=>boolean,
    invalidate:()=>void,ready:()=>void,end:()=>void):Promise<void> {
    return this.open(read,access,origin,current,invalidate,ready,end);
  }
  private async open(read:CloudRead,access:CloudAccess,origin:string,current:()=>boolean,
    event:(e:CloudEvent)=>void,ready:()=>void,end:(refresh:boolean)=>void,target?:Target):Promise<void> {
    if (this.started || this.closed || !current()) return;
    this.started = true;
    const finish = (refresh:boolean):void => {
      if (this.closed) return;
      this.close(); if (current()) end(refresh);
    };
    try {
      const ticket = await read('connection-tickets',access.environment,JSON.stringify({protocolVersion:1,clientConnectionId:util.generateRandomUUID()}));
      if (this.closed || !current()) return;
      const address = socketAddress(ticket,origin);
      let stage = 0, heartbeat = 25000, missed = 0;
      const request = util.generateRandomUUID();
      const send = (raw:string):void => { if (!nativeSocket.send(this.handle,raw)) finish(false); };
      const timeout = ():void => {
        if (this.closed || !current()) { this.close(); return; }
        if (stage !== 2 || ++missed > 2) { finish(false); return; }
        send(JSON.stringify({type:'ping',requestId:util.generateRandomUUID()}));
        if (!this.closed) this.timer = setTimeout(timeout,heartbeat);
      };
      const arm = ():void => { clearTimeout(this.timer); this.timer = setTimeout(timeout,stage === 2 ? heartbeat : 20000); };
      // Use the same no-Origin TLS transport as desktop. Cloud has a different
      // endpoint, ticket contract, and subscription protocol.
      this.handle = nativeSocket.start(address,(kind:number,code:number,data:string) => {
        if (this.closed || !current()) { this.close(); return; }
        if (kind === 1) return;
        if (kind === 3 || kind === 4) {
          this.handle = 0;
          if (kind === 4) console.info('LobsterCloud stream failure http='+code);
          finish(false); return;
        }
        if (kind !== 2 || data.length>65536) { finish(false); return; }
        try {
          const f = JSON.parse(data) as Frame;
          if (stage === 0 && f.type === 'hello' && f.protocolVersion === 1) {
            heartbeat = Math.min(60,Math.max(1,f.heartbeatSeconds || 25))*1000;
            stage = 1;
            if (target) send(JSON.stringify({type:'subscribe',requestId:request,tasks:[target]}));
            else send(JSON.stringify({type:'task-activity.subscribe',requestId:request}));
          } else if (stage === 1 && f.requestId === request && (target ?
            f.type === 'subscribed' && f.tasks?.some(t => t.taskId === target.taskId && t.afterSeq === target.afterSeq) :
            f.type === 'task-activity.subscribed')) {
            stage = 2;
            console.info(target ? 'LobsterCloud stream subscribed' : 'LobsterCloud activity subscribed');
            ready();
          } else if (stage === 2 && target && f.type === 'task.event' && f.protocolVersion === 1 && f.taskId === target.taskId) event(f);
          else if (stage === 2 && !target && f.type === 'task-activity.invalidated') event(f);
          else if (stage === 2 && target && (f.type === 'resync.required' || f.type === 'subscription.closed')) {
            finish(f.taskId === target.taskId); return;
          } else if (stage !== 2 || f.type !== 'pong') { finish(false); return; }
          missed = 0; if (!this.closed) arm();
        } catch (_) { finish(false); }
      });
      if (this.handle > 0) arm(); else finish(false);
    } catch (_) { finish(false); }
  }
}
