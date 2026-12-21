import { http } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { accountService } from '../auth/provider';
import { InputConnection } from './RemoteInputFile';
import { businessFormsConnection } from './BusinessFormsConnection';
import { sameBusinessLogin } from './BusinessIdentity';
import { BillingFailure, BillingReply, billingLoginExpired, billingOffline, billingRejected, billingReply } from './Billing';

function authorization(conn:InputConnection):string {
  const key = Object.keys(conn.headers).find(key => key.toLowerCase() === 'authorization');
  return key ? conn.headers[key] : '';
}

export async function requestBilling(initial:InputConnection,path:string,current:()=>boolean,body?:string):Promise<BillingReply> {
  const active = ():InputConnection => {
    const conn = businessFormsConnection();
    if (!current() || !conn || !sameBusinessLogin(initial,conn)) throw new BillingFailure(billingLoginExpired);
    return conn;
  };
  // Only an explicit authentication rejection permits replaying a create request.
  // A timeout or malformed success must instead go through order verification.
  for (let attempt = 0; attempt < 2; attempt++) {
    const conn = active();
    const token = authorization(conn);
    const headers:Record<string,string> = {'Accept':'application/json','Accept-Language':AppStorage.get<string>('appLanguage') || 'zh-Hans'};
    if (token) headers.Authorization = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json; charset=utf-8';
    const request = http.createHttp();
    let reply:BillingReply;
    try {
      const response = await request.request(conn.origin+path,{method:body === undefined ? http.RequestMethod.GET : http.RequestMethod.POST,
        header:headers,extraData:body,usingCache:false,maxRedirects:0,connectTimeout:20000,readTimeout:35000,
        maxLimit:2097152,expectDataType:http.HttpDataType.STRING});
      reply = billingReply(response.responseCode,response.result as string);
    } catch (error) {
      if ([2300005,2300006,2300007].includes((error as BusinessError).code)) throw new BillingFailure(billingOffline);
      throw error as Error;
    } finally { request.destroy(); }
    const latest = active();
    if (!billingRejected(reply)) return reply;
    if (attempt || !token) break;
    if (authorization(latest) !== token) continue;
    if (!accountService.refreshBusinessAuthorization) break;
    const fresh = await accountService.refreshBusinessAuthorization(conn.owner,conn.origin,token).catch(() => '');
    if (!fresh || fresh === token || authorization(active()) !== fresh) break;
  }
  throw new BillingFailure(billingLoginExpired);
}
