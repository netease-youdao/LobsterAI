import type { HomeAttachment } from './Conversation';

export function albumMediaKind(name: string, uri: string): string {
  const path = uri.split(/[?#]/)[0];
  if (/\/video\//i.test(path) || /\.(mp4|mov|webm|m4v|mkv|3gp|avi|3g2|ts|mpeg|mpg|wmv|flv)$/i.test(name)) return 'video';
  if (/\/image\//i.test(path) || /\.(jpe?g|png|gif|webp|heic|heif|avif|bmp|dng|tiff?)$/i.test(name)) return 'image';
  return '';
}

// The picker can grant an opaque URI. Keep its display name separate from
// the localized preview caption and preserve the extension across both limits.
export function attachmentFileName(displayName:string,uriName:string):string {
  const clean = (name:string):string => (name.split(/[\\/]/).pop() || '')
    .replace(/[\x00-\x1F\x7F-\x9F\u202A-\u202E\u2066-\u2069]/g,'').trim();
  const display = clean(displayName), fallback = clean(uriName);
  const usable = (name:string):boolean => !!name && name !== '.' && name !== '..';
  const extension = (name:string):string => {
    const dot = name.lastIndexOf('.');
    return dot > 0 && dot < name.length-1 ? name.slice(dot) : '';
  };
  const name = usable(display) && (extension(display) || !extension(fallback)) ? display : fallback;
  if (!usable(name)) throw new Error('无法读取所选附件，请重新选择。');
  const suffix = extension(name);
  if (suffix.length > 33) throw new Error('所选附件类型暂不支持。');
  const bytes = (point:string):number => {
    const code = point.codePointAt(0) || 0;
    return code < 128 ? 1 : code < 2048 ? 2 : code <= 65535 ? 3 : 4;
  };
  let budget = 255;
  for (const point of Array.from(suffix)) budget -= bytes(point);
  let stem = '';
  for (const point of Array.from(name.slice(0,name.length-suffix.length))) {
    budget -= bytes(point);
    if (budget < 0 || stem.length + point.length + suffix.length > 180) break;
    stem += point;
  }
  return stem + suffix;
}

// Only one operation runs per picker. Release its caller and timeout immediately
// even if a media provider takes longer to finish the native read.
export class AttachmentImport {
  private interrupt?:()=>void;
  private stopped = false;
  cancel():void {
    this.stopped = true;
    this.interrupt?.();
    this.interrupt = undefined;
  }
  async wait<T>(operation:Promise<T>):Promise<T> {
    const signal = new Promise<T>((_,reject) => {
      this.interrupt = () => reject(new Error('import cancelled'));
      if (this.stopped) this.interrupt();
    });
    try { return await Promise.race([operation,signal]); }
    finally { this.interrupt = undefined; }
  }
  active():boolean { return !this.stopped; }
}

interface ReadSelection {
  items: HomeAttachment[];
  failed: boolean;
  truncated: boolean;
}

export async function readSelection(uris: string[], read: (uri: string, active: () => boolean) => Promise<HomeAttachment>,
  current: () => boolean, timeoutMs: number = 120000, job: AttachmentImport = new AttachmentImport()): Promise<ReadSelection> {
  const live = ():boolean => job.active() && current();
  const unique = Array.from(new Set(uris));
  const result: ReadSelection = { items: [], failed: false, truncated: unique.length > 10 };
  for (const uri of unique.slice(0, 10)) {
    if (!live()) break;
    let timer = -1;
    let reading = true;
    try {
      const timeout = new Promise<HomeAttachment>((_, reject) => {
        timer = setTimeout(() => reject(new Error('attachment read timed out')), timeoutMs);
      });
      const item = await job.wait(Promise.race([read(uri, () => reading && live()), timeout]));
      if (live()) result.items.push(item);
    } catch {
      if (live()) result.failed = true;
    } finally {
      reading = false;
      clearTimeout(timer);
    }
  }
  if (!live()) result.items = [];
  return result;
}

interface AcceptedSelection {
  items: HomeAttachment[];
  imageLimit: boolean;
  fileLimit: boolean;
}

export function fitSelection(items: HomeAttachment[], remainingFiles: number, existingImages: number): AcceptedSelection {
  const result: AcceptedSelection = { items: [], imageLimit: false, fileLimit: false };
  let images = existingImages;
  for (const item of items) {
    if (item.image && images >= 10) {
      result.imageLimit = true;
    } else if (result.items.length >= remainingFiles) {
      result.fileLimit = true;
    } else {
      result.items.push(item);
      if (item.image) images++;
    }
  }
  return result;
}
