export const MobileRoute = {
  trial:'lobsterai://view/trial', plans:'lobsterai://view/subscription',
  profile:'lobsterai://view/settings', usage:'lobsterai://settings/usage'
} as const;

export interface TrialStatus {
  active:boolean; eligible:boolean; clientMenuEntryVisible:boolean; planId:string|number; campaignCode:string;
  trialDays:number; credits:number; price:string; renewalPrice:string; firstRenewalPrice:string;
  firstRenewalDiscountEnabled?:boolean; startAtEpochMs:number; endAtEpochMs:number; serverTimeEpochMs:number
}
export interface TrialOffer { planId:string; campaign:string; expires:number; menu:boolean }

export function trialOffer(status:TrialStatus,received:number):TrialOffer|undefined {
  const now = status.serverTimeEpochMs;
  const monthly = Number(status.renewalPrice);
  if (status.active !== true || status.eligible !== true || !(now > 0 && status.startAtEpochMs <= now && now < status.endAtEpochMs) ||
    status.trialDays !== 7 || status.credits !== 1000 || Number(status.price) !== 0.01 || !/^[1-9]\d*$/.test(String(status.planId)) ||
    typeof status.campaignCode !== 'string' || !status.campaignCode.trim() || status.firstRenewalDiscountEnabled ||
    !Number.isFinite(monthly) || monthly <= 0 || Number(monthly.toFixed(2)) !== monthly || Number(status.firstRenewalPrice) !== monthly) return undefined;
  return {planId:String(status.planId),campaign:status.campaignCode,menu:status.clientMenuEntryVisible === true,
    expires:received+(status.endAtEpochMs-now)};
}

export interface AdCard {
  platform:string; theme?:string; headline?:string; highlight?:string; title?:string; body?:string; primary?:string; secondary?:string; secondaryLink?:string
}
export interface AdRow {
  id:number; revision:number; placement:string; displayFrequency:string; card:AdCard; weight:number;
  offlineAtEpochMs:number; linkUrl:string; imageUrl?:string
}
export interface AdResponse { banners:AdRow[]; serverTimeEpochMs:number; nextRefreshAtEpochMs:number }
export interface MobileAd { key:string; row:AdRow; expires:number; weight:number }

export function allowedLink(link:string,signedIn:boolean,checkout:boolean,offer?:TrialOffer):boolean {
  if (link === MobileRoute.trial) return !!offer && checkout && signedIn;
  if (link === MobileRoute.plans) return checkout && signedIn;
  if (link === MobileRoute.profile || link === MobileRoute.usage) return signedIn;
  return typeof link === 'string' && /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:[/?#][^\s\\]*)?$/i.test(link);
}

export function mobileAds(data:AdResponse,received:number,signedIn:boolean,checkout:boolean,offer?:TrialOffer):MobileAd[] {
  if (!Number.isSafeInteger(data.serverTimeEpochMs) || data.serverTimeEpochMs <= 0 || !Array.isArray(data.banners)) return [];
  const ads:MobileAd[] = [];
  for (const row of data.banners) {
    const card = row?.card;
    if (!card || !['both','android','harmony'].includes(card.platform) ||
        !['mobile_home_banner','mobile_launch_modal'].includes(row.placement) ||
        !Number.isSafeInteger(row.id) || !Number.isSafeInteger(row.revision) ||
        !Number.isSafeInteger(row.offlineAtEpochMs) || row.offlineAtEpochMs <= data.serverTimeEpochMs ||
        !allowedLink(row.linkUrl,signedIn,checkout,offer) ||
        (card.secondaryLink && !allowedLink(card.secondaryLink,signedIn,checkout,offer))) continue;
    if (card.headline != null && typeof card.headline !== 'string') continue;
    if (row.imageUrl ? !/^https:\/\/[a-z0-9.-]+(?:[/?#][^\s\\]*)?$/i.test(row.imageUrl) : !card.headline?.trim()) continue;
    ads.push({key:String(row.id)+'.'+String(row.revision),row:row,expires:received+(row.offlineAtEpochMs-data.serverTimeEpochMs),
      weight:Math.min(100,Math.max(1,Number(row.weight) || 1))});
  }
  return ads;
}

export function chooseAd(rows:MobileAd[],random:number):MobileAd|undefined {
  let remaining = random*rows.reduce((sum:number,row:MobileAd) => sum+row.weight,0);
  for (const row of rows) {
    remaining -= row.weight;
    if (remaining < 0) return row;
  }
  return undefined;
}
