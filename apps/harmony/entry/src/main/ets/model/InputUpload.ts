interface Rule { category:string; extensions:string[]; inputAllowed:boolean; maxFileBytes:string }
interface UploadLimits { maxInputCount:number; maxInputBytes:string; maxImageBytes:string; maxImageFrameBytes:string }
interface PolicyFeatures { inputUpload:boolean }
interface Usage { uploadRemainingBytes:string }
export interface UploadPolicy { policyVersion:string; features:PolicyFeatures; types:Rule[]; limits:UploadLimits; usage:Usage }
export interface InputFileInfo { name:string; size:number; image:boolean }
export interface UploadedInput { kind:string; assetId:string; version:string; intent:string }
export interface Allocation { assetId:string; partBytes:string; partCount:number; completedParts?:number[] }

export function validateUpload(files:InputFileInfo[],policy:UploadPolicy):number {
  if (!policy.features?.inputUpload || !policy.policyVersion) { throw new Error('当前环境尚未开启附件上传。'); }
  if (!(files.length > 0 && files.length <= policy.limits?.maxInputCount)) { throw new Error('附件数量超过当前电脑允许的上限。'); }
  let total = 0;
  let images = 0;
  let frames = 0;
  for (const file of files) {
    const dot = file.name.lastIndexOf('.');
    const ext = dot >= 0 ? file.name.slice(dot+1).toLowerCase() : '';
    const rule = policy.types?.find(item => item.inputAllowed && item.extensions?.some(s => s.toLowerCase() === ext));
    if (!rule || file.image && rule.category !== 'image') { throw new Error('所选附件类型暂不支持。'); }
    if (!Number.isSafeInteger(file.size) || !(file.size > 0 && file.size <= Number(rule.maxFileBytes))) {
      throw new Error('单个附件大小超过当前电脑允许的上限。');
    }
    total += file.size;
    if (file.image) { images += file.size; frames += 4*Math.ceil(file.size/3); }
  }
  if (!(total <= Number(policy.limits.maxInputBytes) && total <= Number(policy.usage?.uploadRemainingBytes))) {
    throw new Error('附件总大小或上传额度超过当前限制。');
  }
  if (!(images <= Number(policy.limits.maxImageBytes) && frames <= Number(policy.limits.maxImageFrameBytes))) {
    throw new Error('图片总大小超过当前电脑允许的上限。');
  }
  return total;
}
export function uploadPartSize(asset:Allocation,size:number):number {
  const part = Number(asset.partBytes);
  if (!asset.assetId || !Number.isInteger(part) || part < 1 || part > 16*1024*1024 ||
    asset.partCount !== Math.ceil(size/part) || asset.completedParts?.some(n => !Number.isInteger(n) || n < 1 || n > asset.partCount)) {
    throw new Error('附件上传状态异常，请重新选择后重试。');
  }
  return part;
}
