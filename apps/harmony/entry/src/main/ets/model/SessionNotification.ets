import { deviceInfo } from '@kit.BasicServicesKit';
import { notificationManager } from '@kit.NotificationKit';
import { common, wantAgent } from '@kit.AbilityKit';
import { feedbackDiagnostics } from './FeedbackDiagnostics';
import { InputConnection } from './RemoteInputFile';

let revision = 0;
let queue:Promise<void> = Promise.resolve();
async function clearTaskNotification():Promise<void> {
  try { await notificationManager.cancel(4101); } catch (_) {}
  try { await notificationManager.setBadgeNumber(0); } catch (_) {}
}
export function updateTaskNotification(ctx:common.UIAbilityContext,count:number,
  conn?:InputConnection,reason:string='foreground_unread'):void {
  const version = ++revision;
  const record = (event:string,enabled?:boolean,level?:number,badge?:boolean,active?:number):void => {
    feedbackDiagnostics.recordBadge(conn,{event,count,reason,request:version,enabled,level,badge,active});
  };
  const snapshot = async ():Promise<void> => {
    try {
      const notes = await notificationManager.getActiveNotifications();
      if (version === revision) record('snapshot',undefined,undefined,undefined,notes.some(n => n.id === 4101) ? 1 : 0);
    } catch (_) { /* Diagnostic failure never invalidates a posted notification. */ }
  };
  record('request');
  queue = queue.then(async () => {
    if (version !== revision) return;
    if (!(count > 0)) {
      record('cancel_requested');
      await clearTaskNotification();
      await snapshot();
      return;
    }
    const enabled = await notificationManager.isNotificationEnabled();
    if (version !== revision) return;
    const slots = enabled ? await notificationManager.getSlots() : [];
    const slot = slots.find(item => item.notificationType === notificationManager.SlotType.CONTENT_INFORMATION);
    if (version !== revision) return;
    // API 12–19 reports level under the legacy property.
    const level = deviceInfo.sdkApiVersion >= 20 ? slot?.notificationLevel ?? slot?.level : slot?.level;
    record('permission',enabled,level,slot?.badgeFlag);
    if (!enabled || slot?.enabled === false || level === notificationManager.SlotLevel.LEVEL_NONE) {
      record('blocked');
      await clearTaskNotification();
      await snapshot();
      return;
    }
    const badgeNumber = slot?.badgeFlag === false ? 0 : count;
    const agent = await wantAgent.getWantAgent({
      wants:[{bundleName:ctx.abilityInfo.bundleName,abilityName:ctx.abilityInfo.name}],
      actionType:wantAgent.OperationType.START_ABILITY,requestCode:4101,actionFlags:[wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
    });
    if (version !== revision) return;
    await notificationManager.publish({id:4101,notificationSlotType:notificationManager.SlotType.CONTENT_INFORMATION,wantAgent:agent,
      isAlertOnce:true,tapDismissed:false,badgeNumber,
      content:{notificationContentType:notificationManager.ContentType.NOTIFICATION_CONTENT_BASIC_TEXT,
        normal:{title:'任务已完成',text:'有 '+count+' 个任务结果待查看'}}});
    if (version !== revision) return;
    record('posted');
    try { await notificationManager.setBadgeNumber(badgeNumber); } catch (_) { record('failed'); }
    await snapshot();
  }).catch(async () => {
    // A failed publish must not leave the previous account's count on the launcher.
    if (version === revision) {
      record('failed');
      await clearTaskNotification();
      await snapshot();
    }
  });
}
