import { accountService } from '../auth/provider';
import { InputConnection } from './RemoteInputFile';
import { BusinessReadUnauthorized, historyRequest } from './RemoteHistoryRequest';
import { sameBusinessLogin } from './BusinessIdentity';

// Usage reads belong to one login, even if a concurrent request renews its
// credentials. Never replay a read under a later login to the same account.
export async function readUsage(initial:InputConnection,path:string,current:()=>boolean):Promise<string> {
  const active = ():InputConnection => {
    const next = AppStorage.get<InputConnection>('businessConnection');
    if (!current() || !next || !sameBusinessLogin(initial,next)) throw new Error('login');
    return next;
  };
  const conn = active();
  try {
    const data = await historyRequest(conn)('/api/user/'+path);
    active();
    return data;
  } catch (error) {
    if (!(error instanceof BusinessReadUnauthorized)) throw error as Error;
    const token = conn.headers.Authorization;
    if (!token) throw error;
    let fresh = active().headers.Authorization;
    if (fresh === token && accountService.refreshBusinessAuthorization) {
      fresh = await accountService.refreshBusinessAuthorization(conn.owner,conn.origin,token).catch(() => '');
    }
    const renewed = active();
    if (!fresh || token === fresh || renewed.headers.Authorization !== fresh) throw error;
    const data = await historyRequest(renewed)('/api/user/'+path);
    active();
    return data;
  }
}
