import { feedbackDiagnostics } from './FeedbackDiagnostics';
import { connection } from '@kit.NetworkKit';
import { NativeDesktopWebSocket } from './NativeDesktopWebSocket';
import { util, url } from '@kit.ArkTS';
import { settingsRequest } from './AgentSettingsRequest';
import { SettingsRejected } from './AgentSettings';
import { InputConnection } from './RemoteInputFile';
import { RemoteFrame, RemoteHint, remoteHint } from './RemoteRealtime';

interface Ticket { wsUrl:string; protocolVersion:number; projectionVersion?:number; expiresAt:string }
interface Cursor { sessionId:string; afterSeq:string }
function address(ticket:Ticket,origin:string,projection:number):string {
  const u = new url.URL(ticket.wsUrl), base = new url.URL(origin);
  if (ticket.protocolVersion !== 1 || (ticket.projectionVersion ?? projection) !== projection || !(Date.parse(ticket.expiresAt)>Date.now()) ||
      base.protocol !== 'https:' || u.protocol !== 'wss:' || u.hostname !== base.hostname || (u.port || '443') !== (base.port || '443') ||
      u.username || u.password || u.hash || u.pathname !== '/api/remote/v1/ws' || !/^\?ticket=[^&\s]+$/.test(u.search))
    throw new Error('远控连接票据无效');
  return ticket.wsUrl;
}

export class RemoteDesktopStream {
  private conn?:InputConnection;
  private hints:(hint:RemoteHint)=>void;
  private generation = 0;
  private socket?:NativeDesktopWebSocket;
  private network?:connection.NetConnection;
  private waitingForNetwork = false;
  private blocked = false;
  private timer:number = -1;
  private reconcile:number = -1;
  private readFallback:number = -1;
  private subscriptionTimer:number = -1;
  private subscriptionAttempts = 0;
  private attempt = 0;
  private connectedAt = 0;
  private ping = '';
  private catalogRequest = '';
  private ready = false;
  private sessionConfirmed = false;
  private recovering = false;
  watching(id:string):boolean { return this.ready && this.sessionConfirmed && this.watch?.sessionId === id; }
  private watch?:Cursor;
  private sessionRequest = '';
  private isolatedRequest = false;
  private isolationUnavailable = false;
  private refreshPeriod = 30000;
  private awaitingBaseline = false;
  private baselineRevision = 0;
  get baselineVersion():number { return this.baselineRevision; }
  private supportsIsolation = false;
  private heartbeat = 30000;
  private heartbeatTimeout = 90000;
  private pingSentAt = 0;

  constructor(hints:(hint:RemoteHint)=>void) { this.hints = hints; }
  start(conn:InputConnection):void {
    if (this.conn === conn) return;
    this.stop();
    this.conn = conn;
    this.observeNetwork();
    this.scheduleReconcile();
    this.connect();
    if (!this.waitingForNetwork) this.recoverReads();
  }
  // HTTP can recover before the socket. Reconcile once per outage, never on heartbeats.
  private scheduleReadFallback():void {
    const conn = this.conn;
    if (!conn?.supportsSessionReads) return;
    clearTimeout(this.readFallback);
    this.readFallback = setTimeout(() => {
      if (this.conn === conn && !this.ready && !this.blocked && !this.waitingForNetwork && this.online())
        this.hints({type:'session.read.reconcile'});
    },5000);
  }
  private recoverReads():void {
    if (!this.conn?.supportsSessionReads || this.ready || this.blocked) return;
    this.hints({type:'session.read.flush'});
    this.scheduleReadFallback();
  }
  private online():boolean {
    try { return connection.hasDefaultNetSync(); } catch (_) { return true; }
  }
  private observeNetwork():void {
    try {
      const network = connection.createNetConnection();
      this.network = network;
      const changed = ():void => {
        if (this.network !== network || !this.conn || this.blocked) return;
        if (!this.online()) {
          if (this.waitingForNetwork) return;
          const wasReady = this.ready;
          clearTimeout(this.readFallback);
          this.disconnect();
          this.connectedAt = 0;
          this.waitingForNetwork = true;
          if (wasReady) this.hints({type:'connection.lost'});
        } else {
          if (this.waitingForNetwork) {
            this.connect();
            this.hints({type:'reconcile'});
          } else this.recoverReads();
        }
      };
      network.on('netAvailable',changed);
      network.on('netLost',changed);
      network.register(error => {
        if (this.network !== network || !error?.code) return;
        this.network = undefined;
        if (this.waitingForNetwork) this.connect();
      });
    } catch (_) { this.network = undefined; }
  }
  configure(capabilities:string[],intervalSeconds?:number):void {
    this.supportsIsolation = capabilities.includes('independent_subscriptions_v1');
    const period = Math.min(60,Math.max(30,intervalSeconds || 30))*1000;
    if (period !== this.refreshPeriod) {
      this.refreshPeriod = period;
      if (this.conn) this.scheduleReconcile();
    }
  }
  private scheduleReconcile():void {
    clearInterval(this.reconcile);
    this.reconcile = setInterval(() => { if (this.online()) this.hints({type:'reconcile'}); },this.refreshPeriod);
  }
  private disconnect():void {
    this.generation++;
    this.baselineRevision++;
    this.subscriptionAttempts = 0;
    clearTimeout(this.timer); clearTimeout(this.subscriptionTimer);
    const socket = this.socket;
    this.socket = undefined;
    this.ready = false; this.sessionConfirmed = false; this.sessionRequest = ''; this.catalogRequest = ''; this.ping = '';
    this.awaitingBaseline = false; this.isolationUnavailable = false;
    socket?.close().catch(() => {});
  }
  stop():void {
    const network = this.network;
    this.network = undefined;
    try { network?.unregister(() => {}); } catch (_) {}
    clearTimeout(this.readFallback); clearInterval(this.reconcile); this.disconnect();
    this.waitingForNetwork = false; this.blocked = false; this.recovering = false;
    this.refreshPeriod = 30000; this.supportsIsolation = false; this.conn = undefined;
    this.watch = undefined; this.attempt = 0; this.connectedAt = 0;
  }
  private retry(minimum:number = 0):void {
    if (this.ready) this.scheduleReadFallback();
    const notifyLoss = this.ready || !this.recovering;
    this.recovering = true;
    if (this.connectedAt && Date.now()-this.connectedAt >= 30000) this.attempt = 0;
    this.connectedAt = 0;
    this.disconnect();
    if (notifyLoss) this.hints({type:'connection.lost'});
    const cap = Math.min(30000,1000*Math.pow(2,Math.min(5,this.attempt++)));
    this.timer = setTimeout(() => this.connect(),Math.max(1000,Math.min(minimum,30000),Math.floor(Math.random()*cap)));
  }
  private closed(code:number):void {
    feedbackDiagnostics.record(this.conn,'socket_closed',code);
    if ([4403,4409,4410].includes(code)) {
      clearTimeout(this.readFallback);
      this.blocked = true;
      this.disconnect();
      this.hints({type:code === 4403 ? 'access.revoked' : 'connection.lost'});
    } else {
      if (code === 4401) this.hints({type:'auth.required'});
      this.retry(code === 1013 ? 5000 : 0);
    }
  }
  private send(raw:string):void {
    const generation = this.generation;
    this.socket?.send(raw).then(ok => { if (!ok && this.generation === generation) this.retry(); })
      .catch(() => { if (this.generation === generation) this.retry(); });
  }
  private async connect():Promise<void> {
    const conn = this.conn;
    if (!conn || this.blocked) return;
    clearTimeout(this.timer);
    if (!this.online()) {
      this.waitingForNetwork = true;
      // If the platform cannot register a callback, poll connectivity without requesting a ticket.
      if (!this.network) this.timer = setTimeout(() => this.connect(),2000);
      return;
    }
    if (this.waitingForNetwork) this.recoverReads();
    this.waitingForNetwork = false;
    const generation = ++this.generation;
    const current = ():boolean => generation === this.generation && this.conn === conn;
    const projection = Number(conn.headers['X-Remote-Projection-Version']);
    this.timer = setTimeout(() => { if (current()) this.retry(); },25000);
    try {
      const raw = await settingsRequest(conn,current)('/api/remote/v1/connection-tickets',JSON.stringify({protocolVersion:1,projectionVersion:projection}));
      if (!current()) return;
      clearTimeout(this.timer);
      const target = address(JSON.parse(raw) as Ticket,conn.origin,projection);
      const socket = new NativeDesktopWebSocket({
        onOpen:() => {},
        onError:() => { if (current()) { feedbackDiagnostics.record(conn,'socket_failed'); this.retry(); } },
        onClose:(code:number) => { if (current()) this.closed(code); },
        onMessage:(data:string) => {
          if (!current()) return;
          try { this.receive(JSON.parse(data) as RemoteFrame,projection); }
          catch (_) { if (current()) this.retry(); }
        }
      });
      this.socket = socket;
      this.timer = setTimeout(() => { if (current()) this.retry(); },15000);
      if (!await socket.connect(target,conn.origin) && current()) {
        feedbackDiagnostics.record(conn,'socket_failed');
        this.retry();
      }
    } catch (e) {
      if (!current()) return;
      feedbackDiagnostics.record(conn,'socket_failed',e instanceof SettingsRejected ? e.httpStatus : undefined);
      if (e instanceof SettingsRejected) {
        if (e.httpStatus === 409 && e.code === 47039) {
          clearTimeout(this.readFallback);
          this.blocked = true; this.disconnect();
          return;
        }
        if (e.httpStatus === 401 || [401,40100,40101].includes(e.code)) this.hints({type:'auth.required'});
      }
      this.retry();
    }
  }
  private beat():void {
    if (!this.ready) return;
    if (this.ping && Date.now()-this.pingSentAt >= this.heartbeatTimeout) { this.retry(); return; }
    if (!this.ping) {
      this.ping = util.generateRandomUUID(); this.pingSentAt = Date.now();
      this.send(JSON.stringify({type:'ping',id:this.ping}));
    }
    this.timer = setTimeout(() => this.beat(),Math.min(this.heartbeat,this.heartbeatTimeout));
  }
  watchSession(id:string,seq:string,baseline?:number):void {
    if (!this.conn || (baseline !== undefined && baseline !== this.baselineRevision)) return;
    const old = this.watch;
    if (id && !/^\d+$/.test(seq)) return;
    if (old && old.sessionId === id) {
      if (this.awaitingBaseline ? baseline === undefined : old.afterSeq === seq) return;
    } else {
      this.baselineRevision++;
      if (old && this.ready) this.send(JSON.stringify({type:'unsubscribe',requestId:util.generateRandomUUID(),catalog:false,sessionIds:[old.sessionId]}));
    }
    clearTimeout(this.subscriptionTimer);
    this.subscriptionAttempts = 0;
    this.sessionRequest = ''; this.sessionConfirmed = false; this.awaitingBaseline = false;
    this.watch = id ? {sessionId:id,afterSeq:seq} : undefined;
    this.subscribe();
  }
  private subscribe():void {
    if (!this.ready || !this.watch || this.awaitingBaseline) return;
    clearTimeout(this.subscriptionTimer);
    this.sessionConfirmed = false;
    this.sessionRequest = util.generateRandomUUID();
    this.isolatedRequest = this.supportsIsolation && !this.isolationUnavailable;
    this.send(JSON.stringify({type:'subscribe',catalog:false,isolateSessions:this.isolatedRequest || undefined,requestId:this.sessionRequest,sessions:[this.watch]}));
    const pending = this.sessionRequest;
    this.subscriptionTimer = setTimeout(() => {
      if (this.sessionRequest === pending) this.retry();
    },15000);
  }
  private failure(code:number,delay:number):void {
    const id = this.watch?.sessionId;
    clearTimeout(this.subscriptionTimer);
    this.sessionRequest = '';
    if (!id) return;
    if ([47010,47002,47008,47015].includes(code)) {
      this.baselineRevision++;
      this.awaitingBaseline = true;
      this.hints({type:code === 47010 ? 'session.deleted' : code === 47002 ? 'access.revoked' : 'resync.required',sessionId:id});
    } else if (this.isolatedRequest && [47017,47019].includes(code)) { this.isolationUnavailable = true; this.subscribe(); }
    else {
      // A single session can be throttled while the catalog and the socket remain healthy.
      this.subscriptionAttempts = Math.min(5,this.subscriptionAttempts+1);
      const backoff = Math.min(30000,1000 * 2 ** this.subscriptionAttempts);
      const wait = Math.max(backoff,Number.isFinite(delay) ? Math.min(2147483647,delay) : 0);
      const generation = this.generation, watch = this.watch;
      this.subscriptionTimer = setTimeout(() => {
        if (generation === this.generation && watch === this.watch) this.subscribe();
      },wait);
    }
  }
  private receive(f:RemoteFrame,projection:number):void {
    if (f.type === 'hello') {
      if (this.catalogRequest || this.ready || f.protocolVersion !== 1 || (f.projectionVersion ?? projection) !== projection) { this.closed(4410); return; }
      this.heartbeat = Math.min(120,Math.max(5,f.heartbeatIntervalSeconds || 30))*1000;
      this.heartbeatTimeout = Math.min(300,Math.max(10,f.heartbeatTimeoutSeconds || 90))*1000;
      this.catalogRequest = util.generateRandomUUID();
      this.send(JSON.stringify({type:'subscribe',requestId:this.catalogRequest,catalog:true,sessions:[]}));
    } else if (f.type === 'session.read.changed') {
      // Authenticated receipts can arrive between hello and the catalog acknowledgment.
      if (!this.conn?.supportsSessionReads || this.blocked || (!this.ready && !this.catalogRequest)) return;
      const hint = remoteHint(f);
      if (hint) this.hints(hint);
    } else if (f.type === 'subscribed' && f.requestId && f.catalog && f.requestId === this.catalogRequest) {
      this.catalogRequest = ''; this.ready = true; this.recovering = false; this.connectedAt = Date.now();
      clearTimeout(this.readFallback);
      if (this.conn?.supportsSessionReads) this.hints({type:'session.read.reconcile'});
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.beat(),this.heartbeat);
      this.subscribe(); this.hints({type:'reconcile'});
      console.info('LobsterRemote catalog subscribed');
    } else if (f.type === 'subscribed' && f.requestId && !f.catalog && f.requestId === this.sessionRequest && this.watch) {
      const id = this.watch.sessionId;
      if (this.isolatedRequest && (!Array.isArray(f.sessions) || !Array.isArray(f.failedSessions))) {
        this.isolationUnavailable = true; this.subscribe(); return;
      }
      const failed = f.failedSessions?.find(s => s.sessionId === id);
      if (failed || !f.sessions?.some(s => s.sessionId === id)) { this.failure(failed?.code || 0,failed?.details?.retryAfterMs || 0); return; }
      this.sessionRequest = ''; this.sessionConfirmed = true; this.subscriptionAttempts = 0; clearTimeout(this.subscriptionTimer);
      console.info('LobsterRemote session subscribed');
    } else if (f.type === 'pong' && f.id === this.ping) this.ping = '';
    else if (f.type === 'reconnect.required') this.retry(f.retryAfterMs || 0);
    else if (f.type === 'error') {
      const code = Number(f.code);
      if ([4401,4403,4409,4410].includes(code)) this.closed(code);
      else if (f.requestId && f.requestId === this.sessionRequest &&
        ([47002,47003,47008,47010,47011,47014,47015].includes(code) || (this.isolatedRequest && [47017,47019].includes(code)))) {
        this.failure(code,f.retryAfterMs || 0);
      }
      else if (code === 47002) this.hints({type:'access.changed',deviceId:f.deviceId || undefined});
      else this.retry(f.retryAfterMs || 0);
    } else if (this.ready) {
      const hint = remoteHint(f);
      if (!hint) return;
      if (f.type === 'resync.required' && hint.sessionId && hint.sessionId === this.watch?.sessionId) {
        this.baselineRevision++; this.sessionRequest = ''; this.sessionConfirmed = false; this.awaitingBaseline = true; clearTimeout(this.subscriptionTimer);
      }
      this.hints(hint);
    }
  }
}
