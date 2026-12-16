import { analytics } from './AppAnalytics';
import { fileIo,fileUri } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { HomeAttachment } from './Conversation';
import { withUploadImages } from './UploadImages';
import { PreparedDraft, RemoteDraftFiles } from './RemoteDraftFiles';
import { attachmentFileName } from './HomeAttachmentPolicy';
import { videoMime } from './DownloadedVideoPolicy';
import { InputConnection } from './RemoteInputFile';
import { settingsRequest } from './AgentSettingsRequest';
import { Allocation,InputFileInfo,UploadPolicy,UploadedInput,uploadPartSize,validateUpload } from './InputUpload';

interface LocalInput extends InputFileInfo { uri:string; id:string; bytes?:ArrayBuffer }
interface ReadyAsset { assetId:string; version:string; status:string }
export function hex(bytes:Uint8Array):string { return Array.from<number>(bytes).map(n => n.toString(16).padStart(2,'0')).join(''); }
export function mime(name:string):string {
  if (/\.jpe?g$/i.test(name)) return 'image/jpeg';
  const video = videoMime(name);
  if (name.includes('.') && video.startsWith('video/')) return video;
  try {
    const type = uniformTypeDescriptor.getUniformDataTypeByFilenameExtension(name.slice(name.lastIndexOf('.')));
    return uniformTypeDescriptor.getTypeDescriptor(type)?.mimeTypes?.[0] || 'application/octet-stream';
  } catch (_) { return 'application/octet-stream'; }
}
export async function readPart(fd:number,length:number):Promise<ArrayBuffer> {
  const buffer = new ArrayBuffer(length);
  let count = await fileIo.read(fd,buffer);
  while (count < length) {
    const rest = new ArrayBuffer(length-count);
    const n = await fileIo.read(fd,rest);
    if (!n) { throw new Error('附件内容已变化，请重新选择。'); }
    new Uint8Array(buffer).set(new Uint8Array(rest,0,n),count); count += n;
  }
  return buffer;
}
export async function uploadInputs(conn:InputConnection,device:string,draftId:string,items:HomeAttachment[],
  current:()=>boolean,progress:(done:number,total:number)=>void,cacheDir:string,resume:boolean = false,drafts?:RemoteDraftFiles):Promise<UploadedInput[]> {
  const operation = items.length ? analytics.begin('file_action',{
    operation:resume ? 'resume_upload' : 'upload',resource_source:'input_attachment',attachment_count:String(items.length)}) : undefined;
  try {
    const send = (files:PreparedDraft[]):Promise<UploadedInput[]> => uploadPreparedInputs(conn,device,draftId,files,current,progress);
    const result = drafts ? await send(await drafts.prepare(items,cacheDir,current)) :
      await withUploadImages<UploadedInput[]>(items,cacheDir,current,send);
    operation?.success();
    return result;
  } catch (e) {
    if (current()) operation?.failure(e as Error);
    else operation?.finish('cancelled');
    throw e as Error;
  }
}
async function uploadPreparedInputs(conn:InputConnection,device:string,draftId:string,items:PreparedDraft[],
  current:()=>boolean,progress:(done:number,total:number)=>void):Promise<UploadedInput[]> {
  const check = ():void => { if (!current()) { throw new Error('附件上传已取消'); } };
  const request = settingsRequest(conn,current);
  const policy = JSON.parse(await request('/api/remote/v1/file-policy?deviceId='+encodeURIComponent(device))) as UploadPolicy;
  const files:LocalInput[] = [];
  for (const item of items) {
    check();
    const name = attachmentFileName(item.fileName || '',item.fileName || new fileUri.FileUri(item.uri).name);
    if (item.bytes) {
      files.push({size:item.bytes.byteLength,image:item.image,id:item.id,uri:item.uri,name,bytes:item.bytes});
    } else {
      const f = await fileIo.open(item.uri,fileIo.OpenMode.READ_ONLY);
      try { files.push({size:(await fileIo.stat(f.fd)).size,image:item.image,id:item.id,uri:item.uri,name}); }
      finally { await fileIo.close(f); }
    }
  }
  const total = validateUpload(files,policy);
  let done = 0;
  const headers:Record<string,string> = {};
  Object.keys(conn.headers).forEach(k => { headers[k] = conn.headers[k]; });
  headers['X-Remote-File-Policy-Version'] = policy.policyVersion;
  const scoped:InputConnection = {origin:conn.origin,owner:conn.owner,headers};
  const post = settingsRequest(scoped,current);
  const results:UploadedInput[] = [];
  for (const item of files) {
    check();
    const md = cryptoFramework.createMd('SHA256');
    if (item.bytes) {
      await md.update({data:new Uint8Array(item.bytes)});
    } else {
      const original = await fileIo.open(item.uri,fileIo.OpenMode.READ_ONLY);
      try {
        for (let n=0;n<item.size;n+=1048576) {
          check(); await md.update({data:new Uint8Array(await readPart(original.fd,Math.min(1048576,item.size-n)))});
        }
      } finally { await fileIo.close(original); }
    }
    const sha256 = hex((await md.digest()).data);
    const keyHash = cryptoFramework.createMd('SHA256');
    await keyHash.update({data:util.TextEncoder.create().encodeInto(JSON.stringify([draftId,item.id,sha256]))});
    const key = hex((await keyHash.digest()).data);
    const uploadRequestId = key.slice(0,8)+'-'+key.slice(8,12)+'-4'+key.slice(13,16)+'-8'+key.slice(17,20)+'-'+key.slice(20,32);
    const asset = JSON.parse(await post('/api/remote/v1/devices/'+encodeURIComponent(device)+'/input-assets',
      JSON.stringify({uploadRequestId,source:'mobile_draft',draftId,fileName:item.name,mimeType:mime(item.name),
        sizeBytes:String(item.size),sha256}))) as Allocation;
    const part = uploadPartSize(asset,item.size);
    const path = '/api/remote/v1/input-assets/'+encodeURIComponent(asset.assetId);
    const source = item.bytes ? undefined : await fileIo.open(item.uri,fileIo.OpenMode.READ_ONLY);
    try {
      for (let n=1;n<=asset.partCount;n++) {
        check();
        const length = Math.min(part,item.size-(n-1)*part);
        const start = (n-1)*part;
        const data = item.bytes ? item.bytes.slice(start,start+length) : await readPart(source!.fd,length);
        if (!asset.completedParts?.includes(n)) {
          const digest = cryptoFramework.createMd('SHA256');
          await digest.update({data:new Uint8Array(data)});
          const partHeaders:Record<string,string> = {};
          Object.keys(headers).forEach(k => { partHeaders[k] = headers[k]; });
          partHeaders['Content-Type'] = 'application/octet-stream';
          partHeaders['X-Content-SHA256'] = hex((await digest.digest()).data);
          check();
          const req = http.createHttp();
          try {
            const response = await req.request(conn.origin+path+'/parts/'+n,{method:http.RequestMethod.PUT,header:partHeaders,
              extraData:data,maxRedirects:0,connectTimeout:10000,readTimeout:30000,usingCache:false});
            if (response.responseCode < 200 || response.responseCode >= 300) { throw new Error('附件上传失败，请稍后重试。'); }
          } finally { req.destroy(); }
        }
        check(); done += length; progress(done,total);
      }
    } finally { if (source) await fileIo.close(source); }
    const ready = JSON.parse(await post(path+'/complete',JSON.stringify({sha256}))) as ReadyAsset;
    if (ready.assetId !== asset.assetId || ready.status !== 'ready' || !ready.version) { throw new Error('附件上传状态异常，请重新选择后重试。'); }
    results.push({kind:'uploaded_asset',assetId:ready.assetId,version:ready.version,intent:item.image ? 'image':'file'});
  }
  return results;
}
