import { analytics } from './AppAnalytics';
import { fileIo,fileUri } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';
import { HomeAttachment } from './Conversation';
import { withUploadImages } from './UploadImages';
import { attachmentFileName } from './HomeAttachmentPolicy';
import { InputConnection } from './RemoteInputFile';
import { mime,readPart,hex } from './RemoteInputUpload';
import { CloudReadFailure,cloudRead } from './CloudRequest';
import { CloudUploadTarget,CloudDraftUploads,CloudPart,CloudInputAsset,CloudFilePolicy,uploadCloudAsset,validateCloudFiles } from './CloudUploads';

interface LocalFile { name:string; size:number; uri:string; itemId:string }
interface PartEnvelope {code:number; data:Object}
interface MeasuredFile { name:string; size:number }
export async function cloudLocalFiles(items:HomeAttachment[],current:()=>boolean,cacheDir:string):Promise<MeasuredFile[]> {
  return withUploadImages<MeasuredFile[]>(items,cacheDir,current,async files => {
    const measured = await preparedFiles(files,current);
    return measured.map((file:LocalFile):MeasuredFile => ({name:file.name,size:file.size}));
  });
}
async function preparedFiles(items:HomeAttachment[],current:()=>boolean):Promise<LocalFile[]> {
  const files:LocalFile[] = [];
  for (const item of items) {
    if (!current()) throw new Error('当前输入已变化');
    const fd = await fileIo.open(item.uri,fileIo.OpenMode.READ_ONLY);
    try { files.push({name:attachmentFileName(item.fileName || '',new fileUri.FileUri(item.uri).name),size:(await fileIo.stat(fd.fd)).size,uri:item.uri,itemId:item.id}); }
    finally { await fileIo.close(fd); }
  }
  return files;
}
export async function uploadCloudInputs(conn:InputConnection,environment:string,target:CloudUploadTarget|undefined,policy:CloudFilePolicy,
  draft:string,items:HomeAttachment[],staged:CloudDraftUploads,current:()=>boolean,english:boolean,cacheDir:string,page:string = 'cloud_new'):Promise<CloudInputAsset[]> {
  return withUploadImages<CloudInputAsset[]>(items,cacheDir,current,
    files => uploadPreparedCloudInputs(conn,environment,target,policy,draft,files,staged,current,english,page));
}
async function uploadPreparedCloudInputs(conn:InputConnection,environment:string,target:CloudUploadTarget|undefined,policy:CloudFilePolicy,
  draft:string,items:HomeAttachment[],staged:CloudDraftUploads,current:()=>boolean,english:boolean,page:string):Promise<CloudInputAsset[]> {
  const check = ():void => { if (!current()) throw new Error('当前输入已变化'); };
  const request = cloudRead(conn);
  const files = await preparedFiles(items,current);
  try {
    validateCloudFiles(files,policy,english);
  } catch (e) {
    analytics.record('file_action',{operation:'validate',page,attachment_count:String(files.length),outcome:'blocked',reason_code:'invalid_input'});
    throw e as Error;
  }
  analytics.record('file_action',{operation:'validate',page,attachment_count:String(files.length),outcome:'accepted'});
  const assets:CloudInputAsset[] = [];
  for (const file of files) {
    const fd = await fileIo.open(file.uri,fileIo.OpenMode.READ_ONLY);
    try {
      const digest = cryptoFramework.createMd('SHA256');
      for (let offset=0;offset<file.size;offset+=1048576) {
        check(); await digest.update({data:new Uint8Array(await readPart(fd.fd,Math.min(1048576,file.size-offset)))});
      }
      const hash = hex((await digest.digest()).data);
      const key = JSON.stringify([target,file.itemId,hash]);
      check();
      const attempt = staged.attempts.get(key) || {createId:util.generateRandomUUID(),completeId:util.generateRandomUUID()};
      staged.attempts.set(key,attempt);
      try {
        assets.push(await uploadCloudAsset({name:file.name,size:file.size,mime:mime(file.name),hash,draft,createId:attempt.createId,
          completeId:attempt.completeId,target},{
          allocated:(id:string) => staged.track(id),
          json:async (path,body) => { check(); return request(path,environment,body); },
          part:async (path,offset,length):Promise<CloudPart> => {
            check();
            fileIo.lseek(fd.fd,offset,fileIo.WhenceType.SEEK_SET);
            const bytes = await readPart(fd.fd,length);
            const md = cryptoFramework.createMd('SHA256');
            await md.update({data:new Uint8Array(bytes)});
            const partHash = hex((await md.digest()).data);
            const headers:Record<string,string> = {};
            Object.keys(conn.headers).forEach(k => { headers[k] = conn.headers[k]; });
            headers['Content-Type'] = 'application/octet-stream';
            headers['X-Cloud-Environment-Id'] = environment;
            headers['X-Content-SHA256'] = partHash;
            const req = http.createHttp();
            try {
              check();
              const response = await req.request(conn.origin+'/api/cloud/v1/'+path,{method:http.RequestMethod.PUT,header:headers,
                extraData:bytes,maxRedirects:0,usingCache:false,maxLimit:8388608,readTimeout:30000,expectDataType:http.HttpDataType.STRING});
              check();
              if (response.responseCode<200 || response.responseCode>=300) throw new CloudReadFailure(response.responseCode);
              const envelope = JSON.parse(response.result as string) as PartEnvelope;
              if (envelope.code!==0) throw new Error('附件上传失败，请稍后重试。');
              return {hash:partHash,receipt:JSON.stringify(envelope.data)};
            } finally { req.destroy(); }
          },
          wait:():Promise<void> => new Promise<void>(resolve => setTimeout(resolve,500))
        }));
      } catch (e) {
        if (e instanceof CloudReadFailure && [404,410,422].includes(e.status)) staged.attempts.delete(key);
        throw e as Error;
      }
    } finally { await fileIo.close(fd); }
  }
  check(); return assets;
}
