import { http } from '@kit.NetworkKit';
import { accountService } from '../auth/provider';
import { InputConnection } from './RemoteInputFile';
import { businessFormsConnection } from './BusinessFormsConnection';
import { sameBusinessLogin } from './BusinessIdentity';
import { GiftError } from './DailyCheckIn';

interface Envelope { code:number; data?:Object }

export function currentGiftLogin(initial:InputConnection):InputConnection | undefined {
  const active = businessFormsConnection();
  return active && sameBusinessLogin(initial,active) ? active : undefined;
}

function authorization(conn:InputConnection):string {
  const key = Object.keys(conn.headers).find(k => k.toLowerCase() === 'authorization');
  return key ? conn.headers[key] : '';
}

async function send(origin:string,path:string,token:string,body?:string):Promise<string> {
  const req = http.createHttp();
  try {
    const headers:Record<string,string> = {'Accept':'application/json','Cache-Control':'no-store'};
    if (token) headers.Authorization = token;
    if (body) headers['Content-Type'] = 'application/json';
    const result = await req.request(origin+path,{method:body ? http.RequestMethod.POST : http.RequestMethod.GET,header:headers,
      extraData:body,maxRedirects:0,usingCache:false,maxLimit:1048576,connectTimeout:20000,readTimeout:30000,expectDataType:http.HttpDataType.STRING});
    if (result.responseCode === 401) throw new GiftError(401);
    const envelope = JSON.parse(result.result as string) as Envelope;
    if (result.responseCode !== 200 || envelope.code !== 0 || !envelope.data) throw new GiftError(envelope.code);
    return JSON.stringify(envelope.data);
  } finally { req.destroy(); }
}

export function giftRequest(initial:InputConnection,current:()=>boolean):(path:string,body?:string)=>Promise<string> {
  const active = ():InputConnection => {
    const conn = currentGiftLogin(initial);
    if (!current() || !conn) throw new Error('账号已切换');
    return conn;
  };
  return async (path:string,body?:string):Promise<string> => {
    const token = authorization(active());
    try {
      const data = await send(initial.origin,path,token,body);
      active();
      return data;
    } catch (error) {
      // Retry explicit authentication rejections once. The serialized check-in
      // (including its idempotency key) must remain identical across renewal.
      if (!(error instanceof GiftError) || ![401,40100,40101].includes(error.code) || !token) throw error as Error;
      let fresh = authorization(active());
      if (fresh === token && accountService.refreshBusinessAuthorization) {
        fresh = await accountService.refreshBusinessAuthorization(initial.owner,initial.origin,token).catch(() => '');
      }
      if (!fresh || fresh === token || authorization(active()) !== fresh) throw error as Error;
      const data = await send(initial.origin,path,fresh,body);
      active();
      return data;
    }
  };
}
