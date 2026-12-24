import { http } from '@kit.NetworkKit';
import { serviceOrigin } from './ServiceEnvironment';
import { PlanCard, PlanCampaign, PlanDiscount, purchasePlans } from './PurchasePlans';
interface Response { code:number|string; data?:Object }
export interface PurchaseCatalog { plans:PlanCard[]; baseline:PlanCard[]; expiresAt:number }
export async function loadPurchasePlans(language:string):Promise<PurchaseCatalog> {
  const origin = serviceOrigin(AppStorage.get<boolean>('testEnvironment') === true);
  const request = async (path:string):Promise<string> => {
    const conn = http.createHttp();
    try {
      const response = await conn.request(origin+path,{header:{Accept:'application/json','Accept-Language':language === 'en' ? 'en' : 'zh-CN'},
        usingCache:false,maxRedirects:0,connectTimeout:15000,readTimeout:20000,maxLimit:1048576,expectDataType:http.HttpDataType.STRING});
      if (response.responseCode !== 200) throw new Error('套餐目录不可用');
      const result = JSON.parse(response.result as string) as Response;
      if (result.code !== 0 && result.code !== '0' || !result.data) throw new Error('套餐目录不可用');
      return JSON.stringify(result.data);
    } finally { conn.destroy(); }
  };
  const raw = await request('/api/plans?includeMonthlyPresentation=true&channel=android');
  const initial = purchasePlans(raw,language,undefined,undefined,true);
  if (!initial.length || initial.some(plan => plan.serverDriven)) return {plans:initial,baseline:[],expiresAt:0};
  let campaignReceivedAt = 0;
  const extras = await Promise.all([
    request('/api/double-eleven-campaign').then((v:string):PlanCampaign|undefined => {
      campaignReceivedAt = Date.now();
      return JSON.parse(v) as PlanCampaign;
    }).catch(():undefined => undefined),
    request('/api/plans/member-model-discount-display').then((v:string):PlanDiscount|undefined => JSON.parse(v) as PlanDiscount).catch(():undefined => undefined)
  ]);
  const campaign = extras[0] as PlanCampaign|undefined;
  const discount = extras[1] as PlanDiscount|undefined;
  const baseline = purchasePlans(raw,language,undefined,discount,true);
  if (!campaign?.active || campaign.startAtEpochMs < 0 || campaign.serverTimeEpochMs < campaign.startAtEpochMs ||
      campaign.endAtEpochMs <= campaign.serverTimeEpochMs) return {plans:baseline,baseline:[],expiresAt:0};
  return {plans:purchasePlans(raw,language,campaign,discount,true),baseline,
    expiresAt:campaignReceivedAt+campaign.endAtEpochMs-campaign.serverTimeEpochMs};
}
