import type { PromotionFields } from './ModelPromotion';

type Amount = number | string;
export interface PriceTier {
  inputCredits?:Amount; outputCredits?:Amount; cacheInputCredits?:Amount;
  inputTokensMin?:Amount; inputTokensMax?:Amount; credits?:Amount; unitLabel?:string;
  mode?:string; resolution?:string; duration?:Amount; audio?:boolean; reference?:boolean; hasVideoInput?:boolean; label?:string;
}
interface Schedule { currentPeriod?:string; peak?:PriceTier; offPeak?:PriceTier }
export interface PricedModel extends PriceTier {
  modelId:string; modelName:string; providerLabel?:string; pricingTiers?:PriceTier[]; timeBasedPricing?:Schedule;
  description?:string; pricingDescription?:string; capabilities?:string; unitCredits?:Amount;
  customTag?:PromotionFields; costMultiplier?:Amount; presetId?:string; limitedFreeActive?:boolean; subscriptionPriority?:boolean;
  limitedFreeStartAt?:string; limitedFreeEndAt?:string; supportsImage?:boolean; supportsThinking?:boolean;
}
export interface PriceCatalog { textModels:PricedModel[]; imageModels:PricedModel[]; videoModels:PricedModel[]; creditsPerYuan?:Amount }
export function parseCatalog(raw:string):PriceCatalog {
  const data = JSON.parse(raw) as PriceCatalog;
  for (const models of [data.textModels,data.imageModels,data.videoModels]) {
    if (!Array.isArray(models) || !models.every(m => m && typeof m.modelId === 'string' && typeof m.modelName === 'string' &&
      (m.pricingTiers == null || Array.isArray(m.pricingTiers) && m.pricingTiers.every(t => t && typeof t === 'object' && !Array.isArray(t))))) {
      throw new Error('模型目录格式错误');
    }
    // A non-object schedule must not hide the model's ordinary rates.
    for (const model of models) {
      const schedule = model.timeBasedPricing;
      if (schedule == null) continue;
      if (typeof schedule !== 'object' || Array.isArray(schedule)) {
        model.timeBasedPricing = undefined;
        continue;
      }
      if (schedule.offPeak != null && (typeof schedule.offPeak !== 'object' || Array.isArray(schedule.offPeak))) schedule.offPeak = undefined;
      if (schedule.peak != null && (typeof schedule.peak !== 'object' || Array.isArray(schedule.peak))) schedule.peak = undefined;
    }
  }
  return data;
}
function numeric(n?:Amount):number | undefined {
  if (typeof n === 'number') return Number.isFinite(n) ? n : undefined;
  if (typeof n !== 'string' || !/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/i.test(n)) return undefined;
  const value = Number(n);
  return Number.isFinite(value) ? value : undefined;
}
export function numberText(n?:Amount,fallback?:Amount):string {
  return (numeric(n) ?? numeric(fallback))?.toLocaleString('zh-CN',{maximumFractionDigits:4}) ?? '—';
}
export function rangeText(t:PriceTier,language:string = 'zh-Hans'):string {
  const low = numeric(t.inputTokensMin), high = numeric(t.inputTokensMax);
  const input = language === 'en' ? 'Input' : '输入';
  if (low === undefined) return '—';
  if (high === undefined || high <= low) return input+' > '+numberText(low)+' tokens';
  return (low === 0 ? '' : numberText(low)+' < ')+input+' ≤ '+numberText(high)+' tokens';
}
// Match JSONObject.optBoolean for catalog fields, including string booleans.
function flag(value?:boolean|string):boolean|undefined {
  if (value == null) return undefined;
  return value === true || (typeof value === 'string' && value.toLowerCase() === 'true');
}
export function mediaLabel(t:PriceTier,language:string = 'zh-Hans'):string {
  const parts = [t.mode,t.resolution].filter(Boolean);
  const en = language === 'en';
  const duration = numeric(t.duration);
  if (duration !== undefined && duration !== 0) parts.push(duration+'s');
  const audio = flag(t.audio), video = flag(t.hasVideoInput);
  if (audio !== undefined) parts.push(audio ? (en ? 'With audio':'含音频') : (en ? 'Without audio':'无音频'));
  if (flag(t.reference)) parts.push(en ? 'With reference':'参考输入');
  if (video !== undefined) parts.push(video ? (en ? 'With video input':'视频输入') : (en ? 'Without video input':'无视频输入'));
  return parts.join(' / ') || multiline(t.label) || (en ? 'Standard':'标准');
}
export function multiline(s?:string):string { return String(s ?? '').replace(/\\r\\n|\\n|\\r/g,'\n'); }
export function pricingDescription(model:PricedModel):string {
  const value = [model.description,model.pricingDescription,model.capabilities].find((text:string|undefined) => typeof text === 'string' && text.trim().length > 0);
  return multiline(value);
}
export function modelTags(m:PricedModel,text:boolean):string[] {
  const tags:string[] = [];
  if (flag(m.subscriptionPriority)) tags.push('订阅优先');
  if (flag(m.limitedFreeActive)) tags.push('限时免费');
  if (m.timeBasedPricing) tags.push('分时计价');
  if (text && (m.pricingTiers?.length ?? 0)>1) tags.push('阶梯计费');
  if (flag(m.supportsImage)) tags.push('可读图');
  if (flag(m.supportsThinking)) tags.push('深度思考');
  return tags;
}
export function multiplierLabel(value?:Amount):string {
  const rate = numeric(value);
  return rate === undefined ? '' : 'x'+rate.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:false});
}
export function pickerTags(id:string | undefined,source:string,models:PricedModel[],presets:PricedModel[],now:number):string[] {
  if (!id || source !== 'subscription') return [];
  const preset = id === 'yd-fast' || id === 'yd-ultra';
  const found = (preset ? presets : models).filter(m => m.modelId === id);
  if (found.length !== 1) return [];
  const m = found[0];
  if (preset && m.presetId !== (id === 'yd-fast' ? 'balanced':'ultimate')) return [];
  const limited = !preset && flag(m.limitedFreeActive) === true;
  const free = limited && !(Date.parse(m.limitedFreeStartAt || '') > now) &&
    !(Date.parse(m.limitedFreeEndAt || '') <= now);
  const rate = free ? 0 : limited ? undefined : numeric(m.costMultiplier);
  const tags:string[] = [];
  if (rate !== undefined && (rate > 0 || rate === 0 && (free || preset))) tags.push(multiplierLabel(rate));
  if (free) tags.push('限时免费');
  if (!preset && flag(m.subscriptionPriority)) tags.push('订阅优先');
  return tags;
}
