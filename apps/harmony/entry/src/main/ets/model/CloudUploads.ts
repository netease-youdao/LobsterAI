interface CloudFileType { inputAllowed:boolean; extensions:string[]; maxFileBytes:number|string }
export interface CloudFilePolicy { maxFileBytes?:number|string; maxInputBytes?:number|string; maxInputFiles?:number; fileTypes?:CloudFileType[] }
export interface CloudInputAsset { assetId:string; version:string; sha256:string }
interface FileInfo { name:string; size:number }
interface UploadState { uploadId:string; uploadStatus:string; asset?:CloudInputAsset; missingParts?:number[]; partBytes:number; partCount:number }
interface PartReceipt { received:boolean; uploadId:string; sha256:string; partNo:number }
export function validateCloudFiles(files:FileInfo[],policy:CloudFilePolicy,english:boolean = false):void {
  if (!files.length || files.length>Number(policy.maxInputFiles) || !Number.isSafeInteger(policy.maxInputFiles)) throw new Error('附件数量或大小超过限制');
  const label = (size:number):string => {
    if (size<1000) return String(size)+(english ? (size===1 ? ' byte' : ' bytes') : ' 字节');
    if (size<1000000) return String(Math.round(size/1000))+' KB';
    return size<1000000000 ? String(Math.round(size/100000)/10)+' MB' : String(Math.round(size/100000000)/10)+' GB';
  };
  let total = 0;
  for (const file of files) {
    let max = Number(policy.maxFileBytes);
    if (policy.fileTypes) {
      const dot = file.name.lastIndexOf('.');
      const ext = dot<0 ? '' : file.name.slice(dot+1).toLowerCase();
      const rule = policy.fileTypes.find(row => row.inputAllowed && row.extensions.some(e => e.toLowerCase()===ext));
      if (!rule) throw new Error('所选附件类型暂不支持。');
      max = Math.min(max,Number(rule.maxFileBytes));
    }
    if (!Number.isSafeInteger(file.size) || file.size<=0) throw new Error('无法读取所选附件，请重新选择。');
    if (!Number.isSafeInteger(max)) throw new Error('附件数量或大小超过限制');
    if (file.size>max) throw new Error(english ? 'File '+file.name+' exceeds the single attachment limit of '+label(max)+'. Remove or replace it.' :
      '文件 '+file.name+' 超过单个附件上限 '+label(max)+'，请移除或更换文件。');
    total += file.size;
    const limit = Number(policy.maxInputBytes);
    if (!Number.isSafeInteger(limit)) throw new Error('附件数量或大小超过限制');
    if (total>limit) throw new Error(english ? 'Attachments exceed the total size limit of '+label(limit)+'. Remove some files before sending.' :
      '附件总大小超过 '+label(limit)+'，请移除部分文件后发送。');
  }
}

export interface CloudUploadTarget { taskId?:string; catalogVersion?:string; executionMode?:string }
export interface CloudUploadSpec extends FileInfo { mime:string; hash:string; draft:string; createId:string; completeId:string; target?:CloudUploadTarget }
export interface CloudUploadIO {
  allocated?:(id:string)=>void;
  json:(path:string,body?:string)=>Promise<string>;
  part:(path:string,offset:number,length:number)=>Promise<CloudPart>;
  wait:()=>Promise<void>;
}
export interface CloudPart { hash:string; receipt:string }
export async function uploadCloudAsset(file:CloudUploadSpec,io:CloudUploadIO):Promise<CloudInputAsset> {
  let state = JSON.parse(await io.json('assets/uploads',JSON.stringify({fileName:file.name,mimeType:file.mime,sizeBytes:String(file.size),
    sha256:file.hash,draftId:file.draft,requestId:file.createId,target:file.target}))) as UploadState;
  const id = state.uploadId;
  if (typeof id!=='string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('附件上传状态异常，请重新选择后重试。');
  io.allocated?.(id);
  const route = 'assets/uploads/'+id;
  for (let attempt=0;attempt<120;attempt++) {
    if (state.uploadId!==id) throw new Error('附件上传状态异常，请重新选择后重试。');
    if (state.uploadStatus==='ready') {
      const asset = state.asset;
      if (!asset?.assetId || !asset.version || asset.sha256!==file.hash) throw new Error('附件校验失败');
      return {assetId:asset.assetId,version:asset.version,sha256:asset.sha256};
    }
    if (state.uploadStatus==='uploading' && state.missingParts) {
      const size = Number(state.partBytes), count = Number(state.partCount);
      if (!Number.isInteger(size) || size<1 || size>16777216 || count!==Math.ceil(file.size/size)) throw new Error('附件分片大小无效');
      for (const n of state.missingParts) {
        if (!Number.isInteger(n) || n<1 || n>count) throw new Error('附件分片编号无效');
        const offset = (n-1)*size;
        const part = await io.part(route+'/parts/'+n,offset,Math.min(size,file.size-offset));
        const ack = JSON.parse(part.receipt) as PartReceipt;
        if (ack.received!==true || ack.uploadId!==id || ack.partNo!==n || ack.sha256!==part.hash) throw new Error('附件分片回执不匹配');
      }
      await io.json(route+'/complete',JSON.stringify({requestId:file.completeId,sha256:file.hash}));
    } else if (state.uploadStatus!=='verifying' && state.uploadStatus!=='uploading') throw new Error('附件上传失败，请重新选择');
    await io.wait();
    state = JSON.parse(await io.json(route)) as UploadState;
  }
  throw new Error('附件仍在校验，请稍后重试');
}

export interface UploadAttempt { createId:string; completeId:string }

export class CloudDraftUploads {
  attempts:Map<string,UploadAttempt> = new Map();
  private ids:Set<string> = new Set();
  private discarded:boolean = false;
  private release?:(id:string)=>void;

  track(id:string):void {
    if (this.ids.has(id)) return;
    this.ids.add(id);
    if (this.discarded) this.release?.(id);
  }

  discard(release?:(id:string)=>void):void {
    if (this.discarded) return;
    this.discarded = true;
    this.release = release;
    this.attempts.clear();
    if (release) this.ids.forEach(release);
  }
}
