interface AccountSummary { totalCreditsRemaining?:number|string }
interface AccountPlan { subscriptionStatus?:string }
export interface ClosureRisk { name:string; tips:string[]; icon?:string }
export function closureReason(summary:AccountSummary,plan:AccountPlan):string {
  const amount = summary.totalCreditsRemaining;
  // A positive fractional balance still blocks closure, even if it rounds to zero for display.
  if ((typeof amount !== 'number' && typeof amount !== 'string') || !/^\d+(?:\.\d+)?$/.test(String(amount)) ||
      !['active','free','expired','cancelled'].includes(plan.subscriptionStatus || '')) throw new Error('无法核对账户权益');
  const credits = /[1-9]/.test(String(amount));
  const active = plan.subscriptionStatus === 'active';
  if (credits && active) return '账户积分未清零且订阅尚未到期，无法注销';
  return credits ? '账户积分未清零，无法注销' : active ? '订阅尚未到期，无法注销' : '';
}
export function closureRisks(raw:string):ClosureRisk[] {
  const data = JSON.parse(raw) as {code:number; data?:ClosureRisk[]};
  if (data.code !== 0 || !Array.isArray(data.data) || !data.data.length ||
      !data.data.every(v => typeof v?.name === 'string' && v.name.trim() && Array.isArray(v.tips) && v.tips.every(t => typeof t === 'string')))
    throw new Error('无法读取注销风险');
  return data.data;
}

export interface ClosureBlock { title:string; message:string }

// The account service's 2005 concerns the shared Youdao account. A local
// LobsterAI eligibility failure has a separate, product-specific explanation.
export function closureBlocks(reason:string):ClosureBlock[] {
  if (reason) return [{title:'网易有道龙虾（LobsterAI）',message:reason}];
  return [
    {title:'有道词典',message:'账户余额未提取，无法注销'},
    {title:'有道翻译官',message:'账户余额未提取，无法注销'},
    {title:'有道精品课',message:'存在较多有效付费课程或账户余额，无法注销，请先消费完余额再申请注销'}
  ];
}
