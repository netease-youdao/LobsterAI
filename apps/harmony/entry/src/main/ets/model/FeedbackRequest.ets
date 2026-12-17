import { feedbackDiagnostics } from './FeedbackDiagnostics';
import { accountService } from '../auth/provider';
import { BusinessError } from '@kit.BasicServicesKit';
import { bundleManager, common } from '@kit.AbilityKit';
import { deviceInfo, zlib } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { http } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import json from '@ohos.util.json';
import { FeedbackEnvelope, FeedbackPhoto, feedbackAuthRejected, feedbackReceipt, validateFeedbackSubmission } from './FeedbackDraft';
import { InputConnection } from './RemoteInputFile';

export async function submitFeedback(ctx:common.UIAbilityContext,conn:InputConnection,current:() => boolean,requestId:string,
  category:string,content:string,photos:FeedbackPhoto[],logs:boolean,stage:(value:string)=>void):Promise<string> {
  validateFeedbackSubmission(requestId,category,content,photos);
  if (!current()) throw new Error('账号已变化，请重新填写反馈');
  const headers:Record<string,string> = {'Content-Type':'multipart/form-data','Accept':'application/json',
    'Accept-Language':AppStorage.get<string>('appLanguage') || 'zh-Hans'};
  Object.keys(conn.headers).forEach(key => { if (key.toLowerCase() === 'authorization') { headers['Authorization'] = conn.headers[key]; } });
  // The local forms preview is the only session without a business bearer.
  const sample = conn.owner === 'sample-forms' && conn.origin === 'http://127.0.0.1:18748';
  if (!sample && !/^Bearer \S+$/i.test(headers['Authorization'] || '')) throw new Error('登录已失效，请重新登录后提交');
  const version = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT).versionName;
  if (!version?.trim() || version.length > 64) throw new Error('提交失败，请稍后重试');
  const field = (name:string,value:string):http.MultiFormData => {
    const part:http.MultiFormData = {name:name,contentType:'text/plain; charset=utf-8',data:value};
    return part;
  };
  const parts:http.MultiFormData[] = [field('requestId',requestId),field('category',category),field('content',content.trim()),
    field('clientVersion',version),field('platform','harmony'),field('includeLogs',String(logs))];
  const prefix = ctx.cacheDir+'/feedback-'+util.generateRandomUUID();
  const report = prefix+'.json';
  const archive = prefix+'.zip';
  try {
    photos.forEach((photo,index) => {
      parts.push({name:'images',remoteFileName:'image-'+(index+1)+'.'+photo.extension,
        contentType:'image/'+(photo.extension==='jpg' ? 'jpeg' : photo.extension),data:photo.bytes});
    });
    if (logs) {
      stage('正在打包诊断日志…');
      let size:number;
      try {
        const file = await fileIo.open(report,fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY);
        try {
          const events = await feedbackDiagnostics.snapshot(conn);
          await fileIo.write(file.fd,JSON.stringify({events,platform:'harmony',clientVersion:version,deviceType:deviceInfo.deviceType,
            apiVersion:deviceInfo.sdkApiVersion}));
        } finally { await fileIo.close(file); }
        await zlib.compressFile(report,archive,{});
        size = (await fileIo.stat(archive)).size;
        if (size === 0) throw new Error('Empty archive');
      } catch (_) { throw new Error('诊断日志打包失败，请重试或取消附上日志'); }
      if (size > 50*1024*1024) throw new Error('诊断日志超过 50 MB，请取消附上日志后提交');
      parts.push({name:'logs',remoteFileName:'diagnostics.zip',contentType:'application/zip',filePath:archive});
    }
    if (!current()) { throw new Error('账号已变化，请重新填写反馈'); }
    // A rejected token can be replaced once. Reuse the exact multipart body and request ID.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!current()) throw new Error('账号已变化，请重新填写反馈');
      const req = http.createHttp();
      try {
        stage('正在提交反馈…');
        const result = await req.request(conn.origin+'/api/feedback',{header:headers,method:http.RequestMethod.POST,
          multiFormDataList:parts,usingCache:false,maxRedirects:0,maxLimit:1048576,readTimeout:120000,connectTimeout:20000,
          expectDataType:http.HttpDataType.STRING}).catch((e:BusinessError) => {
            if (e.code===2300028) throw new Error('提交超时，请稍后重试');
            if ([2300005,2300006,2300007,2300052,2300055,2300056].includes(e.code)) throw new Error('网络连接失败，请检查网络后重试');
            throw new Error('提交失败，请稍后重试');
          });
        let envelope:FeedbackEnvelope | undefined;
        try {
          envelope = json.parse(result.result as string,undefined,{bigIntMode:json.BigIntMode.ALWAYS_PARSE_AS_BIGINT}) as FeedbackEnvelope;
        } catch (_) { /* HTTP status still identifies expired sessions and rate limits. */ }
        if (!current()) throw new Error('账号已变化，请重新填写反馈');
        feedbackDiagnostics.record(conn,'feedback_response',result.responseCode,
          envelope?.code === undefined ? undefined : Number(envelope.code));
        if (attempt === 0 && feedbackAuthRejected(result.responseCode,envelope) && headers['Authorization'] &&
          accountService.refreshBusinessAuthorization) {
          const rejected = headers['Authorization'];
          const fresh = await accountService.refreshBusinessAuthorization(conn.owner,conn.origin,rejected).catch(() => '');
          if (!current()) throw new Error('账号已变化，请重新填写反馈');
          if (!/^Bearer \S+$/i.test(fresh) || fresh === rejected) throw new Error('登录已失效，请重新登录后提交');
          headers['Authorization'] = fresh;
          continue;
        }
        return feedbackReceipt(result.responseCode,envelope);
      } finally { req.destroy(); }
    }
    throw new Error('登录已失效，请重新登录后提交');
  } finally {
    if (logs) {
      for (const path of [archive,report]) {
        try { if (await fileIo.access(path)) { await fileIo.unlink(path); } } catch (_) { console.warn('诊断临时文件清理失败'); }
      }
    }
  }
}
