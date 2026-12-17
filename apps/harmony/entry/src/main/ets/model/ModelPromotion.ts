export interface PromotionFields { text?:string; textEn?:string; color?:string; iconUrl?:string }
interface PromotionRecord { modelId:string; customTag?:PromotionFields }
export interface ModelPromotion { text:string; textEn:string; color:string; iconUrl:string }

function trimmed(value?:string):string { return typeof value === 'string' ? value.trim() : ''; }

export function modelPromotion(id:string|undefined,source:string,records:PromotionRecord[]):ModelPromotion|undefined {
  if (!id || source !== 'subscription' || id === 'yd-fast' || id === 'yd-ultra') return undefined;
  const matches = records.filter(record => record.modelId === id);
  const tag = matches.length === 1 ? matches[0].customTag : undefined;
  const text = trimmed(tag?.text);
  if (!text) return undefined;
  const color = trimmed(tag?.color), iconUrl = trimmed(tag?.iconUrl);
  return {text, textEn:trimmed(tag?.textEn), color:/^#[\da-f]{6}$/i.test(color) ? color : '#F97316',
    iconUrl:/^https?:\/\/[^\s/@?#]+(?:[/?#][^\s]*)?$/i.test(iconUrl) ? iconUrl : ''};
}
