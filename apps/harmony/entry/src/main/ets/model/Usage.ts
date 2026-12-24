export interface CreditItem { label:string; labelEn?:string; creditsRemaining:number|string; expiresAt?:string }
export function availableCredits(items:CreditItem[]):CreditItem[] {
  if (!Array.isArray(items)) return [];
  return items.filter(item => {
    const remaining = item?.creditsRemaining;
    if (typeof remaining !== 'number' && typeof remaining !== 'string') return false;
    const value = Number(remaining);
    return Number.isFinite(value) && value > 0;
  });
}
export interface UsageBalance { totalCreditsRemaining:number|string; creditItems:CreditItem[] }
export interface UsageToday { todayCreditsUsed:number|string; todayTokensUsed:number }
export interface UsageStats { summary:UsageToday }
export interface UsageRow { sessionId?:string; turnId?:string; id?:string; sessionTitle?:string; sessionSource?:string; imPlatform?:string; userMessage?:string; model?:string;
  lastRequestAt?:string; createdAt?:string; requestCount?:number; displayCreditsUsed:number|string; models?:string[]; inputTokens?:number; outputTokens?:number }
export interface UsagePage { items:UsageRow[]; page:number; pageSize:number; total:number }
export interface UsageRecords { snapshotId:string; sessions:UsagePage; legacy:UsagePage }
export function emptyPage(): UsagePage { return {items:[],page:1,pageSize:1,total:0}; }
export function usageRange(now:number): string {
  const shanghai = now + 8*60*60*1000;
  return 'startDate=' + new Date(shanghai-6*86400000).toISOString().slice(0,10) +
    '&endDate=' + new Date(shanghai).toISOString().slice(0,10);
}
export function usageId(row:UsageRow): string {
  return row.sessionId ? JSON.stringify([row.sessionId,row.turnId || '']) : String(row.id);
}
export function appendUsage(old:UsagePage, next:UsagePage): UsagePage {
  if (next.page !== old.page+1 || next.pageSize < 1 || next.total < 0) { throw new Error('分页无效'); }
  const keys = new Set(old.items.map(usageId));
  const fresh = next.items.filter(row => {
    const id = usageId(row);
    if (keys.has(id)) { return false; }
    keys.add(id);
    return true;
  });
  if (!fresh.length && (next.items.length || next.page*next.pageSize < next.total)) { throw new Error('分页未推进'); }
  return {page:next.page,pageSize:next.pageSize,total:next.total,items:old.items.concat(fresh)};
}
export function credits(value:number|string): string {
  return Number(value).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
}
export function todayTokens(n:number): string {
  return n >= 1000000 ? (n/1000000).toFixed(1)+'M' : n >= 1000 ? (n/1000).toFixed(1)+'K' : String(n);
}

const platforms:Record<string,string> = {
  weixin:'微信',dingtalk:'钉钉',feishu:'飞书',wecom:'企业微信',qq:'QQ',nim:'网易云信',
  'netease-bee':'网易小蜜蜂',popo:'网易泡泡',telegram:'Telegram',discord:'Discord',email:'邮件'
};
export function usageSource(row:UsageRow,translate:(s:string)=>string):string {
  if (row.sessionSource === 'scheduled') return translate('定时任务');
  if (row.sessionSource !== 'im') return '';
  const platform = row.imPlatform && Object.keys(platforms).includes(row.imPlatform) ? platforms[row.imPlatform] : '';
  return platform ? 'IM · '+translate(platform) : translate('IM 会话');
}
export function usageTime(value?:string):string { return value?.replace('T',' ').slice(0,16) || '—'; }
