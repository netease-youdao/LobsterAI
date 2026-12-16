import { fileIo, fileUri } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { HomeAttachment } from './Conversation';
import { retainCameraPhotos } from './CameraDraft';

// Match Android's power-of-two decode sample before applying the 2048 px cap.
function uploadSize(width:number, height:number):image.Size {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) throw new Error('Invalid image size');
  let sample = 1;
  const longest = Math.max(width,height);
  while (Math.floor(longest / sample) > 2048) sample *= 2;
  return {width:Math.max(1,Math.floor(width/sample)),height:Math.max(1,Math.floor(height/sample))};
}

export async function encodePhoto(uri:string, path:string, current:()=>boolean, allowMemory:boolean = false):Promise<ArrayBuffer|undefined> {
  const input = await fileIo.open(uri,fileIo.OpenMode.READ_ONLY);
  try {
    const source = image.createImageSource(input.fd);
    try {
      const size = (await source.getImageInfo()).size;
      if (!current()) return;
      const bitmap = await source.createPixelMap({desiredSize:uploadSize(size.width,size.height)});
      try {
        if (!current()) return;
        const packer = image.createImagePacker();
        try {
          const file = await fileIo.open(path,fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC | fileIo.OpenMode.NOFOLLOW);
          try { await packer.packToFile(bitmap,file.fd,{format:'image/jpeg',quality:90}); }
          finally { await fileIo.close(file); }
          return undefined;
        } catch (error) {
          if (!allowMemory || !current()) throw error as Error;
          // A low-space desktop upload can still use this already decoded bitmap.
          return await packer.packToData(bitmap,{format:'image/jpeg',quality:90});
        } finally { await packer.release(); }
      } finally { await bitmap.release(); }
    } finally { await source.release(); }
  } finally { await fileIo.close(input); }
}

// Never rewrite the draft URI. A retry has its own private files so cancelling
// one upload cannot remove a later attempt's input. Files and videos stay raw.
export async function withUploadImages<T>(items:HomeAttachment[],cacheDir:string,current:()=>boolean,
  consume:(prepared:HomeAttachment[])=>Promise<T>):Promise<T> {
  const paths:string[] = [];
  const prepared:HomeAttachment[] = [];
  const release = retainCameraPhotos(items);
  try {
    for (const item of items) {
      if (!current()) throw new Error('当前输入已变化');
      if (!item.image) { prepared.push(item); continue; }
      const path = cacheDir+'/input-photo-'+util.generateRandomUUID()+'.jpg';
      paths.push(path);
      try { await encodePhoto(item.uri,path,current); }
      catch (_) { throw new Error('无法读取所选图片，请重新选择。'); }
      prepared.push({id:item.id,label:item.label,image:true,fileName:'image-'+item.id+'.jpg',uri:fileUri.getUriFromPath(path)});
    }
    if (!current()) throw new Error('当前输入已变化');
    return await consume(prepared);
  } finally {
    release();
    for (const path of paths) {
      try { await fileIo.unlink(path); } catch (_) { /* May be cancelled before the first write. */ }
    }
  }
}
