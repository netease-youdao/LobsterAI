/* eslint-disable @typescript-eslint/no-wrapper-object-types -- ArkTS Object also accepts primitive JSON values. */
import type { HistoryGet } from './RemoteHistory';
import type { DeletionCapabilities } from './SessionDeletion';

const path = '/api/remote/v1/capabilities';
interface Discovery {
  read:Promise<string>;
  completed?:number;
  maxAge:number;
}
interface ConnectionPolicy { version:number }
interface MobileConnectionPolicy { managementAvailable:boolean }
export interface StartupCapabilities extends DeletionCapabilities {
  deviceConnectionPolicy?:ConnectionPolicy;
  mobileConnectionPolicy?:MobileConnectionPolicy;
}

// Only startup readers share a binding's result. Commands still perform their own preflight.
const latest = new WeakMap<object,Discovery>();

function optionalFlag(value?:boolean):boolean {
  return value === undefined || typeof value === 'boolean';
}

// Rebuild even the nested records. The registration response can also contain
// sync-target identity, credentials, and fields not used by discovery at all.
function startupDocument(raw:string):string | undefined {
  const caps = JSON.parse(raw) as StartupCapabilities;
  if (!caps || !Array.isArray(caps.capabilities) || !caps.capabilities.length ||
    !caps.capabilities.every(name => typeof name === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(name))) return undefined;
  const safe:StartupCapabilities = {capabilities:caps.capabilities};
  const versions = caps.projectionVersions;
  if (versions !== undefined) {
    if (!Array.isArray(versions) || !versions.length || !versions.every(v => Number.isSafeInteger(v) && v > 0)) return undefined;
    safe.projectionVersions = versions;
  }
  const features = caps.features;
  if (features !== undefined) {
    if (!features || typeof features !== 'object' || Array.isArray(features) ||
      !optionalFlag(features.textInput) || !optionalFlag(features.sessionControl) || !optionalFlag(features.artifactDownload)) return undefined;
    safe.features = {textInput:features.textInput,sessionControl:features.sessionControl,artifactDownload:features.artifactDownload};
  }
  if (caps.sessionDeletion !== undefined) {
    if (typeof caps.sessionDeletion?.available !== 'boolean') return undefined;
    safe.sessionDeletion = {available:caps.sessionDeletion.available};
  }
  const policy = caps.deviceConnectionPolicy;
  if (policy !== undefined) {
    if (!policy || !Number.isSafeInteger(policy.version) || policy.version <= 0) return undefined;
    safe.deviceConnectionPolicy = {version:policy.version};
  }
  const mobile = caps.mobileConnectionPolicy;
  if (mobile !== undefined) {
    if (typeof mobile?.managementAvailable !== 'boolean') return undefined;
    safe.mobileConnectionPolicy = {managementAvailable:mobile.managementAvailable};
  }
  const limits = caps.limits;
  if (limits !== undefined) {
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)) return undefined;
    const seconds = limits.reconcileIntervalSeconds;
    if (seconds !== undefined && (!Number.isSafeInteger(seconds) || seconds < 0)) return undefined;
    safe.limits = {reconcileIntervalSeconds:seconds};
  }
  return JSON.stringify(safe);
}

export function seedDiscovery(connection:object,raw:string):void {
  const prior = latest.get(connection);
  if (prior && prior.completed === undefined) return;
  try {
    const safe = startupDocument(raw);
    if (safe) {
      latest.set(connection,{read:Promise.resolve(safe),completed:Date.now(),maxAge:30000});
      return;
    }
  } catch { /* A malformed seed must not interfere with registration. */ }
  latest.delete(connection);
}

async function readCapabilities(get:HistoryGet):Promise<string> {
  const raw = await get(path);
  const caps = JSON.parse(raw) as Record<string,Object>;
  if (!caps || typeof caps !== 'object' || Array.isArray(caps)) throw new Error('Invalid capabilities');
  return raw;
}

export function discoveryRead(connection:object,get:HistoryGet,refresh:boolean = false):HistoryGet {
  return (url:string):Promise<string> => {
    if (url !== path) return get(url);
    const prior = latest.get(connection);
    if (prior) {
      if (prior.completed === undefined) return prior.read;
      const age = Date.now()-prior.completed;
      if (!refresh && age >= 0 && age < prior.maxAge) return prior.read;
    }
    const read = readCapabilities(get);
    const entry:Discovery = {read,maxAge:3000};
    latest.set(connection,entry);
    read.then(() => { entry.completed = Date.now(); },() => {
      if (latest.get(connection) === entry) latest.delete(connection);
    });
    return read;
  };
}
