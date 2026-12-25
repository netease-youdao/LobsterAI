import { router } from '@kit.ArkUI';
import { systemDateTime } from '@kit.BasicServicesKit';
import { wechatCheckoutAvailable } from '../auth/WechatChannel';
import { InputConnection } from './RemoteInputFile';
import { historyRequest } from './RemoteHistoryRequest';
import { TrialOffer, TrialStatus, trialOffer } from './MobileOffers';
import { workspaceTeamId } from './Workspace';

export function elapsed():number {
  return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
}

export async function fetchTrial(conn?:InputConnection):Promise<TrialOffer|undefined> {
  if (!wechatCheckoutAvailable || !conn?.owner || workspaceTeamId(conn.owner)) return undefined;
  try {
    const received = elapsed();
    const raw = await historyRequest(conn)('/api/subscription-trial?platform=android');
    if (conn !== AppStorage.get<InputConnection>('businessConnection')) return undefined;
    return trialOffer(JSON.parse(raw) as TrialStatus,received);
  } catch (_) { return undefined; }
}

export function openTrial(offer:TrialOffer):void {
  if (offer.expires > elapsed()) router.pushUrl({url:'pages/WechatOrder',
    params:{planId:offer.planId,campaign:offer.campaign,displayPrice:'¥0.01'}}).catch(() => {});
}
