/* eslint-disable @typescript-eslint/no-wrapper-object-types -- ArkTS Object also accepts primitive JSON values. */
export interface BillOrder {
  orderNo: string;
  amount: string | number;
  paidAt?: string;
  createdAt?: string;
  planName?: string;
  invoiceStatus?: string;
  invoiceNo?: string;
}

export function eligible(order: BillOrder): boolean {
  return order.invoiceStatus == null && order.invoiceNo == null;
}

export function billStatus(status?: string): string {
  if (status == null) { return '未开票'; }
  switch (status) {
    case 'pending': case 'issuing': return '开票中';
    case 'issued': return '已开票';
    case 'failed': return '开票失败';
    default: return '状态待确认';
  }
}

export const billingLoginExpired = '登录状态已过期，请返回账单后重新登录。';
export const billingLoadFailed = '暂时无法加载，请重试。';

export function billingCode(value?:number|string):number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[+-]?\d+$/.test(value))) return undefined;
  const code = Number(value);
  return Number.isInteger(code) && code >= -2147483648 && code <= 2147483647 ? code : undefined;
}

export const billingOffline = '网络不可用，请检查网络连接。';
export class BillingFailure extends Error {}

export function billingFailureText(error:Error):string {
  return error instanceof BillingFailure ? error.message : billingLoadFailed;
}

interface BillingEnvelope { code?:number|string; message?:string; data?:Object }
export interface BillingReply { status:number; code?:number; message:string; data?:Object }

export function billingReply(status:number,raw:string):BillingReply {
  let response:BillingEnvelope | undefined;
  try { response = JSON.parse(raw) as BillingEnvelope; }
  catch { /* A rejected HTTP credential may have no JSON body. */ }
  return { status, code:billingCode(response?.code),
    message:typeof response?.message === 'string' ? response.message.trim() : '', data:response?.data };
}

export function billingRejected(reply:BillingReply):boolean {
  return reply.status === 401 || [401,40100,40101].includes(reply.code ?? -1) ||
    reply.code === -1 && reply.message === '未登录';
}

export function readBillingData(reply:BillingReply):string {
  if (billingRejected(reply)) throw new BillingFailure(billingLoginExpired);
  if (reply.status < 200 || reply.status >= 300 || reply.code !== 0) {
    throw new BillingFailure(reply.message || billingLoadFailed);
  }
  if (reply.data == null) throw new BillingFailure(billingLoadFailed);
  return JSON.stringify(reply.data);
}

export function billingData(status:number,raw:string):string {
  return readBillingData(billingReply(status,raw));
}

export function parseBillOrders(raw:string):BillOrder[] {
  const rows = JSON.parse(raw) as BillOrder[];
  if (!Array.isArray(rows)) throw new Error(billingLoadFailed);
  const ids = new Set<string>();
  for (const order of rows) {
    if (!order || typeof order.orderNo !== 'string' || !order.orderNo.trim() || ids.has(order.orderNo) ||
      (typeof order.amount !== 'number' && typeof order.amount !== 'string') ||
      !Number.isFinite(Number(order.amount))) throw new Error(billingLoadFailed);
    decimalAmount(order.amount);
    ids.add(order.orderNo);
  }
  return rows;
}

export interface InvoiceDetail {
  invoiceNo:string; status:string; amount:number|string; headerType:string; invoiceType:string;
  headerName:string; taxNumber?:string; email:string; failedReason?:string
}

export function parseInvoiceDetail(raw:string):InvoiceDetail {
  const detail = JSON.parse(raw) as InvoiceDetail;
  if (!detail || typeof detail.invoiceNo !== 'string' || typeof detail.status !== 'string' ||
      typeof detail.headerName !== 'string' || typeof detail.headerType !== 'string' ||
      typeof detail.invoiceType !== 'string' || typeof detail.email !== 'string' ||
      (detail.taxNumber != null && typeof detail.taxNumber !== 'string') ||
      (detail.failedReason != null && typeof detail.failedReason !== 'string') ||
      (typeof detail.amount !== 'string' && typeof detail.amount !== 'number')) throw new Error(billingLoadFailed);
  decimalAmount(detail.amount);
  return detail;
}

export function batchCandidates(rows:BillOrder[]):string[] {
  return rows.filter(eligible).slice(0,50).map(row => row.orderNo);
}

export function batchCheckState(candidates:string[],selected:string[]):'on'|'partial'|'off' {
  const matches = candidates.filter(id => selected.includes(id)).length;
  if (!matches) return 'off';
  return matches === candidates.length && matches === selected.length ? 'on' : 'partial';
}

export function selectedOrders(rows: BillOrder[], ids: string[]): BillOrder[] {
  return rows.filter(o => eligible(o) && ids.includes(o.orderNo)).slice(0,50);
}

interface DecimalAmount { units:bigint; scale:number }

function decimalAmount(value:string|number):DecimalAmount {
  const parts = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!parts || !(parts[2] || parts[3])) throw new Error(billingLoadFailed);
  const fraction = parts[3] || '';
  const scale = fraction.length - Number(parts[4] || 0);
  if (Math.abs(scale) > 10000) throw new Error(billingLoadFailed);
  const units = BigInt((parts[1] === '-' ? '-' : '') + parts[2] + fraction);
  return {units,scale};
}

function scaledUnits(value:DecimalAmount,scale:number):bigint {
  return value.units * BigInt(10) ** BigInt(scale - value.scale);
}

export function invoiceOrdersCurrent(previous:BillOrder[],latest:BillOrder[]):boolean {
  return previous.every(order => {
    const next = latest.find(item => item.orderNo === order.orderNo);
    if (!next || !eligible(next)) return false;
    const a = decimalAmount(order.amount), b = decimalAmount(next.amount);
    const scale = Math.max(a.scale,b.scale);
    return scaledUnits(a,scale) === scaledUnits(b,scale);
  });
}

function formatMoney(total:bigint,scale:number):string {
  const zero = BigInt(0), two = BigInt(2);
  const magnitude = total < zero ? -total : total;
  const divisor = BigInt(10) ** BigInt(scale - 2);
  let cents = magnitude / divisor;
  const twiceRemainder = (magnitude % divisor) * two;
  if (twiceRemainder > divisor || twiceRemainder === divisor && cents % two !== zero) cents++;
  const digits = cents.toString().padStart(3,'0');
  return (total < zero ? '-¥' : '¥') + digits.slice(0,-2).replace(/\B(?=(\d{3})+(?!\d))/g,',') + '.' + digits.slice(-2);
}

export function money(rows:BillOrder[],absolute:boolean = false):string {
  let scale = 2;
  let total = BigInt(0);
  for (const row of rows) {
    const amount = decimalAmount(row.amount);
    if (amount.scale > scale) {
      total *= BigInt(10) ** BigInt(amount.scale - scale);
      scale = amount.scale;
    }
    const value = scaledUnits(amount,scale);
    total += absolute && rows.length > 1 && value < BigInt(0) ? -value : value;
  }
  return formatMoney(total,scale);
}

export interface InvoiceDraft { enterprise:boolean; special:boolean; name:string; tax:string; email:string }
export function invoiceErrors(draft:InvoiceDraft):Record<string,string> {
  const errors:Record<string,string> = {};
  if (!draft.name.trim()) errors.header = draft.enterprise ? '请输入企业全称' : '请输入姓名';
  else if (draft.name.length > 200) errors.header = '发票抬头最多可填写 200 个字符。';
  if (draft.enterprise && !draft.tax.trim()) errors.tax = '请输入企业纳税人识别号。';
  else if (draft.enterprise && !/^[a-z0-9]{15,20}$/i.test(draft.tax.trim())) errors.tax = '请填写 15 至 20 位字母或数字组成的税号。';
  if (!draft.email.trim()) errors.email = '请输入电子邮箱';
  else if (!/^[A-Za-z0-9+_.-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(draft.email.trim())) errors.email = '请填写有效的电子邮箱。';
  return errors;
}

export function invoiceValidation(draft: InvoiceDraft): string {
  const errors = invoiceErrors(draft);
  return errors.header || errors.tax || errors.email || '';
}

export interface InvoiceApplication {
  orderNos:string[]; invoiceType:string; headerType:string; headerName:string; email:string; taxNumber?:string
}
export function invoiceApplication(draft:InvoiceDraft,orders:BillOrder[]):InvoiceApplication {
  const error = invoiceValidation(draft);
  if (error) { throw new Error(error); }
  const numbers = orders.map(order => order.orderNo);
  if (!numbers.length || numbers.length > 50 || new Set(numbers).size !== numbers.length ||
      orders.some(order => !order.orderNo || !eligible(order))) { throw new Error('请重新选择可开票订单。'); }
  const data:InvoiceApplication = {orderNos:numbers,invoiceType:draft.enterprise && draft.special ? 'special' : 'ordinary',
    headerType:draft.enterprise ? 'enterprise' : 'personal',headerName:draft.name.trim(),email:draft.email.trim()};
  if (draft.enterprise) { data.taxNumber = draft.tax.trim().toUpperCase(); }
  return data;
}
