import { HomeAttachment } from './Conversation';
import { verifiedVideoName } from './DownloadedVideo';
import { albumMediaKind, attachmentFileName } from './HomeAttachmentPolicy';
import { canImportAlbumMedia } from './ComposerPolicy';
import { fileIo, fileUri } from '@kit.CoreFileKit';
import { common } from '@kit.AbilityKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { dataSharePredicates } from '@kit.ArkData';
import { util } from '@kit.ArkTS';

export { HomeAttachment } from './Conversation';


interface PickedMedia {
  uri: string;
  name: string;
  kind: string;
}

// Ask only for the asset granted by the system picker. A media URI can be opaque.
async function pickedMedia(context: common.UIAbilityContext, uri: string): Promise<PickedMedia> {
  const helper = photoAccessHelper.getPhotoAccessHelper(context);
  try {
    const predicates = new dataSharePredicates.DataSharePredicates();
    predicates.equalTo(photoAccessHelper.PhotoKeys.URI, uri);
    const rows = await helper.getAssets({ fetchColumns: [], predicates });
    try {
      const asset = await rows.getFirstObject();
      const kind = asset.photoType === photoAccessHelper.PhotoType.VIDEO ? 'video' :
        asset.photoType === photoAccessHelper.PhotoType.IMAGE ? 'image' : '';
      return { uri: asset.uri, name: asset.displayName, kind };
    } finally {
      rows.close();
    }
  } finally {
    await helper.release();
  }
}

export async function readHomeAttachment(uri: string, source: string, applyAlbumLimit: boolean = true,
  context?: common.UIAbilityContext, active: () => boolean = () => true): Promise<HomeAttachment> {
  let contentUri = uri;
  const uriName = new fileUri.FileUri(uri).name;
  let name = uriName;
  const album = source === '照片与视频';
  let kind = album ? albumMediaKind(name, uri) : source === '相机' ? 'image' : 'file';
  if (album && context) {
    try {
      const media = await pickedMedia(context, uri);
      contentUri = media.uri || uri;
      name = media.name || name;
      kind = media.kind;
    } catch (_) {
      // Some picker providers expose only the granted stream and its file name.
    }
  }
  if (!active()) throw new Error('import cancelled');
  const noVideoSuffix = album && (kind === 'video' || !kind) && !/[^./\\]\.[^./\\]+$/.test(name);
  const video = source !== '相机' && (noVideoSuffix || /\.txt$/i.test(name)) ?
    await verifiedVideoName(contentUri,name,noVideoSuffix) : '';
  if (noVideoSuffix && !video) throw new Error('Unknown video type');
  if (video) kind = 'video';
  if (!kind || !active()) throw new Error('attachment unavailable');
  const fileName = attachmentFileName(video || name,uriName);
  const file = await fileIo.open(contentUri, fileIo.OpenMode.READ_ONLY);
  try {
    if (!active()) throw new Error('import cancelled');
    if (album && applyAlbumLimit && kind === 'video') {
      const stat = await fileIo.stat(file.fd);
      if (!canImportAlbumMedia(stat.size, true)) throw new Error('invalid media size');
    }
    if (!active() || await fileIo.read(file.fd, new ArrayBuffer(1)) !== 1) throw new Error('empty attachment');
  } finally {
    await fileIo.close(file);
  }
  if (!active()) throw new Error('import cancelled');
  const image = kind === 'image';
  return {
    id: util.generateRandomUUID(), uri: contentUri, fileName, image: image,
    label: image ? (source === '相机' ? '相机照片' : '图片') : (kind === 'video' ? fileName : Array.from(fileName).slice(0,80).join('')) || '文件'
  };
}

export function attachmentIcon(name: string): Resource {
  const ext = name.includes('.') ? name.toLowerCase().split('.').pop() : '';
  switch (ext) {
    case 'xls': case 'xlsx': case 'csv': return $r('app.media.attachment_table');
    case 'ppt': case 'pptx': return $r('app.media.attachment_presentation');
    case 'zip': case 'rar': case '7z': return $r('app.media.attachment_archive');
    case 'mp3': case 'm4a': case 'wav': return $r('app.media.attachment_waveform');
    case 'mp4': case 'mov': case 'webm': case 'm4v': return $r('app.media.attachment_video');
    default: return $r('app.media.attachment_document_filled');
  }
}

export function attachmentColor(name: string): Resource {
  if (/\.pdf$/i.test(name)) { return $r('app.color.file_pdf'); }
  if (/\.(xlsx?|csv)$/i.test(name)) { return $r('app.color.file_table'); }
  if (/\.pptx?$/i.test(name)) { return $r('app.color.file_slides'); }
  return $r('app.color.file_default');
}
