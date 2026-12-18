import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { camera, cameraPicker } from '@kit.CameraKit';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import { HomeAttachment } from './Conversation';
import { protectCacheFile, releaseCacheFile } from './ProfileCache';

export interface CameraDraft {
  uri:string;
  retain:()=>()=>void;
  release:()=>void;
}

interface CameraFile {
  path:string;
  uri:string;
  references:number;
}

// Only a successful private file creation grants deletion rights. Never derive
// the unlink path from an attachment, the picker result, or a restored URI.
const live = new Map<string,CameraFile>();

async function removeCameraFile(file:CameraFile):Promise<void> {
  live.delete(file.uri);
  try { await fileIo.unlink(file.path); }
  catch (_) { /* ProfileCache reclaims stale files after an interrupted write. */ }
  finally { releaseCacheFile(file.path); }
}

function hold(files:CameraFile[]):()=>void {
  files.forEach(file => file.references++);
  let released = false;
  return ():void => {
    if (released) return;
    released = true;
    files.forEach(file => {
      if (--file.references !== 0 || live.get(file.uri) !== file) return;
      removeCameraFile(file);
    });
  };
}

export function retainCameraPhotos(items:HomeAttachment[]):()=>void {
  const files:CameraFile[] = [];
  for (const item of items) {
    const file = live.get(item.uri);
    if (file && !files.includes(file)) files.push(file);
  }
  return hold(files);
}

// A screen can own several drafts and an optimistic message at once. Pin
// the next snapshot before dropping the last one when a photo changes hands.
export class CameraDraftOwner {
  private release?:()=>void;
  private closed = false;

  update(items:HomeAttachment[]):void {
    if (this.closed) return;
    const next = retainCameraPhotos(items);
    this.release?.();
    this.release = next;
  }

  close():void {
    this.closed = true;
    this.release?.();
    this.release = undefined;
  }
}

async function prepareCameraPhoto(context:common.UIAbilityContext):Promise<CameraFile> {
  if (!context.cacheDir) throw new Error('Missing cache directory');
  const path = context.cacheDir + '/camera-draft-' + util.generateRandomUUID() + '.jpg';
  const uri = fileUri.getUriFromPath(path);
  if (!uri || live.has(uri) || await fileIo.access(path)) throw new Error('Unavailable camera destination');
  const output = await fileIo.open(path,fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.NOFOLLOW);
  protectCacheFile(path);
  const file:CameraFile = {path,uri,references:0};
  live.set(uri,file);
  try {
    await fileIo.close(output);
    return file;
  } catch (e) {
    await removeCameraFile(file);
    throw e as Error;
  }
}

export async function takeCameraPhoto(context:common.UIAbilityContext,current:()=>boolean):Promise<CameraDraft|undefined> {
  let file:CameraFile;
  try { file = await prepareCameraPhoto(context); }
  catch (_) { throw new Error('无法准备相机照片，请稍后重试'); }
  const release = hold([file]);
  let accepted = false;
  try {
    if (!current()) return undefined;
    let result:cameraPicker.PickerResult;
    try {
      result = await cameraPicker.pick(context,[cameraPicker.PickerMediaType.PHOTO],{
        cameraPosition:camera.CameraPosition.CAMERA_POSITION_BACK,saveUri:file.uri
      });
    } catch (e) {
      if (Number(e.code) === 16000050) return undefined;
      throw new Error('当前设备没有可用的相机');
    }
    if (!current() || result.resultCode !== 0) return undefined;
    // Use the private destination even if the picker returns a normalized
    // URI. Never open or delete any other location returned by the camera.
    try {
      const stat = await fileIo.lstat(file.path);
      if (!stat.isFile() || stat.size <= 0) throw new Error('Empty camera output');
    } catch (_) { throw new Error('未获取到相机照片'); }
    if (!current()) return undefined;
    accepted = true;
    return {uri:file.uri,retain:() => hold([file]),release};
  } finally {
    if (!accepted) release();
  }
}
