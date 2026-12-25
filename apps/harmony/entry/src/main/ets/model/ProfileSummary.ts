import { url } from '@kit.ArkTS';

import { interfaceText } from './InterfaceText';
import { maskPhoneNumber } from './PhoneInput';
import { credits } from './Usage';

export interface TeamQuota { remaining:string|number; limit:string|number }
export interface TeamPermissions { manageEnterprise:boolean }
export interface TeamProfile {
  enterpriseId:string|number|bigint;
  enterpriseName?:string;
  enterpriseCode?:string;
  role:string;
  memberQuota:TeamQuota;
  permissions:TeamPermissions;
}
export interface AccountSummary { enterpriseContext?:TeamProfile; avatarUrl?:string; nickname?:string; totalCreditsRemaining?:string|number }
interface EmployeeDiscount { enabled:boolean; subscriptionRate?:number|string }
export interface AccountPlan {
  subscriptionStatus:string; planId?:string; planName?:string; planNameEn?:string; employeeDiscount?:EmployeeDiscount
}

export function employeeDiscountLabel(plan:AccountPlan|undefined,language:string):string {
  const discount = plan?.employeeDiscount;
  if (discount?.enabled !== true) return '';
  const raw = discount.subscriptionRate;
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim()))) return '';
  const rate = Number(raw);
  if (!(rate > 0 && rate < 1)) return '';
  const percent = Number((rate*100).toPrecision(14));
  return language === 'en' ? 'Staff save '+Number((100-percent).toPrecision(14))+'%' :
    '员工'+Number((rate*10).toPrecision(14))+'折';
}

export function profileAvatar(value?:string):string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!/^https?:\/\/[^/?#]/i.test(raw) || /[\s\\]/.test(raw)) return '';
  try {
    const uri = url.URL.parseURL(raw);
    if (uri.hostname && (uri.protocol === 'https:' || uri.protocol === 'http:')) return uri.toString();
  } catch { /* Use the default avatar. */ }
  return '';
}

export function profileName(value:string):string {
  return maskPhoneNumber(value);
}
export function summaryBalance(value?:number|string):string {
  if (value === undefined || value === null) return '—';
  if (!String(value).trim() || !Number.isFinite(Number(value))) throw new Error('个人资料响应中的积分余额无效');
  return credits(Math.max(0,Number(value)));
}
export function freePlan(plan?:AccountPlan):boolean {
  return !!plan && ['free','expired','cancelled'].includes(plan.subscriptionStatus);
}
export function planLabel(plan:AccountPlan|undefined,language:string):string {
  if (freePlan(plan)) return interfaceText('免费版',language);
  if (plan?.subscriptionStatus !== 'active') return '—';
  const name = (language === 'en' ? plan.planNameEn?.trim() : '') || plan.planName?.trim() || '';
  switch (name.toLowerCase()) {
    case '标准': case '标准版': case 'standard': return interfaceText('标准版',language);
    case '进阶': case '进阶版': case 'advance': case 'advanced': return interfaceText('进阶版',language);
    case '专业': case '专业版': case 'pro': case 'professional': return interfaceText('专业版',language);
    case '卓越': case '卓越版': case 'excellent': return interfaceText('卓越版',language);
    default: return name || '—';
  }
}
