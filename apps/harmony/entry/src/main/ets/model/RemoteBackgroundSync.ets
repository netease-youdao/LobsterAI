import { common, wantAgent } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { commonEventManager, systemDateTime } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import { interfaceText } from './InterfaceText';
import { RemoteDesktopStream } from './RemoteDesktopStream';
import { RemoteHint } from './RemoteRealtime';
import { InputConnection } from './RemoteInputFile';

const SYNC_ID = 4102;
function uptime():number { return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP); }

// One instance per foreground-to-background transition. A late callback from an
// old window can only stop its own stream, transient task and notification.
export class RemoteBackgroundSync {
  private suspendId = -1;
  private deadline = 0;
  private expiry = -1;
  private poll = -1;
  private stream?:RemoteDesktopStream;
  private subscriber?:commonEventManager.CommonEventSubscriber;
  private label = '';

  active():boolean { return this.suspendId >= 0 && uptime() < this.deadline; }

  start(ctx:common.UIAbilityContext,language:string,conn:InputConnection,current:()=>boolean,
    refresh:()=>Promise<boolean>,onSessionRead?:(hint:RemoteHint)=>void):void {
    try {
      const started = uptime();
      const budget = backgroundTaskManager.requestSuspendDelay(interfaceText('正在同步任务结果',language),() => this.stop());
      this.suspendId = budget.requestId;
      this.deadline = started + Math.min(30000,budget.actualDelayTime);
      if (!this.active() || !current()) { this.stop(); return; }
      this.expiry = setTimeout(() => this.stop(),this.deadline-uptime());
      this.notify(ctx,language);
      let reading = false;
      let hinted = false;
      const run = async ():Promise<void> => {
        if (!this.active() || !current()) { this.stop(); return; }
        if (reading) return;
        reading = true;
        hinted = false;
        try {
          if (!await refresh() || !this.active() || !current()) { this.stop(); return; }
          this.poll = setTimeout(run,hinted ? 250 : 2000);
        } catch (_) { this.stop(); }
        finally { reading = false; }
      };
      if (conn.origin.startsWith('https://')) {
        this.stream = new RemoteDesktopStream(hint => {
          if (!this.active() || !current() || hint.type === 'auth.required' || hint.type === 'access.revoked') {
            this.stop(); return;
          }
          if (hint.type.startsWith('session.read.')) {
            onSessionRead?.(hint);
            return;
          }
          if (hinted || hint.type === 'connection.lost') return;
          hinted = true;
          if (!reading) {
            clearTimeout(this.poll);
            this.poll = setTimeout(run,250);
          }
        });
        this.stream.start(conn);
      }
      run();
    } catch (_) { this.stop(); }
  }

  stop():void {
    const id = this.suspendId;
    this.suspendId = -1;
    clearTimeout(this.expiry);
    clearTimeout(this.poll);
    try { this.stream?.stop(); } catch (_) {}
    this.stream = undefined;
    this.clearNotice();
    if (id >= 0) {
      try { backgroundTaskManager.cancelSuspendDelay(id); } catch (_) {}
    }
  }

  private clearNotice():void {
    if (this.subscriber) {
      try { commonEventManager.unsubscribe(this.subscriber); } catch (_) {}
      this.subscriber = undefined;
    }
    if (this.label) {
      try { notificationManager.cancel(SYNC_ID,this.label).catch(() => {}); } catch (_) {}
      this.label = '';
    }
  }

  private async notify(ctx:common.UIAbilityContext,language:string):Promise<void> {
    try {
      if (!await notificationManager.isNotificationEnabled() || !this.active()) return;
      const bundleName = ctx.abilityInfo.bundleName;
      const label = util.generateRandomUUID();
      const action = bundleName+'.STOP_SYNC.'+label;
      const subscriber = await commonEventManager.createSubscriber({events:[action],publisherBundleName:bundleName});
      if (!this.active()) return;
      this.subscriber = subscriber;
      commonEventManager.subscribe(subscriber,(error,event) => {
        if (!error && event.event === action) this.stop();
      });
      const stop = await wantAgent.getWantAgent({wants:[{action,bundleName}],
        actionType:wantAgent.OperationType.SEND_COMMON_EVENT,requestCode:SYNC_ID,actionFlags:[wantAgent.WantAgentFlags.CONSTANT_FLAG]});
      if (!this.active()) return;
      const open = await wantAgent.getWantAgent({wants:[{bundleName,abilityName:ctx.abilityInfo.name}],
        actionType:wantAgent.OperationType.START_ABILITY,requestCode:SYNC_ID,actionFlags:[wantAgent.WantAgentFlags.CONSTANT_FLAG]});
      if (!this.active()) return;
      await notificationManager.publish({id:SYNC_ID,label,notificationSlotType:notificationManager.SlotType.CONTENT_INFORMATION,
        wantAgent:open,isAlertOnce:true,tapDismissed:false,autoDeletedTime:Date.now()+(this.deadline-uptime()),
        actionButtons:[{title:interfaceText('停止同步',language),wantAgent:stop}],
        content:{notificationContentType:notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
          normal:{title:interfaceText('正在同步任务结果',language),text:interfaceText('最多继续 30 秒，可随时停止',language)}}});
      this.label = label;
      if (!this.active()) this.clearNotice();
    } catch (_) { this.clearNotice(); }
  }
}
