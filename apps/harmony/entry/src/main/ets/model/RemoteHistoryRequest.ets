import { feedbackDiagnostics } from './FeedbackDiagnostics';
import { retireChangedTarget } from './RemoteSyncTarget';
import { requestRemoteJson, RemoteEnvelope } from './RemoteJsonRequest';
import { personalProfilePath, teamProfilePath } from './Workspace';
import json from '@ohos.util.json';
import { InputConnection } from './RemoteInputFile';
import { systemDateTime } from '@kit.BasicServicesKit';
import { RemoteCatalogRequestGate, SnapshotRateLimit } from './RemoteReadRetry';
import { HistoryBaselineRequired, HistoryGet, HistoryPage, HistoryReadRoute, HistorySyncPending, UnsupportedReadView } from './RemoteHistory';

interface HistoryError { code?:number; data?:RetryData }
interface RetryData { retryAfterMs?:number }
interface CatalogReadItem { lastReadRunId?:string }
interface SessionReadData { items?:CatalogReadItem[]; session?:CatalogReadItem }

export class HistoryReadFailure extends Error {
  readonly code:number;
  constructor(code:number) { super('会话读取失败'); this.code = code; }
}

export class BusinessReadUnauthorized extends Error {}

export class SessionReadUnavailable extends Error {
  revoked:boolean;
  constructor(revoked:boolean) {
    super(revoked ? '会话访问权限已失效' : '会话已不存在');
    this.revoked = revoked;
  }
}

const catalogs = new WeakMap<InputConnection,RemoteCatalogRequestGate>();
export function historyRequest(connection:InputConnection, sessionRead:boolean = false,
  current:()=>boolean = () => true): HistoryGet {
  const read = async (path:string): Promise<string> => {
    const catalog = path.startsWith('/api/remote/v1/sessions?');
    const readState = catalog && connection.supportsSessionReads === true;
    const reply = await requestRemoteJson(connection,readState ? path+'&readState=1' : path,undefined,current);
    const response = reply.response, envelope = reply.envelope;
    if (path === personalProfilePath || path === teamProfilePath) feedbackDiagnostics.record(connection,'profile_response',response.responseCode);
    else if (path.startsWith('/api/remote/')) feedbackDiagnostics.record(connection,'remote_response',response.responseCode);
    if (response.responseCode === 401 || [401,40100,40101].includes(envelope.code ?? 0)) throw new BusinessReadUnauthorized();
    if (response.responseCode !== 200 || (envelope.code ?? 0) !== 0) {
      if (catalog) {
        if (response.responseCode === 403 || envelope.code === 47002) throw new SessionReadUnavailable(true);
        if (path.includes('&cursor=') && (response.responseCode === 410 || envelope.code === 47008 || envelope.code === 47015)) {
          throw new HistoryBaselineRequired();
        }
      }
      if (response.responseCode >= 400 && response.responseCode < 500) {
        if (response.responseCode === 429 && (sessionRead || catalog)) {
          throw new SnapshotRateLimit(response.result as string,response.header as Record<string,string>);
        }
        if (sessionRead && response.responseCode === 403) throw new SessionReadUnavailable(true);
        const error = envelope as HistoryError;
        retireChangedTarget(connection,response.responseCode,error.code);
        if (sessionRead && path.includes('beforeCursor=') && (error.code === 47008 || error.code === 47015)) {
          throw new HistoryBaselineRequired();
        }
        if (sessionRead && (error.code === 47010 || error.code === 47002)) throw new SessionReadUnavailable(error.code === 47002);
        if (path.includes('/read-view?') && error.code === 47017) throw new UnsupportedReadView();
        if (response.responseCode === 409 && error.code === 47014) throw new HistorySyncPending(error.data?.retryAfterMs ?? 2000);
      }
      throw new HistoryReadFailure(envelope.code ?? 0);
    }
    if (!envelope.data) { throw new Error('会话响应缺少 data'); }
    if (path === teamProfilePath) {
      // The standard JSON decoder rounds enterprise IDs above Number.MAX_SAFE_INTEGER.
      const profile = json.parse(response.result as string,undefined,{bigIntMode:json.BigIntMode.PARSE_AS_BIGINT}) as RemoteEnvelope;
      return json.stringify(profile.data!);
    }
    // Only negotiated catalog reads are authoritative about another client's receipt.
    const data = envelope.data as SessionReadData;
    if (catalog && Array.isArray(data.items)) {
      for (const item of data.items) {
        if (item && typeof item === 'object' && (!readState || typeof item.lastReadRunId !== 'string')) item.lastReadRunId = undefined;
      }
    } else if (/^\/api\/remote\/v[12]\/sessions\//.test(path) && data.session && typeof data.session === 'object') {
      data.session.lastReadRunId = undefined;
    }
    return JSON.stringify(envelope.data);
  };
  return (path:string):Promise<string> => {
    if (!path.startsWith('/api/remote/v1/sessions?')) return read(path);
    let gate = catalogs.get(connection);
    if (!gate) {
      gate = new RemoteCatalogRequestGate(() => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
        (ms:number) => new Promise<void>(resolve => setTimeout(resolve,ms)));
      catalogs.set(connection,gate);
    }
    return gate.execute(current,() => read(path));
  };
}

const routes = new WeakMap<InputConnection,HistoryReadRoute>();
export function readDesktopHistory(conn:InputConnection,session:string,device:string,before:string,previousRoute?:string):Promise<HistoryPage> {
  let route = routes.get(conn);
  if (!route) { route = new HistoryReadRoute(conn.supportsReadView === true); routes.set(conn,route); }
  return route.read(historyRequest(conn,true),session,device,before,previousRoute);
}
