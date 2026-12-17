import { fileIo, fileUri } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { HomeAttachment } from './Conversation';
import { verifiedVideoName } from './DownloadedVideo';
import { attachmentFileName } from './HomeAttachmentPolicy';
import { protectCacheFile, releaseCacheFile } from './ProfileCache';
import { retainCameraPhotos } from './CameraDraft';
import { encodePhoto } from './UploadImages';

const MAX_BYTES = 64 * 1024 * 1024;
const UNREADABLE = '无法读取所选附件，请重新选择。';
export const DRAFT_TOO_LARGE = '单个附件大小超过当前客户端允许的上限。';

export interface PreparedDraft extends HomeAttachment { bytes?:ArrayBuffer }
interface Snapshot { path:string; item:PreparedDraft; size:number }

async function remove(path:string):Promise<void> {
  try { await fileIo.unlink(path); } catch (_) { /* Stale files are reclaimed by ProfileCache. */ }
  finally { releaseCacheFile(path); }
}

// A provider may report zero or an inaccurate size. Bound the actual stream,
// including short reads and writes, without buffering the entire document.
async function copyInput(uri:string,path:string,current:()=>boolean):Promise<number> {
  const source = await fileIo.open(uri,fileIo.OpenMode.READ_ONLY);
  try {
    if (!current()) throw new Error(UNREADABLE);
    const out = await fileIo.open(path,fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.NOFOLLOW);
    try {
      const buffer = new ArrayBuffer(64*1024);
      let size = 0;
      while (current()) {
        const count = await fileIo.read(source.fd,buffer);
        if (!current()) break;
        if (count === 0 && size > 0) return size;
        if (count <= 0) throw new Error(UNREADABLE);
        if (count > MAX_BYTES-size) throw new Error(DRAFT_TOO_LARGE);
        let offset = 0;
        while (offset < count) {
          const written = await fileIo.write(out.fd,offset || count !== buffer.byteLength ? buffer.slice(offset,count) : buffer);
          if (!current() || written <= 0 || written > count-offset) throw new Error(UNREADABLE);
          offset += written;
        }
        size += count;
      }
      throw new Error(UNREADABLE);
    } finally { await fileIo.close(out); }
  } finally { await fileIo.close(source); }
}

// The editor owns snapshots, not upload attempts or persisted command records.
// Paths and grants stay in memory. Never use a provider name as a cache path.
export class RemoteDraftFiles {
  private files = new Map<string,Snapshot>();
  private closed = false;

  discard(id:string):void {
    const saved = this.files.get(id);
    if (!saved) return;
    this.files.delete(id);
    remove(saved.path);
  }

  update(items:HomeAttachment[]):void {
    const retained = new Set(items.map(item => item.id));
    this.files.forEach((_,id) => { if (!retained.has(id)) this.discard(id); });
  }

  close():void {
    this.closed = true;
    this.update([]);
  }

  async importDocument(id:string,uri:string,cacheDir:string,current:()=>boolean):Promise<HomeAttachment> {
    const name = new fileUri.FileUri(uri).name || '文件';
    const item:HomeAttachment = {id,uri,label:name,fileName:name,image:false};
    return this.snapshot(item,cacheDir,current,true);
  }

  private async snapshot(item:HomeAttachment,cacheDir:string,current:()=>boolean,document:boolean):Promise<PreparedDraft> {
    const active = ():boolean => !this.closed && current();
    const path = cacheDir+'/draft-input-'+util.generateRandomUUID()+'.tmp';
    if (!cacheDir || !active() || await fileIo.access(path)) throw new Error(UNREADABLE);
    protectCacheFile(path);
    let kept = false;
    try {
      let size:number;
      let name = item.fileName || item.label;
      if (item.image) {
        const bytes = await encodePhoto(item.uri,path,active,true);
        name = 'image-'+item.id+'.jpg';
        if (bytes && active()) return {id:item.id,uri:'',fileName:name,image:true,label:item.label,bytes};
        size = (await fileIo.stat(path)).size;
      } else {
        try { size = await copyInput(item.uri,path,active); }
        catch (error) {
          if (document || !active() || error instanceof Error && error.message === DRAFT_TOO_LARGE) throw error as Error;
          // The album video is already a usable upload source. A failed optional
          // cache write should not prevent this attempt from streaming it.
          const original = await fileIo.open(item.uri,fileIo.OpenMode.READ_ONLY);
          try {
            const originalSize = (await fileIo.stat(original.fd)).size;
            if (originalSize > MAX_BYTES) throw new Error(DRAFT_TOO_LARGE);
            if (originalSize > 0 && active()) return {id:item.id,uri:item.uri,fileName:item.fileName,image:false,label:item.label};
            throw new Error(UNREADABLE);
          } finally { await fileIo.close(original); }
        }
        if (document) {
          const video = /\.txt$/i.test(name) ? await verifiedVideoName(path,name) : '';
          name = attachmentFileName(video || name,name);
        }
      }
      if (!active() || !size || this.files.has(item.id)) throw new Error(UNREADABLE);
      const prepared:PreparedDraft = {id:item.id,uri:fileUri.getUriFromPath(path),fileName:name,image:item.image,
        label:document ? Array.from(name).slice(0,80).join('') : item.label};
      this.files.set(item.id,{path,size,item:prepared});
      kept = true;
      return prepared;
    } catch (e) {
      if (e instanceof Error && e.message === DRAFT_TOO_LARGE) throw e;
      throw new Error(item.image ? '无法读取所选图片，请重新选择。' : UNREADABLE);
    } finally {
      if (!kept) await remove(path);
    }
  }

  // Album conversion remains lazy. A retry reopens exactly the first attempt's
  // bytes, even if the original provider permission has since expired.
  async prepare(items:HomeAttachment[],cacheDir:string,current:()=>boolean):Promise<PreparedDraft[]> {
    const release = retainCameraPhotos(items);
    const result:PreparedDraft[] = [];
    try {
      for (const item of items) {
        if (this.closed || !current()) throw new Error('当前输入已变化');
        const saved = this.files.get(item.id);
        if (saved) {
          try {
            const stat = await fileIo.lstat(saved.path);
            if (!stat.isFile() || stat.size !== saved.size) throw new Error(UNREADABLE);
          } catch (_) { throw new Error(UNREADABLE); }
          result.push(saved.item);
        } else {
          result.push(await this.snapshot(item,cacheDir,current,false));
        }
      }
      if (this.closed || !current()) throw new Error('当前输入已变化');
      return result;
    } finally { release(); }
  }
}
