import { http } from '@kit.NetworkKit';
import { accountService } from '../auth/provider';
import { InputConnection } from './RemoteInputFile';
import { businessAuthorizationExpiring, sameBusinessIdentity } from './BusinessIdentity';

interface ErrorBody { reason?:string }
export interface RemoteEnvelope { code?:number; message?:string; data?:Object; reason?:string; error?:ErrorBody }
export interface RemoteResponse { response:http.HttpResponse; envelope:RemoteEnvelope }

function activeBinding(conn:InputConnection):boolean {
  const active = AppStorage.get<InputConnection>('remoteInputConnection');
  const business = AppStorage.get<InputConnection>('businessConnection');
  return !!active && !!business && active === conn && conn.origin === business.origin && conn.accountOwner === business.owner;
}

async function renew(conn:InputConnection,rejected:string,current:()=>boolean):Promise<void> {
  if (!conn.accountOwner || !current() || !activeBinding(conn) || !accountService.refreshBusinessAuthorization)
    throw new Error('CONNECTION_NOT_READY');
  const fresh = await accountService.refreshBusinessAuthorization(conn.accountOwner,conn.origin,rejected);
  if (!fresh || fresh === rejected || !current() || !activeBinding(conn) ||
      conn.headers.Authorization !== fresh || !sameBusinessIdentity(rejected,fresh)) throw new Error('CONNECTION_NOT_READY');
}

export function sessionReadPath(path:string):boolean {
  return path === '/api/remote/v1/session-reads/query' || /^\/api\/remote\/v1\/sessions\/[A-Za-z0-9_-]{1,64}\/read$/.test(path);
}

// Only the two idempotent receipt POSTs may recover a rejected JWT like GETs.
// A new login, data generation or device invalidates the entire request.
export async function requestRemoteJson(conn:InputConnection,path:string,body?:string,
  current:()=>boolean = () => true,projection?:string):Promise<RemoteResponse> {
  const registered = !!conn.accountOwner;
  const receipt = !!body && conn.supportsSessionReads === true && sessionReadPath(path);
  const valid = ():boolean => current() && (!registered || activeBinding(conn));
  if (!valid()) throw new Error('CONNECTION_NOT_READY');
  if (registered && businessAuthorizationExpiring(conn.headers.Authorization)) {
    await renew(conn,conn.headers.Authorization,current);
  }
  for (let attempt=0;attempt<2;attempt++) {
    if (!valid()) throw new Error('CONNECTION_NOT_READY');
    const headers:Record<string,string> = {};
    Object.keys(conn.headers).forEach(k => { headers[k] = conn.headers[k]; });
    if (body) headers['Content-Type'] = 'application/json';
    if (registered && !body && path === '/api/remote/v1/capabilities') {
      headers['X-Remote-Desktop-Schedules'] = 'desktop_schedules_v1';
      headers['X-Remote-Automation-History'] = 'automation_history_v1';
    }
    if (conn.supportsSessionReads && path === '/api/remote/v1/connection-tickets') headers['X-Remote-Session-Reads'] = '1';
    if (projection) headers['X-Remote-Projection-Version'] = projection;
    const req = http.createHttp();
    let response:http.HttpResponse;
    try {
      response = await req.request(conn.origin+path,{method:body ? http.RequestMethod.POST : http.RequestMethod.GET,
        header:headers,extraData:body,usingCache:false,maxRedirects:0,connectTimeout:10000,readTimeout:15000,expectDataType:http.HttpDataType.STRING});
    } finally { req.destroy(); }
    if (!valid()) throw new Error('CONNECTION_NOT_READY');
    let envelope:RemoteEnvelope = {};
    try { envelope = (JSON.parse(response.result as string) as RemoteEnvelope) || {}; }
    catch (_) { /* Preserve HTTP status for a proxy's empty or non-JSON error. */ }
    const rejected = response.responseCode === 401 || [401,40100,40101].includes(envelope.code ?? 0);
    if (!registered || (body && !receipt) || !rejected || attempt > 0 || !headers.Authorization) return {response,envelope};
    await renew(conn,headers.Authorization,current);
  }
  throw new Error('CONNECTION_NOT_READY');
}
