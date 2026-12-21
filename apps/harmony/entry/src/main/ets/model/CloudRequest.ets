import { CloudReadFailure,cloudResponseFailure } from './CloudFailure';
import { http } from '@kit.NetworkKit';
import { businessFormsConnection } from './BusinessFormsConnection';
import { sameBusinessLogin } from './BusinessIdentity';
import { accountService } from '../auth/provider';
import { InputConnection } from './RemoteInputFile';
import { util } from '@kit.ArkTS';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { CloudRead,CloudContentRef } from './CloudTasks';

interface Envelope { code:number; data:Object }
export { CloudReadFailure,turnRejected } from './CloudFailure';

// Publishing the renewed connection wakes list and search observers. Their new
// reads must not start a second refresh cycle if the new credential is rejected.
const renewedAt = new WeakMap<InputConnection,number>();

function currentCloudConnection(initial:InputConnection):InputConnection {
  const now = businessFormsConnection();
  if (!now || !sameBusinessLogin(initial,now)) throw new Error('账号已切换');
  return now;
}

function authorization(conn:InputConnection):string {
  const auth = Object.keys(conn.headers).find(k => k.toLowerCase() === 'authorization') || '';
  return conn.headers[auth] || '';
}

async function recoverRead(sent:InputConnection,rejected:string):Promise<boolean> {
  const now = currentCloudConnection(sent);
  if (now !== sent) return authorization(now) !== rejected;
  const last = renewedAt.get(sent);
  if (!rejected || !accountService.refreshBusinessAuthorization || (last !== undefined && Date.now()-last < 30000)) return false;
  const fresh = await accountService.refreshBusinessAuthorization(sent.owner,sent.origin,rejected).catch(() => '');
  const latest = currentCloudConnection(sent);
  if (!fresh || fresh === rejected || fresh !== authorization(latest)) return false;
  renewedAt.set(latest,Date.now());
  return true;
}

export async function withCloudReadAuthorization<T>(initial:InputConnection,read:(sent:InputConnection)=>Promise<T>):Promise<T> {
  const sent = currentCloudConnection(initial);
  const token = authorization(sent);
  try {
    return await read(sent);
  } catch (e) {
    if (!(e instanceof CloudReadFailure) || e.status !== 401 || !await recoverRead(sent,token)) throw e as Error;
    return read(currentCloudConnection(initial));
  }
}

export function cloudRead(conn:InputConnection,errorContractV2:boolean = false):CloudRead {
  return async (path:string,environment:string,body?:string,ref?:CloudContentRef,imageGeneration:boolean = true):Promise<string> => {
    const contractV2 = errorContractV2 && !!body && /^tasks(?:\/[a-zA-Z0-9_-]+\/runs)?$/.test(path);
    const request = async (sent:InputConnection):Promise<string> => {
      const token = authorization(sent);
      const headers:Record<string,string> = {'Accept':ref?.format === 'text' ? 'text/plain' : 'application/json','Cache-Control':'no-store',
        'Accept-Language':AppStorage.get<string>('appLanguage') || 'zh-Hans','X-LobsterAI-Client-Capabilities':imageGeneration ? 'cloud-model-presets-v1,cloud-image-generation-v1' : 'cloud-model-presets-v1'};
      if (contractV2) headers['X-Cloud-Error-Contract'] = '2';
      if (body) headers['Content-Type'] = 'application/json';
      if (token) headers['Authorization'] = token;
      if (environment) headers['X-Cloud-Environment-Id'] = environment;
      const req = http.createHttp();
      try {
        const r = await req.request(sent.origin+'/api/cloud/v1/'+path,{method:body ? http.RequestMethod.POST : http.RequestMethod.GET,extraData:body,header:headers,maxRedirects:0,usingCache:false,
          // A 401 envelope can be larger than a short referenced body. Verify the exact byte count below.
          maxLimit:ref ? Math.max(65536,Number(ref.sizeBytes)+1) : 8388608,readTimeout:30000,expectDataType:ref ? http.HttpDataType.ARRAY_BUFFER : http.HttpDataType.STRING});
        const current = currentCloudConnection(sent);
        if (body && authorization(current) !== token) throw new Error('账号已切换');
        if (r.responseCode < 200 || r.responseCode >= 300) {
          throw cloudResponseFailure(r.responseCode,typeof r.result==='string' ? r.result : '',contractV2);
        }
        if (ref) {
          const bytes = new Uint8Array(r.result as ArrayBuffer);
          if (bytes.length !== Number(ref.sizeBytes)) throw new Error('正文大小不匹配');
          const digest = cryptoFramework.createMd('SHA256');
          await digest.update({data:bytes});
          const hash = Array.from<number>((await digest.digest()).data).map((n:number) => n.toString(16).padStart(2,'0')).join('');
          currentCloudConnection(sent);
          if (hash !== ref.sha256) throw new Error('正文校验失败');
          return util.TextDecoder.create('utf-8').decodeToString(bytes);
        }
        const e = JSON.parse(r.result as string) as Envelope;
        if (e.code !== 0 || !e.data) throw cloudResponseFailure(r.responseCode,r.result as string,contractV2);
        return JSON.stringify(e.data);
      } finally { req.destroy(); }
    };
    return body ? request(currentCloudConnection(conn)) : withCloudReadAuthorization(conn,request);
  };
}
