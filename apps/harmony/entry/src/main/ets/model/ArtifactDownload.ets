import { analytics } from './AppAnalytics';
import { ArtifactHttpError } from './ThumbnailQueue';
import { CloudReadFailure } from './CloudFailure';
import { CloudDownloadServerError } from './CloudDownload';
import { protectCacheFile } from './ProfileCache';
import { common } from '@kit.AbilityKit';
import { fileIo as fs, hash, statfs } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { http } from '@kit.NetworkKit';

type Progress = (percent: number) => void;
interface Chunk { bytes: ArrayBuffer; etag: string; }
type ReadChunk = (start: number, end: number, received: (bytes: number) => void) => Promise<Chunk>;

export interface OriginalVersion {
  representation?: 'content' | 'preview-bundle' | 'compatible-preview';
  inputMessage?: string;
  cloudContent?:boolean;
  environment: string;
  owner: string;
  session: string;
  id: string;
  version: string;
  name: string;
  mime: string;
  size: number;
  sha256: string;
}
export interface OriginalSource { file: OriginalVersion; read: ReadChunk; }
const chunkSize = 4 * 1024 * 1024;
interface Download { task: Promise<string>; listeners: Progress[]; percent: number }
const active = new Map<string, Download>();

export function httpOriginal(file: OriginalVersion, origin: string, sessionHeaders: Record<string,string>): OriginalSource {
  const url = origin + '/api/remote/v1/sessions/' + encodeURIComponent(file.session) + '/artifacts/' +
    encodeURIComponent(file.id) + '/versions/' + encodeURIComponent(file.version) + '/' + (file.representation ?? 'content');
  return httpFileSource(file,url,sessionHeaders);
}

export function httpFileSource(file: OriginalVersion, url: string, sessionHeaders: Record<string,string>): OriginalSource {
  return { file: file, read: async (start: number, end: number, received: (bytes: number) => void): Promise<Chunk> => {
    const req = http.createHttp();
    const headers: Record<string,string> = {};
    Object.keys(sessionHeaders).forEach((k: string) => { headers[k] = sessionHeaders[k]; });
    headers['Accept'] = file.mime;
    headers['Accept-Encoding'] = 'identity';
    const ranged = start > 0 || end + 1 < file.size;
    if (start > 0 && file.cloudContent) headers['If-Range'] = '"' + file.sha256 + '"';
    if (ranged) { headers['Range'] = 'bytes=' + start + '-' + end; }
    try {
      const bytes = new Uint8Array(end - start + 1);
      let count = 0;
      const h: Record<string,string> = {};
      req.on('headersReceive', (obj: Object) => {
        const values = obj as Record<string,string>;
        Object.keys(values).forEach((k: string) => { h[k.toLowerCase()] = String(values[k]); });
      });
      req.on('dataReceive', (part: ArrayBuffer) => {
        count += part.byteLength;
        if (count > bytes.byteLength) return;
        bytes.set(new Uint8Array(part), count - part.byteLength);
        received(count);
      });
      const status = await req.requestInStream(url, { header: headers, expectDataType: http.HttpDataType.ARRAY_BUFFER,
        maxRedirects: 0, maxLimit: chunkSize, usingCache: false, connectTimeout: 20000, readTimeout: 30000 });
      if (file.cloudContent && status === 401) throw new CloudReadFailure(status);
      if (file.cloudContent && status >= 500 && status <= 599) throw new CloudDownloadServerError(status);
      if (!file.cloudContent && !file.inputMessage && status >= 400) {
        throw new ArtifactHttpError(status,status === 403 ? 'access revoked' : 'Invalid original response');
      }
      if (status === 403) { throw new Error('access revoked'); }
      if (count !== bytes.length || status !== (ranged ? 206 : 200) || !h['etag'] || (file.cloudContent && h['etag'] !== '"' + file.sha256 + '"') || h['x-content-type-options']?.toLowerCase() !== 'nosniff' ||
        h['content-type']?.split(';')[0].toLowerCase() !== file.mime.toLowerCase() ||
        Number(h['content-length']) !== end - start + 1 ||
        (ranged && h['content-range'] !== 'bytes ' + start + '-' + end + '/' + file.size)) {
        throw new Error('Invalid original response');
      }
      return { bytes: bytes.buffer as ArrayBuffer, etag: h['etag'] };
    } finally { req.destroy(); }
  } };
}

async function remove(path: string): Promise<void> {
  if (await fs.access(path)) { await fs.unlink(path); }
}

const storageFull = '设备存储空间不足';
export function downloadFailureMessage(error:Error,fallback:string):string {
  return error.message === storageFull ? storageFull : fallback;
}

async function transfer(root: string, source: OriginalSource, notify: Progress): Promise<string> {
  const f = source.file;
  const suffix = f.name.toLowerCase().match(/\.[a-z0-9]{1,10}$/)?.[0] ?? '';
  const final = root + '/original' + suffix;
  protectCacheFile(final);
  if (!await fs.access(root)) { await fs.mkdir(root,true); }
  const partial = root + '/partial';
  const tag = root + '/etag';
  if (await fs.access(final)) {
    if ((await fs.stat(final)).size === f.size && (await hash.hash(final,'sha256')).toLowerCase() === f.sha256) {
      // A previous process may have stopped after the atomic rename and before marker cleanup.
      await remove(tag);
      notify(100); return final;
    }
    await remove(final);
  }
  let offset = await fs.access(partial) ? (await fs.stat(partial)).size : 0;
  let etag = await fs.access(tag) ? await fs.readText(tag) : '';
  if (offset > f.size || !etag) { await remove(partial); offset = 0; }
  const remaining = f.size - offset;
  if (remaining > 0 && await statfs.getFreeSize(root) <= remaining + 5 * 1024 * 1024) {
    throw new Error(storageFull);
  }
  let restarts = 0;
  const percent = (n: number): void => notify(Math.min(99, Math.floor(n * 100 / f.size)));
  try {
    if (f.size === 0) {
      // Fetch the pinned version even for an empty result so authorization and HTTP metadata are verified.
      const empty = await source.read(0,-1,() => {});
      if (empty.bytes.byteLength !== 0 || empty.etag !== '"' + f.sha256 + '"') throw new Error('Invalid empty original');
      const dest = await fs.open(partial,fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
      await fs.close(dest);
    }
    while (offset < f.size) {
      percent(offset);
      const end = Math.min(offset + chunkSize, f.size) - 1;
      const chunk = await source.read(offset,end,(count: number) => { percent(offset + Math.min(end - offset + 1, count)); });
      if (!chunk.etag || chunk.bytes.byteLength !== end - offset + 1) { throw new Error('Incomplete original'); }
      if (offset > 0 && etag !== chunk.etag) {
        await remove(partial); await remove(tag); offset = 0; etag = '';
        if (++restarts > 1) { throw new Error('Unstable original'); }
        continue;
      }
      if (!offset) {
        etag = chunk.etag;
        const marker = await fs.open(tag, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
        try { await fs.write(marker.fd, etag); } finally { await fs.close(marker); }
      }
      const dest = await fs.open(partial, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.APPEND);
      try {
        let written = 0;
        while (written < chunk.bytes.byteLength) {
          const n = await fs.write(dest.fd, written ? chunk.bytes.slice(written) : chunk.bytes);
          if (!n) { throw new Error('Incomplete write'); }
          written += n;
        }
      } finally { await fs.close(dest); }
      offset = end + 1;
    }
    if ((await fs.stat(partial)).size !== f.size || (await hash.hash(partial,'sha256')).toLowerCase() !== f.sha256) {
      await remove(partial); await remove(tag); throw new Error('Original checksum mismatch');
    }
    await fs.rename(partial, final);
    await remove(tag);
    notify(100);
    return final;
  } catch (e) {
    if ((e as Error).message === 'access revoked') { await remove(partial); await remove(tag); }
    throw e as Error;
  }
}

export async function downloadOriginal(ctx: common.Context, source: OriginalSource, onProgress: Progress): Promise<string> {
  const f = source.file;
  if (!f.environment || !f.owner || !f.session || !f.id || !f.version || !Number.isSafeInteger(f.size) ||
    f.size < (f.cloudContent ? 0 : 1) || f.size > 256 * 1024 * 1024 || !/^[0-9a-f]{64}$/.test(f.sha256)) { throw new Error('Invalid file version'); }
  const parts = [f.environment,f.owner,f.session,f.id,f.version,f.sha256];
  if (f.representation && f.representation !== 'content') { parts.push(f.representation); }
  if (f.inputMessage) { parts.push('input-attachment',f.inputMessage); }
  const identity = JSON.stringify(parts);
  const md = cryptoFramework.createMd('SHA256');
  await md.update({ data: util.TextEncoder.create().encodeInto(identity) });
  const digest = await md.digest();
  const key = Array.from<number>(digest.data).map((n: number) => n.toString(16).padStart(2,'0')).join('');
  const pending = active.get(key);
  if (pending) {
    pending.listeners.push(onProgress);
    if (pending.percent >= 0) { onProgress(pending.percent); }
    return pending.task;
  }
  const category = f.mime.startsWith('image/') ? 'image' : f.mime.startsWith('audio/') ? 'audio' :
    f.mime.startsWith('video/') ? 'video' : f.mime==='application/pdf' ? 'pdf' : f.mime.startsWith('text/') ? 'text' : 'other';
  const operation = f.cloudContent || f.environment==='preview' ? undefined : analytics.begin('file_action',{
    operation:'download',resource_source:f.inputMessage ? 'input_attachment' : 'artifact',file_category:category,file_bytes:String(f.size)});
  const download: Download = {
    listeners:[onProgress], percent:-1,
    task:transfer(ctx.cacheDir + '/remote-downloads/' + key, source, (n: number) => {
      if (n === download.percent) { return; }
      download.percent = n;
      download.listeners.forEach((cb: Progress) => cb(n));
    })
  };
  active.set(key,download);
  try {
    const path = await download.task;
    operation?.success();
    return path;
  } catch (e) {
    operation?.failure(e as Error);
    throw e as Error;
  } finally { active.delete(key); }
}

export function sampleOriginal(ctx: common.Context, session: string, website: boolean = false, version: string = '1'): OriginalSource {
  const file: OriginalVersion = { environment:'preview', owner:'local', session:session, id:'sample-tasks', version:'1',
    name:'今日待办.md', mime:'text/markdown', size:67, sha256:'5fa1b3b3d72986c83775f483384978899970887524b200f48a57c09a2de488e7' };
  if (version === '2' && !website) {
    file.version = version; file.size = 82; file.sha256 = '60d1a4ebbb8cc011757e1a50e9d7b9edeeac918b613212ffca72cb5af9f26feb';
  }
  if (website) {
    file.id = 'sample-site'; file.name = '待办清单.zip'; file.representation = 'preview-bundle';
    file.mime = 'application/zip'; file.size = 509; file.sha256 = '39e7d544602cd895d2a487afc5df2d9ede3c739f8a21f6e15a21ea0c0c67d2f4';
  }
  return { file: file, read: async (start: number, end: number): Promise<Chunk> => {
    const bytes = await ctx.resourceManager.getRawFileContent(website ? 'artifacts/tasks-site.zip' : version === '2' ? 'artifacts/tasks-v2.md' : 'artifacts/tasks.md');
    return { bytes: bytes.slice(start,end + 1).buffer as ArrayBuffer, etag: file.sha256 };
  } };
}

export function archiveSample(): OriginalVersion {
  return { environment: 'preview', owner: 'local', session: 'sample-download', id: 'sample-archive', version: '1',
    name: '下载测试.zip', mime: 'application/zip', size: 9437302, sha256: '732cfb96b6277cd96fe851cb3b2bdee125fafde09209aeb66cd2fe0414cf102c' };
}
