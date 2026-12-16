import type { RunError } from './CloudTasks';

interface FailureData { reason?:string; error?:RunError; retryable?:boolean; diagnosticId?:string; requestId?:string }
interface FailureEnvelope { code?:number; data?:FailureData }

export class CloudReadFailure extends Error {
  status:number;
  code:number;
  reason?:string;
  failure?:RunError;
  diagnosticId?:string;
  requestId?:string;
  retryable?:boolean;
  contractV2:boolean;
  constructor(status:number,code:number = -1,data?:FailureData,contractV2:boolean = false) {
    super('云端任务读取失败');
    this.status = status; this.code = code; this.contractV2 = contractV2;
    this.reason = data?.reason;
    this.retryable = data?.retryable;
    this.diagnosticId = typeof data?.diagnosticId==='string' ? data.diagnosticId : undefined;
    this.requestId = typeof data?.requestId==='string' ? data.requestId : undefined;
    const error = data?.error;
    if (error && typeof error==='object' && !Array.isArray(error)) {
      this.failure = {code:typeof error.code==='string' ? error.code : undefined,
        message:typeof error.message==='string' ? error.message : undefined,businessCode:error.businessCode};
    }
  }
}

export function cloudResponseFailure(status:number,raw:string,contractV2:boolean):CloudReadFailure {
  try {
    const response = JSON.parse(raw) as FailureEnvelope;
    return new CloudReadFailure(status,typeof response.code==='number' ? response.code : -1,response.data,contractV2);
  } catch { return new CloudReadFailure(status); }
}

// A catalog revision does not necessarily change the conversation version.
export function cloudModelChanged(error:Error):boolean {
  return error instanceof CloudReadFailure &&
    ['CATALOG_CHANGED','MODEL_NOT_READY','MODEL_NOT_ALLOWED'].includes(error.reason || '');
}

export function cloudAdmissionChanged(error:Error):boolean {
  return error instanceof CloudReadFailure &&
    ['RELEASE_NOT_READY','CLOUD_CONFIGURATION_MISSING','ADMISSION_CLOSED'].includes(error.reason || '');
}

export function cloudSubmitMessage(error:Error,creating:boolean):string {
  if (error instanceof CloudReadFailure) {
    if (error.failure?.message) return error.failure.message;
    if (cloudModelChanged(error)) return '模型列表已更新，草稿已保留，请重新选择模型后发送。';
    if (!creating && error.status===409 && error.code===48021) return '可查看聊天记录，如需继续请新建任务';
    if (creating && (cloudAdmissionChanged(error) || error.reason==='STORAGE_NOT_READY')) return '暂时无法新建云端任务';
  }
  return cloudOperationMessage(error);
}

export function turnRejected(e:Error):boolean {
  if (!(e instanceof CloudReadFailure)) return false;
  if (e.contractV2 && e.retryable===false) return true;
  if (e.status===503) {
    const business = Number(e.failure?.businessCode), code = e.failure?.code || '';
    const personal = [40201,40202].includes(business) || e.failure?.businessCode==null && ['FREE_QUOTA_EXCEEDED','MONTHLY_QUOTA_EXCEEDED'].includes(code);
    return personal || [41606,41607,41608,50203].includes(business) ||
      ['ENTERPRISE_MEMBER_QUOTA_EXCEEDED','ENTERPRISE_POOL_EXCEEDED','ENTERPRISE_CREDITS_EXPIRED','UPSTREAM_BALANCE_INSUFFICIENT','BILLING_CONTEXT_DENIED'].includes(code) ||
      e.code===48010 && e.reason==='STORAGE_NOT_READY';
  }
  return e.code!==-1 && (e.status>=400 && e.status<500 && ![401,408,410,429].includes(e.status) || e.status===410 && e.code===48012);
}

interface CloudNetworkError extends Error { code?:number }

export function cloudOperationMessage(e:Error):string {
  if (e instanceof CloudReadFailure) {
    if (e.failure?.message) return e.failure.message;
    switch (e.status) {
      case 401: case 403: return '当前账号无法访问这项云端服务';
      case 404: case 410: return '内容已更新，请刷新后重试';
      case 409: case 412: return '任务状态已变化，请刷新后重试';
      case 413: return '附件超过大小限制';
      case 429: return '操作过于频繁，请稍后重试';
      default: return '云端服务暂不可用，请稍后重试';
    }
  }
  const networkCode = (e as CloudNetworkError).code;
  if (networkCode === 2300028) return '请求超时，请稍后重试';
  if (networkCode === 2300006) return '网络连接失败，请检查网络';
  return /^[\u3400-\u9fff]/.test(e.message || '') ? e.message : '暂时无法完成操作，请稍后重试';
}
