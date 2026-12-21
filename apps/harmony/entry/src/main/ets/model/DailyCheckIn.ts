interface Descriptor { activityCode:string; configRevision:number }
interface Activity extends Descriptor { activityType:string; templateKey:string }
interface Slot { slotState:string; activity?:Activity }
interface GiftState { claimedToday:boolean; completed:boolean; rewardCredits:number|string; timezone:string }
interface Context extends Descriptor { authenticated:boolean; lifecycleState:string; serverTime:string; actions:string[]; state:GiftState }
interface Result { creditsGranted:number|string; claimedAt:string; expiresAt:string }
interface Receipt { context:Context; result:Result }
export interface Gift { code:string; revision:number; day:string; claimed:boolean; claimable:boolean; authenticated:boolean; reward:string }
export function showsHomeGift(gift:Gift | undefined, busy:boolean, retry:boolean, login:boolean,
  owner:string, dismissed:string[]):boolean {
  return !!owner && !dismissed.includes(owner) && !gift?.claimed && (!!gift || busy || retry || login);
}
type Request = (path:string,body?:string) => Promise<string>;
export class GiftError extends Error {
  code:number;
  constructor(code:number) { super('每日积分礼请求失败'); this.code = code; }
}
function gift(raw:Context,d:Descriptor):Gift | undefined {
  if (raw.activityCode !== d.activityCode || raw.configRevision !== d.configRevision || typeof raw.authenticated !== 'boolean' ||
      typeof raw.state?.completed !== 'boolean' || typeof raw.state.claimedToday !== 'boolean' ||
      !Array.isArray(raw.actions) || !Number.isFinite(Number(raw.state.rewardCredits)) || !(Number(raw.state.rewardCredits)>0) ||
      !raw.state.timezone) { throw new Error('无效的活动状态'); }
  if (raw.lifecycleState !== 'active' || raw.state.completed) { return undefined; }
  const day = new Intl.DateTimeFormat('en-US',{timeZone:raw.state.timezone,year:'numeric',month:'2-digit',day:'2-digit'})
    .format(new Date(raw.serverTime));
  return {code:d.activityCode,revision:d.configRevision,day:day,claimed:raw.state.claimedToday,authenticated:raw.authenticated,
    reward:String(Number(Number(raw.state.rewardCredits).toFixed(2))),claimable:raw.authenticated && !raw.state.claimedToday && raw.actions.includes('check_in')};
}
export async function readGift(request:Request):Promise<Gift | undefined> {
  const slot = JSON.parse(await request('/api/client-activities/slot?placement=desktop_sidebar&clientVersion=2026.10.23&containerApiVersion=2&platform=darwin')) as Slot;
  const d = slot.activity;
  if (slot.slotState !== 'available' || !d) { return undefined; }
  if (d.activityType !== 'daily_check_in' || d.templateKey !== 'native_daily_check_in_v1' ||
      !/^[a-z0-9][a-z0-9_-]{2,63}$/.test(d.activityCode) || !Number.isSafeInteger(d.configRevision) || d.configRevision<1) { return undefined; }
  return gift(JSON.parse(await request('/api/client-activities/'+d.activityCode+'/context?configRevision='+d.configRevision)) as Context,d);
}
export interface Award { next?:Gift; credits:string; days:number }
export async function claimGift(current:Gift,key:string,request:Request):Promise<Award> {
  if (!current.claimable) { throw new Error('当前不可领取'); }
  const receipt = JSON.parse(await request('/api/client-activities/'+current.code+'/actions/check_in',
    JSON.stringify({configRevision:current.revision,idempotencyKey:key,payload:{}}))) as Receipt;
  const next = gift(receipt.context,{activityCode:current.code,configRevision:current.revision});
  const amount = Number(receipt.result.creditsGranted);
  if (receipt.result.creditsGranted == null || !Number.isFinite(amount) || amount<0) { throw new Error('无效的奖励'); }
  const duration = Date.parse(receipt.result.expiresAt)-Date.parse(receipt.result.claimedAt);
  return {next:next,credits:String(Number(amount.toFixed(2))),days:duration>0 ? Math.max(1,Math.round(duration/86400000)) : 0};
}
