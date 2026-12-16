import { ConversationCache } from './ConversationCache';
import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';

const protectedPaths = new Set<string>();
export function protectCacheFile(path: string): void { protectedPaths.add(path); }
export function releaseCacheFile(path: string): void { protectedPaths.delete(path); }
export interface CacheSizes { conversations:number; conversationsFailed:boolean; files: number; temporary: number; filesFailed: boolean; temporaryFailed: boolean }
export function displayBytes(bytes: number): string {
  if (bytes < 0) { return '—'; }
  if (bytes <= 900) { return bytes + ' B'; }
  let value = bytes / 1000;
  const units = ['KB','MB','GB','TB'];
  let unit = 0;
  while (value > 900 && unit < units.length - 1) { value /= 1000; unit++; }
  return value.toFixed(value < 10 ? 1 : 0) + ' ' + units[unit];
}

async function entries(directory: string): Promise<string[]> {
  if (!await fs.access(directory)) { return []; }
  return (await fs.lstat(directory)).isDirectory() ? await fs.listFile(directory) : [];
}

async function countFile(path: string, remove: boolean, expiredOnly: boolean): Promise<number> {
  const stat = await fs.lstat(path);
  if (!stat.isFile() || protectedPaths.has(path) || (expiredOnly && Date.now() - stat.mtime * 1000 <= 86400000)) { return 0; }
  // Keep the protection check and unlink in the same turn as a transfer may start during a scan.
  if (remove) { fs.unlinkSync(path); }
  return stat.size;
}

// Profile scans and share generation can overlap a previous cleanup after
// navigating away. Observe the same ordering as Android's file-maintenance lock.
let fileQueue:Promise<void> = Promise.resolve();
function withFileQueue<T>(work:()=>Promise<T>):Promise<T> {
  const operation = fileQueue.then(work);
  fileQueue = operation.then(() => {},() => {});
  return operation;
}

export function maintainActivityShares(cacheDir:string,remove:boolean,onFailure:()=>void = () => {}):Promise<number> {
  return withFileQueue(() => activityShares(cacheDir,remove,onFailure));
}

async function activityShares(cacheDir:string,remove:boolean,onFailure:()=>void):Promise<number> {
  const directory = cacheDir+'/usage-shares';
  let bytes = 0;
  for (const name of await entries(directory)) {
    if (/^(?:token-activity|conversation)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/i.test(name)) {
      // A stale export may already be gone or inaccessible. Continue with its
      // siblings and let the profile dialog report a partial operation.
      try { bytes += await countFile(directory+'/'+name,remove,true); }
      catch (_) { onFailure(); }
    }
  }
  return bytes;
}

// Prior versions also left a source CSV beside the copy handed to the share sheet.
async function maintainTableExports(directory:string,remove:boolean,result:CacheSizes):Promise<void> {
  for (const name of await entries(directory)) {
    const path = directory + '/' + name;
    try {
      if (name === 'shared') {
        for (const item of await entries(path)) {
          if (!/^Sheet_\d{8}\.csv$/.test(item)) continue;
          try { result.temporary += await countFile(path+'/'+item,remove,true); }
          catch (_) { result.temporaryFailed = true; }
        }
      } else if (/^Sheet_\d{8}\.csv$/.test(name) || name === 'table.png' ||
          /^share-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(name)) {
        result.temporary += await countFile(path,remove,true);
      }
    } catch (_) { result.temporaryFailed = true; }
  }
}

async function maintainConversations(ctx:common.Context,remove:boolean,result:CacheSizes):Promise<void> {
  try {
    const cache = new ConversationCache(ctx);
    try { result.conversations = await cache.maintain(remove); } finally { cache.close(); }
  } catch (_) { result.conversationsFailed = true; }
}

export async function maintainCache(ctx:common.Context, remove: boolean): Promise<CacheSizes> {
  const cacheDir = ctx.cacheDir;
  const result: CacheSizes = {conversations:0,conversationsFailed:false,files:0,temporary:0,filesFailed:false,temporaryFailed:false};
  // Invalidate old conversation reads immediately. Do not wait for filesystem
  // scans or DB compaction before reserving this cleanup's place in the queue.
  await Promise.all([maintainConversations(ctx,remove,result),withFileQueue(() => maintainFiles(cacheDir,remove,result))]);
  return result;
}

async function maintainFiles(cacheDir:string,remove:boolean,result:CacheSizes):Promise<void> {
  try { result.temporary = await activityShares(cacheDir,remove,() => { result.temporaryFailed = true; }); }
  catch (_) { result.temporaryFailed = true; }
  // Only expired staging files belong to this dialog. The diagnostic event
  // log backing a feedback export is separate and must not be scanned or reset.
  try {
    for (const name of await entries(cacheDir)) {
      if (/^table-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(name)) {
        try { await maintainTableExports(cacheDir+'/'+name,remove,result); }
        catch (_) { result.temporaryFailed = true; }
      } else if (/^hlg-preview-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.mp4$/i.test(name) ||
          /^draft-input-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/i.test(name) ||
          /^(?:input-photo|camera-draft)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jpg$/i.test(name) ||
          /^feedback-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:json|zip)$/i.test(name)) {
        try { result.temporary += await countFile(cacheDir+'/'+name,remove,true); }
        catch (_) { result.temporaryFailed = true; }
      }
    }
  } catch (_) { result.temporaryFailed = true; }
  const root = cacheDir + '/remote-downloads';
  let keys: string[];
  try { keys = await entries(root); }
  catch (_) { result.filesFailed = true; result.temporaryFailed = true; return; }
  for (const key of keys) {
    if (!/^[a-f0-9]{64}$/.test(key)) { continue; }
    const directory = root + '/' + key;
    let names: string[];
    try { names = await entries(directory); }
    catch (_) { result.filesFailed = true; result.temporaryFailed = true; continue; }
    const resumable = names.includes('partial') || names.includes('etag');
    for (const name of names) {
      const path = directory + '/' + name;
      if (!resumable && /^original(\.[a-z0-9]{1,10})?$/.test(name)) {
        try { result.files += await countFile(path,remove,false); }
        catch (_) { result.filesFailed = true; }
      } else if (/^share-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(name)) {
        try { result.temporary += await countFile(path,remove,true); }
        catch (_) { result.temporaryFailed = true; }
      } else if (name === 'shared') {
        try {
          for (const entry of await entries(path)) {
            try { result.temporary += await countFile(path + '/' + entry,remove,true); }
            catch (_) { result.temporaryFailed = true; }
          }
        } catch (_) { result.temporaryFailed = true; }
      }
    }
  }
}
