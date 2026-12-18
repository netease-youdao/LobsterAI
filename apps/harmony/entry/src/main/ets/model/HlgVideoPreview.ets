import { fileIo } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { hlgPatches } from './HlgVideoPolicy';

async function readBytes(fd:number,offset:number,length:number,current:()=>boolean):Promise<ArrayBuffer> {
  fileIo.lseek(fd,offset,fileIo.WhenceType.SEEK_SET);
  const bytes = new Uint8Array(length);
  let used = 0;
  while (used<length) {
    if (!current()) throw new Error('Preview closed');
    const chunk = used===0 ? bytes : new Uint8Array(length-used);
    const count = await fileIo.read(fd,chunk.buffer as ArrayBuffer);
    if (count<=0) throw new Error('Truncated video');
    if (used) bytes.set(chunk.subarray(0,count),used);
    used += count;
  }
  return bytes.buffer as ArrayBuffer;
}

async function writeBytes(fd:number,data:ArrayBuffer):Promise<void> {
  let remaining = data;
  while (remaining.byteLength) {
    const count = await fileIo.write(fd,remaining);
    if (count<=0) throw new Error('Cannot write preview');
    remaining = remaining.slice(count);
  }
}

export async function removeHlgPreview(path:string):Promise<void> {
  if (path) {
    try { await fileIo.unlink(path); } catch (_) { /* Expired cache files are also collected later. */ }
  }
}

// In a private copy, hide the Dolby configuration from the container reader
// so it selects the same track's HEVC/HLG base layer. Width-preserving edits
// leave all sample offsets, audio tracks, timing and rotation unchanged.
export async function prepareHlgPreview(path:string,cacheDir:string,current:()=>boolean):Promise<string> {
  let pending = '';
  try {
    const src = await fileIo.open(path,fileIo.OpenMode.READ_ONLY);
    try {
      const size = (await fileIo.stat(src.fd)).size;
      const edits = await hlgPatches(size,(offset,length) => readBytes(src.fd,offset,length,current));
      if (!edits.length || !current()) return '';
      pending = cacheDir+'/hlg-preview-'+util.generateRandomUUID()+'.mp4';
      const out = await fileIo.open(pending,fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        for (let offset=0;offset<size;offset+=1048576) {
          const block = await readBytes(src.fd,offset,Math.min(1048576,size-offset),current);
          await writeBytes(out.fd,block);
        }
        for (const edit of edits) {
          if (!current()) return '';
          fileIo.lseek(out.fd,edit.offset,fileIo.WhenceType.SEEK_SET);
          await writeBytes(out.fd,util.TextEncoder.create().encodeInto(edit.type).buffer as ArrayBuffer);
        }
      } finally { await fileIo.close(out); }
    } finally { await fileIo.close(src); }
    if (!current()) return '';
    const result = pending;
    pending = '';
    return result;
  } catch (_) { return ''; }
  finally { if (pending) await removeHlgPreview(pending); }
}
