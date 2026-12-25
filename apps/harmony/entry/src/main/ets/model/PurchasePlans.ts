export interface PlanBenefit { code:string; text:string; tooltip?:string }
interface Presentation {
  version:number; locale:string; title:string; subscriptionText:string; sortOrder:number; recommended?:boolean;
  recommendationText?:string; bonusBadgeText?:string; benefits:PlanBenefit[]; credits:{mainText:string; validityText:string; bonusText?:string};
  nextChangeAtEpochMs?:number
}
interface CatalogItem {
  id:string|number; name:string; displayName?:string; displayNameEn?:string; monthlyPrice:string|number;
  monthlyCredits:string|number; currency?:string; status?:number; monthlyPresentation?:Presentation|null;
  features?:string; tag?:string; tagEn?:string; firstMonthBonusCredits?:number|string; bonusCredits?:number|string; sortOrder?:number
}
export interface PlanCard {
  id:string; tier:string; code:string; title:string; amount:number; currency:string; credits:number; points:string; tag:string;
  bonus:string; bonusBadge:string; checkIn:string; monthlyPoints:string; displayPrice:string; validity:string; subscription:string; benefits:PlanBenefit[]; order:number; nextChange:number; serverDriven:boolean
}
export interface PlanCampaign { active:boolean; subscriptionBonusRate:number|string; startAtEpochMs:number; endAtEpochMs:number; serverTimeEpochMs:number }
export interface PlanDiscount { enabled:boolean; planNames:string[]; text?:string; textEn?:string; tooltip?:string; tooltipEn?:string }
function numberValue(raw?:number|string):number {
  return raw !== undefined && /^\d+(\.\d+)?$/.test(String(raw)) && Number.isFinite(Number(raw)) ? Number(raw) : -1;
}
interface LegacyFeatures { bonusCredits?:number|string }
function legacyFeatures(raw?:string):LegacyFeatures|undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as LegacyFeatures;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch { return undefined; }
}
function compactCheckIn(raw:string,en:boolean):string {
  const monthly = raw.match(en ? /([0-9,]+)\s+credits\s+for\s+30\s+check-ins/i : /签到\s*30\s*天共\s*([0-9,]+)\s*积分/);
  if (monthly) return en ? 'Check in for '+monthly[1]+' credits per month' : '签到得'+monthly[1]+'积分每月';
  const daily = raw.match(en ? /Check in daily in the app to claim\s+([0-9,]+)\s+credits/i : /每日在客户端签到可领\s*([0-9,]+)\s*积分/);
  if (daily) return en ? 'Check in daily for '+daily[1]+' credits' : '每日签到得'+daily[1]+'积分';
  return raw;
}
function money(price:number,raw:string,currency:string,locale:string):string {
  const base = new Intl.NumberFormat(locale,{style:'currency',currency});
  const minimum = Number.isInteger(price) ? 0 : base.resolvedOptions().minimumFractionDigits || 0;
  const scale = Math.min(20,(raw.split('.')[1] || '').length);
  return new Intl.NumberFormat(locale,{style:'currency',currency,minimumFractionDigits:minimum,
    maximumFractionDigits:Math.max(scale,minimum)}).format(price);
}
function badge(credits:number,bonus:number,first:boolean,en:boolean):string {
  if (credits <= 0 || bonus <= 0) return '';
  const percent = Number((100*bonus/credits).toFixed(2));
  if (first) return en ? 'First month +'+percent+'%' : '首月加赠'+percent+'%';
  return en ? '+'+percent+'% bonus' : '加赠'+percent+'%';
}
function benefits(tier:string,en:boolean):PlanBenefit[] {
  const items:PlanBenefit[] = [
    {code:'model_access',text:en ? 'Top domestic models supported' : '支持国内顶级模型'},
    {code:'media_generation',text:en ? 'Image/video generation supported' : '支持图片/视频生成'},
    {code:'voice_input',text:en ? '200 minutes of voice input per day' : '每天200分钟语音输入'}
  ];
  const quotas:Record<string,number[]> = {standard:[100,5],standard_v2:[100,5],advanced:[200,15],professional:[500,40],excellent:[1000,100],elite:[1000,100]};
  const quota = quotas[tier];
  if (quota) {
    items.push({code:'file_sharing',text:en ? quota[0]+' file shares (valid while subscribed)' : quota[0]+'个文件分享（订阅期内有效）'});
    items.push({code:'site_deployment',text:en ? quota[1]+' website deployments (valid while subscribed)' : quota[1]+'个网站部署（订阅期内有效）'});
  }
  return items;
}
export function purchasePlans(raw:string,lang:string,campaign?:PlanCampaign,discount?:PlanDiscount,keepLegacy:boolean = false):PlanCard[] {
  const rows = JSON.parse(raw) as CatalogItem[];
  if (!Array.isArray(rows)) throw new Error('套餐目录不可用');
  const en = lang === 'en', locale = en ? 'en' : 'zh-CN';
  const seen = new Set<string>(), plans:PlanCard[] = [];
  for (const row of rows) {
    if (!row || row.id === undefined || row.id === null) continue;
    const id = String(row.id), amount = numberValue(row.monthlyPrice), credits = numberValue(row.monthlyCredits);
    const baseTitle = (en && row.displayNameEn || row.displayName || row.name || '').trim();
    if (!baseTitle || !id || seen.has(id) || amount <= 0 || credits < 0 || (row.status ?? 1) !== 1) continue;
    const currency = row.currency || 'CNY';
    let displayPrice:string;
    try { displayPrice = money(amount,String(row.monthlyPrice),currency,locale); } catch { continue; }
    const tier = row.name === 'professional_b' ? 'professional' : row.name === 'excellent_c' ? 'excellent' : row.name || id;
    const supplied = row.monthlyPresentation !== undefined;
    const p = row.monthlyPresentation;
    const presentation = p?.version === 1 && p.locale?.toLowerCase() === locale.toLowerCase() && p.title?.trim() && p.credits?.mainText?.trim() && p.credits.validityText?.trim() &&
      p.subscriptionText?.trim() && Array.isArray(p.benefits) ? p : undefined;
    const validCampaign = campaign?.active && campaign.startAtEpochMs <= campaign.serverTimeEpochMs &&
      campaign.serverTimeEpochMs < campaign.endAtEpochMs && numberValue(campaign.subscriptionBonusRate) >= 0;
    const first = validCampaign || numberValue(row.firstMonthBonusCredits) >= 0;
    const features = legacyFeatures(row.features);
    const tagBonus = row.tag?.match(/[0-9]+/)?.[0];
    const legacyBonus = [numberValue(row.firstMonthBonusCredits),numberValue(row.bonusCredits),
      numberValue(features?.bonusCredits) || -1,numberValue(tagBonus)].find(value => value >= 0) ?? -1;
    const extra = validCampaign ? Math.floor(credits * Number(campaign!.subscriptionBonusRate)) :
      legacyBonus;
    const formatted = extra.toLocaleString(locale);
    const bonus = extra <= 0 ? '' : first ? (en ? formatted+' bonus credits in the first benefit month' : '首个权益月加赠 '+formatted+' 积分') :
      (en ? 'Bonus '+formatted+' credits' : '加赠'+formatted+'积分');
    let list:PlanBenefit[] = [];
    let checkIn = supplied ? '' : en ? 'Check in for 3,000 credits per month' : '签到得3,000积分每月';
    if (presentation) {
      const all = presentation.benefits.filter(b => !!b?.code?.trim() && !!b.text?.trim());
      const daily = all.find(b => b.code === 'daily_check_in');
      if (daily) checkIn = compactCheckIn(daily.text,en);
      list = all.filter(b => b.code !== 'daily_check_in');
    } else if (!supplied && features) {
      list = benefits(tier,en);
      const title = en ? discount?.textEn : discount?.text;
      if (discount?.enabled && Array.isArray(discount.planNames) && title && (!discount.planNames.length || discount.planNames.includes(row.name)))
        list.unshift({code:'model_discount',text:title,tooltip:en ? discount.tooltipEn : discount.tooltip});
    }
    const validity = presentation?.credits.validityText.trim();
    const subscription = presentation?.subscriptionText.trim() || '';
    const mainText = presentation?.credits.mainText.trim();
    const formattedCredits = credits.toLocaleString(locale,{maximumFractionDigits:6});
    seen.add(id);
    plans.push({id,tier,code:row.name,title:presentation?.title || baseTitle,amount,currency,credits,displayPrice,checkIn,
      monthlyPoints:mainText || formattedCredits+(en ? ' credits monthly' : '积分每月'),
      points:mainText || formattedCredits+(en ? ' credits' : ' 积分'),
      tag:supplied ? presentation?.recommended && presentation.recommendationText || '' : (en ? row.tagEn : row.tag) || '',
      bonusBadge:supplied ? presentation?.bonusBadgeText?.trim() || '' : badge(credits,extra,first,en),
      bonus:supplied ? presentation?.credits.bonusText || '' : bonus,
      validity:validity === '当前订阅周期内有效' || validity === 'Valid for the current subscription period' || !supplied ?
        (en ? 'Valid for 1 month' : '有效期1个月') : validity || '',
      subscription:/^自动续订，可随时取消。?$/.test(subscription) ? '每月'+subscription : subscription,benefits:list,order:presentation?.sortOrder ?? row.sortOrder ?? 0,
      nextChange:presentation?.nextChangeAtEpochMs || 0,serverDriven:supplied});
  }
  const replacement = plans.some(plan => plan.code === 'standard_v2');
  return plans.filter(plan => keepLegacy || !replacement || plan.code !== 'standard').sort((a,b) => a.order-b.order);
}

export interface CheckoutChoice {
  canRecheck?:boolean;
  id:string; notice:string; blocked:boolean; monthlyFen?:number; staffLabel?:string; staffBadge?:string; originalPrice?:string; convertLegacy?:boolean; action?:string
}

export function checkedAt(english:boolean):string {
  const now = new Date();
  const time = [now.getHours(),now.getMinutes(),now.getSeconds()].map(value => String(value).padStart(2,'0')).join(':');
  return (english ? 'Checked at ' : '核对时间 ')+time;
}

export function pricedPlans(rows:PlanCard[],choices:CheckoutChoice[]):PlanCard[] {
  const replacement = rows.some(row => row.code === 'standard_v2');
  const visible:PlanCard[] = [];
  for (const row of rows) {
    const choice = choices.find(item => item.id === row.id);
    if (replacement && row.code === 'standard' && !choice?.convertLegacy) continue;
    if (choice?.monthlyFen && choice.monthlyFen !== Math.round(row.amount*100)) {
      visible.push({...row,displayPrice:'¥'+String(choice.monthlyFen/100)});
    } else visible.push(row);
  }
  return visible;
}
export interface CheckoutAvailability { choices:CheckoutChoice[]; pending:boolean; error:string }
