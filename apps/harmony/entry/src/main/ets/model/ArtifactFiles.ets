import { protectCacheFile } from './ProfileCache';
import { util } from '@kit.ArkTS';
import { common, wantConstant } from '@kit.AbilityKit';
import { systemDateTime } from '@kit.BasicServicesKit';
import { fileIo, fileUri, picker } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { previewDecodeSize } from './ImageTransform';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { systemShare } from '@kit.ShareKit';
import { showSharePanel } from './SharePanel';
import { filePreview } from '@kit.PreviewKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { Artifact, ext, safeName } from './Artifacts';

export async function decodeArtifactImage(path:string, current:() => boolean, maxEdge?:number):Promise<image.PixelMap | undefined> {
  const file = await fileIo.open(path,fileIo.OpenMode.READ_ONLY);
  try {
    const source = image.createImageSource(file.fd);
    try {
      const info = await source.getImageInfo();
      if (!current()) return undefined;
      const desiredSize = previewDecodeSize(info.size.width,info.size.height,maxEdge);
      const bitmap = await source.createPixelMap({desiredSize});
      if (current()) return bitmap;
      await bitmap.release();
      return undefined;
    } finally { await source.release(); }
  } finally { await fileIo.close(file); }
}

export async function exportArtifact(file: Artifact, path: string, ctx: common.UIAbilityContext): Promise<boolean> {
  const uris = await new picker.DocumentViewPicker(ctx).save({ newFileNames: [safeName(file.name)] });
  if (!uris.length) { return false; }
  await copyArtifact(path, uris[0]);
  return true;
}
export async function copyArtifact(path: string, uri: string): Promise<void> {
  const dest = await fileIo.open(uri, fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try { await fileIo.copyFile(path, dest.fd); } finally { await fileIo.close(dest); }
}

export async function saveArtifactPhoto(file: Artifact, path: string, ctx: common.UIAbilityContext, current: () => boolean): Promise<void> {
  const suffix = ext(file);
  const name = safeName(file.name);
  const title = (suffix ? name.slice(0, -suffix.length - 1) : name)
    .replace(/[\\/:*?"'`<>|{}\[\]]|\.{2,}/g,'_') || 'Image';
  let extension = suffix;
  if (!extension) {
    const mime = (file.mimeType ?? '').split(';')[0].trim().toLowerCase();
    const type = uniformTypeDescriptor.getUniformDataTypeByMIMEType(mime);
    extension = uniformTypeDescriptor.getTypeDescriptor(type)?.filenameExtensions[0]?.replace(/^\./,'') ?? '';
    if (!extension) { throw new Error('Unknown image format'); }
  }
  // addResource checks the sandbox URI's extension, including for extensionless downloads.
  const uri = path.toLowerCase().endsWith('.' + extension) ? fileUri.getUriFromPath(path) :
    await namedUri({name:safeName(path) + '.' + extension},path);
  if (!current()) { return; }
  const album = photoAccessHelper.getPhotoAccessHelper(ctx);
  const request = photoAccessHelper.MediaAssetChangeRequest.createAssetRequest(ctx,photoAccessHelper.PhotoType.IMAGE,extension,{title});
  request.addResource(photoAccessHelper.ResourceType.IMAGE_RESOURCE,uri);
  await album.applyChanges(request);
}
async function namedUri(file: Artifact, path: string): Promise<string> {
  // Receivers may use the URI basename even when the share sheet displays a title.
  const name = safeName(file.name);
  const parent = path.slice(0,path.lastIndexOf('/'));
  const directory = parent + '/shared';
  if (!await fileIo.access(directory)) {
    try { await fileIo.mkdir(directory); }
    catch (e) { if (!await fileIo.access(directory)) { throw e as Error; } }
  }
  const named = directory + '/' + name;
  protectCacheFile(named);
  if (!await fileIo.access(named)) {
    const tmp = parent + '/share-' + util.generateRandomUUID();
    try {
      await fileIo.copyFile(path,tmp);
      try { await fileIo.rename(tmp,named); }
      catch (e) { if (!await fileIo.access(named)) { throw e as Error; } }
    } finally { if (await fileIo.access(tmp)) { await fileIo.unlink(tmp); } }
  }
  return fileUri.getUriFromPath(named);
}

let nextOfficeOpen = 0;

export async function previewOffice(name: string, path: string, ctx: common.UIAbilityContext, current: () => boolean): Promise<boolean> {
  try {
    const uri = await namedUri({name},path);
    if (!current() || !await filePreview.canPreview(ctx,uri)) return false;
    // Preview Kit silently ignores repeated openPreview calls within one second.
    let now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
    while (now < nextOfficeOpen && current()) {
      await new Promise<void>(resolve => setTimeout(resolve,nextOfficeOpen - now));
      now = systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
    }
    if (!current()) return false;
    nextOfficeOpen = now + 1000;
    // The named URI has the correct extension even for MIME-only downloads.
    await filePreview.openPreview(ctx,{uri, title:name, mimeType:''});
    return true;
  } catch (_) {
    return false;
  }
}

export async function openArtifact(file: Artifact, path: string, ctx: common.UIAbilityContext, current: () => boolean): Promise<void> {
  const uri = await namedUri(file,path);
  if (!current()) { return; }
  await ctx.startAbility({action:'ohos.want.action.viewData',uri:uri,type:file.mimeType ?? 'application/octet-stream',
    flags:wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION});
}

export async function shareArtifact(file: Artifact, path: string, ctx: common.UIAbilityContext,
  current: () => boolean, onSuccess: () => void): Promise<void> {
  const uri = await namedUri(file,path);
  if (!current()) { return; }
  const data = new systemShare.SharedData({
    utd: uniformTypeDescriptor.getUniformDataTypeByFilenameExtension('.' + ext(file)) || 'general.file',
    uri: uri, title: safeName(file.name)
  });
  await showSharePanel(data, ctx, onSuccess);
}
