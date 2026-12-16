import { util } from '@kit.ArkTS';
import json from '@ohos.util.json';
import { InputConnection } from './RemoteInputFile';

interface BusinessClaims {
  sub?:string;
  accountMode?:string;
  enterpriseId?:bigint|string;
  exp?:bigint|string|number;
}

// These claims only constrain credential changes. Authorization remains server-side.
function businessClaims(authorization:string):BusinessClaims|undefined {
  if (!authorization.startsWith('Bearer ')) return undefined;
  const parts = authorization.slice(7).split('.');
  if (parts.length !== 3 || !parts[1] || parts[1].length > 12000) return undefined;
  try {
    const bytes = new util.Base64Helper().decodeSync(parts[1],util.Type.BASIC_URL_SAFE);
    if (bytes.byteLength > 8192) return undefined;
    const raw = util.TextDecoder.create('utf-8').decodeToString(bytes);
    return json.parse(raw,undefined,{bigIntMode:json.BigIntMode.ALWAYS_PARSE_AS_BIGINT}) as BusinessClaims;
  } catch (_) { return undefined; }
}

export function businessAuthorizationExpiring(authorization:string):boolean {
  const exp = businessClaims(authorization)?.exp;
  if (typeof exp !== 'bigint' && typeof exp !== 'string' && typeof exp !== 'number') return false;
  const expiry = Number(exp);
  return expiry > 0 && expiry <= Math.floor(Date.now()/1000) + 30;
}

function identity(authorization:string):string {
  const claims = businessClaims(authorization);
  if (!claims || typeof claims.sub !== 'string' || !claims.sub.trim()) return '';
  const mode = claims.accountMode ?? 'personal';
  if (mode !== 'personal' && mode !== 'enterprise') return '';
  const enterprise = mode === 'enterprise' ? String(claims.enterpriseId ?? '') : '';
  if (mode === 'enterprise' && !/^\d+$/.test(enterprise)) return '';
  return JSON.stringify([claims.sub,mode,enterprise]);
}

export function sameBusinessIdentity(first:string,second:string):boolean {
  if (first === second) return true;
  const before = identity(first);
  return !!before && before === identity(second);
}

// Re-login, switching environments, and a refresh within one login may all publish
// a new object. Only the authenticated renewal path joins two such objects.
const loginScopes = new WeakMap<InputConnection,InputConnectionScope>();
class InputConnectionScope {}

export function recordBusinessRenewal(previous:InputConnection,next:InputConnection):void {
  if (previous.owner !== next.owner || previous.origin !== next.origin ||
      !previous.headers.Authorization || !next.headers.Authorization ||
      !sameBusinessIdentity(previous.headers.Authorization,next.headers.Authorization)) return;
  const scope = loginScopes.get(previous) ?? new InputConnectionScope();
  loginScopes.set(previous,scope);
  loginScopes.set(next,scope);
}

export function sameBusinessLogin(first:InputConnection,second:InputConnection):boolean {
  if (first.owner !== second.owner || first.origin !== second.origin) return false;
  if (first === second) return true;
  const scope = loginScopes.get(first);
  return !!scope && loginScopes.get(second) === scope;
}
