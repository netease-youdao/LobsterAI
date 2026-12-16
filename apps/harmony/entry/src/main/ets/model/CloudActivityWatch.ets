import { common } from '@kit.AbilityKit';
import { connection } from '@kit.NetworkKit';
import { businessFormsConnection } from './BusinessFormsConnection';
import { cloudRead } from './CloudRequest';
import { InputConnection } from './RemoteInputFile';
import { CloudAccess } from './CloudTasks';
import { CloudTaskStream } from './CloudTaskStream';

interface ActivityList {
  conn:InputConnection;
  access?:CloudAccess;
  busy:()=>boolean;
  refresh:(current:()=>boolean)=>Promise<void>;
}

// An invalidation contains no task data. Reconcile from HTTP after subscribing
// and collapse simultaneous updates into one pending read, as on Android.
export class CloudActivityWatch {
  private list?:ActivityList;
  private stream?:CloudTaskStream;
  private network?:connection.NetConnection;
  private mounted = false;
  private foreground = true;
  private visible = true;
  private backoff = 2000;
  private reconnect = -1;
  private timer = -1;
  private pending = false;
  private generation = 0;

  private background = ():void => { this.foreground = false; this.pause(); };
  private resume = ():void => { this.foreground = true; this.connect(true); };
  private hide = ():void => { this.visible = false; this.pause(); };
  private show = ():void => { this.visible = true; this.connect(true); };

  mount(ctx:common.UIAbilityContext):void {
    this.mounted = true;
    this.visible = true;
    this.foreground = true;
    const hub = ctx.getApplicationContext().eventHub;
    hub.on('lobsterBackground',this.background);
    hub.on('lobsterForeground',this.resume);
    hub.on('lobsterIndexHidden',this.hide);
    hub.on('lobsterIndexVisible',this.show);
  }
  unmount(ctx:common.UIAbilityContext):void {
    this.mounted = false;
    this.stop();
    const hub = ctx.getApplicationContext().eventHub;
    hub.off('lobsterBackground',this.background);
    hub.off('lobsterForeground',this.resume);
    hub.off('lobsterIndexHidden',this.hide);
    hub.off('lobsterIndexVisible',this.show);
  }
  watch(conn:InputConnection,access:CloudAccess|undefined,busy:()=>boolean,refresh:(current:()=>boolean)=>Promise<void>):void {
    if (!this.mounted || conn !== businessFormsConnection()) { this.stop(); return; }
    if (this.list?.conn === conn && this.list.access?.environment === access?.environment &&
        this.list.access?.activityNotifications === access?.activityNotifications) return;
    this.stop();
    this.list = {conn,access,busy,refresh};
    try {
      const monitor = connection.createNetConnection();
      this.network = monitor;
      let available = this.online();
      const changed = ():void => {
        if (monitor !== this.network) return;
        const online = this.online();
        if (online === available) return;
        available = online;
        if (!online) this.pause(); else this.connect(true);
      };
      monitor.on('netAvailable',changed);
      monitor.on('netLost',changed);
      monitor.register(err => {
        if (err?.code && this.network === monitor) { this.network = undefined; this.connect(); }
      });
    } catch (_) { this.network = undefined; }
    this.connect();
  }
  stop():void {
    this.pause();
    this.list = undefined;
    const monitor = this.network;
    this.network = undefined;
    try { monitor?.unregister(() => {}); } catch (_) { /* The network service may already be gone. */ }
  }
  private pause():void {
    this.generation++;
    this.stream?.close(); this.stream = undefined;
    clearTimeout(this.reconnect); this.reconnect = -1;
    clearTimeout(this.timer); this.timer = -1;
    this.backoff = 2000; this.pending = false;
  }
  private online():boolean {
    try { return !this.network || connection.hasDefaultNetSync(); } catch (_) { return true; }
  }
  private connect(resuming:boolean = false):void {
    const list = this.list;
    if (!list || this.stream || this.reconnect >= 0 || !this.visible || !this.foreground || !this.online()) return;
    const generation = this.generation;
    const current = ():boolean => generation === this.generation && list.conn === businessFormsConnection();
    if (!current()) return;
    const notify = ():void => {
      if (!current()) return;
      this.pending = true;
      if (this.timer < 0) this.schedule(list,current,0);
    };
    // A restored screen must recover by HTTP even when the new socket cannot
    // obtain a ticket or finish its handshake. Initial loads are owned by the
    // screen; socket-only backoff attempts must not poll the list repeatedly.
    if (resuming) notify();
    if (!list.access?.activityNotifications) return;
    const stream = new CloudTaskStream();
    this.stream = stream;
    stream.startActivity(cloudRead(list.conn),list.access,list.conn.origin,current,notify,() => {
      this.backoff = 2000; notify();
    },() => {
      if (!current()) return;
      this.stream = undefined;
      this.reconnect = setTimeout(() => {
        if (!current()) return;
        this.reconnect = -1; this.connect();
      },this.backoff);
      this.backoff = Math.min(30000,2*this.backoff);
    });
  }
  private schedule(list:ActivityList,current:()=>boolean,delay:number):void {
    this.timer = setTimeout(async () => {
      if (!current()) return;
      if (!this.pending) { this.timer = -1; return; }
      if (list.busy()) { this.schedule(list,current,75); return; }
      this.pending = false;
      try { await list.refresh(current); } finally {
        if (current()) this.schedule(list,current,300);
      }
    },delay);
  }
}
