interface ImageParams { size?:string; output_format?:string }
interface ImageQuote { expiresAt?:string; prompt?:string; params?:ImageParams; maxCredits?:string|number; modelDisplayName?:string }
export interface ImageOperation {
  operationId:string; version:string; state:string; deliveryStatus:string; billingStatus?:string;
  quote?:ImageQuote; canClaim?:boolean; canCancel?:boolean
}
interface ImagePage { items:ImageOperation[] }
export function readImageOperations(raw:string):ImageOperation[] {
  const page = JSON.parse(raw) as ImagePage;
  if (!Array.isArray(page.items) || page.items.some(i => !i || !/^[a-zA-Z0-9_-]{1,64}$/.test(i.operationId || '') ||
    !i.version || !i.state || !i.deliveryStatus)) throw new Error('图片操作读取失败');
  return page.items;
}
export function imageAction(item:ImageOperation,action:string,now:number):boolean {
  if (action==='claim') return item.canClaim===true;
  if (action==='cancel') return item.canCancel===true;
  return (action==='approve' || action==='decline') && item.state==='awaiting_confirmation' && Date.parse(item.quote?.expiresAt || '')>now;
}
export function visibleImageOperation(item:ImageOperation,now:number):boolean {
  if (item.billingStatus==='refunded' || item.canClaim || item.canCancel) return true;
  return item.state!=='expired' && !(item.state==='awaiting_confirmation' && Date.parse(item.quote?.expiresAt || '')<=now) &&
    !(item.state==='succeeded' && item.deliveryStatus==='ready');
}
export function pendingImageOperation(i:ImageOperation):boolean {
  return ['awaiting_confirmation','queued','processing','verifying'].includes(i.state) || i.state==='succeeded' && i.deliveryStatus==='pending';
}
export function imageStatus(i:ImageOperation):string {
  if (i.state==='succeeded') return i.deliveryStatus==='pending' ? '已生成，正在交付' : i.deliveryStatus==='failed' ? '图片交付失败' : '已生成';
  const labels:Record<string,string> = {awaiting_confirmation:'等待确认报价',declined:'已拒绝',expired:'报价已过期',queued:'已排队',
    processing:'正在生成',verifying:'正在核对提交结果',failed:'图片生成失败',timeout:'生成超时',cancelled:'已取消'};
  return labels[i.state] || '状态待更新';
}
